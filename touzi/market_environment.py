"""独立日终市场环境：证据、五类候选与公开内容验证。"""
from __future__ import annotations

from datetime import date, datetime, time, timedelta
import json
import math
import re

from .market_calendar import CALENDAR, TZ, adjacent_day, trading_day, valid_calendar
from .macro_context import snapshot_id

KIND = 'touzi-market-environment-v1'
RULE_VERSION = 'market-regimes-20-60-v1'
MAX_BYTES = 65536
LABELS = {'broad': '普涨行情（牛市）', 'bear': '垃圾行情（熊市）', 'choppy': '鸡肋行情', 'index': '指数行情', 'hot_money': '游资行情（特征候选）'}
SOURCES = ['akshare:stock_info_a_code_name', 'tencent:quotes', 'sina:index-sh000300', 'sina:index-sh000852']


def stamp(value):
    result = datetime.fromisoformat(value)
    if result.tzinfo is None:
        raise ValueError('市场时间必须带时区')
    return result.astimezone(TZ)


def latest_close(now):
    now = now.astimezone(TZ)
    state = trading_day(now.date())
    if state is None:
        raise ValueError('日期超出核验日历')
    day = now.date() if state and now.time() >= time(15) else adjacent_day(now.date(), -1)
    if day is None:
        raise ValueError('无法核验最近收盘日')
    return day


def finite(value, positive=False):
    return type(value) in (int, float) and math.isfinite(value) and abs(value) <= 2**53 and (not positive or value > 0)


def index_evidence(rows, day, symbol):
    """仅使用已完成日线，不从计算时间推断价格日期。"""
    if not isinstance(rows, list) or len(rows) > 20000:
        raise ValueError('指数日线数量无效')
    seen, usable = set(), []
    for row in rows:
        d = date.fromisoformat(row['date'])
        if d in seen:
            raise ValueError('指数日期重复')
        seen.add(d)
        values = [row.get(k) for k in ('open', 'high', 'low', 'close', 'volume')]
        if not all(finite(v, True) for v in values):
            raise ValueError('指数日线数值无效')
        o, h, l, c, _ = values
        if not l <= min(o, c) <= max(o, c) <= h:
            raise ValueError('指数OHLC不一致')
        if d <= day:
            usable.append(row)
    usable.sort(key=lambda r: r['date'])
    if len(usable) < 61 or usable[-1]['date'] != day.isoformat():
        raise ValueError('指数收盘日期或61日窗口不足')
    window = usable[-61:]
    expected = day
    for row in reversed(window):
        if row['date'] != expected.isoformat():
            raise ValueError('指数历史交易日缺失')
        expected = adjacent_day(expected, -1)
        if expected is None and row is not window[0]:
            raise ValueError('指数窗口超出核验日历')
    close = window[-1]['close']
    ma20 = sum(r['close'] for r in window[-20:]) / 20
    ma60 = sum(r['close'] for r in window[-60:]) / 60
    ret = close / window[-21]['close'] - 1
    volume_ratio = window[-1]['volume'] / (sum(r['volume'] for r in window[-21:-1]) / 20)
    trend = 'up' if close > ma20 > ma60 and ret > 0 else 'down' if close < ma20 < ma60 and ret < 0 else 'mixed'
    return dict(symbol=symbol, date=day.isoformat(), close=close, ma20=ma20, ma60=ma60,
                return20=ret, volume_ratio=volume_ratio, trend=trend)


def breadth_evidence(codes, quotes, day, now):
    if not codes or len(codes) > 10000 or len(set(codes)) != len(codes) or any(not re.fullmatch(r'\d{6}', c) for c in codes):
        raise ValueError('全市场底表无效')
    wanted, seen = set(codes), set()
    advancing = declining = unchanged = suspended = 0
    times = []
    for q in quotes:
        code = q.get('code')
        if code not in wanted or code in seen:
            raise ValueError('市场报价代码越界或重复')
        seen.add(code)
        try:
            t = stamp(q['quote_ts'])
        except (ValueError, TypeError, KeyError):
            continue
        if t.date() != day or not time(15) <= t.time() < time(18) or t > now + timedelta(minutes=1):
            continue
        price, prev, volume = q.get('price'), q.get('prev_close'), q.get('volume_lots')
        if not finite(price, True) or not finite(prev, True) or not finite(volume) or volume < 0:
            continue
        times.append(t)
        if volume == 0:
            suspended += 1
        elif price > prev:
            advancing += 1
        elif price < prev:
            declining += 1
        else:
            unchanged += 1
    valid = advancing + declining + unchanged
    coverage = (valid + suspended) / len(codes)
    if coverage < .9 or valid == 0:
        raise ValueError('全市场当日收盘有效报价覆盖不足90%')
    return dict(total=len(codes), valid=valid, missing=len(codes)-valid-suspended,
                suspended=suspended, advancing=advancing, declining=declining, unchanged=unchanged,
                coverage=coverage, advancing_ratio=advancing/valid, declining_ratio=declining/valid,
                quote_at_min=min(times).isoformat(), quote_at_max=max(times).isoformat())


def classify(indices, breadth):
    large, small = indices['large'], indices['small']
    up, down = breadth['advancing_ratio'], breadth['declining_ratio']
    tests = [
        ('broad', large['trend'] == small['trend'] == 'up' and up >= .6, '两个指数上行且上涨家数占比至少60%'),
        ('bear', large['trend'] == small['trend'] == 'down' and down >= .6, '两个指数下行且下跌家数占比至少60%'),
        ('index', large['trend'] == 'up' and small['trend'] != 'up' and (up < .5 or large['return20'] - small['return20'] >= .03), '权重指数上行、小盘未上行，且广度偏弱或20日收益分化至少3个百分点'),
        ('hot_money', small['trend'] == 'up' and large['trend'] != 'up' and up >= .55 and small['volume_ratio'] >= 1.1, '小盘上行而权重未上行，上涨占比至少55%、小盘量比至少1.1'),
        ('choppy', all(abs(i['return20']) <= .03 and abs(i['close']/i['ma20']-1) <= .03 and i['volume_ratio'] < .8 for i in (large, small)), '两个指数20日涨跌及均线偏离在3%内，量比低于0.8'),
    ]
    candidates = [key for key, hit, _ in tests if hit]
    reasons = [('满足：' if hit else '未满足：') + text for _, hit, text in tests]
    missing = ['题材集中度、涨停和连板尚未核验；游资分类仅为小盘活跃特征候选，需人工复核']
    if not candidates:
        reasons.append('当前证据未满足单一分类条件，待判定')
    if len(candidates) > 1:
        reasons.append('分类证据有交叉，需人工复核')
    return dict(candidate=candidates[0] if len(candidates) == 1 else None, candidates=candidates, reasons=reasons, missing=missing)


def build_context(codes, quotes, index_rows, fetched, now):
    day = latest_close(now)
    indices = {key: index_evidence(index_rows[key], day, symbol) for key, symbol in [('large', 'sh000300'), ('small', 'sh000852')]}
    breadth = breadth_evidence(codes, quotes, day, now)
    classification = classify(indices, breadth)
    result = dict(schema_version=1, kind=KIND, rule_version=RULE_VERSION, snapshot_id='',
                  as_of=day.isoformat(), built_at=now.astimezone(TZ).isoformat(), trading_calendar=CALENDAR,
                  status='candidate' if classification['candidate'] else 'undetermined', classification=classification,
                  evidence=dict(indices=indices, breadth=breadth),
                  sources=[dict(source=s, fetched_at=fetched[s], observation_date=day.isoformat(), fetch_status='network') for s in SOURCES], errors=[])
    result['snapshot_id'] = snapshot_id(result)
    return validate_context(result, now)


def validate_context(raw, now=None, freshness=True):
    now = now or datetime.now(TZ)
    if isinstance(raw, bytes):
        if len(raw) > MAX_BYTES:
            raise ValueError('市场环境大小超限')
        value = json.loads(raw)
    else:
        value = raw
    keys = {'schema_version','kind','rule_version','snapshot_id','as_of','built_at','trading_calendar','status','classification','evidence','sources','errors'}
    if not isinstance(value, dict) or set(value) != keys or type(value['schema_version']) is not int or value['schema_version'] != 1 or value['kind'] != KIND or value['rule_version'] != RULE_VERSION:
        raise ValueError('市场环境格式错误')
    if len(json.dumps(value, ensure_ascii=False).encode()) > MAX_BYTES or value['snapshot_id'] != snapshot_id(value):
        raise ValueError('市场环境摘要或大小错误')
    day = date.fromisoformat(value['as_of'])
    built = stamp(value['built_at'])
    if not valid_calendar(value['trading_calendar'], day) or trading_day(day) is not True or built > now + timedelta(minutes=1) or built < datetime.combine(day, time(15), TZ):
        raise ValueError('市场环境时间或日历错误')
    if value['errors'] != [] or (freshness and day != latest_close(now)):
        raise ValueError('市场环境缺数据或日期过期')
    if not isinstance(value['evidence'], dict) or set(value['evidence']) != {'indices','breadth'}:
        raise ValueError('市场证据字段无效')
    indices = value['evidence']['indices']
    if set(indices) != {'large','small'}:
        raise ValueError('指数覆盖不完整')
    for key, symbol in [('large','sh000300'), ('small','sh000852')]:
        i = indices[key]
        if set(i) != {'symbol','date','close','ma20','ma60','return20','volume_ratio','trend'} or i['symbol'] != symbol or i['date'] != value['as_of']:
            raise ValueError('指数格式错误')
        if not all(finite(i[k], True) for k in ('close','ma20','ma60','volume_ratio')) or not finite(i['return20']) or i['return20'] <= -1:
            raise ValueError('指数数值错误')
        trend = 'up' if i['close'] > i['ma20'] > i['ma60'] and i['return20'] > 0 else 'down' if i['close'] < i['ma20'] < i['ma60'] and i['return20'] < 0 else 'mixed'
        if i['trend'] != trend:
            raise ValueError('指数趋势不一致')
    b = value['evidence']['breadth']
    count_keys = ('total','valid','missing','suspended','advancing','declining','unchanged')
    if set(b) != set(count_keys) | {'coverage','advancing_ratio','declining_ratio','quote_at_min','quote_at_max'} or any(type(b[k]) is not int or not 0 <= b[k] <= 10000 for k in count_keys):
        raise ValueError('市场计数格式错误')
    if not b['total'] or not b['valid'] or b['total'] != b['valid']+b['missing']+b['suspended'] or b['valid'] != b['advancing']+b['declining']+b['unchanged']:
        raise ValueError('市场计数不一致')
    expected = {'coverage':(b['valid']+b['suspended'])/b['total'], 'advancing_ratio':b['advancing']/b['valid'], 'declining_ratio':b['declining']/b['valid']}
    if b['coverage'] < .9 or any(not finite(b[k]) or abs(b[k]-v) > 1e-12 for k,v in expected.items()):
        raise ValueError('市场广度或覆盖率错误')
    low, high = stamp(b['quote_at_min']), stamp(b['quote_at_max'])
    if low.date() != day or high.date() != day or not time(15) <= low.time() <= high.time() < time(18) or high > built:
        raise ValueError('市场报价时间错误')
    sources = value['sources']
    if not isinstance(sources,list) or len(sources) != len(SOURCES) or {s.get('source') for s in sources} != set(SOURCES):
        raise ValueError('市场来源缺失')
    for source in sources:
        if set(source) != {'source','fetched_at','observation_date','fetch_status'} or source['fetch_status'] != 'network' or source['observation_date'] != value['as_of'] or not datetime.combine(day,time(15),TZ) <= stamp(source['fetched_at']) <= built:
            raise ValueError('市场来源时间或状态错误')
    classification = classify(indices,b)
    if value['classification'] != classification or value['status'] != ('candidate' if classification['candidate'] else 'undetermined'):
        raise ValueError('市场分类与证据不一致')
    return value

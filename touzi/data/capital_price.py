"""腾讯公开双基准日线；资本量价统一为股/元，不执行JSONP或脚本。"""
from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timedelta
import json
import math
import re
import time

from ..market_calendar import CALENDAR, TZ, adjacent_day, trading_day

PRICE_SOURCE = "https://proxy.finance.qq.com/ifzqgtimg/appstock/app/newfqkline/get"
PRICE_UNIT_VERSION = "tx-capital-v2-shares-yuan-star-native"
PREFIXES = ("000", "001", "002", "003", "300", "301", "600", "601", "603", "605", "688")
LIMIT = 256 * 1024


def _require(ok, reason):
    if not ok:
        raise ValueError(reason)


def _day(value):
    _require(isinstance(value, str) and re.fullmatch(r"\d{4}-\d{2}-\d{2}", value), "量价日期无效")
    parsed = date.fromisoformat(value)
    _require(parsed.isoformat() == value, "量价日期无效")
    return parsed


def _number(value):
    _require(not isinstance(value, bool) and isinstance(value, (str, int, float)) and str(value).strip(), "量价数值缺失")
    number = float(value)
    _require(math.isfinite(number), "量价数值非有限")
    return number


def _symbol(code):
    _require(isinstance(code, str) and re.fullmatch(r"\d{6}", code) and code.startswith(PREFIXES), "不支持的资金量价代码")
    return ("sh" if code.startswith("6") else "sz") + code


def _get(symbol, basis, proxy, deadline):
    import requests
    remaining = deadline - time.monotonic()
    _require(remaining > 0, "资金量价读取超时")
    proxies = {"http": proxy, "https": proxy} if proxy else None
    with requests.get(PRICE_SOURCE, params={"param": f"{symbol},day,,,320,{basis}"},
                      proxies=proxies, timeout=(min(3, remaining), min(8, remaining)),
                      stream=True, allow_redirects=False) as response:
        _require(response.status_code == 200, f"资金量价HTTP {response.status_code}")
        declared = response.headers.get("Content-Length")
        _require(declared is None or str(declared).isdigit() and int(declared) <= LIMIT, "资金量价声明正文超限")
        chunks, size = [], 0
        for chunk in response.iter_content(1024):
            size += len(chunk)
            _require(size <= LIMIT and time.monotonic() <= deadline, "资金量价正文超限或超时")
            chunks.append(chunk)
        _require(time.monotonic() <= deadline, "资金量价读取超时")
        def bad_constant(_):
            raise ValueError("资金量价JSON常量无效")
        return json.loads(b"".join(chunks).decode("utf-8"), parse_constant=bad_constant)


def _bars(payload, symbol, field, today, completed, factor, forming):
    _require(isinstance(payload, dict) and type(payload.get("code")) is int and payload["code"] == 0, "资金量价来源结构无效")
    _require(isinstance(payload.get("data"), dict), "资金量价来源结构无效")
    data = payload["data"].get(symbol)
    _require(isinstance(data, dict), "资金量价来源代码不符")
    rows = data.get(field)
    _require(isinstance(rows, list) and 0 < len(rows) <= 321, "资金量价缺失或超过321行")
    result, previous = [], ""
    for row in rows:
        _require(isinstance(row, list) and 6 <= len(row) <= 12, "资金量价行结构无效")
        day = _day(row[0])
        _require(row[0] > previous and day <= today, "资金量价日期重复、逆序或未来")
        previous = row[0]
        # 仅实际尚未收盘的今日占位允许先按日期剔除；完整坏行不能被丢弃。
        if day == forming and day > completed:
            continue
        _require(len(row) >= 9, "资金量价缺少真实成交额")
        op, close, high, low, volume = map(_number, row[1:6])
        amount = _number(row[8])
        _require(all(0 < x < 1e6 for x in (op, close, high, low)) and high >= max(op, close)
                 and low <= min(op, close) and high >= low and volume >= 0 and amount >= 0,
                 "资金量价OHLC或量额无效")
        _require((volume == 0) == (amount == 0), "资金量价零成交状态不一致")
        if row[0] >= CALENDAR["start"]:
            _require(trading_day(day) is True, "资金量价包含非交易日或未知日历")
        shares, yuan = volume * factor, amount * 10000
        _require(math.isfinite(shares) and math.isfinite(yuan) and abs(shares - round(shares)) < .001,
                 "资金量价单位无效")
        if field == "day" and volume:
            # 成交额按0.01万元、量按约1股、价格按0.01元显示，容忍显示舍入，不另选乘数。
            tolerance = .011 + (50.01 + high * .51) / shares
            _require(low - tolerance <= yuan / shares <= high + tolerance, "资金量价固定单位与原价区间不符")
        result.append({"date": row[0], "close": close, "volume": shares, "amount": yuan})
    return result


def validate_price_rows(rows, day):
    """缓存只接受同版本、同完整日的已规范化有限正值有效交易序列。"""
    _require(isinstance(rows, list) and 26 <= len(rows) <= 320, "完整量价不足26个有效日")
    previous = ""
    for row in rows:
        _require(isinstance(row, dict) and set(row) == {"date", "close", "volume", "amount"}, "资金量价缓存结构无效")
        parsed = _day(row["date"])
        _require(previous < row["date"] <= day and trading_day(parsed) is True, "资金量价缓存日期无效")
        _require(all(type(row[k]) in (int, float) and math.isfinite(row[k]) and row[k] > 0 for k in ("close", "volume", "amount")), "资金量价缓存数值无效")
        previous = row["date"]
    _require(previous == day, "最新完整资金量价尚未发布")
    return rows


def normalize_capital_prices(code, adjusted, raw, day, now=None):
    """固定板块单位，不在运行时挑选能通过校验的乘数。"""
    symbol = _symbol(code)
    clock = (now or datetime.now(TZ)).astimezone(TZ)
    completed, today = _day(day), clock.date()
    latest = today if trading_day(today) is True and clock.hour >= 15 else adjacent_day(today, -1)
    _require(latest is not None and completed <= latest and trading_day(completed) is True, "资金量价完整交易日未知或未来")
    # 跨类别实测：688原生股；其余列明的普通A类为手。版本与证据记录共同约束。
    factor = 1 if code.startswith("688") else 100
    forming = today if trading_day(today) is True and clock.hour < 15 else None
    q = _bars(adjusted, symbol, "qfqday", today, completed, factor, forming)
    r = _bars(raw, symbol, "day", today, completed, factor, forming)
    _require(abs(len(q) - len(r)) <= 1, "双基准量价日期不一致")
    q, r = q[-320:], r[-320:]
    if len(q) == len(r) + 1 and q[1:2] and r and q[1]["date"] == r[0]["date"]:
        q = q[1:]
    elif len(r) == len(q) + 1 and r[1:2] and q and r[1]["date"] == q[0]["date"]:
        r = r[1:]
    _require(len(q) == len(r) and all(a["date"] == b["date"] and a["volume"] == b["volume"]
             and math.isclose(a["amount"], b["amount"], rel_tol=0, abs_tol=.001) for a, b in zip(q, r)), "双基准量价日期或量额不一致")
    selected = [a for a in q if CALENDAR["start"] <= a["date"] <= day]
    _require(selected and selected[-1]["date"] == day and selected[-1]["volume"] > 0, "最新完整资金量价尚未发布或无成交")
    # 已核验日历内不可悄悄压缩缺日；真实零成交日保留到此处后再剔除。
    present = {a["date"] for a in selected}
    cursor = _day(selected[0]["date"])
    while cursor <= completed:
        _require(trading_day(cursor) is not True or cursor.isoformat() in present, "资金量价窗口缺少交易日")
        cursor += timedelta(days=1)
    return validate_price_rows([a for a in selected if a["volume"] > 0], day)


def fetch_capital_prices(code, day, proxy=None, now=None):
    """每股仅一对固定GET，无额外重试/旧D回退；两路共用15秒期限。"""
    symbol, deadline = _symbol(code), time.monotonic() + 15
    with ThreadPoolExecutor(max_workers=2) as pool:
        q = pool.submit(_get, symbol, "qfq", proxy, deadline)
        r = pool.submit(_get, symbol, "", proxy, deadline)
        adjusted, raw = q.result(), r.result()
    return normalize_capital_prices(code, adjusted, raw, day, now)

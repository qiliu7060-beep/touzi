"""收盘后采集全市场与固定指数，生成独立市场行情候选。"""
from __future__ import annotations
import argparse
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime
import json
from pathlib import Path
import subprocess
import sys
import time
from http.client import RemoteDisconnected
from urllib.error import HTTPError, URLError
import socket

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT/'vendor'),str(ROOT)]
from touzi.market_calendar import TZ, adjacent_day
from touzi.market_environment import SOURCES, build_context, latest_close, validate_context


def temporary_network_error(error):
    """只重试连接/超时错误，不把校验、证书或文件错误当作暂时故障。"""
    if isinstance(error, (ConnectionError, TimeoutError, RemoteDisconnected)):
        return True
    if isinstance(error, URLError) and not isinstance(error, HTTPError):
        return isinstance(error.reason, (ConnectionError, TimeoutError, RemoteDisconnected, socket.gaierror))
    try:
        from requests.exceptions import ConnectionError as RequestConnectionError, Timeout, SSLError
    except ImportError:
        return False
    return isinstance(error, (RequestConnectionError, Timeout)) and not isinstance(error, SSLError)


def retry_network(operation, source, *, deadline, monotonic=None, sleep=None):
    """同源至多三次；预算耗尽不再请求，外层300秒进程仍负责硬超时。"""
    monotonic = monotonic or time.monotonic
    sleep = sleep or time.sleep
    for attempt in range(1, 4):
        if monotonic() >= deadline:
            raise TimeoutError('市场采集时间预算已耗尽：' + source)
        try:
            result = operation()
        except Exception as error:
            if not temporary_network_error(error) or attempt == 3:
                raise
            delay = 2 ** attempt
            if monotonic() + delay >= deadline:
                raise TimeoutError('市场采集重试时间预算不足：' + source) from error
            # 只记录源标识和错误类型，不将请求头/令牌或完整异常对象写进日志。
            print(f'市场来源暂时失败 source={source} attempt={attempt}/3 error={type(error).__name__} retry_in={delay}s', file=sys.stderr)
            sleep(delay)
            continue
        if monotonic() >= deadline:
            raise TimeoutError('市场采集时间预算已耗尽：' + source)
        return result


def collect(target_day=None):
    import akshare as ak
    import pandas as pd
    from touzi.data.stock import fetch_realtime_quote
    from scripts.close_batch import bound_http
    bound_http()
    # 给结果验证预留时间，且不得放宽外层进程的300秒硬上限。
    deadline = time.monotonic() + 270
    start = datetime.now(TZ)
    day = latest_close(start)
    if target_day is not None and day != target_day:
        raise ValueError("市场目标日期与真实日终截面不一致")
    next_day = adjacent_day(day,1)
    if next_day is None or start >= datetime.combine(next_day,datetime.min.time(),TZ).replace(hour=9,minute=30):
        raise ValueError('当前时段没有安全的日终报价截面')
    fetched = {}
    universe = retry_network(ak.stock_info_a_code_name, SOURCES[0], deadline=deadline)
    codes = sorted(set(str(c).zfill(6) for c in universe['code']))
    if not 4000 <= len(codes) <= 10000:
        raise ValueError('全市场股票底表异常，不使用筛选池替代')
    fetched[SOURCES[0]] = datetime.now(TZ).isoformat()
    frames = []
    # 固定小批次，统一请求超时；不让浏览器采集全市场。
    batches = [codes[i:i+60] for i in range(0,len(codes),60)]
    with ThreadPoolExecutor(max_workers=6) as pool:
        for frame in pool.map(lambda batch: fetch_realtime_quote(batch,timeout=8,chunk=60), batches):
            frames.append(frame)
    quotes = pd.concat(frames,ignore_index=True).to_dict('records')
    for quote in quotes:
        value = quote.get('quote_ts')
        quote['quote_ts'] = value.tz_localize(TZ).isoformat() if pd.notna(value) else ''
    fetched[SOURCES[1]] = datetime.now(TZ).isoformat()
    indices = {}
    for key,symbol,source in [('large','sh000300',SOURCES[2]),('small','sh000852',SOURCES[3])]:
        data = retry_network(lambda: ak.stock_zh_index_daily(symbol=symbol), source, deadline=deadline)
        rows = []
        for row in data.tail(200).to_dict('records'):
            rows.append({'date':str(pd.Timestamp(row['date']).date()), **{k:float(row[k]) for k in ('open','high','low','close','volume')}})
        indices[key] = rows
        fetched[source] = datetime.now(TZ).isoformat()
    end = datetime.now(TZ)
    if latest_close(end) != day:
        raise ValueError('采集跨越新的收盘边界，拒绝混合日期')
    if time.monotonic() >= deadline:
        raise TimeoutError('市场采集时间预算已耗尽')
    return build_context(codes,quotes,indices,fetched,end)


def write_context(value,path):
    path=Path(path)
    path.parent.mkdir(parents=True,exist_ok=True)
    raw=json.dumps(value,ensure_ascii=False,allow_nan=False,separators=(',',':'))
    temp=path.with_suffix(path.suffix+'.tmp')
    temp.write_text(raw,encoding='utf-8')
    temp.replace(path)


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output',default='.market-output/market-environment-v1.json')
    parser.add_argument('--worker',action='store_true')
    parser.add_argument('--score-date',type=date.fromisoformat)
    args=parser.parse_args()
    if args.worker:
        write_context(collect(args.score_date),args.output)
    else:
        # 整个第三方采集进程有上限，不能因分页或重试无限挂起。
        command=[sys.executable,'-X','utf8',str(Path(__file__).resolve()),'--worker','--output',args.output]
        if args.score_date is not None:
            command.extend(['--score-date',args.score_date.isoformat()])
        subprocess.run(command,check=True,timeout=300)
        value=validate_context(Path(args.output).read_bytes())
        if args.score_date is not None and value['as_of'] != args.score_date.isoformat():
            raise ValueError('市场产出日期未达到明确目标')
        print(json.dumps({'validated':True,'as_of':value['as_of'],'candidate':value['classification']['candidate']},ensure_ascii=False))

if __name__=='__main__':
    main()

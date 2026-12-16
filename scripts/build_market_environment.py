"""收盘后采集全市场与固定指数，生成独立市场行情候选。"""
from __future__ import annotations
import argparse
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
import json
from pathlib import Path
import subprocess
import sys
import time

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT/'vendor'),str(ROOT)]
from touzi.market_calendar import TZ, adjacent_day
from touzi.market_environment import SOURCES, build_context, latest_close, validate_context


def collect():
    import akshare as ak
    import pandas as pd
    from touzi.data.stock import fetch_realtime_quote
    from scripts.close_batch import bound_http
    bound_http()
    start = datetime.now(TZ)
    day = latest_close(start)
    next_day = adjacent_day(day,1)
    if next_day is None or start >= datetime.combine(next_day,datetime.min.time(),TZ).replace(hour=9,minute=30):
        raise ValueError('当前时段没有安全的日终报价截面')
    fetched = {}
    universe = ak.stock_info_a_code_name()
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
        data = ak.stock_zh_index_daily(symbol=symbol)
        rows = []
        for row in data.tail(200).to_dict('records'):
            rows.append({'date':str(pd.Timestamp(row['date']).date()), **{k:float(row[k]) for k in ('open','high','low','close','volume')}})
        indices[key] = rows
        fetched[source] = datetime.now(TZ).isoformat()
    end = datetime.now(TZ)
    if latest_close(end) != day:
        raise ValueError('采集跨越新的收盘边界，拒绝混合日期')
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
    args=parser.parse_args()
    if args.worker:
        write_context(collect(),args.output)
    else:
        # 整个第三方采集进程有上限，不能因分页或重试无限挂起。
        subprocess.run([sys.executable,'-X','utf8',str(Path(__file__).resolve()),'--worker','--output',args.output],check=True,timeout=300)
        value=validate_context(Path(args.output).read_bytes())
        print(json.dumps({'validated':True,'as_of':value['as_of'],'candidate':value['classification']['candidate']},ensure_ascii=False))

if __name__=='__main__':
    main()

"""用固定数据分支的不可变基线和CAS，仅晋升市场环境文件。"""
from __future__ import annotations
import argparse
import base64
import json
import os
from pathlib import Path
import sys
import urllib.error
import urllib.request
ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT))
from touzi.market_environment import validate_context, stamp

REPO='qiliu7060-beep/touzi'
FILENAME='market-environment-v1.json'


def publish(path,token,request=None,now=None):
    raw=Path(path).read_bytes()
    value=validate_context(raw,now)
    if not token:
        raise ValueError('缺少流水线凭据')
    def api(method,path,data=None,missing=False):
        req=urllib.request.Request('https://api.github.com/repos/'+REPO+path,
            data=json.dumps(data).encode() if data is not None else None,method=method,
            headers={'Authorization':'Bearer '+token,'Accept':'application/vnd.github+json','User-Agent':'touzi-market-publisher'})
        try:
            with (request or urllib.request.urlopen)(req,timeout=30) as response:
                return json.load(response)
        except urllib.error.HTTPError as exc:
            if missing and exc.code==404:
                return None
            raise
    for attempt in range(3):
        parent=api('GET','/git/ref/heads/close-data')['object']['sha']
        base=api('GET','/git/commits/'+parent)['tree']['sha']
        previous=api('GET','/contents/'+FILENAME+'?ref='+parent,missing=True)
        if previous:
            old=validate_context(base64.b64decode(previous['content']),now,freshness=False)
            if value['as_of'] < old['as_of'] or stamp(value['built_at']) < stamp(old['built_at']):
                return {'published':False,'reason':'已有更新的市场环境'}
            old_times={s['source']:stamp(s['fetched_at']) for s in old['sources']}
            if any(stamp(s['fetched_at']) < old_times[s['source']] for s in value['sources']):
                return {'published':False,'reason':'逐源时间倒退'}
            if value['snapshot_id']==old['snapshot_id']:
                return {'published':False,'reason':'相同市场环境'}
        blob=api('POST','/git/blobs',{'content':base64.b64encode(raw).decode(),'encoding':'base64'})
        tree=api('POST','/git/trees',{'base_tree':base,'tree':[{'path':FILENAME,'mode':'100644','type':'blob','sha':blob['sha']}]})
        commit=api('POST','/git/commits',{'message':'Refresh market environment','tree':tree['sha'],'parents':[parent]})
        try:
            api('PATCH','/git/refs/heads/close-data',{'sha':commit['sha'],'force':False})
        except urllib.error.HTTPError as exc:
            if exc.code in (409,422) and attempt < 2:
                continue
            raise
        # 固定提交读回，不能将成功创建提交等同发布成功。
        saved=api('GET','/contents/'+FILENAME+'?ref='+commit['sha'])
        checked=validate_context(base64.b64decode(saved['content']),now)
        if checked['snapshot_id']!=value['snapshot_id']:
            raise ValueError('市场环境发布读回不一致')
        return {'published':True,'as_of':value['as_of'],'commit_sha':commit['sha']}
    raise RuntimeError('市场环境并发更新，请重试')


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('file',nargs='?',default='.market-output/market-environment-v1.json')
    parser.add_argument('--validate-only',action='store_true')
    args=parser.parse_args()
    result=({'validated':True,'as_of':validate_context(Path(args.file).read_bytes())['as_of']} if args.validate_only else publish(args.file,os.environ.get('GH_TOKEN','')))
    print(json.dumps(result,ensure_ascii=False))

if __name__=='__main__':
    main()

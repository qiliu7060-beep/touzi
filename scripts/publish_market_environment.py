"""用固定数据分支的不可变基线和CAS，仅晋升市场环境文件。"""
from __future__ import annotations
import argparse
import base64
from datetime import date, datetime
import json
import os
from pathlib import Path
import sys
import urllib.error
import urllib.request
ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT))
from touzi.market_environment import validate_context, stamp, latest_close
from touzi.market_calendar import TZ, trading_day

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


def read_published(token='', request=None, now=None):
    """固定分支提交后读单个资产，禁止将两个可变URL拼成新证据。"""
    def read(path):
        headers={'Accept':'application/vnd.github+json','User-Agent':'touzi-market-publisher'}
        if token: headers['Authorization']='Bearer '+token
        req=urllib.request.Request('https://api.github.com/repos/'+REPO+path,headers=headers)
        with (request or urllib.request.urlopen)(req,timeout=30) as response:
            return json.load(response)
    parent=read('/git/ref/heads/close-data')['object']['sha']
    if not isinstance(parent,str) or len(parent)!=40 or any(c not in '0123456789abcdef' for c in parent):
        raise ValueError('市场数据分支提交无效')
    try:
        saved=read('/contents/'+FILENAME+'?ref='+parent)
    except urllib.error.HTTPError as exc:
        if exc.code==404:return None,parent
        raise
    raw=base64.b64decode(saved['content'],validate=False)
    value=validate_context(raw,now,freshness=False)
    return value,parent


def preflight(target=None,token='',request=None,now=None):
    now=now or datetime.now(TZ)
    target=target or latest_close(now)
    if trading_day(target) is not True or target>latest_close(now):
        raise ValueError('市场目标日期不是已完成的合法交易日')
    value,parent=read_published(token,request,now)
    covered=value is not None and value['as_of']>=target.isoformat()
    return {'run':not covered,'score_date':target.isoformat(),
            'published_as_of':value['as_of'] if value else None,'commit_sha':parent}


def verify_target(target,token='',request=None,now=None):
    checked=preflight(target,token,request,now)
    if checked['run']:
        raise ValueError('市场发布读回未达到目标日期 '+checked['score_date'])
    return dict(checked,verified=True)


def workflow_outcome(needs):
    if any(needs.get(key,{}).get('result')!='success' for key in ('check','refresh')):
        raise ValueError('市场真实生产或发布核验未完成')
    return 'verified'


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('file',nargs='?',default='.market-output/market-environment-v1.json')
    modes=parser.add_mutually_exclusive_group()
    modes.add_argument('--validate-only',action='store_true')
    modes.add_argument('--preflight',action='store_true')
    modes.add_argument('--verify',action='store_true')
    modes.add_argument('--outcome',action='store_true')
    parser.add_argument('--score-date',type=date.fromisoformat)
    parser.add_argument('--github-output')
    args=parser.parse_args()
    token=os.environ.get('GH_TOKEN','')
    if args.outcome:
        result={'outcome':workflow_outcome(json.loads(os.environ['MARKET_NEEDS']))}
    elif args.preflight:
        result=preflight(args.score_date,token)
    elif args.verify:
        if args.score_date is None:raise ValueError('核验必须明确目标日期')
        result=verify_target(args.score_date,token)
    elif args.validate_only:
        value=validate_context(Path(args.file).read_bytes())
        if args.score_date is not None and value['as_of']!=args.score_date.isoformat():
            raise ValueError('市场候选日期不是目标日期')
        result={'validated':True,'as_of':value['as_of']}
    else:
        if args.score_date is not None:
            value=validate_context(Path(args.file).read_bytes())
            if value['as_of']!=args.score_date.isoformat():raise ValueError('市场候选日期不是目标日期')
        result=publish(args.file,token)
    if args.github_output:
        with open(args.github_output,'a',encoding='utf8') as stream:
            stream.write('score_date='+result['score_date']+'\n')
            stream.write('run='+str(result['run']).lower()+'\n')
    print(json.dumps(result,ensure_ascii=False))

if __name__=='__main__':
    main()

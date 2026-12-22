"""续分权威公有资产的固定提交读取、分片校验及原子发布基准检查。"""
from __future__ import annotations
import base64
import hashlib
import json
from datetime import datetime, timedelta
import os
import re
import urllib.error
import urllib.request
from touzi.score_continuity import validate_continuity, public_basis, validate_result_binding

REPO='qiliu7060-beep/touzi'
MACRO='score-continuity/macro-v1.json'
STOCK_INDEX='score-continuity/stock-index-v1.json'
SHA=re.compile(r'^[a-f0-9]{40}$')
CODE=re.compile(r'^\d{6}$')


def encoded(value):
    return json.dumps(value,ensure_ascii=False,allow_nan=False,sort_keys=True,separators=(',',':')).encode()


def digest(raw):
    return hashlib.sha256(raw).hexdigest()


def read_previous(kind, request=None):
    """先固定一次ref；后续包括legacy证据全部使用该不可变提交。"""
    if kind not in ('macro','stock'):raise ValueError('未知续分资产类型')
    headers={'User-Agent':'touzi-score-continuity','Accept':'application/vnd.github+json'}
    if os.environ.get('GH_TOKEN'):headers['Authorization']='Bearer '+os.environ['GH_TOKEN']
    def api(path,missing=False):
        req=urllib.request.Request('https://api.github.com/repos/'+REPO+path,headers=headers)
        try:
            with (request or urllib.request.urlopen)(req,timeout=20) as response:
                raw=response.read(8*1024*1024+1)
            if len(raw)>8*1024*1024:raise ValueError('续分公有资产响应超限')
            return json.loads(raw)
        except urllib.error.HTTPError as error:
            if error.code==404 and missing:return None
            raise RuntimeError('续分公有资产读取失败：HTTP '+str(error.code)) from None
    ref=api('/git/ref/heads/close-data',True)
    if ref is None:return {'parent_sha':None,'base_asset_sha256':None,'states':{},'legacy':None}
    parent=ref['object']['sha']
    if not SHA.fullmatch(parent):raise ValueError('续分基准提交无效')
    total=0
    def get(path,missing=False):
        nonlocal total
        req=urllib.request.Request('https://raw.githubusercontent.com/'+REPO+'/'+parent+'/'+path,headers={'User-Agent':'touzi-score-continuity'})
        try:
            with (request or urllib.request.urlopen)(req,timeout=20) as response:
                raw=response.read(4*1024*1024+1)
        except urllib.error.HTTPError as error:
            if missing and error.code==404:return None
            raise RuntimeError('固定提交续分资产读取失败：HTTP '+str(error.code)) from None
        total+=len(raw)
        if len(raw)>4*1024*1024 or total>64*1024*1024:raise ValueError('续分基准资产超限')
        return raw
    path=MACRO if kind=='macro' else STOCK_INDEX
    raw=get(path,True)
    result={'parent_sha':parent,'base_asset_sha256':digest(raw) if raw is not None else None,'states':{},'legacy':None}
    if kind=='macro':
        if raw is not None:
            asset=json.loads(raw);validate_macro_asset(asset);result['state']=asset['state']
        legacy=get('investment-context-v2.json',True)
        if legacy is not None:
            value=json.loads(legacy)
            if raw is not None:
                if asset['as_of']!=value.get('as_of') or asset['snapshot_id']!=value.get('snapshot_id') or public_basis(asset['state'])!=value.get('score_basis'):
                    raise ValueError('宏观续分权威状态与已发布版本不符')
                validate_result_binding(asset['state'],value)
                validate_accepted_times(asset['state'],value['built_at'])
            elif 'score_basis' in value:raise ValueError('已发布宏观basis缺少权威状态')
            result['legacy']={'as_of':value['as_of'],'context':value}
        elif raw is not None:raise ValueError('宏观权威状态缺少已发布版本')
    else:
        macro_context=get('investment-context-v2.json',True)
        if macro_context is not None:
            context=json.loads(macro_context)
            if 'score_basis' in context:
                macro_raw=get(MACRO)
                if macro_raw is None:raise ValueError('独立宏观basis缺少权威状态')
                macro=json.loads(macro_raw);validate_macro_asset(macro)
                if macro['as_of']!=context['as_of'] or macro['snapshot_id']!=context['snapshot_id'] or public_basis(macro['state'])!=context['score_basis']:raise ValueError('独立宏观权威状态与版本不符')
                validate_result_binding(macro['state'],context)
                validate_accepted_times(macro['state'],context['built_at'])
        if raw is not None:
            index=json.loads(raw);result['states']=load_stock_assets(index,get)
        previous=get('close-scores.json',True)
        if previous is not None:
            manifest=json.loads(previous);entries={}
            for shard in manifest.get('shards',[]):
                name=shard['path']
                if not re.fullmatch(r'close-score-parts/\d{4}-\d{2}-\d{2}-[a-f0-9]{16}-\d{3}\.json',name):raise ValueError('旧收盘证据路径非法')
                content=get(name)
                if digest(content)!=shard['sha256']:raise ValueError('旧收盘证据摘要不符')
                part=json.loads(content)['entries']
                if set(part)!=set(shard['codes']) or set(part)&set(entries):raise ValueError('旧收盘证据覆盖不符')
                entries.update(part)
            from touzi.close_snapshot import validate_counts, validate_close_time
            validate_close_time(manifest['score_date'],manifest['quote_at'],manifest['built_at'])
            validate_counts(manifest['universe'],len(manifest['index']))
            if set(entries)!={item['code'] for item in manifest['index']}:
                raise ValueError('旧收盘证据全池代码不符')
            for code,entry in entries.items():
                if 'score_basis' in entry:
                    if code not in result['states'] or public_basis(result['states'][code])!=entry['score_basis']:
                        raise ValueError('旧收盘basis缺少匹配权威状态')
                    validate_result_binding(result['states'][code],entry)
                    validate_accepted_times(result['states'][code],manifest['built_at'])
            result['legacy']={'as_of':manifest['score_date'],'entries':entries}
    return result


def validate_lineage(asset):
    for key,pattern in (("parent_sha",r"[a-f0-9]{40}"),("base_asset_sha256",r"[a-f0-9]{64}")):
        value=asset.get(key)
        if value is not None and (not isinstance(value,str) or not re.fullmatch(pattern,value)):
            raise ValueError("续分权威基准指针无效")


def validate_accepted_times(state,built_at):
    ceiling=datetime.fromisoformat(built_at.replace('Z','+00:00'))+timedelta(minutes=1)
    if ceiling.tzinfo is None:raise ValueError('续分包构建时间缺少时区')
    for component in state['components'].values():
        if datetime.fromisoformat(component['accepted_at'].replace('Z','+00:00'))>ceiling:
            raise ValueError('续分接受时间超过包构建时间')


def validate_macro_asset(asset):
    if not isinstance(asset,dict) or set(asset)!={'schema_version','kind','parent_sha','base_asset_sha256','as_of','snapshot_id','state'}:
        raise ValueError('宏观续分资产字段无效')
    validate_lineage(asset)
    if asset.get('schema_version')!=1 or asset.get('kind')!='touzi-macro-continuity-v1':raise ValueError('宏观续分资产版本错误')
    validate_continuity(asset['state'],as_of=asset['as_of'])
    if not set(asset['state']['components']) <= {'domestic_policy_rate','domestic_reserve_ratio','domestic_m1','domestic_m2'}:raise ValueError('宏观续分包含错误作用域')
    if not re.fullmatch(r'[a-f0-9]{64}',asset['snapshot_id']):raise ValueError('宏观续分快照无效')
    return asset


def macro_asset(state,context,previous):
    validate_accepted_times(state,context['built_at'])
    if public_basis(state)!=context.get('score_basis'):raise ValueError('宏观续分状态与公共basis不符')
    return validate_macro_asset(dict(schema_version=1,kind='touzi-macro-continuity-v1',parent_sha=previous['parent_sha'],base_asset_sha256=previous['base_asset_sha256'],as_of=context['as_of'],snapshot_id=context['snapshot_id'],state=state))


def load_stock_assets(index,get):
    if not isinstance(index,dict) or set(index)!={'schema_version','kind','accepted_close','parent_sha','base_asset_sha256','shards'}:
        raise ValueError('个股续分索引字段无效')
    validate_lineage(index)
    if index.get('schema_version')!=1 or index.get('kind')!='touzi-stock-continuity-index-v1' or len(index.get('shards',[]))>100:raise ValueError('个股续分索引版本或数量无效')
    states={};paths=set()
    for shard in index['shards']:
        path=shard['path']
        if not re.fullmatch(r'score-continuity/stock-v1-\d{3}\.json',path) or path in paths:raise ValueError('个股续分分片路径无效')
        paths.add(path);raw=get(path)
        if digest(raw)!=shard['sha256']:raise ValueError('个股续分分片摘要不符')
        part=json.loads(raw)
        if not isinstance(part,dict) or set(part)!={'schema_version','kind','accepted_close','states'}:raise ValueError('个股续分分片字段无效')
        if part.get('schema_version')!=1 or part.get('kind')!='touzi-stock-continuity-part-v1' or part.get('accepted_close')!=index['accepted_close']:raise ValueError('个股续分分片版本或日期不符')
        rows=part['states']
        if not rows or len(rows)>100 or set(rows)!=set(shard['codes']) or len(shard['codes'])!=len(rows) or set(rows)&set(states):raise ValueError('个股续分覆盖不符')
        for code,state in rows.items():
            if not CODE.fullmatch(code):raise ValueError('个股续分代码非法')
            validate_continuity(state,as_of=index['accepted_close'])
            if not set(state['components']) <= {'policy','dividend_statistics','quality_window'}:raise ValueError('个股续分包含错误作用域')
        states.update(rows)
    return states


def stock_assets(states,day,previous):
    files={};shards=[];codes=sorted(states)
    for offset in range(0,len(codes),100):
        chunk=codes[offset:offset+100];path=f'score-continuity/stock-v1-{offset//100:03d}.json'
        raw=encoded(dict(schema_version=1,kind='touzi-stock-continuity-part-v1',accepted_close=day,states={c:states[c] for c in chunk}))
        files[path]=raw;shards.append(dict(path=path,sha256=digest(raw),codes=chunk))
    index=dict(schema_version=1,kind='touzi-stock-continuity-index-v1',accepted_close=day,parent_sha=previous['parent_sha'],base_asset_sha256=previous['base_asset_sha256'],shards=shards)
    files[STOCK_INDEX]=encoded(index)
    load_stock_assets(index,lambda p:files[p])
    return files


def assert_publish_base(api,parent,path,candidate):
    """允许并发无关资产，拒绝覆盖已变化的权威续分基准。"""
    previous=api('GET','/contents/'+path+'?ref='+parent,missing=True) if parent else None
    raw=base64.b64decode(previous['content']) if previous else None
    if (digest(raw) if raw is not None else None)!=candidate['base_asset_sha256']:
        raise ValueError('权威续分状态已更新，须重新准备，禁止覆盖')

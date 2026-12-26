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
from touzi.close_snapshot import MAX_CODES, MAX_PART_BYTES, MAX_MANIFEST_BYTES, validate_counts, validate_close_time
from touzi.macro_context import MAX_CONTEXT_BYTES

REPO='qiliu7060-beep/touzi'
MACRO='score-continuity/macro-v1.json'
STOCK_INDEX='score-continuity/stock-index-v1.json'
SHA=re.compile(r'^[a-f0-9]{40}$')
CODE=re.compile(r'^\d{6}$')
SHARD_CODES=100  # 与收盘及续分写端一致
MAX_SHARDS=(MAX_CODES+SHARD_CODES-1)//SHARD_CODES
MAX_STOCK_INDEX_BYTES=1024*1024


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
    # 不用跨资产共享的累计字节上限：有效收盘包最多 MAX_SHARDS 个
    # MAX_PART_BYTES 分片，续分包有独立同样的分片预算；每次只处理一个旧证据分片。
    def get(path,missing=False,*,max_bytes=MAX_PART_BYTES):
        req=urllib.request.Request('https://raw.githubusercontent.com/'+REPO+'/'+parent+'/'+path,headers={'User-Agent':'touzi-score-continuity'})
        try:
            with (request or urllib.request.urlopen)(req,timeout=20) as response:
                raw=response.read(max_bytes+1)
        except urllib.error.HTTPError as error:
            if missing and error.code==404:return None
            raise RuntimeError('固定提交续分资产读取失败：HTTP '+str(error.code)) from None
        if len(raw)>max_bytes:raise ValueError(f'续分基准资产超限：{path}（单资产上限 {max_bytes} 字节）')
        return raw
    path=MACRO if kind=='macro' else STOCK_INDEX
    raw=get(path,True,max_bytes=MAX_PART_BYTES if kind=='macro' else MAX_STOCK_INDEX_BYTES)
    result={'parent_sha':parent,'base_asset_sha256':digest(raw) if raw is not None else None,'states':{},'legacy':None}
    if kind=='macro':
        if raw is not None:
            asset=json.loads(raw);validate_macro_asset(asset);result['state']=asset['state']
        legacy=get('investment-context-v2.json',True,max_bytes=MAX_CONTEXT_BYTES)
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
        macro_context=get('investment-context-v2.json',True,max_bytes=MAX_CONTEXT_BYTES)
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
        previous=get('close-scores.json',True,max_bytes=MAX_MANIFEST_BYTES)
        if previous is not None:
            manifest=json.loads(previous)
            if raw is not None and index['accepted_close']!=manifest.get('score_date'):
                raise ValueError('旧收盘续分索引与收盘日期不符')
            result['legacy']=load_legacy_stock_evidence(manifest,get,result['states'],require_basis=raw is not None)
        elif raw is not None:raise ValueError('个股权威状态缺少已发布版本')
    return result


def checked_shards(shards, path_pattern):
    """先验证分片清单与最大请求数量，再允许读取分片。"""
    if not isinstance(shards,list) or len(shards)>MAX_SHARDS:
        raise ValueError('续分分片数量超限')
    paths=set();codes=set()
    for shard in shards:
        if not isinstance(shard,dict) or not isinstance(shard.get('path'),str) or not re.fullmatch(path_pattern,shard['path']) or shard['path'] in paths:
            raise ValueError('续分分片路径非法或重复')
        if not isinstance(shard.get('sha256'),str) or not re.fullmatch(r'[a-f0-9]{64}',shard['sha256']):
            raise ValueError('续分分片摘要无效')
        rows=shard.get('codes')
        if not isinstance(rows,list) or not 0<len(rows)<=SHARD_CODES or any(not isinstance(c,str) or not CODE.fullmatch(c) for c in rows) or len(set(rows))!=len(rows) or codes.intersection(rows):
            raise ValueError('续分分片代码覆盖不符')
        paths.add(shard['path']);codes.update(rows)
    if len(codes)>MAX_CODES:raise ValueError('续分分片代码数量超限')
    return codes


def load_legacy_stock_evidence(manifest,get,states,*,require_basis=False):
    """逐片核验已发布证据；只保留 score_one 迁移使用的三个字段。

    旧公开条目的完整财务报表、解释、检查明细不能作为续分状态跨 runner
    反复传输。权威状态单独保存；无对应分项时才使用旧分数进行可复现迁移。
    """
    if not isinstance(manifest,dict) or manifest.get('schema_version')!=1 or manifest.get('kind')!='touzi-close-v1':
        raise ValueError('旧收盘证据版本不符')
    from touzi.market_calendar import valid_calendar
    if 'trading_calendar' in manifest and not valid_calendar(manifest['trading_calendar'],manifest['score_date']):raise ValueError('旧收盘证据日历未核验')
    validate_close_time(manifest['score_date'],manifest['quote_at'],manifest['built_at'])
    validate_counts(manifest['universe'],len(manifest['index']))
    by_code={item['code']:item for item in manifest['index']}
    if len(by_code)!=len(manifest['index']) or any(not isinstance(c,str) or not CODE.fullmatch(c) for c in by_code):
        raise ValueError('旧收盘证据全池代码不符')
    shards=manifest.get('shards')
    if checked_shards(shards,r'close-score-parts/\d{4}-\d{2}-\d{2}-[a-f0-9]{16}-\d{3}\.json')!=set(by_code):
        raise ValueError('旧收盘证据全池代码不符')
    legacy={}
    for shard in shards:
        name=shard['path']
        if any(by_code[code].get('shard')!=name for code in shard['codes']):
            raise ValueError('旧收盘证据分片与索引不一致')
        content=get(name)
        if len(content)>MAX_PART_BYTES or digest(content)!=shard['sha256']:
            raise ValueError('旧收盘证据大小或摘要不符')
        part=json.loads(content)
        if not isinstance(part,dict) or part.get('schema_version')!=1 or part.get('kind')!='touzi-close-part-v1' or part.get('score_date')!=manifest['score_date']:
            raise ValueError('旧收盘证据分片版本或日期不符')
        entries=part.get('entries')
        if not isinstance(entries,dict) or set(entries)!=set(shard['codes']):
            raise ValueError('旧收盘证据覆盖不符')
        for code,entry in entries.items():
            item=by_code[code]
            if not isinstance(entry,dict) or entry.get('code')!=code or any(entry.get(k)!=item.get(k) for k in ('name','action','total')):
                raise ValueError('旧收盘证据分片与索引不一致')
            if require_basis or 'score_basis' in entry:
                if code not in states or public_basis(states[code])!=entry.get('score_basis'):
                    raise ValueError('旧收盘basis缺少匹配权威状态')
                validate_result_binding(states[code],entry)
                validate_accepted_times(states[code],manifest['built_at'])
            components=states.get(code,{}).get('components',{})
            migration={}
            if 'quality_window' not in components and entry.get('quality') is not None:
                migration['quality']=entry['quality']
            if 'policy' not in components and entry.get('policy') is not None:
                migration.update(policy=entry['policy'],industry=entry.get('industry'))
            if migration:legacy[code]=migration
        # 不累计 full entries，释放本分片对象再读取下一片。
        del entries,part,content,entry
    return {'as_of':manifest['score_date'],'entries':legacy}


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
    if index.get('schema_version')!=1 or index.get('kind')!='touzi-stock-continuity-index-v1':raise ValueError('个股续分索引版本无效')
    checked_shards(index['shards'],r'score-continuity/stock-v1-\d{3}\.json')
    states={}
    for shard in index['shards']:
        path=shard['path']
        raw=get(path)
        if len(raw)>MAX_PART_BYTES or digest(raw)!=shard['sha256']:raise ValueError('个股续分分片大小或摘要不符')
        part=json.loads(raw)
        if not isinstance(part,dict) or set(part)!={'schema_version','kind','accepted_close','states'}:raise ValueError('个股续分分片字段无效')
        if part.get('schema_version')!=1 or part.get('kind')!='touzi-stock-continuity-part-v1' or part.get('accepted_close')!=index['accepted_close']:raise ValueError('个股续分分片版本或日期不符')
        rows=part['states']
        if not rows or len(rows)>SHARD_CODES or set(rows)!=set(shard['codes']) or len(shard['codes'])!=len(rows) or set(rows)&set(states):raise ValueError('个股续分覆盖不符')
        for code,state in rows.items():
            if not CODE.fullmatch(code):raise ValueError('个股续分代码非法')
            validate_continuity(state,as_of=index['accepted_close'])
            if not set(state['components']) <= {'policy','dividend_statistics','quality_window'}:raise ValueError('个股续分包含错误作用域')
        states.update(rows)
    return states


def stock_assets(states,day,previous):
    files={};shards=[];codes=sorted(states)
    for offset in range(0,len(codes),SHARD_CODES):
        chunk=codes[offset:offset+SHARD_CODES];path=f'score-continuity/stock-v1-{offset//SHARD_CODES:03d}.json'
        raw=encoded(dict(schema_version=1,kind='touzi-stock-continuity-part-v1',accepted_close=day,states={c:states[c] for c in chunk}))
        files[path]=raw;shards.append(dict(path=path,sha256=digest(raw),codes=chunk))
    index=dict(schema_version=1,kind='touzi-stock-continuity-index-v1',accepted_close=day,parent_sha=previous['parent_sha'],base_asset_sha256=previous['base_asset_sha256'],shards=shards)
    files[STOCK_INDEX]=encoded(index)
    if len(files[STOCK_INDEX])>MAX_STOCK_INDEX_BYTES:raise ValueError('续分索引超限')
    load_stock_assets(index,lambda p:files[p])
    return files


def assert_publish_base(api,parent,path,candidate):
    """允许并发无关资产，拒绝覆盖已变化的权威续分基准。"""
    previous=api('GET','/contents/'+path+'?ref='+parent,missing=True) if parent else None
    raw=base64.b64decode(previous['content']) if previous else None
    if (digest(raw) if raw is not None else None)!=candidate['base_asset_sha256']:
        raise ValueError('权威续分状态已更新，须重新准备，禁止覆盖')

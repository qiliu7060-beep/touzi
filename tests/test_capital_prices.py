"""资金量价固定来源、单位、完整日和缓存的离线验证。"""
from copy import deepcopy
from datetime import date, datetime, timedelta
import time
import unittest
from unittest.mock import patch
from touzi.data.capital_price import (PRICE_SOURCE, PRICE_UNIT_VERSION, PREFIXES, normalize_capital_prices, fetch_capital_prices, _get)
from touzi.data.capital import fetch_capital_inputs
from touzi.market_calendar import TZ, adjacent_day
DAY='2026-12-21'
NOW=datetime(2026,12,21,18,tzinfo=TZ)

def fixture(code='000538'):
    day=date.fromisoformat(DAY); dates=[]
    for _ in range(65):
        dates.insert(0,day.isoformat()); day=adjacent_day(day,-1)
    volume='100000' if code.startswith('688') else '1000'
    rows=[[d,'10','10','11','9',volume,'','1','100'] for d in dates]
    sym=('sh' if code[0]=='6' else 'sz')+code
    return {'code':0,'data':{sym:{'qfqday':deepcopy(rows)}}},{'code':0,'data':{sym:{'day':deepcopy(rows)}}}

def parse(q,r,code='000538',now=NOW):
    return normalize_capital_prices(code,q,r,DAY,now)

class CapitalPriceTests(unittest.TestCase):
    def test_categories_fixed_units_and_adjustment(self):
        for prefix in PREFIXES:
            code=prefix+'123'; bars=parse(*fixture(code),code)
            self.assertEqual(bars[-1]['volume'],100000);self.assertEqual(bars[-1]['amount'],1000000)
        q,r=fixture()
        for row in q['data']['sz000538']['qfqday']:row[1:5]=['5','5','5.5','4.5']
        self.assertEqual(parse(q,r)[-1]['close'],5);self.assertEqual(parse(q,r)[-1]['amount'],1000000)
        q,r=fixture('688981');r['data']['sh688981']['day'][0][5]='1000'
        with self.assertRaises(ValueError):parse(q,r,'688981')

    def test_all_rows_and_full_window_fail_closed(self):
        for mutate in [lambda q,r:r[0].__setitem__(2,'nan'), lambda q,r:r[0].__setitem__(3,'1'),
                       lambda q,r:r[0].__setitem__(8,'0'), lambda q,r:r[1].__setitem__(0,r[0][0]),
                       lambda q,r:r.pop(), lambda q,r:r.pop(20),lambda q,r:(q.pop(20),r.pop(20)),
                       lambda q,r:q[0].__setitem__(0,'2026-12-22'),lambda q,r:r[0].pop(8)]:
            q,r=fixture();mutate(q['data']['sz000538']['qfqday'],r['data']['sz000538']['day'])
            with self.assertRaises(ValueError):parse(q,r)
        q,r=fixture();r['data']['sz000538']['day'].pop(0);self.assertEqual(len(parse(q,r)),64)
        q,r=fixture();r['data']['sz000538']['day'][:2]=[]
        with self.assertRaises(ValueError):parse(q,r)
        q,r=fixture();q['data']['sz000538'].pop('qfqday')
        with self.assertRaises(ValueError):parse(q,r)

    def test_forming_and_verified_zero_rows(self):
        q,r=fixture()
        for obj,key in [(q,'qfqday'),(r,'day')]:
            rows=obj['data']['sz000538'][key];rows[10][5]=rows[10][8]='0';rows.append(['2026-12-22','0','0','0','0','0'])
        later=datetime(2026,12,22,9,35,tzinfo=TZ)
        self.assertEqual(len(parse(q,r,now=later)),64)
        for obj,key in [(q,'qfqday'),(r,'day')]:obj['data']['sz000538'][key][-2][5]=obj['data']['sz000538'][key][-2][8]='0'
        with self.assertRaises(ValueError):parse(q,r,now=later)

    def test_fixed_pair_and_no_arbitrary_code(self):
        q,r=fixture()
        with patch('touzi.data.capital_price._get',side_effect=lambda symbol,basis,proxy,deadline:q if basis=='qfq' else r) as get:
            self.assertEqual(len(fetch_capital_prices('000538',DAY,now=NOW)),65);self.assertEqual(get.call_count,2)
        for code in ['399001','510300','900901','200001','689001','000538&url=evil']:
            with self.assertRaises(ValueError):fetch_capital_prices(code,DAY,now=NOW)

    def test_transport_fixed_url_and_bounds(self):
        class Response:
            status_code=200;headers={}
            def __enter__(self):return self
            def __exit__(self,*_):pass
            def iter_content(self,n):yield b'{}'
        def get(url,**kw):
            self.assertEqual(url,PRICE_SOURCE);self.assertEqual(kw['params'],{'param':'sz000538,day,,,320,qfq'});self.assertFalse(kw['allow_redirects']);return Response()
        with patch('requests.get',side_effect=get):self.assertEqual(_get('sz000538','qfq',None,time.monotonic()+15),{})
        for status,body,headers in [(302,b'{}',{}),(200,b'<script>bad()</script>',{}),(200,b'callback({})',{}),(200,b'{}',{'Content-Length':'262145'}),(200,b'x'*262145,{})]:
            response=Response();response.status_code=status;response.headers=headers;response.iter_content=lambda n,body=body:iter([body])
            with patch('requests.get',return_value=response),self.assertRaises(ValueError):_get('sz000538','qfq',None,time.monotonic()+15)

    def test_321_extra_oldest_is_checked_before_bounded_alignment(self):
        q,r=fixture()
        extra=[[(date(2025,1,1)+timedelta(days=i)).isoformat(),'10','10','11','9','1000','','1','100'] for i in range(256)]
        q['data']['sz000538']['qfqday'][:0]=deepcopy(extra)
        r['data']['sz000538']['day'][:0]=deepcopy(extra[1:])
        self.assertEqual(len(parse(q,r)),65)
        broken=deepcopy(q);broken['data']['sz000538']['qfqday'][0][2]='nan'
        with self.assertRaises(ValueError):parse(broken,r)
        q['data']['sz000538']['qfqday'].insert(0,['2024-12-31','10','10','11','9','1000','','1','100'])
        with self.assertRaises(ValueError):parse(q,r)

    def test_smoke_read_only_unknown_is_a_real_failure(self):
        import contextlib, importlib.util, io, json, tempfile
        from pathlib import Path
        spec=importlib.util.spec_from_file_location('capital_smoke',Path(__file__).resolve().parents[1]/'scripts/check_capital_source.py')
        smoke=importlib.util.module_from_spec(spec);spec.loader.exec_module(smoke)
        class Clock(datetime):
            @classmethod
            def now(cls,tz=None):return NOW
        with tempfile.TemporaryDirectory() as directory:
            output=Path(directory)/'summary.json'
            for fail in (False,True):
                def fetch(code,*args,**kwargs):
                    if fail and code=='000538':raise TimeoutError('private-proxy-secret')
                    return parse(*fixture(code),code)
                with patch.object(smoke,'datetime',Clock),patch.object(smoke,'fetch_capital_prices',side_effect=fetch),patch('sys.argv',['check','--output',str(output)]),contextlib.redirect_stdout(io.StringIO()):
                    status=smoke.main()
                self.assertEqual(status,1 if fail else 0)
                content=output.read_text(encoding='utf-8');self.assertNotIn('private-proxy-secret',content)
                summary=json.loads(content);self.assertTrue(summary['read_only']);self.assertEqual(len(summary['results']),4)
                self.assertTrue(all(row['capital_score'] is None for row in summary['results']))

    def test_source_and_unit_cache_isolation(self):
        class Cache:
            def __init__(self):self.items={}
            def get(self,k,**_):return self.items.get(k)
            def put(self,k,df):self.items[k]=df
        class Clock(datetime):
            @classmethod
            def now(cls,tz=None):return NOW
        cache=Cache(); rows=parse(*fixture())
        with patch('touzi.data.capital.datetime',Clock),patch('touzi.data.capital.fetch_capital_prices',return_value=rows) as get,patch('touzi.data.capital._request',side_effect=TimeoutError()):
            first=fetch_capital_inputs('000538',cache,as_of=NOW);second=fetch_capital_inputs('000538',cache,as_of=NOW)
        self.assertEqual(get.call_count,1);self.assertEqual(second['evidence']['prices']['fetch_status'],'cache');self.assertEqual(first['evidence']['prices']['fetched_at'],second['evidence']['prices']['fetched_at']);self.assertEqual(second['evidence']['prices']['source'],PRICE_SOURCE)
        self.assertEqual(second['evidence']['holders']['fetch_status'],'failed')
        key=next(k for k in cache.items if PRICE_UNIT_VERSION in k);cache.items[key].loc[0,'source']='eastmoney'
        with patch('touzi.data.capital.datetime',Clock),patch('touzi.data.capital._request',side_effect=TimeoutError()):result=fetch_capital_inputs('000538',cache,as_of=NOW)
        self.assertEqual(result['prices'],[])

if __name__=='__main__':unittest.main()

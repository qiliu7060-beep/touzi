"""五类行情的边界、时间、全市场覆盖与独立发布回归。"""
from copy import deepcopy
from datetime import datetime, timedelta
import base64
import io
import json
from pathlib import Path
import tempfile
import unittest
import urllib.error

from touzi.market_calendar import TZ, adjacent_day
from touzi.market_environment import (SOURCES, breadth_evidence, build_context, classify, index_evidence,
                                     latest_close, snapshot_id, validate_context)
from scripts.publish_market_environment import publish

NOW=datetime(2026,12,15,18,tzinfo=TZ)
DAY=NOW.date()


def fixture():
    days=[DAY]
    for _ in range(60):
        days.append(adjacent_day(days[-1],-1))
    days.reverse()
    rows=[dict(date=d.isoformat(),open=100+i,high=102+i,low=99+i,close=101+i,volume=100) for i,d in enumerate(days)]
    codes=[f'{i:06d}' for i in range(100)]
    quotes=[dict(code=c,price=11 if i<70 else 9,prev_close=10,volume_lots=100,quote_ts='2026-12-15T16:15:00+08:00') for i,c in enumerate(codes)]
    fetched={s:NOW.isoformat() for s in SOURCES}
    return build_context(codes,quotes,{'large':rows,'small':rows},fetched,NOW)


def summary(trend='mixed',ret=0,ratio=1):
    return dict(close=110 if trend=='up' else 90 if trend=='down' else 100,
                ma20=105 if trend=='up' else 95 if trend=='down' else 100,
                ma60=100,return20=ret,volume_ratio=ratio,trend=trend)


class MarketTests(unittest.TestCase):
    def test_five_classes(self):
        cases=[('broad',summary('up',.1),summary('up',.1),.6,.2),
               ('bear',summary('down',-.1),summary('down',-.1),.2,.6),
               ('index',summary('up',.1),summary('mixed',0),.49,.4),
               ('hot_money',summary(),summary('up',.1,1.1),.55,.2),
               ('choppy',summary(ratio=.79),summary(ratio=.79),.5,.5)]
        for want,large,small,up,down in cases:
            with self.subTest(want=want):
                got=classify({'large':large,'small':small},{'advancing_ratio':up,'declining_ratio':down})
                self.assertEqual(got['candidate'],want)
                self.assertIn('连板',got['missing'][0])

    def test_boundaries_and_parentheses(self):
        i={'large':summary('up',.03),'small':summary()}
        self.assertEqual(classify(i,{'advancing_ratio':.5,'declining_ratio':.5})['candidate'],'index')
        i['large']['return20']=.0299
        self.assertIsNone(classify(i,{'advancing_ratio':.5,'declining_ratio':.5})['candidate'])
        i={'large':summary(),'small':summary('down',-.5)}
        self.assertNotIn('index',classify(i,{'advancing_ratio':.2,'declining_ratio':.8})['candidates'])
        for trend,ratio in [('up',.5999),('down',.5999)]:
            self.assertIsNone(classify({'large':summary(trend,.1 if trend=='up' else -.1),'small':summary(trend,.1 if trend=='up' else -.1)}, {'advancing_ratio':ratio if trend=='up' else .2,'declining_ratio':ratio if trend=='down' else .2})['candidate'])
        self.assertIsNone(classify({'large':summary(ratio=.8),'small':summary(ratio=.8)}, {'advancing_ratio':.5,'declining_ratio':.5})['candidate'])

    def test_conflicting_evidence_stays_undetermined(self):
        i={'close':102,'ma20':101,'ma60':100,'return20':.02,'volume_ratio':.7,'trend':'up'}
        got=classify({'large':i,'small':i},{'advancing_ratio':.7,'declining_ratio':.3})
        self.assertIsNone(got['candidate'])
        self.assertEqual(set(got['candidates']),{'broad','choppy'})

    def test_valid_fixture_and_digest(self):
        value=fixture()
        self.assertEqual(validate_context(value,NOW)['classification']['candidate'],'broad')
        self.assertEqual(validate_context(json.dumps(value).encode(),NOW),value)
        value['classification']['candidate']='bear'
        value['snapshot_id']=snapshot_id(value)
        with self.assertRaisesRegex(ValueError,'分类'):
            validate_context(value,NOW)

    def test_schema_version_rejects_boolean(self):
        value=fixture();value['schema_version']=True
        value['snapshot_id']=snapshot_id(value)
        with self.assertRaisesRegex(ValueError,'格式'):
            validate_context(value,NOW)

    def test_source_failure_and_rollback_dates(self):
        for mutation in [lambda v:v['sources'][0].update(fetch_status='cache'),
                         lambda v:v['sources'][0].update(fetched_at='2026-12-15T19:00:00+08:00'),
                         lambda v:v['evidence']['indices']['small'].update(date='2026-12-14'),
                         lambda v:v['evidence']['breadth'].update(quote_at_max='2026-12-16T16:00:00+08:00'),
                         lambda v:v.update(errors=['来源失败'])]:
            v=fixture();mutation(v);v['snapshot_id']=snapshot_id(v)
            with self.assertRaises(ValueError):
                validate_context(v,NOW)
        with self.assertRaises(ValueError):
            validate_context(fixture(),datetime(2026,12,16,18,tzinfo=TZ))
        self.assertEqual(latest_close(datetime(2026,12,19,12,tzinfo=TZ)).isoformat(),'2026-12-18')
        with self.assertRaises(ValueError):
            latest_close(datetime(2040,1,1,tzinfo=TZ))

    def test_whole_market_counts_and_quote_date(self):
        codes=[f'{i:06d}' for i in range(100)]
        quotes=[dict(code=c,price=10,prev_close=10,volume_lots=100,quote_ts='2026-12-15T16:00:00+08:00') for c in codes]
        self.assertEqual(breadth_evidence(codes,quotes[:90],DAY,NOW)['coverage'],.9)
        with self.assertRaises(ValueError):
            breadth_evidence(codes,quotes[:89],DAY,NOW)
        quotes[0]['volume_lots']=0
        b=breadth_evidence(codes,quotes,DAY,NOW)
        self.assertEqual((b['valid'],b['suspended'],b['unchanged']),(99,1,99))
        quotes[1]['quote_ts']='2026-12-15T14:59:00+08:00'
        self.assertEqual(breadth_evidence(codes,quotes,DAY,NOW)['missing'],1)
        with self.assertRaises(ValueError):
            breadth_evidence(codes,quotes+[quotes[0]],DAY,NOW)

    def test_index_window_and_ohlc(self):
        days=[DAY]
        for _ in range(60): days.append(adjacent_day(days[-1],-1))
        rows=[dict(date=d.isoformat(),open=10,high=11,low=9,close=10,volume=100) for d in reversed(days)]
        rows[-1]['volume']=110
        self.assertAlmostEqual(index_evidence(rows,DAY,'sh000300')['volume_ratio'],1.1)
        for bad in [rows[:-1],rows+[rows[-1]], [{**r,'high':8} for r in rows]]:
            with self.assertRaises(ValueError): index_evidence(bad,DAY,'sh000300')

    def test_publish_preserves_tree_and_readback(self):
        value=fixture(); raw=json.dumps(value).encode(); calls=[]; attempts=0
        def request(req,timeout):
            nonlocal attempts
            path=req.full_url.split('/touzi')[1]; method=req.method
            body=json.loads(req.data) if req.data else None
            calls.append((method,path,body))
            if path=='/git/ref/heads/close-data': result={'object':{'sha':'parent'}}
            elif path=='/git/commits/parent': result={'tree':{'sha':'base-tree'}}
            elif path.endswith('?ref=parent'): raise urllib.error.HTTPError(req.full_url,404,'missing',{},None)
            elif path=='/git/blobs': result={'sha':'blob'}
            elif path=='/git/trees': result={'sha':'tree'}
            elif path=='/git/commits': result={'sha':'commit'}
            elif path=='/git/refs/heads/close-data':
                attempts+=1
                if attempts==1: raise urllib.error.HTTPError(req.full_url,422,'race',{},None)
                result={}
            else: result={'content':base64.b64encode(raw).decode()}
            return io.StringIO(json.dumps(result))
        with tempfile.TemporaryDirectory() as folder:
            p=Path(folder)/'market.json';p.write_bytes(raw)
            self.assertTrue(publish(p,'test',request,NOW)['published'])
        trees=[body for method,path,body in calls if path=='/git/trees']
        self.assertEqual(len(trees),2)
        for tree in trees:
            self.assertEqual(tree['base_tree'],'base-tree')
            self.assertEqual([e['path'] for e in tree['tree']],['market-environment-v1.json'])
        self.assertTrue(all(not body['force'] for method,path,body in calls if method=='PATCH'))

    def test_publish_rollback_no_mutation(self):
        value=fixture(); old=deepcopy(value)
        old['built_at']='2026-12-15T18:01:00+08:00'
        old['snapshot_id']=snapshot_id(old)
        calls=[]
        def request(req,timeout):
            calls.append(req.method)
            if '/git/ref/' in req.full_url: result={'object':{'sha':'parent'}}
            elif '/git/commits/' in req.full_url: result={'tree':{'sha':'tree'}}
            else: result={'content':base64.b64encode(json.dumps(old).encode()).decode()}
            return io.StringIO(json.dumps(result))
        with tempfile.TemporaryDirectory() as folder:
            p=Path(folder)/'market.json';p.write_text(json.dumps(value))
            result=publish(p,'test',request,NOW+timedelta(minutes=2))
        self.assertFalse(result['published'])
        self.assertTrue(all(method=='GET' for method in calls))

    def test_publish_readback_must_match(self):
        value=fixture(); wrong=deepcopy(value)
        wrong['built_at']='2026-12-15T18:00:01+08:00'
        wrong['snapshot_id']=snapshot_id(wrong)
        def request(req,timeout):
            path=req.full_url.split('/touzi')[1]
            if path=='/git/ref/heads/close-data': result={'object':{'sha':'parent'}}
            elif path=='/git/commits/parent': result={'tree':{'sha':'tree'}}
            elif path.endswith('?ref=parent'): raise urllib.error.HTTPError(req.full_url,404,'missing',{},None)
            elif path=='/git/blobs': result={'sha':'blob'}
            elif path=='/git/trees': result={'sha':'tree'}
            elif path=='/git/commits': result={'sha':'commit'}
            elif req.method=='PATCH': result={}
            else: result={'content':base64.b64encode(json.dumps(wrong).encode()).decode()}
            return io.StringIO(json.dumps(result))
        with tempfile.TemporaryDirectory() as folder:
            p=Path(folder)/'market.json';p.write_text(json.dumps(value))
            with self.assertRaisesRegex(ValueError,'读回'):
                publish(p,'test',request,NOW+timedelta(seconds=2))

    def test_snapshot_id_and_private_extra_rejected(self):
        value=fixture();value['snapshot_id']='0'*64
        with self.assertRaises(ValueError): validate_context(value,NOW)
        value=fixture();value['evidence']['owner']='private'
        value['snapshot_id']=snapshot_id(value)
        with self.assertRaises(ValueError): validate_context(value,NOW)


if __name__=='__main__': unittest.main()

"""真实目标参数与固定提交发布读回；不访问外网。"""
from copy import deepcopy
from datetime import date, datetime
import base64, io, json, sys, tempfile, unittest
from pathlib import Path
from unittest.mock import patch
from scripts import build_market_environment as build
from scripts import publish_market_environment as publisher
from tests.test_market_environment import fixture, NOW
from touzi.market_calendar import TZ

class TargetTests(unittest.TestCase):
    def reader(self, value, paths):
        def request(req, timeout):
            paths.append(req.full_url)
            if '/git/ref/' in req.full_url: result={'object':{'sha':'a'*40}}
            else: result={'content':base64.b64encode(json.dumps(value).encode()).decode()}
            return io.StringIO(json.dumps(result))
        return request
    def test_verify_fixed_commit_and_actual_date(self):
        calls=[]
        result=publisher.verify_target(date(2026,12,15),'test',self.reader(fixture(),calls),NOW)
        self.assertEqual(result['published_as_of'],'2026-12-15')
        self.assertIn('ref='+'a'*40,calls[-1])
        with self.assertRaisesRegex(ValueError,'目标'):
            publisher.verify_target(date(2026,12,16),'test',self.reader(fixture(),[]),datetime(2026,12,16,18,tzinfo=TZ))
    def test_preflight_skip_and_stale_must_collect(self):
        same=publisher.preflight(date(2026,12,15),'test',self.reader(fixture(),[]),NOW)
        self.assertFalse(same['run'])
        stale=publisher.preflight(date(2026,12,16),'test',self.reader(fixture(),[]),datetime(2026,12,16,18,tzinfo=TZ))
        self.assertTrue(stale['run'])
        self.assertEqual(stale['score_date'],'2026-12-16')
    def test_corrupt_or_failed_read_cannot_skip(self):
        bad=fixture();bad['snapshot_id']='0'*64
        with self.assertRaises(ValueError):publisher.preflight(date(2026,12,15),'test',self.reader(bad,[]),NOW)
        with self.assertRaises(ConnectionError):
            publisher.preflight(date(2026,12,15),'test',lambda *a,**k: (_ for _ in ()).throw(ConnectionError()),NOW)
    def test_wrong_target_before_sources(self):
        from tests.test_market_collection import CollectionTests
        wall,clock,ak,modules=CollectionTests().fixture()
        with patch.dict(sys.modules,modules),patch.object(build,'datetime',clock):
            with self.assertRaisesRegex(ValueError,'目标'):
                build.collect(date(2026,12,14))
        ak.stock_info_a_code_name.assert_not_called()
    def test_parent_forwards_target_to_worker(self):
        with tempfile.TemporaryDirectory() as folder:
            path=Path(folder)/'market.json';path.write_text(json.dumps(fixture()))
            with patch.object(sys,'argv',['build_market_environment.py','--score-date','2026-12-15','--output',str(path)]),patch.object(build.subprocess,'run') as run,patch.object(build,'validate_context',return_value=fixture()):build.main()
        args=run.call_args.args[0]
        self.assertEqual(args[args.index('--score-date')+1],'2026-12-15')
        self.assertEqual(run.call_args.kwargs['timeout'],300)
    def test_missing_asset_requires_collection_and_verify_fails(self):
        from urllib.error import HTTPError
        def missing(req,timeout):
            if '/git/ref/' in req.full_url:return io.StringIO(json.dumps({'object':{'sha':'a'*40}}))
            raise HTTPError(req.full_url,404,'missing',{},None)
        self.assertTrue(publisher.preflight(date(2026,12,15),'test',missing,NOW)['run'])
        with self.assertRaisesRegex(ValueError,'目标'):publisher.verify_target(date(2026,12,15),'test',missing,NOW)
    def test_newer_valid_publication_is_preserved_with_actual_date(self):
        checked=publisher.verify_target(date(2026,12,14),'test',self.reader(fixture(),[]),NOW)
        self.assertEqual(checked['score_date'],'2026-12-14')
        self.assertEqual(checked['published_as_of'],'2026-12-15')
    def test_collect_explicit_previous_day_after_midnight(self):
        from tests.test_market_collection import CollectionTests
        from datetime import timedelta
        wall,_,ak,modules=CollectionTests().fixture()
        ticks=iter([datetime(2026,12,16,0,tzinfo=TZ)+timedelta(minutes=i) for i in range(6)])
        class Midnight(datetime):
            @classmethod
            def now(cls,tz=None):return next(ticks)
        with patch.dict(sys.modules,modules),patch.object(build,'datetime',Midnight),patch.object(build.time,'sleep'),patch.object(build,'build_context',return_value={'ok':True}):
            self.assertEqual(build.collect(date(2026,12,15)),{'ok':True})
    def test_workflow_request_only_push_and_target_bound_to_verify(self):
        workflow=(Path(__file__).resolve().parents[1]/'.github/workflows/market-environment.yml').read_text(encoding='utf8')
        self.assertIn("github.ref == 'refs/heads/main'",workflow)
        self.assertIn("github.event_name == 'push' && contains(github.event.head_commit.message, '[run-market]')",workflow)
        self.assertIn("id: request\n        if: github.event_name == 'push'",workflow)
        self.assertIn('steps.request.outputs.score_date || inputs.score_date',workflow)
        self.assertIn('--verify --score-date "$TARGET_SCORE_DATE"',workflow)
        self.assertIn('if: always()',workflow)
        self.assertIn('needs: [check, refresh]',workflow)
    def test_outcome_refuses_skipped_failed_and_cancelled(self):
        self.assertEqual(publisher.workflow_outcome({'check':{'result':'success'},'refresh':{'result':'success'}}),'verified')
        for key in ['check','refresh']:
            for result in ['skipped','failure','cancelled']:
                needs={'check':{'result':'success'},'refresh':{'result':'success'}};needs[key]['result']=result
                with self.assertRaises(ValueError):publisher.workflow_outcome(needs)

if __name__=='__main__':unittest.main()

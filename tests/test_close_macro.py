"""current宏观冻结、同日一次迁移与原子资产保留，不连接真实数据源。"""
from copy import deepcopy
from datetime import datetime, timedelta
import base64
import hashlib
import subprocess
import io
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
import urllib.error

from tests.test_macro_context import fixture, resign
import tests.test_close_snapshot as close_fixture
from touzi.close_snapshot import canonical_macro_basis, validate_macro_basis, same_day_macro_migration, export_snapshot, public_entry, write_snapshot
from touzi.macro_context import project_v1
from touzi.config import load_config
from scripts.close_batch import bind_frozen_macro, current_macro_context
from scripts.publish_close import publish, validate_folder

BUILT="2026-11-16T18:00:00+08:00"
QUOTE="2026-11-16T16:15:00+08:00"
DAY=datetime.fromisoformat(BUILT).date()


def context(score=40.58):
    value=fixture()
    for rule in value["macro"]["rules"].values():rule["score"]=score
    value["macro"]["score"]=score
    return resign(value)


def output(folder,value):
    cfg=load_config();sample=close_fixture.CloseSnapshotTests().sample()
    from touzi.data.financial import analyze_financials
    from tests.financial_fixtures import statement_tables
    sample.parts['quality'].detail['financial_analysis'] = analyze_financials(
        statement_tables(capex=20., liabilities=60., fetched='2026-11-16T17:00:00+08:00'),
        '制造业', as_of=datetime.fromisoformat(BUILT))
    entry=public_entry(sample,cfg,value["macro"]["score"],QUOTE)
    counts=dict(market_total=1,eligible_total=1,attempted=1,scored=1,failed=0,excluded=0)
    manifest,files=export_snapshot({entry["code"]:entry},cfg,DAY.isoformat(),QUOTE,counts,BUILT,macro_context=value)
    write_snapshot(Path(folder),files)
    return manifest,files,entry


class API:
    def __init__(self,previous,current,conflict=False):
        self.previous,self.current,self.conflict=previous,current,conflict
        self.calls=[];self.blobs={};self.assets={};self.patches=0
    def __call__(self,req,timeout):
        path=req.full_url.split('/touzi',1)[1];data=json.loads(req.data) if req.data else None
        self.calls.append((req.method,path,data))
        if path.startswith('/git/ref/heads/'):
            value={'object':{'sha':'old'+str(self.patches)}}
        elif path.startswith('/git/commits/old'):value={'tree':{'sha':'base'+str(self.patches)}}
        elif path.startswith('/contents/'):
            name=path.split('/contents/',1)[1].split('?')[0]
            if '?ref=new' in path:raw=self.assets[name]
            elif name=='close-scores.json':raw=json.dumps(self.previous).encode()
            elif name=='investment-context-v2.json':raw=json.dumps(self.current).encode()
            elif name=='investment-context.json':raw=json.dumps(project_v1(self.current)).encode()
            else:raise AssertionError(path)
            value={'content':base64.b64encode(raw).decode()}
        elif path=='/git/blobs':
            sha='blob'+str(len(self.blobs));self.blobs[sha]=base64.b64decode(data['content']);value={'sha':sha}
        elif path=='/git/trees':
            self.assets={item['path']:self.blobs[item['sha']] for item in data['tree']};value={'sha':'tree'}
        elif path=='/git/commits':value={'sha':'new'+str(self.patches)}
        elif path.startswith('/git/refs/'):
            self.patches+=1
            if self.conflict and self.patches==1:raise urllib.error.HTTPError(req.full_url,422,'conflict',{},None)
            value={}
        else:raise AssertionError(path)
        return io.BytesIO(json.dumps(value).encode())


class CloseMacroTests(unittest.TestCase):
    def setUp(self):
        source=patch('scripts.close_batch.read_previous',return_value={'parent_sha':None,'base_asset_sha256':None,'states':{},'legacy':None})
        source.start();self.addCleanup(source.stop)

    def test_complete_proof_and_actual_checks_come_from_canonical(self):
        value=context()
        with tempfile.TemporaryDirectory() as folder:
            manifest,files,entry=output(folder,value)
            self.assertEqual(manifest['macro_basis']['score'],40.58)
            self.assertEqual(manifest['macro_basis']['input_policy'],'upstream-observed-live')
            macro=next(c for c in entry['buy_checks'] if c['key']=='macro')
            self.assertEqual(macro['value'],40.58);self.assertFalse(macro['hit'])
            self.assertTrue(any(name.startswith('close-macro-contexts/') for name in files))
            checked,assets=validate_folder(folder)
            self.assertEqual(checked,manifest);self.assertIn('investment-context-v2.json',assets)

    def test_real_canonical_export_passes_node_and_corrupt_macro_fails(self):
        source = Path(__file__).resolve().parents[1]
        with tempfile.TemporaryDirectory() as folder:
            manifest, files, _ = output(folder, context())
            command = ['node', str(source / 'scripts/check_close_snapshot.mjs'), folder]
            good = subprocess.run(command, cwd=source, capture_output=True, check=False)
            self.assertEqual(good.returncode, 0, good.stderr.decode('utf8', errors='replace'))
            descriptor = manifest['shards'][0]
            part = json.loads(files[descriptor['path']])
            entry = next(iter(part['entries'].values()))
            next(c for c in entry['buy_checks'] if c['key'] == 'macro')['value'] = 51.295
            raw = json.dumps(part, ensure_ascii=False, separators=(',', ':')).encode('utf8')
            digest = hashlib.sha256(raw).hexdigest()
            path = f"close-score-parts/{manifest['score_date']}-{digest[:16]}-000.json"
            descriptor.update(path=path, sha256=digest)
            for item in manifest['index']: item['shard'] = path
            (Path(folder) / path).write_bytes(raw)
            (Path(folder) / 'close-scores.json').write_text(json.dumps(manifest, ensure_ascii=False), encoding='utf8')
            bad = subprocess.run(command, cwd=source, capture_output=True, check=False)
            self.assertNotEqual(bad.returncode, 0)
            self.assertIn('宏观', bad.stderr.decode('utf8', errors='replace'))

    def test_macro_assets_refuse_oversized_proof_and_projections(self):
        from touzi.macro_context import MAX_CONTEXT_BYTES
        for asset in ['investment-context.json', 'investment-context-v2.json', 'proof']:
            with self.subTest(asset=asset), tempfile.TemporaryDirectory() as folder:
                manifest, files, _ = output(folder, context())
                name = next(n for n in files if n.startswith('close-macro-contexts/')) if asset == 'proof' else asset
                (Path(folder) / name).write_bytes(b' ' * (MAX_CONTEXT_BYTES + 1))
                with self.assertRaisesRegex(ValueError, '大小限制'):
                    validate_folder(folder)

    def test_basis_invalid_or_mismatching_date_refused(self):
        value=context()
        for mutate in [lambda v:v.update(snapshot_id='0'*64),lambda v:v.update(input_policy='historical-aligned'),lambda v:v.update(as_of='2026-11-17')]:
            bad=deepcopy(value);mutate(bad)
            with self.assertRaises(ValueError):canonical_macro_basis(bad,DAY.isoformat(),BUILT)

    def test_invalid_proof_identity_rejected_before_reading_derived_path(self):
        for identity in ['../outside', 'not-a-digest', 'a'*63]:
            with tempfile.TemporaryDirectory() as folder:
                manifest,_,_=output(folder,context())
                manifest['macro_basis']['snapshot_id']=identity
                (Path(folder)/'close-scores.json').write_text(json.dumps(manifest),encoding='utf8')
                original=Path.open;reads=[]
                def read(path,*args,**kwargs):
                    reads.append(str(path))
                    return original(path,*args,**kwargs)
                with patch.object(Path,'open',read),self.assertRaises(ValueError):validate_folder(folder)
                self.assertFalse(any('close-macro-contexts' in path for path in reads))

    def test_basis_computed_day_must_match_its_recorded_day(self):
        basis=canonical_macro_basis(context(),DAY.isoformat(),BUILT)
        for stamp in ["2026-11-15T23:59:59+08:00","2026-11-17T00:00:00+08:00"]:
            bad=dict(basis,computed_at=stamp)
            with self.assertRaises(ValueError):validate_macro_basis(bad,DAY.isoformat(),BUILT)

    def test_old_archive_binding_preserves_real_quote_times_after_midnight(self):
        value=context();now=datetime.fromisoformat('2026-11-17T02:00:00+08:00')
        with tempfile.TemporaryDirectory() as folder:
            p=Path(folder)/'context.json'
            p.write_text(json.dumps({'prepared_at':QUOTE,'quote_at':QUOTE,'macro_score':51.295}))
            with patch('scripts.close_batch.current_macro_context',return_value=value):bind_frozen_macro(folder,DAY,now)
            bound=json.loads(p.read_text(encoding="utf8"))
            self.assertEqual(bound['prepared_at'],QUOTE);self.assertEqual(bound['quote_at'],QUOTE)
            self.assertEqual(bound['macro_score'],40.58);self.assertEqual(bound['macro_context'],value)
            self.assertEqual(bound['macro_bound_at'],now.isoformat())

    def test_published_context_is_validated_and_no_alternative_builder_used(self):
        value=context()
        with patch('scripts.close_batch.urllib.request.urlopen',return_value=io.BytesIO(json.dumps(value).encode())):
            self.assertEqual(current_macro_context(DAY,datetime.fromisoformat(BUILT)),value)
        with patch('scripts.close_batch.urllib.request.urlopen',return_value=io.BytesIO(b'{}')),self.assertRaises(ValueError):
            current_macro_context(DAY,datetime.fromisoformat(BUILT))

    def test_same_day_migration_only_once_and_never_to_older_date(self):
        with tempfile.TemporaryDirectory() as folder:
            new,_,_=output(folder,context())
            old=deepcopy(new);old.pop('macro_basis');old['built_at']='2026-11-16T17:50:00+08:00'
            self.assertTrue(same_day_macro_migration(old,new))
            self.assertFalse(same_day_macro_migration(new,new))
            old['score_date']='2026-11-17';self.assertFalse(same_day_macro_migration(old,new))

    def test_cas_rebase_preserves_unrelated_assets_and_publishes_proof_atomically(self):
        with tempfile.TemporaryDirectory() as folder:
            value=context();new,_,_=output(folder,value)
            old=deepcopy(new);old.pop('macro_basis');old['built_at']='2026-11-16T17:50:00+08:00'
            api=API(old,value,conflict=True)
            self.assertTrue(publish(folder,'test',api)['published']);self.assertEqual(api.patches,2)
            tree=next(c[2] for c in reversed(api.calls) if c[1]=='/git/trees')
            self.assertEqual(tree['base_tree'],'base1')
            for name in ['investment-context-v2.json','investment-context.json','close-scores.json']:self.assertIn(name,api.assets)
            self.assertTrue(any(n.startswith('close-macro-contexts/') for n in api.assets))

    def test_newer_current_macro_preserved_without_blocking_frozen_score(self):
        with tempfile.TemporaryDirectory() as folder:
            value=context();new,_,_=output(folder,value)
            old=deepcopy(new);old.pop('macro_basis');old['built_at']='2026-11-16T17:50:00+08:00'
            later=deepcopy(value)
            for obj,key in [(later,'built_at'),(later['macro'],'computed_at'),(later['bond'],'fetched_at')]+[(item,'fetched_at') for item in later['macro']['inputs'].values()]:
                obj[key]=(datetime.fromisoformat(obj[key])+timedelta(minutes=5)).isoformat()
            resign(later)
            api=API(old,later)
            self.assertTrue(publish(folder,'test',api)['published'])
            self.assertNotIn('investment-context-v2.json',api.assets);self.assertNotIn('investment-context.json',api.assets)
            self.assertTrue(any(n.startswith('close-macro-contexts/') for n in api.assets))
            for previous in [new,dict(old,score_date='2026-11-17')]:
                api=API(previous,later);self.assertFalse(publish(folder,'test',api)['published'])
                self.assertFalse(any(c[0]=='POST' for c in api.calls))


if __name__=='__main__':unittest.main()

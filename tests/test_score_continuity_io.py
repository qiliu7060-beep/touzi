"""固定提交、原始字节、跨runner状态分片及CAS回归；不访问网络。"""
import base64
from copy import deepcopy
from datetime import datetime
import io,json,tempfile,unittest,urllib.error
from pathlib import Path
from scripts.score_continuity_io import (MACRO,STOCK_INDEX,encoded,digest,read_previous,stock_assets,load_stock_assets,assert_publish_base,validate_accepted_times)
from touzi.score_continuity import empty_continuity,resolve_component,public_basis
from touzi.market_calendar import TZ
PARENT='a'*40
DAY='2026-11-16'
NOW=datetime(2026,11,16,18,tzinfo=TZ)

def state(padding=''):
    item=resolve_component('policy',{'event':'stable'}, {'halflife':60},'policy-test-v1',DAY,lambda _:dict(score=70,**({'padding':padding} if padding else {})),now=NOW)
    return dict(schema_version=1,policy='unchanged-inputs-v1',components={'policy':item})

class ContinuityIOTests(unittest.TestCase):
    def test_fixed_sha_bytes_large_parts_and_no_contents_inline_dependency(self):
        states={'000538':state()}
        assets=stock_assets(states,DAY,dict(parent_sha=None,base_asset_sha256=None))
        part_path='close-score-parts/2026-11-16-'+('a'*16)+'-000.json'
        part=encoded({'entries':{'000538':{'code':'000538','note':'x'*1100000}}})
        assets[part_path]=part
        assets['close-scores.json']=encoded({'score_date':DAY,'quote_at':DAY+'T16:15:00+08:00','built_at':NOW.isoformat(),'universe':{'market_total':1,'eligible_total':1,'excluded':0,'attempted':1,'scored':1,'failed':0},'index':[{'code':'000538'}],'shards':[{'path':part_path,'sha256':digest(part),'codes':['000538']}]})
        self.assertGreater(len(part),1024*1024)
        seen=[]
        def request(req,timeout):
            seen.append(req.full_url)
            if req.full_url.endswith('/git/ref/heads/close-data'):return io.BytesIO(encoded({'object':{'sha':PARENT}}))
            self.assertIn('/'+PARENT+'/',req.full_url)
            path=req.full_url.split('/'+PARENT+'/',1)[1]
            if path not in assets:raise urllib.error.HTTPError(req.full_url,404,'missing',{},None)
            return io.BytesIO(assets[path])
        previous=read_previous('stock',request)
        self.assertEqual(previous['parent_sha'],PARENT);self.assertEqual(previous['states'],states)
        self.assertEqual(previous['base_asset_sha256'],digest(assets[STOCK_INDEX]))
        self.assertEqual(sum('api.github.com' in u for u in seen),1)
        self.assertFalse(any('/contents/' in u for u in seen))

    def test_absent_seed_is_distinct_from_existing_corruption(self):
        def network(body):
            def request(req,timeout):
                if '/git/ref/' in req.full_url:return io.BytesIO(encoded({'object':{'sha':PARENT}}))
                if req.full_url.endswith(MACRO) and body is not None:return io.BytesIO(body)
                raise urllib.error.HTTPError(req.full_url,404,'missing',{},None)
            return request
        self.assertIsNone(read_previous('macro',network(None))['base_asset_sha256'])
        for bad in (b'{bad',encoded({'schema_version':1,'kind':'wrong'})):
            with self.assertRaises(ValueError):read_previous('macro',network(bad))

    def test_digest_duplicates_and_paths(self):
        assets=stock_assets({'000538':state()},DAY,dict(parent_sha=PARENT,base_asset_sha256=None))
        index=json.loads(assets[STOCK_INDEX]);name=index['shards'][0]['path']
        with self.assertRaises(ValueError):load_stock_assets(index,lambda _:assets[name]+b' ')
        broken=deepcopy(index);broken['shards']*=2
        with self.assertRaises(ValueError):load_stock_assets(broken,assets.__getitem__)
        broken=deepcopy(index);broken['shards'][0]['path']='../../private'
        with self.assertRaises(ValueError):load_stock_assets(broken,assets.__getitem__)

    def test_cas_allows_unrelated_new_commit_not_changed_authority(self):
        prior=encoded({'version':'old'});candidate={'base_asset_sha256':digest(prior)}
        def same(method,path,missing=False):return {'content':base64.b64encode(prior).decode()}
        for parent in ('a'*40,'b'*40):assert_publish_base(same,parent,STOCK_INDEX,candidate)
        with self.assertRaises(ValueError):assert_publish_base(lambda *a,**k:None,PARENT,STOCK_INDEX,candidate)
        assert_publish_base(lambda *a,**k:None,PARENT,STOCK_INDEX,{'base_asset_sha256':None})
        with self.assertRaises(ValueError):assert_publish_base(same,PARENT,STOCK_INDEX,{'base_asset_sha256':None})

    def test_failed_code_state_is_preserved_by_real_assemble(self):
        from scripts.close_batch import assemble,atomic_json
        from tests.test_close_macro import context,output,QUOTE,BUILT
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory);_,_,sample=output(root/'baseline',context())
            codes=[f'{i:06d}' for i in range(1,11)]
            previous={'parent_sha':PARENT,'base_asset_sha256':None,'states':{codes[-1]:state()},'legacy':None}
            atomic_json(root/'input/continuity-input.json',previous)
            atomic_json(root/'input/context.json',dict(score_date=DAY,quote_at=QUOTE,codes=codes,market_total=10,eligible_total=10,excluded=0,macro_context=context(),macro_bound_at=BUILT,continuity_parent_sha=PARENT))
            atomic_json(root/'input/batches.json',[dict(batch=0,codes=codes)])
            entries={code:{**deepcopy(sample),'code':code,'score_basis':public_basis(empty_continuity())} for code in codes[:-1]}
            batch=dict(batch=0,score_date=DAY,entries=entries,failures={codes[-1]:'source failed'},continuity_parent_sha=PARENT,continuity_states={code:empty_continuity() for code in entries})
            atomic_json(root/'results/0/batch.json',batch)
            result=assemble(root/'input',root/'results',root/'output',now=NOW)
            self.assertEqual(result['universe']['failed'],1);self.assertNotIn(codes[-1],{x['code'] for x in result['index']})
            index=json.loads((root/'output'/STOCK_INDEX).read_bytes())
            states=load_stock_assets(index,lambda name:(root/'output'/name).read_bytes())
            self.assertEqual(states[codes[-1]],previous['states'][codes[-1]])
            batch['continuity_parent_sha']='b'*40;atomic_json(root/'results/0/batch.json',batch)
            with self.assertRaisesRegex(ValueError,'基准提交'):assemble(root/'input',root/'results',root/'refused',now=NOW)
        bad=state();bad['components']['policy']['accepted_at']='2026-11-16T18:02:00+08:00'
        with self.assertRaises(ValueError):validate_accepted_times(bad,NOW.isoformat())

    def test_close_public_basis_requires_matching_state(self):
        from tests.test_close_macro import context,output
        from scripts.publish_close import validate_folder
        with tempfile.TemporaryDirectory() as folder:
            root=Path(folder);manifest,files,entry=output(root,context())
            path=manifest['shards'][0]['path'];part=json.loads((root/path).read_bytes());entry=part['entries'][entry['code']]
            entry['score_basis']=public_basis(empty_continuity());data=encoded(part);(root/path).write_bytes(data)
            manifest['shards'][0]['sha256']=digest(data);(root/'close-scores.json').write_bytes(encoded(manifest))
            with self.assertRaisesRegex(ValueError,'权威状态'):validate_folder(root)
            assets=stock_assets({entry['code']:empty_continuity()},manifest['score_date'],dict(parent_sha=PARENT,base_asset_sha256=None))
            for name,data in assets.items():
                (root/name).parent.mkdir(parents=True,exist_ok=True);(root/name).write_bytes(data)
            accepted,validated=validate_folder(root);self.assertIn(STOCK_INDEX,validated)

    def test_macro_state_and_both_contexts_share_one_cas_tree(self):
        from tests.test_macro_context import fixture,resign,PairAPI
        from scripts.build_investment import write_contexts
        from scripts.publish_investment import publish
        from scripts.score_continuity_io import macro_asset
        value=fixture();value['score_basis']=public_basis(empty_continuity());resign(value)
        asset=macro_asset(empty_continuity(),value,dict(parent_sha=PARENT,base_asset_sha256=None))
        with tempfile.TemporaryDirectory() as folder:
            target=Path(folder)/'investment-context.json';_,full=write_contexts(value,target)
            path=Path(folder)/MACRO;path.parent.mkdir(parents=True);path.write_bytes(encoded(asset))
            api=PairAPI(conflict=True)
            self.assertTrue(publish(target,'fixture-token',request=api,now=NOW,context_file=full)['published'])
            trees=[row[2] for row in api.calls if row[1]=='/git/trees']
            self.assertEqual([t['base_tree'] for t in trees],['base0','base1'])
            for tree in trees:self.assertEqual({x['path'] for x in tree['tree']},{'investment-context.json','investment-context-v2.json',MACRO})

if __name__=='__main__':unittest.main()

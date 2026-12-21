import assert from 'node:assert/strict';
import {readFileSync,existsSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {browserTestRuntimes} from './browser-test-runtime.mjs';
const helper=new URL('../lib/holding-policy-browser.mjs',import.meta.url);
const api=await import(existsSync(helper)?helper.href:new URL('../../scripts/holding-policy-browser.mjs',import.meta.url).href);
class Element{
 constructor(tag){this.tagName=tag;this.children=[];this.style={};this.attrs={};this.listeners={};this._value='';this._text='';this.checked=false;}
 set id(v){this.attrs.id=v;}get id(){return this.attrs.id||'';}get firstChild(){return this.children[0]||null;}
 get value(){return this._value;}set value(v){this._value=String(v);}
 get textContent(){return this._text+this.children.map(x=>x.textContent).join('');}set textContent(v){this._text=String(v);this.children=[];}
 appendChild(n){n.parentNode=this;this.children.push(n);return n;}insertBefore(n,b){n.parentNode=this;const i=this.children.indexOf(b);if(i<0)return this.appendChild(n);this.children.splice(i,0,n);return n;}
 setAttribute(k,v){this.attrs[k]=String(v);}getAttribute(k){return this.attrs[k]??null;}
 querySelector(s){return this.querySelectorAll(s)[0]||null;}querySelectorAll(s){return this.children.flatMap(x=>[...((s[0]==='#'?x.id===s.slice(1):x.tagName===s)?[x]:[]),...x.querySelectorAll(s)]);}
 addEventListener(k,f){(this.listeners[k]||=[]).push(f);}async dispatch(k){for(const f of this.listeners[k]||[])await f({preventDefault(){}});}
}
class Document extends Element{constructor(){super('document');this.appendChild(new Element('main'));}createElement(t){return new Element(t);}getElementById(k){return this.querySelector('#'+k);}}

const policyFile=new URL('../lib/holding-policy.mjs',import.meta.url);
const {buildAutomaticHoldingPlan,defaultHoldingPlan,holdingPositionKey,holdingFeeKey,evaluateHoldingPolicy}=await import(existsSync(policyFile)?policyFile.href:new URL('../../scripts/holding-policy.mjs',import.meta.url).href);
const reviewFile=new URL('../lib/holding-review.mjs',import.meta.url);
const {evaluateHoldingReview}=await import(existsSync(reviewFile)?reviewFile.href:new URL('../../scripts/holding-review.mjs',import.meta.url).href);
const code='600989',now=Date.parse('2026-12-16T17:00:00+08:00');
const calendar={version:'cn-a-2026-v1',start:'2026-01-01',end:'2026-12-31',closures:[]};
const lots=[{'代码':code,'买入日期':'2026-12-14','买入价':10,'股数':1000}];
const valuation={known:true,low:true,as_of:'2026-12-16',source:'个股5年历史',detail:'PE/PB低估值'};
const target={schema_version:2,kind:'touzi-price-target-v2',status:'ok',code,method:'trend-60-log-20-60-v1',plan_available:true,snapshot_id:'a'.repeat(64),as_of:'2026-12-16',built_at:new Date(now).toISOString(),quote_at:'2026-12-16T16:15:00+08:00',reference_price:12,model:{sample_days:60,slope_daily:.002,volatility_daily:0,anchor_price:12,ma20:11.8,ma60:11.2},scenarios:[20,60].map(horizon=>{const price=Math.round(12*Math.exp(.002*horizon)*100)/100;return {horizon,price,low:price,high:price};})};
const args={code,lots,fees_key:holdingFeeKey({}),valuation,now};
let plan=buildAutomaticHoldingPlan(args);
assert.equal(plan.schema_version,3);assert.equal(plan.automatic,null);assert.ok(plan.valuation_baseline);
assert.equal(plan.reviewed_at,null);assert.equal(plan.realized_pnl,null);assert.equal(plan.capital_base,null);assert.ok(Object.values(plan.checks).every(x=>x===null));
assert.equal(buildAutomaticHoldingPlan({...args,plan}),null,'同轮不反复保存');
assert.equal(buildAutomaticHoldingPlan({...args,plan,lots:[{...lots[0],'股数':500}],target}),null,'持仓变化不能自动补齐或重新绑定');
assert.equal(buildAutomaticHoldingPlan({...args,plan,fees_key:'changed',target}),null,'费率变化不能重新签署');
const filled=buildAutomaticHoldingPlan({...args,plan,target});assert.ok(filled.automatic);assert.deepEqual(filled.valuation_baseline,plan.valuation_baseline);assert.deepEqual(filled.automatic_binding,plan.automatic_binding);
const unknownValuation={known:false,low:null,as_of:null,source:'',detail:''};
assert.equal(buildAutomaticHoldingPlan({...args,valuation:unknownValuation}),null,'全部证据缺失不建立空绑定');
const targetOnly=buildAutomaticHoldingPlan({...args,target,valuation:unknownValuation});
assert.ok(targetOnly.automatic);assert.equal(targetOnly.valuation_baseline,null,'预测先到不伪造初始估值');
assert.equal(evaluateHoldingReview({code,baseline:targetOnly.automatic,valuation_baseline:null,valuation,calendar,now}).reason.known,false);
const valuationLater=buildAutomaticHoldingPlan({...args,plan:targetOnly});
assert.deepEqual(valuationLater.automatic,targetOnly.automatic);assert.deepEqual(valuationLater.automatic_binding,targetOnly.automatic_binding);assert.ok(valuationLater.valuation_baseline,'估值后到只补独立缺项');
assert.equal(buildAutomaticHoldingPlan({...args,plan:filled,target:{...target,snapshot_id:'b'.repeat(64)}}),null,'后续目标不可漂移');
const context={code,lots,plan,now,calendar,quote:{code,price:12,quote_ts:target.quote_at},quote_fresh:true,fees:{buy:()=>0,sell:()=>0,key:args.fees_key},automatic_evidence:{valuation:{...valuation,low:false}}};
let result=evaluateHoldingPolicy(context);assert.equal(result.rules[5].hit,true);assert.equal(result.proposal.desired_shares,500);assert.equal(result.review_matches,false,'自动4/6不要求人工签署其它规则');
assert.equal(evaluateHoldingPolicy({...context,lots:[{...lots[0],'股数':500}]}).rules[5].known,false,'减半后不重复减半');
assert.equal(evaluateHoldingPolicy({...context,plan_read_state:'error'}).rules[5].known,false);
assert.equal(evaluateHoldingPolicy({...context,quote:{...context.quote,price:8}}).action,'退出','10%硬退出优先');
const notLow=buildAutomaticHoldingPlan({...args,valuation:{...valuation,low:false}});
assert.equal(evaluateHoldingPolicy({...context,plan:notLow}).rules[5].hit,false,'初始非低估明确不适用');
const legacy={...defaultHoldingPlan(code),schema_version:2,automatic:{...filled.automatic,valuation_at_start:{known:false,low:null,as_of:null,source:'',detail:''}},position_key:holdingPositionKey(lots),fees_key:args.fees_key,reviewed_shares:1000,reviewed_at:new Date(now).toISOString(),buy_reason:'原备注',checks:{...defaultHoldingPlan(code).checks,no_progress:false}};
const migrated=buildAutomaticHoldingPlan({...args,plan:legacy});assert.deepEqual(migrated.automatic,legacy.automatic);assert.equal(migrated.buy_reason,'原备注');assert.deepEqual(migrated.checks,legacy.checks);assert.ok(migrated.valuation_baseline,'旧unknown从当前建立独立理由');
const knownLegacy={...legacy,automatic:filled.automatic};const knownMigrated=buildAutomaticHoldingPlan({...args,plan:knownLegacy,valuation:{...valuation,low:false}});assert.deepEqual(knownMigrated.valuation_baseline.valuation,filled.automatic.valuation_at_start,'已知旧理由保留原记录');
const manual={...defaultHoldingPlan(code),reviewed_at:new Date(now).toISOString(),position_key:holdingPositionKey(lots),fees_key:args.fees_key,reviewed_shares:1000};manual.checks.expectation_failed=true;manual.checks.reason_changed=true;
const upgraded=buildAutomaticHoldingPlan({...args,plan:manual});const oldRisk=evaluateHoldingPolicy({...context,plan:upgraded,automatic_evidence:{valuation}});assert.equal(oldRisk.action,'历史风险待确认');assert.deepEqual(oldRisk.historical_risks.map(x=>x.id),[4,6],'旧人工true不得被部分自动证据吞掉');assert.deepEqual(upgraded.checks,manual.checks);
const staleNow=Date.parse('2026-12-17T09:35:00+08:00');const stale=buildAutomaticHoldingPlan({...args,valuation:{known:false,low:null,as_of:null,source:'',detail:''},target:{...target,quote_at:'2026-12-17T09:30:00+08:00'},now:staleNow});assert.equal(stale,null,'当前quote过期不能借历史长缓存冻结计划');
async function exercise(create,label){
 const doc=new Document();let owner='alice',currentTarget=null,currentValuation=valuation,writeCount=0,fail=false,serverActor='a'.repeat(64),ledger=structuredClone(lots),release=null;
 let saved={plans:{}};
 const view=create(doc,{path:'/legacy/my',cloud:true,owner:()=>owner,now:()=>now,calendar,getLedger:()=>ledger,getQuotes:()=>({}),getFees:()=>({}),buyFees:()=>0,sellFees:()=>0,quoteFresh:()=>true,getReviewContext:()=>({target:currentTarget,valuation:currentValuation}),confirm:()=>true,
 fetch:async(url,init={})=>{
  if(url.includes('/api/holding-evidence'))return Response.json({errors:['offline'],failure:{kind:'transport',invalidate_previous:false}},{status:503});
  if(init.method==='PUT'){
   writeCount++;const body=JSON.parse(init.body);assert.equal(init.headers['X-Holding-Actor'],serverActor);assert.equal(body.expected_revision,saved.plans[code]?.revision||0);
   const destination=saved;if(release)await new Promise(resolve=>{release=resolve;});if(fail)return Response.json({error:'conflict'},{status:409});
   destination.plans[code]={revision:body.expected_revision+1,plan:body.plan};return Response.json({revision:body.expected_revision+1});
  }
  return Response.json(url==='/api/holding-account'?{revision:0,settings:null}:saved,{headers:{'X-Holding-Actor':serverActor}});
 }});
 await view.refresh();await new Promise(r=>setTimeout(r,0));await view.ensureAutomatic();
 assert.equal(writeCount,1);assert.ok(saved.plans[code].plan.valuation_baseline);assert.equal(saved.plans[code].plan.automatic,null);
 const node=id=>doc.getElementById('__holding-'+id);
 node('buy_reason').value='未保存草稿';await node('buy_reason').dispatch('input');currentTarget=target;view.render();await view.ensureAutomatic();assert.equal(writeCount,1,'编辑草稿期间不自动写当前股票');assert.equal(node('buy_reason').value,'未保存草稿');
 view.select(code);await view.ensureAutomatic();assert.equal(writeCount,2,'目标晚到后由render/系统调度补齐，无需手工保存');assert.ok(saved.plans[code].plan.automatic);
 node('buy_reason').value='未保存草稿';await node('buy_reason').dispatch('input');
 assert.equal(await view.savePlan(),true);assert.ok(saved.plans[code].plan.automatic);assert.equal(saved.plans[code].plan.buy_reason,'未保存草稿');const fixed=JSON.stringify(saved.plans[code].plan.automatic);
 currentTarget={...target,snapshot_id:'b'.repeat(64)};view.render();await view.ensureAutomatic();assert.equal(JSON.stringify(saved.plans[code].plan.automatic),fixed);
 assert.match(node('automatic').textContent,/估值理由已独立启用/);
 await node('new-round').dispatch('click');const writes=writeCount;view.render();await view.ensureAutomatic();assert.equal(writeCount,writes,'显式新轮未保存前禁止旧自动任务抢写');
 owner='bob';serverActor='b'.repeat(64);saved={plans:{}};currentTarget=null;currentValuation={known:false,low:null,as_of:null,source:'',detail:''};view.render();await view.refresh();await view.ensureAutomatic();assert.equal(Object.keys(view.state.plans).length,0);
 currentValuation=valuation;fail=true;view.render();await new Promise(r=>setTimeout(r,0));await view.ensureAutomatic();assert.equal(view.state.uncertain,true);const failedWrites=writeCount;view.render();await view.ensureAutomatic();assert.equal(writeCount,failedWrites,'CAS失败不得自动重放');
 assert.match(node('status').textContent,/保存结果未确认/);
 owner='carol';serverActor='c'.repeat(64);saved={plans:{}};fail=false;release=true;view.render();await view.refresh();await new Promise(r=>setTimeout(r,0));
 assert.equal(typeof release,'function');const finishOld=release;
 owner='dave';serverActor='d'.repeat(64);saved={plans:{}};currentValuation={known:false,low:null,as_of:null,source:'',detail:''};release=null;view.render();await view.refresh();finishOld();await new Promise(r=>setTimeout(r,0));
 assert.equal(view.state.actor,serverActor);assert.equal(Object.keys(view.state.plans).length,0,'旧身份自动PUT完成不能覆盖新身份读回');
 console.log(label+': automatic first evidence, independent valuation, deferred target, drafts, new round, actor CAS and no replay passed');
}
async function readbackDraftExercise(create,label){
 for(const applied of [false,true]){
  const doc=new Document(),otherCode='000001',actor='e'.repeat(64);let enabled=false,writes=0;const saved={plans:{}};
  const ledger=[...lots,{'代码':otherCode,'买入日期':'2026-12-14','买入价':10,'股数':1000}];
  const view=create(doc,{path:'/legacy/my',cloud:true,owner:()=> 'draft-owner',now:()=>now,calendar,getLedger:()=>ledger,getQuotes:()=>({}),getFees:()=>({}),buyFees:()=>0,sellFees:()=>0,quoteFresh:()=>true,getReviewContext:()=>({valuation:enabled?valuation:null}),fetch:async(url,init={})=>{
   if(url.includes('holding-evidence'))return Response.json({errors:['offline'],failure:{kind:'transport',invalidate_previous:false}},{status:503});
   if(init.method==='PUT'){
    writes++;const body=JSON.parse(init.body),stock=new URL(url,'https://example.test').searchParams.get('code');assert.equal(stock,code,'有草稿的当前股票不自动写');
    assert.equal(body.expected_revision,saved.plans[stock]?.revision||0);
    if(writes===1){if(applied)saved.plans[stock]={revision:1,plan:body.plan};return Response.json({error:'unknown result'},{status:503});}
    saved.plans[stock]={revision:body.expected_revision+1,plan:body.plan};return Response.json({revision:body.expected_revision+1});
   }
   return Response.json(url==='/api/holding-account'?{revision:0,settings:null}:saved,{headers:{'X-Holding-Actor':actor}});
  }});
  await view.refresh();await new Promise(r=>setTimeout(r,0));view.select(otherCode);
  const note=doc.getElementById('__holding-buy_reason'),nav=doc.getElementById('__holding-nav');
  note.value='未提交的当前股票草稿';await note.dispatch('input');nav.value='123456';await nav.dispatch('input');
  enabled=true;await view.ensureAutomatic();assert.equal(view.state.uncertain,true);assert.equal(writes,1);
  view.render();await view.ensureAutomatic();assert.equal(writes,1,'未读回前不得重放不明写入');
  await view.refresh(true);await new Promise(r=>setTimeout(r,0));await view.ensureAutomatic();
  assert.equal(view.state.uncertain,false);assert.equal(note.value,'未提交的当前股票草稿');assert.equal(nav.value,'123456','自动写失败的读回保留账户草稿');
  assert.equal(view.state.code,otherCode);assert.ok(view.state.plans[code].plan.valuation_baseline);
  assert.equal(writes,applied?1:2,'读回已保存基准不得重放；确实缺项才重新初始化');
 }
 console.log(label+': other-stock automatic uncertain readback preserves drafts and reconciles applied/missing writes passed');
}
await exercise(api.createHoldingPolicy,'module');
await readbackDraftExercise(api.createHoldingPolicy,'module');
if(process.env.HOLDING_POLICY_MODULE_ONLY!=='1')for(const runtime of browserTestRuntimes(import.meta.url)){
 const sandbox={module:{exports:{}},window:{},console,Date,Response,AbortSignal,TextEncoder,TextDecoder,structuredClone};runInNewContext(readFileSync(runtime.file,'utf8'),sandbox);await exercise(sandbox.module.exports.createHoldingPolicy,runtime.file);await readbackDraftExercise(sandbox.module.exports.createHoldingPolicy,runtime.file);
}
console.log('Holding schema3: no fabricated manual values, partial fill, immutable target/binding, legacy migration and independent risk priority passed');

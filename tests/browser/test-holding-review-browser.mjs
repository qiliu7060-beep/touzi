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

const now=Date.parse('2026-12-16T17:00:00+08:00');
const calendar={version:'cn-a-2026-v1',start:'2026-01-01',end:'2026-12-31',closures:[]};
const valuation={known:true,low:true,as_of:'2026-12-16',source:'个股5年历史',detail:'PE/PB均通过低估值门槛'};
const target={schema_version:2,kind:'touzi-price-target-v2',status:'ok',code:'600989',method:'trend-60-log-20-60-v1',plan_available:true,snapshot_id:'a'.repeat(64),as_of:'2026-12-16',built_at:new Date(now).toISOString(),quote_at:'2026-12-16T16:15:00+08:00',reference_price:12,model:{sample_days:60,slope_daily:.002,volatility_daily:0,anchor_price:12,ma20:11.8,ma60:11.2},scenarios:[20,60].map(horizon=>{const price=Math.round(12*Math.exp(.002*horizon)*100)/100;return {horizon,price,low:price,high:price};})};
const fixedTarget=target.scenarios[1].price;
async function exercise(create,label){
 target.scenarios[1].price=fixedTarget;const doc=new Document(),memory=new Map();let owner='local',calls=0,broken=false;
 const ledger=[{'代码':'600989','买入日期':'2026-12-14','买入价':'10','股数':'1000'}];
 const history={schema_version:1,kind:'touzi-holding-evidence-v1',status:'ok',code:'600989',basis:'qfq-and-raw',source:'Tencent',as_of:'2026-12-16',built_at:new Date(now).toISOString(),quote_at:'2026-12-16T16:15:00+08:00',bars:[{day:'2026-12-16',close:12,qfq_close:12,volume:100}],errors:[]};
 const view=create(doc,{path:'/live/my.html',cloud:false,owner:()=>owner,now:()=>now,calendar,
  getLedger:()=>ledger,getQuotes:()=>({'600989':{code:'600989',price:12,quote_ts:history.quote_at}}),getFees:()=>({}),buyFees:()=>5,sellFees:()=>5,quoteFresh:()=>true,
  getReviewContext:()=>({target,valuation,attainment:'any-close',macro:{known:false}}),
  storage:{getItem:k=>memory.get(k)||null,setItem:(k,v)=>memory.set(k,v)},
  fetch:async(url,init)=>{calls++;assert.ok(url.endsWith('/api/holding-evidence?code=600989'));assert.equal(init.method,undefined,'仅公开GET，不发私人持仓/基准');if(broken)throw Error('network');return Response.json(history);}});
 await view.refresh();await view.refreshEvidence();
 const node=id=>doc.getElementById('__holding-'+id);
 assert.equal(node('expectation_failed').parentNode.hidden,true);assert.equal(node('reason_changed').parentNode.hidden,true);
 node('capital_base').value='100000';node('realized_pnl').value='0';
 node('bad_market_adverse').value='false';node('unclear_adverse').value='false';node('no_progress').value='false';
 assert.equal(await view.savePlan(),true);
 const first=JSON.parse(memory.get('touzi.holding-plans.v1')).plans['600989'].plan;
 assert.equal(first.schema_version,3);assert.equal(first.automatic.target60,fixedTarget);assert.equal(first.automatic.origin,'review');
 assert.equal(first.checks.expectation_failed,null);assert.equal(first.checks.reason_changed,null);
 assert.match(node('automatic').textContent,/从复核日建立/);assert.match(node('automatic').textContent,/60个交易日主复核/);
 target.scenarios[1].price=16;
 assert.equal(await view.savePlan(),true);
 const next=JSON.parse(memory.get('touzi.holding-plans.v1')).plans['600989'].plan;
 assert.equal(next.automatic.target60,fixedTarget,'普通保存不移动目标');
 const before=calls;for(let i=0;i<3;i++){await view.refresh();view.render();}
 assert.equal(calls,before,'轮询不重复网络或写入');
 broken=true;await view.refreshEvidence(true);
 assert.equal(view.evaluate('600989').rules.find(x=>x.id===4).hit,null,'来源失败不误判60日失败');
 assert.match(node('automatic').textContent,/历史待核验/);
 owner='another';view.render();assert.equal(view.state.loaded,false);assert.equal(Object.keys(view.state.plans).length,0);
 console.log(label+': automatic evidence, hidden subjective flags, baseline freeze and failure fallback passed');
}
await exercise(api.createHoldingPolicy,'module');
for(const runtime of browserTestRuntimes(import.meta.url)){
 const context={module:{exports:{}},window:{},console,Date,Response,AbortSignal,TextEncoder,TextDecoder,structuredClone};
 runInNewContext(readFileSync(runtime.file,'utf8'),context);
 await exercise(context.module.exports.createHoldingPolicy,runtime.file);
}

// 真实controller的有效历史在刷新中/失败后保持风险结论；新收盘后严格失效。
{
 const calendarFile=new URL('../lib/market-calendar.mjs',import.meta.url);
 const {MARKET_CALENDAR,marketClock}=await import(existsSync(calendarFile)?calendarFile.href:new URL('../../scripts/market-calendar.mjs',import.meta.url).href);
 const policyFile=new URL('../lib/holding-policy.mjs',import.meta.url);
 const {defaultHoldingPlan,holdingPositionKey,holdingFeeKey}=await import(existsSync(policyFile)?policyFile.href:new URL('../../scripts/holding-policy.mjs',import.meta.url).href);
 async function retention(create,label){
  const sessions=[];for(let t=Date.parse('2026-06-01T12:00:00Z');sessions.length<70;t+=86400000){const d=new Date(t).toISOString().slice(0,10);if(marketClock(Date.parse(d+'T16:00:00+08:00'),MARKET_CALENDAR)?.open)sessions.push(d);}
  const last=sessions[65],today=sessions[66],code='600989';let clock=Date.parse(today+'T09:35:00+08:00'),broken=false,release=null,price=10,sourceFailure=null;
  const ledger=[{'代码':code,'买入日期':sessions[0],'买入价':10,'股数':1000}];
  const baseline={code,method:'trend-60-log-20-60-v1',snapshot_id:'a'.repeat(64),as_of:sessions[0],recorded_at:sessions[0]+'T17:00:00+08:00',anchor_price:10,target20:15,target60:20,origin:'review',position_key:holdingPositionKey(ledger),valuation_at_start:{known:true,low:true,as_of:sessions[0],source:'history',detail:'low'}};
  const plan={...defaultHoldingPlan(code),schema_version:2,automatic:baseline,capital_base:100000,realized_pnl:0,reviewed_at:new Date(clock).toISOString(),position_key:holdingPositionKey(ledger),fees_key:holdingFeeKey({}),reviewed_shares:1000};
  const history={schema_version:1,kind:'touzi-holding-evidence-v1',code,status:'ok',as_of:last,built_at:new Date(clock).toISOString(),quote_at:new Date(clock).toISOString(),source:'tencent',basis:'qfq-and-raw',bars:sessions.slice(0,66).map(day=>({day,close:10,qfq_close:10,volume:100})),errors:[]};
  const memory=new Map([['touzi.holding-plans.v1',JSON.stringify({plans:{[code]:{revision:1,plan}}})]]),doc=new Document();
  const view=create(doc,{path:'/live/my.html',cloud:false,owner:()=> 'owner',now:()=>clock,calendar:MARKET_CALENDAR,getLedger:()=>ledger,getQuotes:()=>({[code]:{code,price,quote_ts:new Date(clock).toISOString()}}),getFees:()=>({}),buyFees:()=>0,sellFees:()=>0,quoteFresh:()=>true,getReviewContext:()=>({valuation:{known:true,low:false,as_of:last,source:'history',detail:'not low'}}),storage:{getItem:k=>memory.get(k)||null,setItem:(k,v)=>memory.set(k,v)},fetch:async()=>{if(release)await new Promise(resolve=>{release=resolve;});if(broken)throw Error('offline');if(sourceFailure)return Response.json(sourceFailure.body,{status:sourceFailure.status});return Response.json(history);}});
  await view.refresh();await new Promise(resolve=>setTimeout(resolve,0));await view.refreshEvidence();
  assert.equal(view.evaluate(code).rules[3].hit,true);assert.equal(view.evaluate(code).proposal.shares,500);
  clock+=300000;broken=true;release=true;const pending=view.refreshEvidence(true);
  await Promise.resolve();assert.equal(view.evaluate(code).rules[3].hit,true,'刷新pending不丢失已核验减半依据');
  release();await pending;release=null;
  assert.equal(view.evaluate(code).rules[3].hit,true);assert.equal(view.evaluate(code).proposal.shares,500);
  assert.match(doc.getElementById('__holding-automatic').textContent,/刷新失败.*仍有效/);
  assert.match(doc.getElementById('__holding-automatic').textContent,/实际获取/);
  broken=false;sourceFailure={status:503,body:{errors:['upstream_http:503'],failure:{kind:'transport',invalidate_previous:false}}};await view.refreshEvidence(true);assert.equal(view.evaluate(code).rules[3].hit,true,'明确传输失败仍可使用同收盘期证据');
  sourceFailure={status:503,body:{errors:['basis mismatch'],failure:{kind:'data',invalidate_previous:true}}};await view.refreshEvidence(true);assert.equal(view.evaluate(code).rules[3].hit,null,'除权或基准失效必须清除旧证据');
  sourceFailure=null;await view.refreshEvidence(true);assert.equal(view.evaluate(code).rules[3].hit,true);
  sourceFailure={status:200,body:{...history,as_of:today}};await view.refreshEvidence(true);assert.equal(view.evaluate(code).rules[3].hit,null,'200新包语义校验失败不隐藏');
  sourceFailure=null;await view.refreshEvidence(true);assert.equal(view.evaluate(code).rules[3].hit,true);
  clock=Date.parse(today+'T15:01:00+08:00');assert.equal(view.evaluate(code).rules[3].hit,null,'新完整收盘不可沿昨日包');
  assert.equal(view.evaluate(code).rules[5].hit,true,'估值复核不依赖历史API是否成功');
  price=8;assert.equal(view.evaluate(code).action,'退出','历史失效不阻断独立10%价格止损');
  assert.equal(memory.get('touzi.holding-plans.v1').includes('"target60":20'),true);
  console.log(label+': pending/failure retained risk, same-close age, new-close expiry and independent price/valuation rules passed');
 }
 await retention(api.createHoldingPolicy,'module');
 for(const runtime of browserTestRuntimes(import.meta.url)){
  const context={module:{exports:{}},window:{},console,Date,Response,AbortSignal,TextEncoder,TextDecoder,structuredClone};runInNewContext(readFileSync(runtime.file,'utf8'),context);await retention(context.module.exports.createHoldingPolicy,runtime.file);
 }
}

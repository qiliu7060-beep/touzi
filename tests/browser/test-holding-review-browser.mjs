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
 assert.equal(first.schema_version,2);assert.equal(first.automatic.target60,fixedTarget);assert.equal(first.automatic.origin,'review');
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

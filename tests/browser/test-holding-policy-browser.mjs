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
const initial=Date.parse('2026-12-16T17:00:00+08:00'),calendar={version:'cn-a-2026-v1',start:'2026-01-01',end:'2026-12-31',closures:[]};
const fees={commission_rate:.00025,commission_min:5,stamp_duty_rate:.0005,transfer_fee_rate:.00001};
const buy=x=>Math.max(5,x*.00025)+x*.00001,sell=x=>Math.max(5,x*.00025)+x*.00051;
async function exercise(create,label){
 const doc=new Document(),memory=new Map();let owner={displayName:'Alice'},clock=initial,requests=0,put=0,fail=false,failRead=false,serverActor='a'.repeat(64),ledger=[{'代码':'600989','名称':'测试','买入日期':'2026-12-14','买入价':'10','股数':'1000'}];
 let account={revision:0,settings:null},plans={plans:{}};
 const fetcher=async(url,init)=>{
  requests++;
  if(init.method==='PUT'){
   put++;if(fail)throw Error('network outcome unknown');
   if(init.headers['X-Holding-Actor']!==serverActor)return new Response(null,{status:409});
   const b=JSON.parse(init.body);
   if(url==='/api/holding-account'){assert.equal(b.expected_revision,account.revision);account={revision:account.revision+1,settings:b.settings};return Response.json({revision:account.revision});}
   const code=new URL('https://example.com'+url).searchParams.get('code'),prior=plans.plans[code]?.revision||0;
   assert.equal(b.expected_revision,prior);plans.plans[code]={revision:prior+1,plan:b.plan};return Response.json({revision:prior+1});
  }
  if(failRead)throw Error('read unavailable');
  return Response.json(url==='/api/holding-account'?account:plans,{headers:{'X-Holding-Actor':serverActor}});
 };
 const view=create(doc,{path:'/legacy/my.html',cloud:true,owner:()=>owner,now:()=>clock,calendar,getLedger:()=>ledger,getQuotes:()=>({'600989':{code:'600989',price:12,quote_ts:'2026-12-16T16:15:00+08:00'}}),getFees:()=>fees,buyFees:buy,sellFees:sell,quoteFresh:()=>true,fetch:fetcher,storage:{getItem:k=>memory.get(k)||null,setItem:(k,v)=>memory.set(k,v)},confirm:()=>true});
 assert.equal(view.evaluate('600989').action,'待复核','尚未读回不能把null计划当作新用户');
 await view.refresh();assert.equal(requests,2);await view.refresh();assert.equal(requests,2,'行情刷新不反复读取私人数据');
 assert.equal(view.evaluate('600989').action,'持有观察');assert.equal(view.evaluate('600989').proposal.remaining_shares,1000);
 assert.match(doc.getElementById('__holding-rules').textContent,/未确认项仍未覆盖/);
 assert.match(doc.getElementById('__holding-result').textContent,/本次无交易（0 股）/);
 const node=id=>doc.getElementById('__holding-'+id),edit=async(id,v)=>{node(id).value=v;await node(id).dispatch('input');};
 await edit('nav','100');await edit('cash','101');assert.equal(await view.saveAccount(),false);
 assert.equal(view.state.loaded,true);assert.equal(view.evaluate('600989').action,'持有观察','本地表单校验失败不抹除已接受读回');
 await edit('nav','100000');await edit('cash','30000');assert.equal(await view.saveAccount(),true);
 await edit('capital_base','100000');await edit('realized_pnl','0');await edit('review_on','2026-12-20');await edit('buy_reason','验证理由');await edit('expectation','预期');
 for(const k of ['bad_market_adverse','unclear_adverse','expectation_failed','no_progress','reason_changed']){node(k).value='false';await node(k).dispatch('change');}
 assert.equal(await view.savePlan(),true);assert.equal(put,2);assert.equal(view.evaluate('600989').action,'持有');
 assert.equal(plans.plans['600989'].plan.realized_pnl,0);assert.equal(plans.plans['600989'].plan.reviewed_shares,1000);
 assert.match(node('details').textContent,/未实现盈利/);
 const input=node('buy_reason');await edit('buy_reason','正在编辑，不应丢失');clock+=1000;view.render();
 assert.equal(node('buy_reason'),input);assert.equal(input.value,'正在编辑，不应丢失');assert.equal(put,2,'渲染不能写入计划或真实持仓');
 // 单次减半稳定，多个条件不重复相乘；只有显式复核才更新状态。
 node('expectation_failed').value='true';node('reason_changed').value='true';await view.savePlan();
 const a=view.evaluate('600989'),before=put;assert.equal(a.action,'减仓');assert.equal(a.proposal.desired_shares,500);
 for(let i=0;i<5;i++){clock+=1000;view.render();assert.equal(view.evaluate('600989').proposal.desired_shares,500);}
 assert.equal(put,before);
 ledger=[{...ledger[0],'股数':'500'}];view.render();assert.equal(view.evaluate('600989').review_matches,false);
 assert.equal(view.evaluate('600989').action,'历史风险待确认');assert.equal(view.evaluate('600989').proposal.shares,null);
 assert.match(node('rules').textContent,/历史人工记录第4条/);assert.match(node('result').textContent,/未生成操作计划/);
 await view.refresh(true);assert.equal(view.evaluate('600989').action,'历史风险待确认','读回重建历史警示');
 // 未填写主观资料不能隐藏已知的10%硬退出。
 const risk=view.evaluate('600989',{code:'600989',price:8,quote_ts:'2026-12-16T16:15:00+08:00'});assert.equal(risk.action,'退出');
 // 新一轮必须明确操作，不能行情刷新自动重设固定资金。
 await node('new-round').dispatch('click');assert.equal(node('capital_base').value,'');assert.equal(node('realized_pnl').value,'');assert.equal(node('expectation_failed').value,'');
 await edit('capital_base','100000');await edit('realized_pnl','0');for(const k of ['bad_market_adverse','unclear_adverse','expectation_failed','no_progress','reason_changed'])node(k).value='false';
 fail=true;assert.equal(await view.savePlan(),false);const failedPuts=put;assert.equal(view.state.uncertain,true);
 await view.refresh();assert.equal(put,failedPuts);assert.equal(await view.savePlan(),false,'不确定保存不能重放');
 assert.notEqual(view.evaluate('600989').action,'持有观察','保存结果未知不能掩盖为正常观察');
 fail=false;await view.refresh(true);assert.equal(view.state.uncertain,false);assert.equal(node('capital_base').value,'100000','显式读回显示已保存文档');
 // 切换身份立即清除旧个人状态，即使显示名相同也不复用旧actor。
 owner={displayName:'Alice'};serverActor='b'.repeat(64);account={revision:0,settings:null};plans={plans:{}};view.render();
 assert.equal(view.state.actor,'');assert.equal(Object.keys(view.state.plans).length,0);assert.equal(node('realized_pnl').value,'');
 assert.equal(view.evaluate('600989').action,'待复核','切号后需重新读取私人资料');
 await view.refresh();assert.equal(view.state.actor,serverActor);assert.equal(view.evaluate('600989').action,'持有观察');
 failRead=true;assert.equal(await view.refresh(true),false);assert.equal(view.state.loaded,false);
 assert.equal(view.evaluate('600989').action,'待复核','读取失败与正常无计划严格区分');
 assert.match(node('status').textContent,/读取失败/);
 assert.equal(view.evaluate('600989',{code:'600989',price:8,quote_ts:'2026-12-16T16:15:00+08:00'}).action,'退出','读失败仍优先独立价格止损');
 failRead=false;assert.equal(await view.refresh(true),true);assert.equal(view.evaluate('600989').action,'持有观察');
 console.log(label+': manual plans, fixed reduction, owner isolation, live edits, unknown writes and risk fallback passed');
}
await exercise(api.createHoldingPolicy,'module');
if(process.env.HOLDING_POLICY_MODULE_ONLY!=='1')for(const runtime of browserTestRuntimes(import.meta.url)){
 const context={module:{exports:{}},window:{},console,Date,Response,AbortSignal,TextEncoder,TextDecoder};
 runInNewContext(readFileSync(runtime.file,'utf8'),context);
 assert.equal(typeof context.module.exports.createHoldingPolicy,'function','实际运行时必须导出并包含新计划控制器');
 await exercise(context.module.exports.createHoldingPolicy,runtime.file);
}
// 旧主体的异步读响应不能覆盖新主体；校验实际服务端actor变化。
{
 const doc=new Document();let owner='alice',release,first=true;
 const delayed=new Promise(r=>{release=r;});
 const view=api.createHoldingPolicy(doc,{path:'/legacy/my.html',cloud:true,owner:()=>owner,now:()=>initial,calendar,getLedger:()=>[],getQuotes:()=>({}),getFees:()=>fees,buyFees:buy,sellFees:sell,quoteFresh:()=>true,fetch:async url=>{
  const actor=owner==='alice'?'a'.repeat(64):'b'.repeat(64);
  if(first){first=false;await delayed;}
  return Response.json(url==='/api/holding-account'?{revision:0,settings:null}:{plans:{}},{headers:{'X-Holding-Actor':actor}});
 }});
 const pending=view.refresh();owner='bob';await view.refresh();release();await pending;
 assert.equal(view.state.owner,'bob');assert.equal(view.state.actor,'b'.repeat(64));
}
console.log('Holding policy delayed account-generation response isolation passed');

{
 const doc=new Document(),memory=new Map(),storage={getItem:k=>memory.get(k)||null,setItem:(k,v)=>memory.set(k,v)};
 let broken=false;
 const view=api.createHoldingPolicy(doc,{path:'/live/my.html',cloud:false,owner:()=> 'local',storage:{...storage,setItem:(k,v)=>{if(broken)throw Error('quota');storage.setItem(k,v);}},now:()=>initial,calendar,getLedger:()=>[{'代码':'600989','买入日期':'2026-12-14','买入价':'10','股数':'1000'}],getQuotes:()=>({'600989':{code:'600989',price:8,quote_ts:'2026-12-16T16:15:00+08:00'}}),getFees:()=>fees,buyFees:buy,sellFees:sell,quoteFresh:()=>true,fetch:async()=>{throw Error('本地资料不可发送到网络');}});
 await view.refresh();assert.equal(view.evaluate('600989').action,'退出','本地缺计划不隐藏已知硬止损');
 doc.getElementById('__holding-nav').value='100000';doc.getElementById('__holding-cash').value='20000';
 assert.equal(await view.saveAccount(),true);assert.ok(memory.has('touzi.holding-account.v1'));
 const original=memory.get('touzi.holding-account.v1');broken=true;
 doc.getElementById('__holding-cash').value='10000';assert.equal(await view.saveAccount(),false);assert.equal(memory.get('touzi.holding-account.v1'),original);
 broken=false;await view.refresh(true);assert.equal(doc.getElementById('__holding-cash').value,'20000');
 memory.set('touzi.holding-plans.v1','{"plans":{"600989":{"revision":1,"plan":{"unexpected":true}}}}');
 assert.equal(await view.refresh(true),false);assert.match(view.state.error,/格式异常/);assert.ok(memory.get('touzi.holding-plans.v1').includes('unexpected'),'异常私有数据不能静默抹掉');
}
console.log('Holding policy local persistence, quota readback, malformed-data preservation and no-network contract passed');



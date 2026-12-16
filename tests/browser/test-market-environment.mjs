import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { webcrypto, createHash } from 'node:crypto';
import { browserTestRuntimes } from './browser-test-runtime.mjs';
const helper = new URL('../lib/market-environment-browser.mjs', import.meta.url);
const api = await import(existsSync(helper) ? helper.href : new URL('../../scripts/market-environment-browser.mjs', import.meta.url).href);
const fixture = JSON.parse(readFileSync(new URL('./market-environment-fixture.json', import.meta.url), 'utf8'));
const calendar = fixture.trading_calendar, initial = Date.parse('2026-12-15T18:10:00+08:00');
function signed(x) { x.snapshot_id = createHash('sha256').update(api.canonicalMarketContext(x)).digest('hex'); return x; }
await api.validateMarketEnvironment(fixture, initial, calendar, webcrypto);
for (const change of [x => x.evidence.breadth.coverage = null, x => x.evidence.breadth.advancing_ratio = null,
 x => x.classification.candidate = 'bear', x => x.evidence.indices.large.ma20 = null,
 x => x.sources[0].fetch_status = 'fallback', x => x.as_of = '2026-02-30',
 x => x.built_at = '2026-12-15T24:00:00+08:00', x => x.sources[0].source = 'attacker', x => x.sources[0].fetched_at = '2026-12-15T14:59:00+08:00',
 x => x.evidence.indices.large.volume_ratio = 0, x => x.evidence.indices.large.return20 = -1,
 x => x.evidence.breadth.quote_at_max = '2026-12-15T18:00:00+08:00']) {
 const x = structuredClone(fixture); change(x); await assert.rejects(api.validateMarketEnvironment(signed(x), initial, calendar, webcrypto));
}
for (const status of [301,302,303,307,308,500]) await assert.rejects(api.readMarketReferenceResponse(new Response(null, {status})));
await assert.rejects(api.readMarketReferenceResponse(new Response('x'.repeat(65537))));
await assert.rejects(api.readMarketReferenceResponse(new Response('{broken')));
class TextNode {
  constructor(value) { this.nodeType = 3; this.nodeValue = value; }
  get textContent() { return this.nodeValue; }
}
class Element {
  constructor(tag, attrs = {}) { this.nodeType = 1; this.tagName = tag.toUpperCase(); this.attrs = { ...attrs }; this.childNodes = []; this.style = {}; this.listeners = {}; this.checked = false; this._value = ''; }
  get children() { return this.childNodes.filter(node => node.nodeType === 1); }
  get firstChild() { return this.childNodes[0] || null; }
  get id() { return this.attrs.id || ''; } set id(value) { this.attrs.id = value; }
  get className() { return this.attrs.class || ''; } set className(value) { this.attrs.class = value; }
  get value() { return this._value || (this.tagName === 'SELECT' && this.children[0] && this.children[0].getAttribute('value')) || ''; }
  set value(value) { this._value = String(value); }
  get textContent() { return this.childNodes.map(node => node.textContent).join(''); }
  set textContent(value) { this.childNodes = [new TextNode(String(value))]; }
  get innerHTML() { return this._html || this.textContent; }
  set innerHTML(html) {
    this._html = html; this.childNodes = [];
    const stack = [this];
    for (const token of html.match(/<[^>]+>|[^<]+/g) || []) {
      if (token.startsWith('</')) { if (stack.length > 1) stack.pop(); continue; }
      if (!token.startsWith('<')) { stack.at(-1).appendChild(new TextNode(token.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&'))); continue; }
      const match = token.match(/^<(\w+)([^>]*)>/); if (!match) continue;
      const attrs = {};
      for (const attr of match[2].matchAll(/([\w-]+)(?:="([^"]*)"|'([^']*)'|=([^\s>]+))?/g)) attrs[attr[1]] = attr[2] ?? attr[3] ?? attr[4] ?? '';
      const element = new Element(match[1], attrs); stack.at(-1).appendChild(element);
      if (!['input','br','hr','img','meta','link'].includes(match[1])) stack.push(element);
    }
  }
  appendChild(node) { if (node.parentNode) node.parentNode.removeChild(node); node.parentNode = this; this.childNodes.push(node); return node; }
  removeChild(node) { this.childNodes.splice(this.childNodes.indexOf(node), 1); node.parentNode = null; return node; }
  insertBefore(node, before) { if (node.parentNode) node.parentNode.removeChild(node); const index = this.childNodes.indexOf(before); if (index < 0) return this.appendChild(node); node.parentNode = this; this.childNodes.splice(index, 0, node); return node; }
  setAttribute(key, value) { this.attrs[key] = String(value); }
  getAttribute(key) { return Object.hasOwn(this.attrs, key) ? this.attrs[key] : null; }
  hasAttribute(key) { return Object.hasOwn(this.attrs, key); }
  matches(selector) {
    if (selector.includes(' ')) { const parts = selector.split(' '); const last = parts.pop(); return this.matches(last) && !!(this.parentNode && this.parentNode.closest(parts.join(' '))); }
    const match = selector.match(/^(\w+)?(?:#([\w-]+)|\.([\w-]+))?(?:\[([^=\]]+)(?:="?([^"\]]*)"?)?\])?$/);
    return !!match && (!match[1] || this.tagName === match[1].toUpperCase()) && (!match[2] || this.id === match[2])
      && (!match[3] || this.className.split(' ').includes(match[3])) && (!match[4] || this.hasAttribute(match[4]) && (match[5] === undefined || this.getAttribute(match[4]) === match[5]));
  }
  querySelectorAll(selector) { return this.children.flatMap(child => [...(child.matches(selector) ? [child] : []), ...child.querySelectorAll(selector)]); }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
  closest(selector) { return this.matches(selector) ? this : this.parentNode ? this.parentNode.closest(selector) : null; }
  addEventListener(name, callback) { (this.listeners[name] ||= []).push(callback); }
  dispatch(name, event = {}) { for (const callback of this.listeners[name] || []) callback.call(this, { preventDefault() {}, ...event }); }
  remove() { if (this.parentNode) this.parentNode.removeChild(this); }
  focus() {}
}


class Document extends Element {
  constructor(html, pathname) { super('document'); this.innerHTML = html; this.location = { pathname }; this.hidden = false; this.readyState = 'loading'; }
  createElement(tag) { return new Element(tag); }
  getElementById(id) { return this.querySelector('#' + id); }
  addEventListener(name, callback) { (this.listeners[name] ||= []).push(callback); }
}

const createDoc = path => new Document('<main><input id="keep-input"><div id="keep-content"></div></main>', path);
async function exerciseChoppyHint(create) {
 const doc = createDoc('/live/index.html'), memory = new Map();
 let clock = initial, offline = false;
 const pending = structuredClone(fixture);
 pending.status = 'undetermined';
 pending.classification = {candidate:null,candidates:[],reasons:['严格分类未命中'],missing:['题材与连板待核验']};
 Object.assign(pending.evidence.indices.large, {close:3991.326,ma20:4002.2809,ma60:4135.331,return20:.0037377438190673296,volume_ratio:.7518682808375121,trend:'mixed'});
 Object.assign(pending.evidence.indices.small, {close:6195.612,ma20:6020.02495,ma60:6581.32305,return20:.01694194155172135,volume_ratio:.9020975379271965,trend:'mixed'});
 let payload = signed(pending);
 const view = create(doc, {path:'/live/index.html',cloud:false,owner:()=>'alice',now:()=>clock,calendar,crypto:webcrypto,
  storage:{getItem:key=>memory.get(key)||null,setItem:(key,value)=>memory.set(key,value)},
  fetch:async()=>{if(offline)throw Error('offline');return Response.json(payload);}});
 await view.refresh();
 assert.equal(doc.getElementById('__market-candidate').textContent,'倾向鸡肋行情，待人工确认');
 assert.match(doc.getElementById('__market-reason').textContent,/判断依据.*0\.37.*1\.69/);
 assert.match(doc.getElementById('__market-missing').textContent,/未满足的严格条件.*中证1000.*90\.2%.*低于80%/);
 assert.equal(view.state.value.status,'undetermined');
 assert.equal(view.state.value.classification.candidate,null);
 const button = doc.getElementById('__market-confirm');
 assert.equal(button.disabled,false);
 doc.getElementById('__market-confirm-category').value='choppy';
 await button.listeners.click[0]();
 assert.equal(view.confirmations.state.items.market.category,'choppy');
 assert.equal(doc.getElementById('__market-candidate').textContent,'倾向鸡肋行情（已人工确认）');
 assert.equal(view.state.value.classification.candidate,null,'个人确认不能改写严格模型结果');
 offline = true; await view.refresh(true);
 assert.match(doc.getElementById('__market-candidate').textContent,/历史参考.*需复核/);
 assert.equal(button.disabled,true);
 offline = false;
 for (const change of [x=>x.evidence.indices.small.volume_ratio=1,x=>x.evidence.indices.small.return20=.031,
  x=>x.evidence.indices.small.close=x.evidence.indices.small.ma20*1.031,
  x=>{const i=x.evidence.indices.small;i.ma20=i.close*1.01;i.ma60=i.ma20*1.01;i.return20=-.01;i.trend='down';}]) {
  const other = structuredClone(pending); change(other); payload = signed(other);
  await view.refresh(true);
  assert.equal(doc.getElementById('__market-candidate').textContent,'模型候选：待判定');
  assert.equal(button.disabled,true);
 }
 payload = signed(pending); await view.refresh(true);
 clock=Date.parse('2026-12-16T18:10:00+08:00');view.render();
 assert.match(doc.getElementById('__market-candidate').textContent,/历史参考.*需复核/);
 assert.equal(button.disabled,true);
}
async function exercise(create, label) {
 for (const path of ['/live/index.html','/live/macro.html']) {
  const doc=createDoc(path);let clock=initial, offline=false, payload=structuredClone(fixture), requests=0, owner='alice';
  const memory=new Map();
  const fetcher=async url=>{ if(url==='/api/research-confirmations')return Response.json({revision:0,items:{}});requests++;if(offline)throw Error('offline');return Response.json(payload); };
  const view=create(doc,{path,cloud:false,owner:()=>owner,now:()=>clock,calendar,crypto:webcrypto,storage:{getItem:k=>memory.get(k)||null,setItem:(k,v)=>memory.set(k,v)},fetch:fetcher});
  const input=doc.getElementById('keep-input');input.value='untouched';
  await view.refresh();assert.equal(requests,1);assert.equal(doc.getElementById('__market-environment').getAttribute('data-market-snapshot'),fixture.snapshot_id);
  assert.match(doc.getElementById('__market-candidate').textContent,/普涨行情/);
  assert.match(doc.getElementById('__market-status').textContent,/2026-12-15/);assert.match(doc.getElementById('__market-evidence').textContent,/覆盖率/);
  await view.refresh();assert.equal(requests,1);assert.equal(doc.getElementById('keep-input'),input);assert.equal(input.value,'untouched');
  offline=true;await view.refresh(true);assert.match(doc.getElementById('__market-status').textContent,/历史参考/);assert.equal(view.state.value.snapshot_id,fixture.snapshot_id);
  offline=false;await view.refresh(true);assert.doesNotMatch(doc.getElementById('__market-status').textContent,/来源更新失败/);
  await view.confirmations.save('market',{snapshot_id:fixture.snapshot_id,as_of:fixture.as_of,confirmed_at:new Date(clock).toISOString(),category:'broad'});view.render();assert.match(doc.getElementById('__market-confirm-state').textContent,/个人确认/);
  clock=Date.parse('2026-12-16T18:10:00+08:00');view.render();assert.match(doc.getElementById('__market-confirm-state').textContent,/需复核/);
  owner='bob';view.render();assert.equal(Object.keys(view.confirmations.state.items).length,0);
 }
 const doc=createDoc('/legacy/my.html');let owner='alice',clock=initial,items={},revision=0;
 const target={schema_version:1,kind:'touzi-price-target-v1',code:'600989',status:'ok',as_of:'2026-12-15',built_at:'2026-12-15T18:00:00+08:00',snapshot_id:'a'.repeat(64),target_price:12,reference_price:10,high_date:'2026-12-01',window_start:'2026-09-01',window_end:'2026-12-14',method:'prior-60-high-v1',basis:'qfq-normalized-to-close',quote_at:'2026-12-15T16:15:00+08:00',errors:[]};
 let negative=false;
 const fetcher=async(url,init)=>{if(url==='/api/research-confirmations'){if(init.method==='PUT'){const body=JSON.parse(init.body);items=body.items;revision++;}return Response.json({revision,items},{headers:{'X-Research-Actor':'a'.repeat(64)}});}return Response.json(target);};
 const view=create(doc,{path:'/legacy/my.html',cloud:true,owner:()=>owner,now:()=>clock,calendar,fetch:fetcher,quoteFresh:()=>clock===initial,profit:()=>({text:negative?'无盈利空间':'情景净盈利',positive:!negative})});
 await view.refresh();await view.selectPrice('600989');assert.match(doc.getElementById('__price-value').textContent,/12.00/);
 await view.confirmations.save('price:600989',{snapshot_id:target.snapshot_id,as_of:target.as_of,confirmed_at:new Date(clock).toISOString(),code:target.code,target_price:12});view.render();assert.match(doc.getElementById('__price-saved').textContent,/12.00/);
 target.target_price=13;target.snapshot_id='b'.repeat(64);await view.selectPrice('600989');assert.match(doc.getElementById('__price-saved').textContent,/12.00.*需复核/);
 negative=true;view.render();assert.equal(doc.getElementById('__price-value').textContent,'—');assert.equal(doc.getElementById('__price-confirm').disabled,true);
 negative=false;clock=initial+60000;view.render();assert.equal(doc.getElementById('__price-value').textContent,'—','行情过期时不能继续确认旧价格');clock=initial;
 target.status='unavailable';target.errors=['历史不足60日'];target.target_price=null;await view.selectPrice('600989');assert.equal(doc.getElementById('__price-value').textContent,'—');assert.match(doc.getElementById('__price-reason').textContent,/历史不足/);
 owner=null;view.render();assert.equal(Object.keys(view.confirmations.state.items).length,0);
 const safeButton=doc.createElement('button');safeButton.setAttribute('data-reference-code','000538');doc.querySelector('main').appendChild(safeButton);
 doc.querySelector('main').dispatch('click',{target:safeButton});assert.equal(view.state.priceCode,'000538');
 safeButton.setAttribute('data-reference-code',"600989');alert(1);//");doc.querySelector('main').dispatch('click',{target:safeButton});assert.equal(view.state.priceCode,'000538');
 console.log(label+': market evidence, source failures, ownership, frozen price and unavailable states passed');
}
const actorFactories=[api.createMarketResearch];
await exercise(api.createMarketResearch,'module');
for(const runtime of browserTestRuntimes(import.meta.url)){
 const context={module:{exports:{}},window:{},console,Date,TextEncoder,TextDecoder,AbortSignal,Response,crypto:webcrypto};
 runInNewContext(readFileSync(runtime.file,'utf8'),context);
 actorFactories.push(context.module.exports.createMarketResearch);
 await exercise(context.module.exports.createMarketResearch,runtime.file);
}

// 旧账户的异步读响应不能覆盖新账户，宿主已切号时不能写入旧文档。
for (const create of actorFactories) await exerciseChoppyHint(create);
for(const create of actorFactories){
 let client='alice', server='alice', release, writes=0;
 const a='a'.repeat(64), b='b'.repeat(64);
 const deferred=new Promise(resolve=>{release=resolve;});
 let first=true;
 const controller=create(createDoc('/live/index.html'),{path:'/live/index.html',calendar,cloud:true,owner:()=>client,now:()=>initial,fetch:async(url,init)=>{
  if(init.method==='PUT') {
   if(init.headers['X-Research-Actor']!==(server==='alice'?a:b))return new Response(null,{status:409});
   writes++;return Response.json({revision:1,items:{}});
  }
  if(first){first=false;await deferred;return Response.json({revision:0,items:{market:{snapshot_id:fixture.snapshot_id,as_of:fixture.as_of,confirmed_at:new Date(initial).toISOString(),category:'broad'}}},{headers:{'X-Research-Actor':a}});}
  return Response.json({revision:0,items:{}},{headers:{'X-Research-Actor':b}});
 }}).confirmations;
 const old=controller.load();client='bob';server='bob';await controller.load();release();await old;
 assert.equal(controller.state.actor,b);assert.equal(Object.keys(controller.state.items).length,0);
 server='alice';assert.equal(await controller.save('market',{snapshot_id:fixture.snapshot_id,as_of:fixture.as_of,confirmed_at:new Date(initial).toISOString(),category:'broad'}),false);
 assert.equal(writes,0);assert.equal(controller.state.loaded,false);
}

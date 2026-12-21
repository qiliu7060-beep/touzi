import assert from 'node:assert/strict';
import {webcrypto} from 'node:crypto';
import {readFileSync,existsSync} from 'node:fs';
const local=new URL('../lib/data-freshness.mjs',import.meta.url);
const {buildFreshnessStatus,createFreshnessPanel}=await import(existsSync(local)?local.href:new URL('../../scripts/data-freshness.mjs',import.meta.url).href);
const calendar=JSON.parse(readFileSync(new URL('./market-environment-fixture.json',import.meta.url),'utf8')).trading_calendar;
const at=text=>Date.parse(text+'+08:00');
function input(time='2026-12-16T18:00:00') {return {now:at(time),calendar,close:{snapshot:{score_date:'2026-12-16',built_at:'2026-12-16T17:50:00+08:00'},lastAttempt:at(time),lastSuccess:at(time)},macro:{value:{as_of:'2026-12-16',built_at:'2026-12-16T17:40:00+08:00',macro:{computed_at:'2026-12-16T17:40:00+08:00',inputs:{pmi:{observation_date:'2026-11-01'}}}},lastSuccess:at(time)},market:{value:{as_of:'2026-12-16',built_at:'2026-12-16T17:55:00+08:00'},lastSuccess:at(time)},quotes:{total:0,valid:0}};}
const row=(x,id='close')=>buildFreshnessStatus(x).items.find(r=>r.id===id);
assert.equal(row(input()).status,'current');
assert.equal(row(input('2026-12-17T16:00:00')).status,'waiting');
assert.equal(row(input('2026-12-17T17:24:00')).status,'pending');
assert.equal(row(input('2026-12-18T10:00:00')).status,'stale');
assert.equal(row(input('2026-12-19T10:00:00')).status,'stale');
const weekend=input('2026-12-19T10:00:00');for(const id of ['close','macro','market']){const v=id==='close'?weekend[id].snapshot:weekend[id].value;if(id==='close')v.score_date='2026-12-18';else v.as_of='2026-12-18';v.built_at='2026-12-18T18:00:00+08:00';}assert.equal(row(weekend).status,'current');
const failure=input();failure.close.error='网络失败';failure.close.sourceFailure=true;assert.equal(row(failure).status,'error');assert.equal(row(failure).last_success_at,failure.close.lastSuccess);
const unattempted=input();unattempted.close={lastAttempt:0};assert.equal(row(unattempted).last_attempt_at,null,'尚未检查不显示1970时间');
const empty=input();empty.close={loading:true,lastAttempt:empty.now};assert.equal(row(empty).status,'loading');assert.equal(row(empty).last_success_at,null);
const future=input();future.close.snapshot.built_at='2026-12-18T18:00:00+08:00';assert.equal(row(future).status,'invalid');
assert.equal(row(input('2027-12-19T10:00:00')).status,'unknown');
assert.equal(row(input(),'macro').status,'current','低频观测期不等于每日检查过期');
const oldBatchNewRead=input('2026-12-18T18:00:00');
assert.equal(row(oldBatchNewRead,'macro').status,'stale','本页刚读取旧批次不能成为当前宏观');
assert.equal(row(oldBatchNewRead).status,'stale','本页刚读取旧收盘不能成为当前评分');
assert.doesNotMatch(row(oldBatchNewRead,'macro').message,/网络失败|未调度/,'缺少后台回执不能推断原因');
const sourced=input();sourced.macro.value.macro.inputs.pmi.fetched_at='2026-12-16T17:30:00+08:00';
const sourcedRow=row(sourced,'macro');
assert.equal(sourcedRow.computed_at,'2026-12-16T17:40:00+08:00');
assert.equal(sourcedRow.source_fetched_from,at('2026-12-16T17:30:00'));
assert.notEqual(sourcedRow.source_fetched_from,sourced.macro.lastSuccess,'源取数时间不借用本页读取时钟');
assert.equal(row(input(),'macro').source_fetched_from,null,'没有源取数证据保持未知');
const quotes=input();quotes.quotes={total:2,valid:1,error:'部分未返回',lastAttempt:quotes.now,source_from:'2026-12-16T15:00:00+08:00',source_to:'2026-12-16T15:00:01+08:00'};assert.equal(row(quotes,'quotes').status,'error');
assert.equal(row(input(),'quotes').status,'idle');
console.log('Freshness clock, old data, failures, low-frequency inputs and quote coverage passed');

const normalWait=input('2026-12-17T16:00:00');normalWait.close.error='最新收盘评分尚未完成或超出已核验日历；当前显示历史收盘日期';normalWait.close.sourceFailure=false;assert.equal(row(normalWait).status,'waiting');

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


const doc=new Document('<main><input id="original-input"></main>','/report');
const original=doc.getElementById('original-input');original.value='keep';const panel=createFreshnessPanel(doc);
panel.render(buildFreshnessStatus(input()));
const host=doc.getElementById('__data-freshness'), first=host.querySelector('[data-freshness-item="close"]');
assert.equal(doc.querySelector('main').firstChild,host);
assert.match(host.textContent,/本页最近读取成功/);assert.match(host.textContent,/最后生成时间/);assert.match(host.textContent,/北京时间/);
assert.match(host.textContent,/本页读取成功不代表后台今天重新检查了全部来源/);
panel.render(buildFreshnessStatus(sourced));
const macroDates=host.querySelector('[data-freshness-item="macro"]');
assert.match(macroDates.textContent,/宏观计算 2026-12-16 17:40:00/);
assert.match(macroDates.textContent,/逐源成功获取范围 2026-12-16 17:30:00/);
assert.match(macroDates.textContent,/本页最近读取成功 2026-12-16 18:00:00/);
panel.render(buildFreshnessStatus(oldBatchNewRead));
assert.equal(first.getAttribute('data-freshness-status'),'stale');
assert.match(first.textContent,/数据日 2026-12-16/);assert.match(first.textContent,/本页最近读取成功 2026-12-18 18:00:00/);
const malicious=input();malicious.close.error='<img src=x onerror=alert(1)>';malicious.close.sourceFailure=true;
panel.render(buildFreshnessStatus(malicious));assert.equal(host.querySelector('img'),null);assert.match(first.textContent,/<img src=x/);
assert.equal(host.querySelector('details'),null,'异常不放入折叠区域');
panel.render(buildFreshnessStatus(failure));assert.equal(host.querySelector('[data-freshness-item="close"]'),first);
assert.equal(host.getAttribute('data-freshness-severity'),'error');assert.match(first.textContent,/网络失败/);
const other=doc.createElement('section');doc.querySelector('main').insertBefore(other,host);
panel.render(buildFreshnessStatus(input()));assert.equal(doc.querySelector('main').firstChild,host);
assert.equal(doc.getElementById('original-input'),original);assert.equal(original.value,'keep');
assert.equal(host.getAttribute('data-freshness-severity'),'ok'===buildFreshnessStatus(input()).severity?'ok':'info');
const marketModule=new URL('../lib/market-environment-browser.mjs',import.meta.url);
const {createMarketResearch}=await import(existsSync(marketModule)?marketModule.href:new URL('../../scripts/market-environment-browser.mjs',import.meta.url).href);
const publicFixture=JSON.parse(readFileSync(new URL('./market-environment-fixture.json',import.meta.url),'utf8'));
let clock=at('2026-12-15T18:10:00'),offline=false;const requests=[];
const publicView=createMarketResearch(doc,{path:'/report',cloud:true,checkMarket:true,calendar,crypto:webcrypto,now:()=>clock,owner:()=>({id:'must-not-request-private'}),fetch:async url=>{requests.push(url);if(offline)throw Error('offline');return Response.json(publicFixture);}});
assert.equal(publicView.state.lastSuccess,null);await publicView.refresh();assert.equal(publicView.state.lastSuccess,clock);
assert.deepEqual(requests,['/api/market/environment'],'纯状态读取不能请求私人确认');
clock+=1000;offline=true;await publicView.refresh(true);assert.notEqual(publicView.state.lastSuccess,clock);assert.equal(publicView.state.lastAttempt,clock);
assert.match(publicView.state.error,/更新失败/);assert.equal(publicView.state.value.as_of,publicFixture.as_of);
clock+=1000;offline=false;await publicView.refresh(true);assert.equal(publicView.state.lastSuccess,clock);assert.equal(publicView.state.error,'');
for(const path of ['/legacy/my','/my/','/live/my.html','/legacy/pick','/macro','/macro/','/legacy/index']){
 const d=new Document('<main></main>',path);createMarketResearch(d,{path,owner:()=>null,calendar,now:()=>clock});
 assert.ok(d.getElementById(/my|pick/.test(path)?'__price-reference':'__market-environment'),path+'应挂载原功能');
}
console.log('Stable visible freshness DOM, public-only accepted reads, failure preservation and canonical paths passed');

// 页面onChange会立即为缺失股票调用ensure；pending尚未登记前不得由load开始同步重入。
const closeModule=new URL('../lib/close-browser.mjs',import.meta.url);
const {createCloseBrowser}=await import(existsSync(closeModule)?closeModule.href:new URL('../../scripts/close-browser.mjs',import.meta.url).href);
const code='600989',quote_ts='2026-12-15T15:00:00+08:00';
const indexItem={code,name:'受控测试',action:'观望',total:80};
const detail={...indexItem,price:10,quote_ts,buy_checks:[{key:'test',label:'test',known:true,hit:false}],sell_snapshot:{exit:[],reduce:[],warn:[],missing:[],missing_warn:[]}};
const closePayload={schema_version:1,kind:'touzi-close-v1',score_date:'2026-12-15',quote_at:quote_ts,built_at:'2026-12-15T18:00:00+08:00',trading_calendar:calendar,index:[indexItem],universe:{market_total:1,eligible_total:1,attempted:1,scored:1,failed:0,excluded:0},plan:{sell_stop_loss:-.1,sell_take_profit:.5,reduce_ratio:.5},fees:{commission_min:5,commission_rate:.00025,stamp_duty_rate:.0005,transfer_fee_rate:.00001},entries:{},status:'ok',errors:[]};
let readCalls=0,notifications=0,work;let closeController;
closeController=createCloseBrowser({cloud:true,now:()=>clock,fetch:async()=>{readCalls++;return Response.json({...closePayload,entries:{[code]:detail}});},onChange:()=>{notifications++;assert.ok(notifications<=4,'同步通知不得递归ensure');if(closeController.state.snapshot&&!closeController.state.entries[code])work=closeController.ensure([code]);}});
closeController.accept(closePayload,true);await work;
assert.equal(readCalls,1,'缺片补齐仅一次请求');assert.equal(notifications,2,'保留原accept通知，不新增会重入的load阶段通知');assert.ok(closeController.state.entries[code]);
const acceptedTime=closeController.state.lastSuccess;clock+=1000;
closeController.accept({...closePayload,entries:{[code]:detail},source_failure:true},true);
assert.equal(closeController.state.lastSuccess,acceptedTime,'200响应内source_failure回退不冒称上游成功');
console.log('Actual onChange→ensure reentry guard and source_failure success-time preservation passed');

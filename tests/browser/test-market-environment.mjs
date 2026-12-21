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

// 综合证据是解释层，不能改写严格分类或根据宏观分推标签。
const assessmentSample = structuredClone(fixture);
assessmentSample.status='undetermined';assessmentSample.classification={candidate:null,candidates:[],reasons:[],missing:[]};
Object.assign(assessmentSample.evidence.indices.large,{close:3992.542,ma20:4003.2378,ma60:4119.621616666666,return20:.0019328254,volume_ratio:.74950388,trend:'mixed'});
Object.assign(assessmentSample.evidence.indices.small,{close:6203.242,ma20:6040.2276,ma60:6537.500533333334,return20:.044510087,volume_ratio:.78166158,trend:'mixed'});
Object.assign(assessmentSample.evidence.breadth,{advancing_ratio:2726/5577,declining_ratio:2615/5577});
const preserved=JSON.stringify(assessmentSample), mixed=api.marketAssessment(assessmentSample);
assert.equal(mixed.primary,'choppy');assert.match(mixed.title,/缩量.*小盘相对偏强/);
assert.match(mixed.opposing.join('；'),/超过3%/);assert.equal(JSON.stringify(assessmentSample),preserved);
assert.deepEqual(api.marketAssessment({...assessmentSample,macro_score:0}),api.marketAssessment({...assessmentSample,macro_score:100}));
assert.equal(api.marketAssessment(null),null);
const invalid=structuredClone(assessmentSample);invalid.evidence.indices.large.ma20=null;assert.equal(api.marketAssessment(invalid),null);
for(const value of [-1,NaN]) {const x=structuredClone(assessmentSample);x.evidence.indices.large.volume_ratio=value;assert.equal(api.marketAssessment(x),null);}
const zeroVolume=structuredClone(assessmentSample);zeroVolume.evidence.indices.large.volume_ratio=0;assert.ok(api.marketAssessment(zeroVolume));
const splitVolume=structuredClone(assessmentSample);splitVolume.evidence.indices.large.volume_ratio=1.3;assert.match(api.marketAssessment(splitVolume).profile,/量能分化/);
function typical(key) {
 const x=structuredClone(assessmentSample),i=x.evidence.indices;
 const up={close:110,ma20:105,ma60:100,return20:.08,volume_ratio:1.3,trend:'up'};
 const down={close:90,ma20:95,ma60:100,return20:-.08,volume_ratio:1.3,trend:'down'};
 if(key==='broad'||key==='bear') {
  Object.assign(i.large,key==='broad'?up:down);Object.assign(i.small,key==='broad'?up:down);
  Object.assign(x.evidence.breadth,{advancing_ratio:key==='broad'?.8:.15,declining_ratio:key==='bear'?.8:.15});
 } else if(key==='index') {Object.assign(i.large,up);Object.assign(i.small,down);Object.assign(x.evidence.breadth,{advancing_ratio:.3,declining_ratio:.65});}
 else if(key==='hot_money') {Object.assign(i.large,down);Object.assign(i.small,up);Object.assign(x.evidence.breadth,{advancing_ratio:.75,declining_ratio:.2});}
 return x;
}
for(const key of ['broad','bear','index','hot_money','choppy']) {
 const x=typical(key);assert.equal(api.marketAssessment(x).primary,key,'软证据典型状态 '+key);if(key!=='choppy')x.classification={candidate:key,candidates:[key],reasons:[],missing:[]};
 const result=api.marketAssessment(x);assert.equal(result.primary,key);assert.ok(result.response&&result.period&&result.quality);
}
// 微小跨线仅连续改变支持度，不让整份有效证据消失。
for(const boundary of [.03,.8,1.1]) {
 const x=structuredClone(assessmentSample),y=structuredClone(assessmentSample);
 const field=boundary===.03?'return20':'volume_ratio';x.evidence.indices.small[field]=boundary-1e-7;y.evidence.indices.small[field]=boundary+1e-7;
 const a=api.marketAssessment(x),b=api.marketAssessment(y);assert.ok(a.title&&b.title);
 for(const key of Object.keys(a.scores))assert.ok(Math.abs(a.scores[key]-b.scores[key])<1e-4);
}
for(const boundary of [.55,.6]) {
 const x=structuredClone(assessmentSample),y=structuredClone(assessmentSample);
 x.evidence.breadth.advancing_ratio=boundary-1e-7;y.evidence.breadth.advancing_ratio=boundary+1e-7;
 for(const key of Object.keys(mixed.scores))assert.ok(Math.abs(api.marketAssessment(x).scores[key]-api.marketAssessment(y).scores[key])<1e-4);
}
// 中性方向、极强量能与单边广度构造两类支持完全并列，必须显示混合而非按数组顺序取首项。
const tied=structuredClone(assessmentSample);
for(const i of Object.values(tied.evidence.indices))Object.assign(i,{close:100,ma20:100,ma60:100,return20:0,volume_ratio:1.4});
Object.assign(tied.evidence.breadth,{advancing_ratio:.8,declining_ratio:.1});
const tie=api.marketAssessment(tied);assert.equal(tie.primary,null);assert.ok(tie.leaders.length>1);assert.match(tie.title,/混合倾向/);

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
 assert.match(doc.getElementById('__market-candidate').textContent,/当前判断.*鸡肋/);
 assert.match(doc.getElementById('__market-response').textContent,/休息|轻仓|先观察/);
 assert.match(doc.getElementById('__market-period').textContent,/等待/);
 assert.match(doc.getElementById('__market-reason').textContent,/判断依据.*0\.37.*1\.69/);
 assert.match(doc.getElementById('__market-missing').textContent,/严格条件核验/);
 assert.equal(view.state.value.status,'undetermined');
 assert.equal(view.state.value.classification.candidate,null);
 const button = doc.getElementById('__market-confirm');
 assert.equal(button.disabled,false);
 doc.getElementById('__market-confirm-category').value='choppy';
 await button.listeners.click[0]();
 assert.equal(view.confirmations.state.items.market.category,'choppy');
 assert.match(doc.getElementById('__market-confirm-state').textContent,/个人确认.*鸡肋/);
 assert.match(doc.getElementById('__market-candidate').textContent,/当前判断.*鸡肋/);
 assert.equal(view.state.value.classification.candidate,null,'个人确认不能改写严格模型结果');
 offline = true; await view.refresh(true);
 assert.match(doc.getElementById('__market-candidate').textContent,/历史参考.*需复核/);
 assert.equal(button.disabled,true);
 assert.match(doc.getElementById('__market-response').textContent,/等待最新合格证据/);
 assert.doesNotMatch(doc.getElementById('__market-response').textContent,/积极参与|提高仓位/);
 offline = false;
 const growing = structuredClone(pending);
 growing.evidence.indices.small.return20=.044510087;growing.evidence.indices.small.volume_ratio=.78166158;
 const gb=growing.evidence.breadth;gb.advancing=Math.floor(gb.valid*.49);gb.declining=gb.valid-gb.advancing-gb.unchanged;gb.advancing_ratio=gb.advancing/gb.valid;gb.declining_ratio=gb.declining/gb.valid;
 payload=signed(growing);await view.refresh(true);
 assert.match(doc.getElementById('__market-candidate').textContent,/当前判断.*鸡肋/);
 assert.match(doc.getElementById('__market-response').textContent,/休息|轻仓/);
 assert.match(doc.getElementById('__market-period').textContent,/等待/);
 assert.match(doc.getElementById('__market-missing').textContent,/超过3%/);
 assert.equal(button.disabled,true,'新软倾向不能扩大原个人确认权限');
 assert.equal(button.hidden,true,'没有原授权候选时隐藏无选项确认入口');
 assert.equal(view.state.value.classification.candidate,null);
 for (const change of [x=>x.evidence.indices.small.volume_ratio=1,x=>x.evidence.indices.small.return20=.031,
  x=>x.evidence.indices.small.close=x.evidence.indices.small.ma20*1.031,
  x=>{const i=x.evidence.indices.small;i.ma20=i.close*1.01;i.ma60=i.ma20*1.01;i.return20=-.01;i.trend='down';}]) {
  const other = structuredClone(pending); change(other); payload = signed(other);
  await view.refresh(true);
  assert.match(doc.getElementById('__market-candidate').textContent,/当前判断/);
  assert.doesNotMatch(doc.getElementById('__market-candidate').textContent,/待判定/);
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
  assert.match(doc.getElementById('__market-response').textContent,/积极参与/);assert.match(doc.getElementById('__market-period').textContent,/中长线/);
  assert.match(doc.getElementById('__market-status').textContent,/2026-12-15/);assert.match(doc.getElementById('__market-evidence').textContent,/覆盖率/);
  await view.refresh();assert.equal(requests,1);assert.equal(doc.getElementById('keep-input'),input);assert.equal(input.value,'untouched');
  offline=true;await view.refresh(true);assert.match(doc.getElementById('__market-status').textContent,/历史参考/);assert.equal(view.state.value.snapshot_id,fixture.snapshot_id);
  assert.match(doc.getElementById('__market-response').textContent,/等待最新合格证据/);assert.doesNotMatch(doc.getElementById('__market-response').textContent,/积极参与|提高仓位/);
  assert.match(doc.getElementById('__market-period').textContent,/待当前行情更新/);assert.doesNotMatch(doc.getElementById('__market-period').textContent,/中长线/);
  offline=false;await view.refresh(true);assert.doesNotMatch(doc.getElementById('__market-status').textContent,/来源更新失败/);
  await view.confirmations.save('market',{snapshot_id:fixture.snapshot_id,as_of:fixture.as_of,confirmed_at:new Date(clock).toISOString(),category:'broad'});view.render();assert.match(doc.getElementById('__market-confirm-state').textContent,/个人确认/);
  clock=Date.parse('2026-12-16T18:10:00+08:00');view.render();assert.match(doc.getElementById('__market-confirm-state').textContent,/需复核/);
  assert.match(doc.getElementById('__market-response').textContent,/等待最新合格证据/);assert.doesNotMatch(doc.getElementById('__market-response').textContent,/积极参与|提高仓位/);
  assert.match(doc.getElementById('__market-period').textContent,/待当前行情更新/);
  owner='bob';view.render();assert.equal(Object.keys(view.confirmations.state.items).length,0);
 }
 const doc=createDoc('/legacy/my.html');let owner='alice',clock=initial,items={},revision=0;
 const target={schema_version:2,kind:'touzi-price-target-v2',code:'600989',status:'ok',as_of:'2026-12-15',built_at:'2026-12-15T18:00:00+08:00',snapshot_id:'a'.repeat(64),target_price:12,reference_price:10,high_date:null,window_start:'2026-09-23',window_end:'2026-12-15',method:'trend-60-log-20-60-v1',basis:'qfq-normalized-to-close',quote_at:'2026-12-15T16:15:00+08:00',errors:[],scenarios:[{horizon:20,price:11,low:10.5,high:11.5},{horizon:60,price:12,low:11,high:13}],model:{sample_days:60,slope_daily:.003,volatility_daily:.02,anchor_price:10,ma20:9.5,ma60:9,invalidation_price:9.5},plan_available:true,plan_errors:[]};
 function applyModel() { target.scenarios=[20,60].map(horizon=>{const center=target.model.anchor_price*Math.exp(target.model.slope_daily*horizon),width=target.model.volatility_daily*Math.sqrt(horizon),cent=x=>Math.round(x*100)/100;return {horizon,price:cent(center),low:cent(center*Math.exp(-width)),high:cent(center*Math.exp(width))};});target.target_price=target.scenarios[1].price; }
 target.model.slope_daily=Math.log(1.1)/20;applyModel();
 let rows=[{'买入价':9,'股数':1000}], feeKey='default';
 const fees={buy:x=>Math.max(5,x*.00025)+x*.00001,sell:x=>Math.max(5,x*.00025)+x*.00051,key:'default'};
 const fetcher=async(url,init)=>{if(url==='/api/research-confirmations'){if(init.method==='PUT'){const body=JSON.parse(init.body);items=body.items;revision++;}return Response.json({revision,items},{headers:{'X-Research-Actor':'a'.repeat(64)}});}return Response.json(target);};
 const view=create(doc,{path:'/legacy/my.html',cloud:true,owner:()=>owner,now:()=>clock,calendar,fetch:fetcher,quoteFresh:()=>clock===initial,exitPlan:(code,scenarios)=>api.buildPriceExitPlan(code,rows,scenarios,{...fees,key:feeKey})});
 await view.refresh();await view.selectPrice('600989');assert.match(doc.getElementById('__price-value').textContent,/20日.*11.00.*60日.*13.31/);
 assert.match(doc.getElementById('__price-exit-table').textContent,/500 股/);assert.match(doc.getElementById('__price-profit').textContent,/扣费后净盈利/);
 assert.match(doc.getElementById('__price-reference').textContent,/未经回测验证/);assert.match(doc.getElementById('__price-invalidation').textContent,/9.50/);
 assert.equal(doc.getElementById('__price-confirm').disabled,false);
 doc.getElementById('__price-confirm').dispatch('click');await new Promise(resolve=>setTimeout(resolve,0));
 assert.equal(items['price:600989'].exit_plan.first_shares,500);assert.equal(items['price:600989'].exit_plan.final_shares,500);
 assert.match(doc.getElementById('__price-saved').textContent,/11.00.*500 股.*13.31.*500 股/);
 rows=[{'买入价':9,'股数':800}];view.render();assert.match(doc.getElementById('__price-saved').textContent,/需复核/);
 rows=[{'买入价':9,'股数':1000}];feeKey='changed';view.render();assert.match(doc.getElementById('__price-saved').textContent,/需复核/);feeKey='default';
 // 旧版单价可以读取，但绝不冒充新模型或完整退出计划。
 await view.confirmations.save('price:600989',{snapshot_id:target.snapshot_id,as_of:target.as_of,confirmed_at:new Date(clock).toISOString(),code:target.code,target_price:12});view.render();assert.match(doc.getElementById('__price-saved').textContent,/旧版历史参考.*12.00.*不是预测/);
 target.model.slope_daily=Math.log(1.2)/20;applyModel();target.snapshot_id='b'.repeat(64);await view.selectPrice('600989');assert.match(doc.getElementById('__price-saved').textContent,/12.00.*需重新测算/);
 rows=[{'买入价':12,'股数':1000}];view.render();assert.match(doc.getElementById('__price-value').textContent,/17.28/);assert.equal(doc.getElementById('__price-confirm').disabled,true);assert.match(doc.getElementById('__price-profit').textContent,/至少一档扣费后不盈利/);
 rows=[];view.render();assert.equal(doc.getElementById('__price-confirm').disabled,true);assert.match(doc.getElementById('__price-exit-table').textContent,/待核验/);assert.match(doc.getElementById('__price-profit').textContent,/待补录/);
 rows=[{'买入价':9,'股数':1000}];
 target.plan_available=false;target.plan_errors=['未形成上升排列'];target.model.ma20=10.1;target.model.invalidation_price=10.1;await view.selectPrice('600989');assert.equal(doc.getElementById('__price-confirm').disabled,true);assert.match(doc.getElementById('__price-profit').textContent,/暂无可用.*未形成上升排列/);
 target.plan_available=true;target.plan_errors=[];target.model.ma20=9.5;target.model.invalidation_price=9.5;await view.selectPrice('600989');
 const selectedBefore=view.state.priceCode;
 await view.loadHoldingPrices(['600989','600989','invalid']);
 assert.equal(view.priceReference('600989').fresh,true);assert.equal(view.priceReference('600989').value.code,'600989');
 assert.equal(view.state.priceCode,selectedBefore,'后台持仓情景不能切换用户正在查看的股票');
 assert.ok(view.priceReference('600989').plan.stages.length===2);
 await view.loadHoldingPrices(['000538']);assert.equal(view.priceReference('000538').fresh,false);
 assert.ok(view.priceReference('000538').error,'后台情景代码不一致必须拒绝，不能借用另一股票的止盈价');
 assert.equal(view.state.priceCode,selectedBefore);
 const baseline=structuredClone(target);
 for(const change of [x=>x.scenarios[0].low=null,x=>x.scenarios[0].low=99,x=>x.model.volatility_daily=-1,x=>x.plan_available=false,x=>x.schema_version=1,x=>x.scenarios[1].horizon=20,x=>{x.scenarios[0].price=500;x.scenarios[0].low=490;x.scenarios[0].high=510;}]){
  Object.assign(target,structuredClone(baseline));change(target);await view.selectPrice('600989');assert.match(doc.getElementById('__price-value').textContent,/历史情景/);assert.equal(doc.getElementById('__price-confirm').disabled,true);assert.equal(view.priceReference('600989').fresh,false);
 }
 Object.assign(target,baseline);await view.selectPrice('600989');
 clock=initial+60000;view.render();assert.match(doc.getElementById('__price-value').textContent,/历史情景/,'行情过期时仅显示历史情景');assert.equal(doc.getElementById('__price-confirm').disabled,true);assert.equal(doc.getElementById('__price-exit-table').textContent,'');clock=initial;
 target.status='unavailable';target.errors=['历史不足60日'];target.target_price=null;await view.selectPrice('600989');assert.match(doc.getElementById('__price-value').textContent,/历史情景/);assert.match(doc.getElementById('__price-reason').textContent,/历史不足/);assert.equal(doc.getElementById('__price-confirm').disabled,true);assert.equal(view.priceReference('600989').fresh,false);assert.ok(view.priceReference('600989').value,'失败保留同股历史情景，不能再当可执行计划');
 owner=null;view.render();assert.equal(Object.keys(view.confirmations.state.items).length,0);
 const safeButton=doc.createElement('button');safeButton.setAttribute('data-reference-code','000538');doc.querySelector('main').appendChild(safeButton);
 doc.querySelector('main').dispatch('click',{target:safeButton});assert.equal(view.state.priceCode,'000538');
 safeButton.setAttribute('data-reference-code',"600989');alert(1);//");doc.querySelector('main').dispatch('click',{target:safeButton});assert.equal(view.state.priceCode,'000538');
 console.log(label+': market evidence, source failures, ownership, frozen price and unavailable states passed');
}
const actorFactories=[api.createMarketResearch];
const exitFactories=[api.buildPriceExitPlan];
await exercise(api.createMarketResearch,'module');
for(const runtime of browserTestRuntimes(import.meta.url)){
 const context={module:{exports:{}},window:{},console,Date,TextEncoder,TextDecoder,AbortSignal,Response,crypto:webcrypto};
 runInNewContext(readFileSync(runtime.file,'utf8'),context);
 actorFactories.push(context.module.exports.createMarketResearch);
 exitFactories.push(context.module.exports.buildPriceExitPlan);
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

// 小额交易每档独立最低佣金，批次成本分摊后合计守恒；不能拆卖不足一手的余股。
for(const build of exitFactories){
 const fees={buy:x=>Math.max(5,x*.00025)+x*.00001,sell:x=>Math.max(5,x*.00025)+x*.00051,key:'default'};
 const scenarios=[{price:11},{price:12}];
 const plan=build('600989',[{'买入价':10,'股数':400}],scenarios,fees);
 assert.equal(plan.available,true);assert.equal(plan.stages[0].shares,200);assert.equal(plan.stages[1].shares,200);
 assert.equal(plan.stages[0].sell_fee,6.12);assert.equal(plan.stages[1].sell_fee,6.22);assert.equal(plan.net_total,582.62);
 assert.equal(Math.round((plan.stages[0].allocated_cost+plan.stages[1].allocated_cost)*100),400504);
 assert.equal(build('600989',[{'买入价':10,'股数':100}],scenarios,fees).available,false);
 const odd=build('600989',[{'买入价':10,'股数':550}],scenarios,fees);assert.equal(odd.stages[0].shares,200);assert.equal(odd.stages[1].shares,350);
 assert.equal(build('688001',[{'买入价':10,'股数':300}],scenarios,fees).available,false);
 assert.equal(build('688001',[{'买入价':10,'股数':500}],scenarios,fees).stages[0].shares,250);
 const lots=build('600989',[{'买入价':9,'股数':200},{'买入价':10,'股数':200}],scenarios,fees);
 assert.equal(lots.cost_basis,3810.04);assert.equal(lots.net_total,777.62);
 for(const rows of [[],[{'买入价':null,'股数':400}],[{'买入价':10,'股数':null}],[{'买入价':10,'股数':400.5}]]) assert.equal(build('600989',rows,scenarios,fees).available,null);
 assert.equal(build('600989',[{'买入价':12,'股数':400}],scenarios,fees).available,false);
}

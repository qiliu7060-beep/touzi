import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { webcrypto, createHash } from 'node:crypto';
import { browserTestRuntimes } from './browser-test-runtime.mjs';
const helper = new URL('../lib/investment-browser.mjs', import.meta.url);
const api = await import(existsSync(helper) ? helper.href : new URL('../../scripts/investment-browser.mjs', import.meta.url).href);
const fixture = JSON.parse(readFileSync(new URL('./macro-context-fixture.json', import.meta.url), 'utf8'));
const calendar = fixture.trading_calendar;
assert.equal(api.formatInvestmentTime('2026-11-17T04:40:17.270984+08:00'), '2026-11-17 04:40:17');
assert.equal(api.formatInvestmentTime('2026-11-16T20:40:17.270Z'), '2026-11-17 04:40:17');
assert.equal(api.formatInvestmentTime('invalid'), '未知');
const initial = Date.parse('2026-11-16T18:00:00+08:00');
function signed(value) { value.snapshot_id = createHash('sha256').update(api.canonicalInvestmentContext(value)).digest('hex'); return value; }
assert.equal((await api.validateInvestmentContext(fixture, initial, calendar, webcrypto)).fresh, true);
assert.equal(api.investmentContextProjection(fixture).schema_version, 1);
assert.equal(api.validateInvestment(api.investmentContextProjection(fixture), initial, calendar).fresh, true);
for (const mutate of [
  x => delete x.macro.rules.cpi,
  x => x.macro.score++,
  x => x.macro.inputs.cpi.fetch_status = 'fallback',
  x => x.macro.inputs.cpi.source = 'https://attacker.example',
  x => x.macro.inputs.cpi.observation_date = '2026-11-31',
  x => x.macro.inputs.cpi.fetched_at = '2026-11-17T19:00:00+08:00',
  x => x.macro.inputs.cpi.fetched_at = '2026-11-16T17:58:00',
  x => x.macro.inputs.cpi.release_at = '2026-11-17T18:00:00+08:00',
  x => x.bond.yield_pct++,
  x => x.macro.inputs.private_holdings = {},
]) { const bad = structuredClone(fixture); mutate(bad); await assert.rejects(api.validateInvestmentContext(signed(bad), initial, calendar, webcrypto)); }
// Date.parse会把非法日期及24:00规范化，新v2必须与Python拒绝同一坏时间。
for (const [observed, fetched] of [
  ['2026-02-28', '2026-02-30T17:58:00+08:00'],
  ['2026-10-31', '2026-11-15T24:00:00+08:00'],
]) {
  const bad = structuredClone(fixture);
  bad.macro.inputs.cpi.observation_date = observed; bad.macro.inputs.cpi.fetched_at = fetched;
  await assert.rejects(api.validateInvestmentContext(signed(bad), initial, calendar, webcrypto));
}
const normalizedBuild = structuredClone(fixture);
normalizedBuild.built_at = normalizedBuild.macro.computed_at = '2026-11-15T24:00:00+08:00';
for (const input of Object.values(normalizedBuild.macro.inputs)) input.fetched_at = '2026-11-15T17:58:00+08:00';
normalizedBuild.bond.fetched_at = normalizedBuild.macro.inputs.cn_bond_10y.fetched_at;
await assert.rejects(api.validateInvestmentContext(signed(normalizedBuild), initial, calendar, webcrypto));
const tampered = structuredClone(fixture); tampered.macro.regime = 'tampered';
await assert.rejects(api.validateInvestmentContext(tampered, initial, calendar, webcrypto));
const oldInput = structuredClone(fixture); oldInput.macro.inputs.cpi.fetched_at = '2026-11-10T17:58:00+08:00';
assert.equal((await api.validateInvestmentContext(signed(oldInput), initial, calendar, webcrypto)).fresh, false, '新的computed_at不能复活旧抓取证据');
const exponent = structuredClone(fixture); exponent.macro.inputs.cpi.value = 1e-7;
assert.equal((await api.validateInvestmentContext(signed(exponent), initial, calendar, webcrypto)).fresh, true);
for (const status of [301,302,303,307,308,404,500]) await assert.rejects(api.readInvestmentResponse(new Response(null, { status })));
await assert.rejects(api.readInvestmentResponse(new Response('x'.repeat(65537))));
await assert.rejects(api.readInvestmentResponse(new Response('{bad json')));
await assert.rejects(api.readInvestmentResponse(new Response(new Uint8Array([255,254]))));

// 复用项目浏览器测试的轻量DOM语义，真实节点身份和文本赋值不依赖公网。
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
function page(path = '/live/index.html', marked = false) {
  const marker = key => marked ? ' data-macro-card="' + key + '"' : '';
  return new Document('<main><div class="grid5">'
    + '<div class="card"' + marker('score') + '><div class="kv"><b>宏观背景分</b><span>旧状态</span></div><div class="big">48.5</div></div>'
    + '<div class="card"' + marker('position') + '><div class="kv"><b>目标仓位</b><span>旧仓位</span></div><div class="big">55%</div></div>'
    + '<div class="card"' + marker('computed_at') + '><div class="kv"><b>决策时点</b><span>旧日期</span></div><div class="big">2026-10-12</div></div>'
    + '<div class="card"><div class="kv"><b>我的持仓浮动盈亏</b></div><input id="private-input" value="123"></div></div>'
    + '<div id="sec-macro"' + (/report/.test(path) ? ' data-macro-history="true"' : '') + '><h2>宏观背景分与目标仓位</h2><div class="card">旧五模块解释</div></div>'
    + '<div id="sec-freshness"><table><tr><td>2026-10-12历史输入</td></tr></table></div>'
    + '<div class="card"><h3>数据新鲜度</h3><p>十类历史数据统计</p><p>宏观本质上不可能实时，不要指望它变快。<a href="data.html">详情</a></p></div>'
    + '<div id="sec-policy">历史政策内容</div></main>', path);
}
function liquidityFixture() { return JSON.parse(readFileSync(new URL('./macro-liquidity-fixture.json',import.meta.url),'utf8')); }
const liquidity=liquidityFixture();
assert.equal((await api.validateInvestmentContext(liquidity,initial,calendar,webcrypto)).fresh,true);
for(const change of [x=>{delete x.macro.inputs.money_m1;},x=>{x.macro.rules.domestic.detail.sub_scores.m1=99;},x=>{x.formula_version='touzi-macro-v1';}]) {
  const bad=structuredClone(liquidity);change(bad);await assert.rejects(api.validateInvestmentContext(signed(bad),initial,calendar,webcrypto));
}
async function exercise(create, label) {
  for (const marked of [false, true]) {
    const doc = page('/live/macro.html', marked); let clock = initial, requests = 0, fail = false, payload = structuredClone(fixture);
    const calls = [];
    const controller = create(doc, { path: doc.location.pathname, cloud: label.includes('cloud'), calendar, now: () => clock, crypto: webcrypto,
      fetch: async (url, init) => { requests++; calls.push({ url, init }); if (fail) throw Error('offline'); return Response.json(payload); } });
    const score = doc.querySelector('[data-macro-card="score"] .big');
    assert.equal(score.textContent, '待核验', label + ':初始旧分不能冒充当前值');
    const privateInput = doc.getElementById('private-input'); const amount = doc.getElementById('__investment-amount'); amount.value = '3000';
    await controller.refresh();
    assert.equal(requests, 1, label + ':三处只共享一次请求');
    assert.equal(score.textContent, '55.55');
    assert.equal(doc.querySelector('[data-macro-card="position"] .big').textContent, '64.1%');
    assert.equal(doc.querySelector('[data-macro-card="computed_at"] .big').textContent, api.formatInvestmentTime(fixture.macro.computed_at));
    assert.equal(doc.querySelector('[data-macro-card="computed_at"] .big').getAttribute('title'), fixture.macro.computed_at);
    assert.match(doc.querySelector('[data-macro-card="computed_at"] .kv b').textContent, /北京时间/);
    assert.equal(doc.querySelectorAll('#__macro-card-style').length, 1);
    assert.match(doc.getElementById('__investment-result').textContent, /1923.00元/);
    assert.equal(doc.getElementById('__investment-amount'), amount);
    assert.equal(doc.getElementById('private-input'), privateInput);
    assert.equal(doc.getElementById('sec-policy').textContent, '历史政策内容');
    assert.equal(doc.querySelectorAll('[data-macro-live-details]').length, 1);
    assert.equal(doc.querySelectorAll('[data-macro-rule]').length, 6);
    assert.match(doc.querySelector('[data-macro-input="cpi"]').textContent, /观测期 2026-10-31/);
    assert.match(doc.querySelector('[data-macro-input="cpi"]').textContent, /官方披露 未知/);
    assert.match(doc.querySelector('[data-macro-input="cpi"]').textContent, /更新频率 月度/);
    assert.match(doc.querySelector('[data-macro-input="gdp"]').textContent, /更新频率 季度/);
    assert.match(doc.querySelector('[data-macro-input="cn_bond_10y"]').textContent, /各源市场交易日/);
    assert.match(doc.querySelector('[data-macro-input="cpi"]').textContent, /未知（来源未提供）/);
    const disclosure = doc.querySelector('[data-macro-sources]'); disclosure.open = true;
    await controller.refresh(); assert.equal(requests, 1, '五分钟节流');
    assert.equal(controller.state.lastSuccess,clock);
    // 来源再次成功返回原观测值，真实取数/计算时间可以推进，不能伪装为新观测或归零。
    clock += 30000; payload = structuredClone(fixture);
    payload.built_at = payload.macro.computed_at = '2026-11-16T18:00:30+08:00';
    for (const input of Object.values(payload.macro.inputs)) input.fetched_at = '2026-11-16T18:00:20+08:00';
    payload.bond.fetched_at = payload.macro.inputs.cn_bond_10y.fetched_at; signed(payload);
    await controller.refresh(true);
    assert.equal(score.textContent, '55.55');
    assert.equal(controller.state.value.macro.inputs.cpi.observation_date, fixture.macro.inputs.cpi.observation_date);
    const cpiSource = doc.querySelector('[data-macro-input="cpi"]').textContent;
    assert.match(cpiSource, /观测期 2026-10-31/); assert.match(cpiSource, /18:00:20/);
    assert.doesNotMatch(cpiSource, /观测期 2026-11-16/);
    const retainedSnapshot = controller.state.value.snapshot_id;
    const successBeforeFailure=controller.state.lastSuccess;clock+=1000;
    fail = true; await controller.refresh(true);
    assert.equal(controller.state.lastSuccess,successBeforeFailure,'失败不能变成最近检查成功');
    assert.equal(controller.state.lastAttempt,clock);
    assert.equal(score.textContent, '55.55'); assert.equal(controller.state.status, 'historical');
    assert.match(doc.querySelector('[data-macro-card="score"] .kv span').textContent, /历史参考/);
    assert.match(doc.getElementById('__investment-result').textContent, /历史示例/);
    assert.equal(disclosure.open, true);
    fail = false; payload = signed({ ...structuredClone(fixture), built_at: '2026-11-16T17:59:00+08:00', macro: { ...structuredClone(fixture.macro), computed_at: '2026-11-16T17:59:00+08:00' } });
    await controller.refresh(true); assert.equal(controller.state.status, 'historical'); assert.equal(controller.state.value.snapshot_id, retainedSnapshot);
    payload = structuredClone(controller.state.value); payload.macro.rules.cpi.explain = '<img src=x onerror=alert(1)>'; signed(payload);
    payload.built_at = '2026-11-16T18:01:00+08:00'; payload.macro.computed_at = payload.built_at; signed(payload); clock += 60000;
    await controller.refresh(true); assert.equal(controller.state.status, 'ok');
    assert.equal(controller.state.lastSuccess,clock,'合法新版本恢复后推进成功时间');
    assert.equal(doc.querySelector('img'), null, '外部解释只写textContent');
    assert.match(doc.querySelector('[data-macro-rule="cpi"]').textContent, /<img src=x/);
    assert.equal(disclosure.open, true);
    const beforeHide = requests; doc.hidden = true; controller.invalidate(); await controller.refresh(); assert.equal(requests, beforeHide);
    doc.hidden = false; await controller.refresh(); assert.equal(requests, beforeHide + 1, '恢复补查');
    assert.equal(amount.value, '3000');
    clock = Date.parse('2026-11-20T18:00:00+08:00'); controller.render(); assert.equal(controller.state.status, 'historical');
    assert.match(doc.getElementById('__investment-status').textContent, /暂停当前自动建议/);
    assert.ok(calls.every(call => call.init.redirect === 'manual' && call.init.cache === 'no-store'));
    assert.ok(calls.every(call => label.includes('cloud') ? call.url === '/api/investment/context' : call.url.endsWith('/investment-context-v2.json')));
    const newDoc=page('/live/macro.html',marked);
    const newController=create(newDoc,{path:newDoc.location.pathname,calendar,now:()=>initial,crypto:webcrypto,fetch:async()=>Response.json(liquidity)});
    await newController.refresh();assert.equal(newController.state.status,'ok');
    const domestic=newDoc.querySelector('[data-macro-rule="domestic"]');
    assert.equal(domestic.hidden,false);assert.match(domestic.textContent,/M1增长动能/);assert.match(domestic.textContent,/M2增长动能/);assert.match(domestic.textContent,/20.0%/);
    assert.match(newDoc.querySelector('[data-macro-input="money_m1"]').textContent,/东方财富/);
    assert.match(newDoc.querySelector('[data-macro-input="money_m1"]').textContent,/更新频率 月度/);
    assert.match(newDoc.querySelector('[data-macro-input="money_m2"]').textContent,/更新频率 月度/);
    assert.match(newDoc.querySelector('[data-macro-input="cn_policy_rate"]').textContent,/日度操作公告，利率调整按事件/);
    assert.match(newDoc.querySelector('[data-macro-input="cn_reserve_ratio"]').textContent,/更新频率 事件更新/);

  }
}
await exercise(api.createMacroEnvironment, 'module');
// 两套真实运行时从同步生成块中导出相同controller，不能只测试独立helper。
for (const runtime of browserTestRuntimes(import.meta.url)) {
  const context = { module: { exports: {} }, window: { __SITE__: {} }, TextEncoder, TextDecoder, Response, AbortSignal, crypto: webcrypto };
  runInNewContext(readFileSync(runtime.file, 'utf8'), context);
  assert.equal(typeof context.module.exports.createMacroEnvironment, 'function', '同步runtime必须包含v2控制器');
  await exercise(context.module.exports.createMacroEnvironment, runtime.cloud ? 'cloud runtime' : 'static runtime');
}
// 多次隐藏/恢复与在途请求交错时，补查只消费一次，不能留下强制重复请求。
const resumeDoc = page(); let resumeRequests = 0, completeFirst;
const resumeController = api.createMacroEnvironment(resumeDoc, { calendar, now: () => initial, crypto: webcrypto,
  fetch: async () => { resumeRequests++; if (resumeRequests === 1) return new Promise(resolve => { completeFirst = resolve; }); return Response.json(fixture); } });
const firstFlight = resumeController.refresh();
resumeDoc.hidden = true; resumeDoc.hidden = false; resumeController.invalidate(); await resumeController.refresh();
resumeDoc.hidden = true; completeFirst(Response.json(fixture)); await firstFlight;
resumeDoc.hidden = false; resumeController.invalidate(); await resumeController.refresh();
await resumeController.refresh(); assert.equal(resumeRequests, 2, '恢复补查后不能因旧forcePending再请求一次');
const homeDoc = page('/live/index.html');
const oldHomeStats = homeDoc.querySelectorAll('main .card h3').find(node => node.textContent === '数据新鲜度').parentNode.querySelector('p');
const homeController = api.createMacroEnvironment(homeDoc, { path: homeDoc.location.pathname, calendar, now: () => initial, fetch: async () => Response.json(fixture), crypto: webcrypto });
const homeCopy = homeDoc.querySelector('[data-macro-freshness-copy]');
assert.match(homeCopy.textContent, /每五分钟读取统一宏观已发布批次/);
assert.match(homeCopy.textContent, /本页读取成功不代表后台重新检查了全部来源/);
assert.match(homeCopy.textContent, /新数据发布后可重新评分/);
assert.doesNotMatch(homeCopy.textContent, /不可能实时|不要指望/);
assert.equal(homeCopy.querySelector('a').getAttribute('href'), 'data.html');
assert.equal(oldHomeStats.textContent, '十类历史数据统计', '只更新对应说明段，不改旧统计');
homeController.render(); assert.equal(homeDoc.querySelector('[data-macro-freshness-copy]'), homeCopy, '不重复替换段落');
const historyDoc = page('/live/report.html');
api.createMacroEnvironment(historyDoc, { path: historyDoc.location.pathname, calendar, now: () => initial, fetch: async () => Response.json(fixture), crypto: webcrypto });
assert.equal(historyDoc.getElementById('sec-macro').textContent, '宏观背景分与目标仓位旧五模块解释', '完整历史报告不能被当前宏观覆盖');
assert.equal(historyDoc.querySelector('[data-macro-freshness-copy]'), null, '历史报告原说明不接管');
const dataDoc = page('/live/data.html');
const dataController = api.createMacroEnvironment(dataDoc, { path: dataDoc.location.pathname, calendar, now: () => initial, fetch: async () => Response.json(fixture), crypto: webcrypto });
await dataController.refresh();
assert.match(dataDoc.getElementById('sec-freshness').textContent, /历史发布快照/);
assert.match(dataDoc.getElementById('sec-freshness').textContent, /2026-10-12历史输入/);
assert.match(dataDoc.querySelector('[data-macro-input="cpi"]').textContent, /实际获取/);
const heldFixture=JSON.parse(readFileSync(new URL('./macro-liquidity-fixture.json',import.meta.url),'utf8'));
heldFixture.score_basis={schema_version:1,policy:'unchanged-inputs-v1',components:{domestic_reserve_ratio:{raw_id:'a'.repeat(64),config_id:'b'.repeat(64),formula_version:'domestic-reserve-clock-v1',scoring_as_of:'2026-11-13',accepted_at:'2026-11-13T18:00:00+08:00',status:'held'}}};
signed(heldFixture);
const heldDoc=page('/live/macro.html');
const heldController=api.createMacroEnvironment(heldDoc,{path:heldDoc.location.pathname,calendar,now:()=>initial,fetch:async()=>Response.json(heldFixture),crypto:webcrypto});
await heldController.refresh();
assert.match(heldDoc.querySelector('[data-macro-live-details]').textContent,/原始数据未变，保持原评分依据/);
assert.match(heldDoc.querySelector('[data-macro-live-details]').textContent,/评分依据日 2026-11-13/);
assert.match(heldDoc.querySelector('[data-macro-input="cn_reserve_ratio"]').textContent,/实际获取/);
async function exerciseReport(create, label, marked = false) {
  const doc = page('/live/report.html', marked);
  const historical = doc.getElementById('sec-macro'), original = historical.textContent;
  let fail = false;
  const controller = create(doc, {path:doc.location.pathname, calendar, now:()=>initial, crypto:webcrypto,
    fetch:async()=>{if(fail)throw Error('offline');return Response.json(heldFixture);}});
  const block = doc.querySelector('[data-report-domestic]');
  assert.ok(block, label + ':旧报告无需重新生成即可挂载资金区块');
  assert.match(block.textContent,/国内资金待核验/);
  await controller.refresh();
  assert.equal(block.getAttribute('data-macro-snapshot'),heldFixture.snapshot_id);
  assert.match(block.textContent,new RegExp('当前批次宏观总分 '+heldFixture.macro.score.toFixed(2)));
  assert.match(block.textContent,/央行政策利率.*国内资金权重30%/);
  assert.match(block.textContent,/全面准备金率.*国内资金权重20%/);
  assert.match(block.textContent,/M1增长动能.*国内资金权重25%/);
  assert.match(block.textContent,/M2增长动能.*国内资金权重25%/);
  assert.match(block.textContent,/权重 20.0% · 总分贡献/);
  assert.match(block.textContent,/评分依据日 2026-11-13/);
  assert.match(block.textContent,/原始数据未变，保持原评分依据/);
  assert.match(block.textContent,/北向.*不推算净流入，不另计分/);
  for(const id of ['cn_policy_rate','cn_reserve_ratio','money_m1','money_m2']) {
    const input=heldFixture.macro.inputs[id];
    const text=block.querySelector('[data-report-domestic-input="'+id+'"]').textContent;
    assert.ok(text.includes(input.observation_date));assert.ok(text.includes(input.fetched_at));
  }
  const siblings=historical.parentNode.children;
  assert.equal(siblings[siblings.indexOf(historical)+1],block,'资金明细紧跟宏观区块、先于后续报告内容');
  assert.equal(historical.textContent,original,'原报告分数与日期保持');
  controller.render();controller.render();
  assert.equal(doc.querySelectorAll('[data-report-domestic]').length,1);
  fail=true;await controller.refresh(true);
  assert.equal(block.getAttribute('data-macro-status'),'historical');
  assert.equal(block.getAttribute('data-macro-snapshot'),heldFixture.snapshot_id);
  assert.match(block.textContent,/更新失败，保留原始日期/);
  assert.ok(block.textContent.includes(heldFixture.macro.inputs.money_m1.fetched_at));
  assert.equal(historical.textContent,original);
  const legacyDoc = page('/live/report.html', marked);
  const legacy = create(legacyDoc,{path:legacyDoc.location.pathname,calendar,now:()=>initial,crypto:webcrypto,fetch:async()=>Response.json(fixture)});
  await legacy.refresh();
  const legacyBlock = legacyDoc.querySelector('[data-report-domestic]');
  assert.match(legacyBlock.textContent,/该历史公式未覆盖国内资金及M1\/M2计分/);
  assert.equal(legacyBlock.querySelectorAll('[data-report-domestic-input]').length,0);
  assert.doesNotMatch(legacyBlock.textContent,/国内资金 0/);
  create(legacyDoc,{path:legacyDoc.location.pathname,calendar,now:()=>initial,crypto:webcrypto,fetch:async()=>Response.json(fixture)});
  assert.equal(legacyDoc.querySelectorAll('[data-report-domestic]').length,1,'再次挂载控制器也不能重复插入区块');
}
await exerciseReport(api.createMacroEnvironment,'module');
await exerciseReport(api.createMacroEnvironment,'module marked',true);
for(const runtime of browserTestRuntimes(import.meta.url)) {
  const context={module:{exports:{}},window:{__SITE__:{}},TextEncoder,TextDecoder,Response,AbortSignal,crypto:webcrypto};
  runInNewContext(readFileSync(runtime.file,'utf8'),context);
  await exerciseReport(context.module.exports.createMacroEnvironment,runtime.cloud?'cloud':'static');
}
console.log('Macro v2 digest, per-source freshness, old/new HTML, shared display, input retention, failure/recovery, XSS and dual-runtime contracts passed');

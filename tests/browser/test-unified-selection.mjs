import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { webcrypto, createHash } from 'node:crypto';
import { browserTestRuntimes } from './browser-test-runtime.mjs';
// 完整Sites工作区与独立Python仓库共用同一份测试。
const helper = new URL('../lib/close-browser.mjs', import.meta.url);
const { sortCloseIndex, validateCapitalAnalysis, closeCapitalEvidenceHTML, closeSelectionAction, createCloseReportView } = await import(existsSync(helper) ? helper.href : new URL('../../scripts/close-browser.mjs', import.meta.url).href);

const mixed = [
  {code:'000004',action:'观望',total:99}, {code:'000003',action:'建仓',total:50},
  {code:'000002',action:'建仓',total:50}, {code:'000001',action:'建仓',total:null},
  {code:'000006',action:'回避',total:100}, {code:'000005',action:'接近建仓',total:40},
  {code:'000008',action:'待核验',total:90}, {code:'000007',action:'候选',total:90},
];
const untouched = JSON.stringify(mixed);
assert.deepEqual(sortCloseIndex(mixed).map(item => item.code), ['000002','000003','000001','000005','000004','000006','000007','000008']);
assert.equal(JSON.stringify(mixed), untouched, '展示排序不能改写快照身份');

// 独立资金优先级不能跨过资格和基本面评级，旧索引仍兼容。
const fundRows = [
  {code:'000011',action:'建仓',total:78,capital_status:'ok',capital_score:40},
  {code:'000012',action:'建仓',total:76,capital_status:'ok',capital_score:70},
  {code:'000013',action:'观望',total:99,capital_status:'ok',capital_score:100},
  {code:'000014',action:'建仓',total:79,capital_status:'partial',capital_score:null},
  {code:'000015',action:'建仓',total:85,capital_status:'ok',capital_score:10},
];
assert.deepEqual(sortCloseIndex(fundRows).map(x=>x.code),['000015','000012','000011','000014','000013']);
const capitalDay='2026-10-23';
const capital=JSON.parse(readFileSync(new URL('./capital-ranking-fixture.json',import.meta.url),'utf8')).capital_analysis;
validateCapitalAnalysis({capital_analysis:capital},{capital_status:'ok',capital_score:capital.score},capitalDay);
assert.throws(()=>validateCapitalAnalysis({capital_analysis:{...capital,score:capital.score+1}},{capital_status:'ok',capital_score:capital.score+1},capitalDay),/资金/);
assert.throws(()=>validateCapitalAnalysis({capital_analysis:capital},{capital_status:'partial',capital_score:null},capitalDay),/资金/);
assert.throws(()=>validateCapitalAnalysis({capital_analysis:{...capital,evidence:{}}},{capital_status:'ok',capital_score:capital.score},capitalDay),/资金/);
assert.throws(()=>validateCapitalAnalysis({capital_analysis:capital},{capital_status:'ok',capital_score:capital.score},capitalDay,capitalDay+'T17:00:00+08:00'),/资金/);
const impossibleDisclosure=structuredClone(capital);impossibleDisclosure.evidence.households.rows[0].disclosed_at='2026-02-30';
assert.throws(()=>validateCapitalAnalysis({capital_analysis:impossibleDisclosure},{capital_status:'ok',capital_score:capital.score},capitalDay),/资金/);
assert.match(closeCapitalEvidenceHTML({capital_analysis:capital}),new RegExp(capital.score.toFixed(2)));
assert.match(closeCapitalEvidenceHTML({}),/历史评分未提供/);

// 测试用轻量DOM，解析真实生成的HTML并保留节点身份，不连接用户账户或真实行情。
class TextNode {
  constructor(value) { this.nodeType = 3; this.nodeValue = value; }
  get textContent() { return this.nodeValue; }
}
class Element {
  constructor(tag, attrs = {}) { this.nodeType = 1; this.tagName = tag.toUpperCase(); this.attrs = { ...attrs }; this.childNodes = []; this.style = {}; this.listeners = {}; this.checked = false; this._value = ''; }
  get classList() {
    return { add: (...names) => { this.className = [...new Set(this.className.split(' ').filter(Boolean).concat(names))].join(' '); },
      remove: (...names) => { this.className = this.className.split(' ').filter(name => !names.includes(name)).join(' '); },
      contains: name => this.className.split(' ').includes(name) };
  }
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

const date = '2026-10-23', quoteAt = date + 'T15:01:00+08:00', builtAt = date + 'T17:23:00+08:00';
const start = Date.parse('2026-10-26T10:00:00+08:00');
const calendar = JSON.parse(readFileSync(browserTestRuntimes(import.meta.url)[0].file, 'utf8').match(/const MARKET_CALENDAR = (.*);/)[1]);
const index = Array.from({ length: 1001 }, (_, offset) => ({ code: String(offset + 1).padStart(6, '0'), name: '虚拟企业' + (offset + 1),
  action: offset < 20 ? '建仓' : offset < 60 ? '接近建仓' : '观望', total: 90 - offset / 100,
  shard: `close-score-parts/${date}-abcdef-${Math.floor(offset / 100)}.json` }));
function entry(item) { return { ...item, price: 10, pe: 8, pb: 1, dy: 4, quote_ts: quoteAt,
  buy_checks: [...['total','quality','pe_percentile','pb_percentile','dividend_yield','pe_abs','graham','capex_to_profit'].map(key=>({key,label:key,hit:true,known:true,value:1,threshold:1})),
    { key: 'debt_equity', label: '债务股权比率<0.8', hit: true, known: true, value: .6, threshold: .8 }],
  sell_snapshot: { exit: [], reduce: [], warn: [], missing: [], missing_warn: [], financial_missing: [], financial_warn: [] }, sell_checks: [],
  financial_capability: true, financial_analysis: { status: 'missing', metrics: {}, years: [], quality: {} } }; }
const allEntries = Object.fromEntries(index.map(item => [item.code, entry(item)]));
const base = { schema_version: 1, kind: 'touzi-close-v1', status: 'ok', score_date: date, quote_at: quoteAt, built_at: builtAt,
  trading_calendar: calendar, index, universe: { market_total: 1200, eligible_total: 1005, attempted: 1005, scored: 1001, failed: 4, excluded: 195 },
  plan: { sell_stop_loss: -.25, sell_take_profit: 1.5, reduce_ratio: .5 },
  fees: { commission_min: 5, commission_rate: .00025, stamp_duty_rate: .0005, transfer_fee_rate: .00001 }, errors: [] };

function harness(file) {
  let now = start, offline = false, corrupt = false, localMissing = false, remoteOffline = false;
  const requests = [], writes = [];
  const root = new Element('html'), head = root.appendChild(new Element('head')), main = root.appendChild(new Element('main'));
  main.appendChild(new Element('p', { class: 'sub' })).textContent = '财务两项并非新增买入硬门槛';
  const card = main.appendChild(new Element('section', { class: 'card' }));
  card.innerHTML = '<h3>旧跟踪选股</h3><table><tr><th>旧表头</th></tr><tr data-pick="000001" data-name="虚拟企业1"><td><input type="checkbox"></td>'
    + '<td></td>'.repeat(9) + '<td><input class="ip" type="text"></td><td><input class="is" type="text"></td></tr></table>';
  root.appendChild(new Element('input', { id: '__pdate' })).value = '2026-10-26';
  root.appendChild(new Element('input', { id: '__pnote' })).value = '';
  const document = { head, readyState: 'loading', hidden: false, addEventListener() {},
    getElementById(id) { return root.querySelector('#' + id); }, querySelector(selector) { return root.querySelector(selector); },
    querySelectorAll(selector) { return root.querySelectorAll(selector); }, createElement(tag) { return new Element(tag); } };
  class Clock extends Date { constructor(...args) { super(...(args.length ? args : [now])); } static now() { return now; } }
  const parts = new Map();
  for (let i = 0; i < index.length; i += 100) {
    const group = index.slice(i, i + 100), path = group[0].shard;
    const text = JSON.stringify({ schema_version: 1, kind: 'touzi-close-part-v1', score_date: date, entries: Object.fromEntries(group.map(item => [item.code, allEntries[item.code]])) });
    parts.set(path, text);
  }
  const manifest = { ...base, shards: [...parts].map(([path, text]) => ({ path, sha256: createHash('sha256').update(text).digest('hex'), codes: Object.keys(JSON.parse(text).entries) })) };
  async function fetch(url, init) {
    requests.push(url);
    if (offline || localMissing && url === 'close-scores.json'
      || remoteOffline && url.startsWith('https://raw.githubusercontent.com/')) return new Response('', { status: 404 });
    if (url.startsWith('/api/scores/close?')) {
      const params = new URL(url, 'https://test.invalid').searchParams;
      const wanted = params.has('codes') ? params.get('codes').split(',') : sortCloseIndex(index).filter(item => (!params.get('q') || (item.code + ' ' + item.name).includes(params.get('q')))
        && (!params.get('action') || item.action === params.get('action'))).slice((Number(params.get('page') || 1) - 1) * 100, Number(params.get('page') || 1) * 100).map(item => item.code);
      return Response.json({ ...base, entries: Object.fromEntries(wanted.map(code => [code, allEntries[code]])) });
    }
    const relative = url.replace('https://raw.githubusercontent.com/qiliu7060-beep/touzi/close-data/', '');
    if (relative === 'close-scores.json') return Response.json(manifest);
    if (parts.has(relative)) return new Response(corrupt ? '{}' : parts.get(relative));
    if (url === '/api/me') return Response.json({ user: { id: 'virtual-test-only', displayName: '虚拟测试账户' } });
    if (url === '/api/ledger') {
      if (init && init.method === 'PUT') { writes.push(JSON.parse(init.body).holdings); }
      return Response.json({ holdings: [] });
    }
    throw new Error('测试禁止未声明网络请求：' + url);
  }
  const location = { pathname: '/live/pick.html' };
  const context = { module: { exports: {} }, window: { __SITE__: { entries: {}, as_of:'2026-10-12',built_at:'2026-10-12 12:38' }, location }, location, document,
    Date: Clock, TextDecoder, TextEncoder, AbortSignal, crypto: webcrypto, fetch, setTimeout() {}, clearTimeout() {}, localStorage: { getItem() { return null; }, setItem(key, value) { writes.push(JSON.parse(value)); } } };
  const instrumented = readFileSync(file, 'utf8').replace(/\}\)\(\);\s*$/, `
    window.__quoteRecovery = {
      seed(rows, quotes) { LEDGER = rows; QUOTES = quotes; renderLive(); },
      quotes(value) { QUOTES = value; }, render: renderLive
    };
  })();`);
  runInNewContext(instrumented, context);
  return { api: context.module.exports, context, doc: document, oldCard: card, requests, writes, parts, manifest,
    setNow(value) { now = value; }, setOffline(value) { offline = value; }, setCorrupt(value) { corrupt = value; }, setLocalMissing(value) { localMissing = value; },
    setRemoteOffline(value) { remoteOffline = value; } };
}

// 发布企业分和条件共用原值；宏观门槛取批次捕获值，不读取当前宏观卡片。
for (const value of Object.values(allEntries)) {
  Object.assign(value,{valuation:80,quality:81,dividend:82,policy:40});
  value.financial_analysis.metrics={debt_equity:{value:.6,status:'ok'},capex_to_profit:{value:.2,status:'ok'}};
  value.buy_checks.unshift({key:'macro',label:'宏观背景分≥45',known:true,hit:true,value:51,threshold:45});
}
allEntries['000022'].buy_checks=allEntries['000022'].buy_checks.filter(check=>!['graham','capex_to_profit'].includes(check.key));
allEntries['000022'].buy_checks.push({key:'graham',label:'PE×PB≤50',known:true,hit:false,value:90,threshold:50});
allEntries['000022'].buy_checks.push({key:'capex_to_profit',label:'资本开支<25%',known:false,hit:false,value:.2,threshold:.25,note:'状态missing，不能通过'});
allEntries['000022'].financial_analysis.metrics.capex_to_profit={value:.2,status:'missing'};
for (const target of browserTestRuntimes(import.meta.url)) for (const reportPath of ['/report','/live/report.html']) for (const marked of [false,true]) {
  const h=harness(target.file);h.context.window.location.pathname=reportPath;
  const main=h.doc.querySelector('main'), historical=main.appendChild(new Element('div',{id:'sec-scores'}));
  historical.innerHTML='<h2>六、当前个股打分（前50名）</h2><table><tr><td>历史旧总分99.99</td></tr></table>';
  const track=main.appendChild(new Element('div',{id:'sec-track'}));
  track.innerHTML='<h2>个股买卖决策与跟踪</h2><div class="card"><p>这一节直接回答「<b>现在该买哪只、该卖哪只</b>」。</p><h3>需要动手的（买入候选 / 减仓 / 清仓）</h3><table><tr><td>历史建仓</td><td>2026-10-12</td><td>48.54</td></tr></table></div>';
  if(marked)for(const section of [historical,track]) {section.setAttribute('data-score-as-of','2026-10-11');section.setAttribute('data-score-built-at','2026-10-11 18:00');}
  const backtest=main.appendChild(new Element('div',{id:'sec-port_bt'}));backtest.textContent='原始历史回测不变';
  assert.equal(await h.api.loadCloseScores(true),true);
  const report=h.doc.getElementById('__close-report'),reportRows=h.doc.getElementById('__close-report-rows').querySelectorAll('tr[data-report-code]');
  const pickRows=h.doc.getElementById('__close-rows').querySelectorAll('tr[data-pick]');
  assert.equal(reportRows.length,50);
  assert.deepEqual(reportRows.map(row=>row.getAttribute('data-report-code')),pickRows.slice(0,50).map(row=>row.getAttribute('data-pick')));
  reportRows.forEach((row,i)=>{
    const code=row.getAttribute('data-report-code'),entry=h.api.closeState.state.entries[code];
    assert.equal(row.querySelector('[data-selection-total]').textContent,entry.total.toFixed(2));
    assert.ok(pickRows[i].children[4].textContent.startsWith(entry.total.toFixed(2)));
    ['price','pe','pb','dy'].forEach((key,column)=>assert.equal(row.querySelector('[data-selection-field="'+key+'"]').textContent,pickRows[i].children[column+5].textContent));
    assert.equal(row.querySelector('details').textContent,pickRows[i].querySelector('[data-unified-selection-evidence]').textContent);
    assert.deepEqual(row.querySelectorAll('[data-selection-check]').map(check=>[check.getAttribute('data-selection-check'),check.textContent]),pickRows[i].querySelectorAll('[data-selection-check]').map(check=>[check.getAttribute('data-selection-check'),check.textContent]));
  });
  const archived=h.doc.querySelector('[data-selection-history]');
  assert.ok(archived.querySelector('summary').textContent.includes(marked?'2026-10-11':'2026-10-12'));assert.match(archived.textContent,/99.99/);
  const archivedTrack=track.closest('[data-selection-history]');
  assert.ok(archivedTrack);assert.match(archivedTrack.querySelector('summary').textContent,/历史参考，不作为当前操作建议/);
  assert.match(track.textContent,/2026-10-12/);assert.match(track.textContent,/48.54/);assert.match(track.textContent,/历史建仓/);
  assert.doesNotMatch(track.querySelector('h3').textContent,/需要动手/);assert.doesNotMatch(track.textContent,/现在该买哪只/);
  assert.equal(h.doc.querySelectorAll('[data-selection-history]').length,2);
  createCloseReportView(h.doc,h.api.closeState,{isReportPage:true,historyDate:'2099-01-01'}).render();
  assert.equal(h.doc.querySelectorAll('[data-selection-history]').length,2,'重复mount不嵌套归档');
  assert.equal(h.doc.querySelectorAll('#__close-report').length,1);
  assert.match(report.textContent,/2026-10-23/);assert.doesNotMatch(report.textContent,/99.99/);
  assert.equal(backtest.textContent,'原始历史回测不变');
  const failed=reportRows.find(row=>row.getAttribute('data-report-code')==='000022');
  assert.match(failed.textContent,/未通过/);assert.match(failed.textContent,/待核验/);assert.match(failed.textContent,/51/);
  assert.match(failed.textContent,/状态 missing/);assert.doesNotMatch(failed.textContent,/资本开支<25%：通过/);
  const box=pickRows[0].querySelector('input[type=checkbox]');box.checked=true;
  const input=pickRows[0].querySelector('input.ip');input.value='9.75';
  const evidence=pickRows[0].querySelector('[data-unified-selection-evidence]');evidence.setAttribute('open','');
  const firstCode=reportRows[0].getAttribute('data-report-code');reportRows[0].querySelector('details').setAttribute('open','');
  h.api.renderCloseSelection();assert.equal(pickRows[0].querySelector('input.ip'),input);assert.equal(input.value,'9.75');assert.equal(box.checked,true);
  assert.equal(pickRows[0].querySelector('[data-unified-selection-evidence]'),evidence);
  assert.equal(evidence.hasAttribute('open'),true,'选股重绘保留依据节点及展开状态');
  // 模拟首屏明细尚未加载，检查补齐前后的表格重绘都保留展开状态。
  delete h.api.closeState.state.entries[firstCode];h.api.renderCloseSelection();
  assert.equal(pickRows[0].children[3].textContent,'待核验');
  assert.equal(h.doc.querySelector('tr[data-report-code="'+firstCode+'"]').children[2].textContent,'待核验','明细未到时不闪现建仓');
  assert.equal(h.doc.querySelector('tr[data-report-code="'+firstCode+'"]').querySelector('details').hasAttribute('open'),true);
  await h.api.closeState.ensure([firstCode]);
  assert.equal(h.doc.querySelector('tr[data-report-code="'+firstCode+'"]').querySelector('details').hasAttribute('open'),true);
  assert.equal(pickRows[0].querySelector('[data-unified-selection-evidence]'),evidence);assert.equal(evidence.hasAttribute('open'),true);
  h.setOffline(true);await h.api.closeState.refresh([]);
  assert.match(h.doc.getElementById('__close-report-state').textContent,/历史参考/);
  assert.ok(archived.querySelector('summary').textContent.includes(marked?'2026-10-11':'2026-10-12'));
  assert.equal(track.closest('[data-selection-history]'),archivedTrack,'取源失败不复活旧动作表');
  assert.equal(h.doc.getElementById('__close-report-rows').querySelectorAll('tr[data-report-code]').length,50);
  const canonical={...h.manifest,built_at:date+'T18:00:00+08:00',entries:allEntries,plan:{...base.plan,buy_min_macro_score:45},macro_basis:{schema_version:1,input_policy:'upstream-observed-live',snapshot_id:'a'.repeat(64),as_of:date,computed_at:date+'T17:30:00+08:00',score:51},errors:[],status:'ok'};
  assert.equal(h.api.closeState.accept(canonical,true),true);h.api.renderCloseSelection();
  assert.match(h.doc.getElementById('__close-report-state').textContent,/本次评分采用宏观分 51/);
  assert.match(h.doc.getElementById('__close-coverage').textContent,/本次评分采用宏观分 51/);
  assert.match(h.doc.getElementById('__close-report-state').textContent,/aaaaaaaaaaaaaaaa/);
  assert.throws(()=>h.api.closeState.accept({...canonical,built_at:date+'T18:01:00+08:00',macro_basis:{...canonical.macro_basis,snapshot_id:'b'.repeat(64)}},true),/同日/);
  assert.throws(()=>h.api.closeState.accept({...canonical,macro_basis:{...canonical.macro_basis,score:40}},true),/宏观/);
  assert.throws(()=>h.api.closeState.accept({...canonical,score_date:'2026-10-22'},true));
  const accepted=h.api.closeState.state.entries[firstCode];
  // 首屏与排序已在上面完整核对；逐门槛只保留一行，避免重复构造无关的全池DOM。
  h.api.closeState.state.index=h.api.closeState.state.index.slice(0,1);
  const gateKeys=['total','quality','pe_percentile','pb_percentile','dividend_yield','pe_abs','graham','macro','debt_equity','capex_to_profit'];
  const checks=gateKeys.map(key=>({key,label:key,known:true,hit:true,value:1,threshold:1}));
  const assertAction=expected=>{
    h.api.renderCloseSelection();
    assert.equal(pickRows[0].children[3].textContent,expected);
    assert.equal(h.doc.querySelector('tr[data-report-code="'+firstCode+'"]').children[2].textContent,expected);
    assert.equal(pickRows[0].querySelector('input.ip'),input);assert.equal(input.value,'9.75');
    const summary=pickRows[0].querySelector('[data-selection-check-summary]').textContent;
    if(expected==='待核验')assert.doesNotMatch(summary,/收盘买入条件通过/,'动作待核验时摘要不得声称通过');
    else assert.match(summary,/收盘买入条件通过/);
  };
  for(const key of gateKeys)for(const flags of [{known:true,hit:false},{known:false,hit:false},{known:false,hit:true}]) {
    h.api.closeState.state.entries[firstCode]={...accepted,buy_checks:checks.map(check=>check.key===key?{...check,...flags}:check)};
    assertAction('待核验');
    h.context.window.__pickAll('ready');assert.equal(box.checked,false,'全选建仓不得选取未全部核验的股票');
  }
  h.api.closeState.state.entries[firstCode]={...accepted,buy_checks:[]};assertAction('待核验');
  for(const key of gateKeys) {
    h.api.closeState.state.entries[firstCode]={...accepted,buy_checks:checks.filter(check=>check.key!==key)};assertAction('待核验');
    assert.match(pickRows[0].querySelector('[data-selection-check-summary]').textContent,/完整收盘买入条件待核验/);
  }
  h.api.closeState.state.entries[firstCode]={...accepted,buy_checks:[...checks,checks[0]]};assertAction('待核验');
  assert.match(pickRows[0].querySelector('[data-selection-check-summary]').textContent,/完整收盘买入条件待核验/);
  const rankSnapshot={plan:{buy_max_rank_pct:.1}};
  assert.equal(closeSelectionAction(index[0],{...accepted,buy_checks:checks},rankSnapshot),'待核验');
  assert.equal(closeSelectionAction(index[0],{...accepted,buy_checks:[...checks,{key:'rank',known:true,hit:true}]},rankSnapshot),'建仓');
  const savedSnapshot=h.api.closeState.state.snapshot;
  h.api.closeState.state.snapshot={...savedSnapshot,plan:{...savedSnapshot.plan,buy_max_rank_pct:.1}};
  h.api.closeState.state.entries[firstCode]={...accepted,buy_checks:checks};assertAction('待核验');
  assert.match(pickRows[0].querySelector('[data-selection-check-summary]').textContent,/完整收盘买入条件待核验/);
  h.api.closeState.state.snapshot=savedSnapshot;
  delete h.api.closeState.state.entries[firstCode];assertAction('待核验');
  assert.equal(pickRows[0].querySelector('[data-selection-check-summary]').textContent,'收盘条件明细待加载');
  h.context.window.__pickAll('ready');assert.equal(box.checked,false);
  h.api.closeState.state.entries[firstCode]=accepted;assertAction('建仓');
  h.context.window.__pickAll('ready');assert.equal(box.checked,true);
  assert.equal(closeSelectionAction(index[0],undefined),'待核验');
  console.log(target.file+' '+reportPath+': shared report/pick scores, conditions, macro capture, original history, inputs and expanded evidence passed');
}
// 老页面可能只有动作跟踪区，不能因评分区缺失而漏掉历史归档与当前表。
for(const target of browserTestRuntimes(import.meta.url)) {
  const h=harness(target.file);h.context.window.location.pathname='/live/report.html';
  const track=h.doc.querySelector('main').appendChild(new Element('div',{id:'sec-track'}));
  track.innerHTML='<h2>买卖决策</h2><h3>需要动手的</h3><p>2026-10-12 48.54</p>';
  assert.equal(await h.api.loadCloseScores(true),true);
  assert.ok(track.closest('[data-selection-history]'));assert.ok(h.doc.getElementById('__close-report'));
  assert.match(track.textContent,/2026-10-12 48.54/);assert.doesNotMatch(track.querySelector('h3').textContent,/需要动手/);
}

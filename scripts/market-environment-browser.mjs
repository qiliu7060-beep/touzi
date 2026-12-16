// 市场环境独立于宏观评分；日终证据与个人确认分别管理。
export const MARKET_ENVIRONMENT_SOURCE = 'https://raw.githubusercontent.com/qiliu7060-beep/touzi/close-data/market-environment-v1.json';
export const MARKET_REGIME_LABELS = { broad: '普涨行情（牛市）', bear: '垃圾行情（熊市）', choppy: '鸡肋行情', index: '指数行情', hot_money: '游资行情（特征候选）' };
function marketReferenceFail() { throw new Error('行情证据未通过核验'); }
function marketReferenceDate(value) {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
}
function marketReferenceStamp(value, now) {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/.test(value)
    && marketReferenceDate(value.slice(0, 10)) && Number(value.slice(11, 13)) < 24 && Number(value.slice(14, 16)) < 60 && Number(value.slice(17, 19)) < 60 && Date.parse(value) <= now + 60000;
}
export function marketReferenceDay(now, calendar) {
  const local = new Date(now + 28800000), today = local.toISOString().slice(0, 10);
  if (!calendar || today < calendar.start || today > calendar.end || !Array.isArray(calendar.closures)) return null;
  let stamp = Date.parse(today + 'T12:00:00Z');
  if (local.toISOString().slice(11, 16) < '15:00') stamp -= 86400000;
  for (let n = 0; n < 30; n++, stamp -= 86400000) {
    const day = new Date(stamp).toISOString().slice(0, 10);
    if (day < calendar.start) return null;
    if (![0, 6].includes(new Date(stamp).getUTCDay()) && !calendar.closures.some(([a, b]) => day >= a && day <= b)) return day;
  }
  return null;
}
export function canonicalMarketContext(value) {
  function transform(item) {
    if (typeof item === 'number') {
      if (!Number.isFinite(item) || Math.abs(item) > 2 ** 53) marketReferenceFail();
      const buffer = new ArrayBuffer(8);
      new DataView(buffer).setFloat64(0, Object.is(item, -0) ? 0 : item, false);
      return { $number: Array.from(new Uint8Array(buffer), byte => byte.toString(16).padStart(2, '0')).join('') };
    }
    if (Array.isArray(item)) return item.map(transform);
    if (item && typeof item === 'object') return Object.fromEntries(Object.keys(item).sort().map(key => [key, transform(item[key])]));
    return item;
  }
  return JSON.stringify(transform(Object.fromEntries(Object.entries(value).filter(([key]) => key !== 'snapshot_id'))));
}
export async function validateMarketEnvironment(value, now, calendar, cryptoProvider = globalThis.crypto) {
  const keys = (item, expected) => item && Object.keys(item).sort().join(',') === expected.split(',').sort().join(',');
  const textList = items => Array.isArray(items) && items.length <= 40 && items.every(item => typeof item === 'string' && item.length <= 1000);
  if (!keys(value, 'schema_version,kind,rule_version,snapshot_id,as_of,built_at,trading_calendar,status,classification,evidence,sources,errors')
    || value.schema_version !== 1 || value.kind !== 'touzi-market-environment-v1' || value.rule_version !== 'market-regimes-20-60-v1'
    || !/^[a-f0-9]{64}$/.test(value.snapshot_id) || !marketReferenceDate(value.as_of) || !marketReferenceStamp(value.built_at, now)
    || JSON.stringify(value.trading_calendar) !== JSON.stringify(calendar) || !marketReferenceDay(now, calendar)
    || marketReferenceDay(Date.parse(value.as_of + 'T16:00:00+08:00'), calendar) !== value.as_of
    || Date.parse(value.built_at) < Date.parse(value.as_of + 'T15:00:00+08:00')
    || value.as_of > marketReferenceDay(now, calendar) || !Array.isArray(value.errors) || value.errors.length) marketReferenceFail();
  const classification = value.classification, breadth = value.evidence?.breadth, indices = value.evidence?.indices;
  if (!keys(classification, 'candidate,candidates,reasons,missing') || !textList(classification.reasons) || !textList(classification.missing)
    || !Array.isArray(classification.candidates) || classification.candidates.length > 5 || new Set(classification.candidates).size !== classification.candidates.length
    || classification.candidates.some(id => !Object.hasOwn(MARKET_REGIME_LABELS, id))
    || classification.candidate !== (classification.candidates.length === 1 ? classification.candidates[0] : null)
    || value.status !== (classification.candidate ? 'candidate' : 'undetermined')) marketReferenceFail();
  if (!keys(value.evidence, 'indices,breadth') || !keys(indices, 'large,small') || !keys(breadth, 'total,valid,missing,suspended,advancing,declining,unchanged,coverage,advancing_ratio,declining_ratio,quote_at_min,quote_at_max')) marketReferenceFail();
  const counts = ['total', 'valid', 'missing', 'suspended', 'advancing', 'declining', 'unchanged'];
  if (!counts.every(key => Number.isSafeInteger(breadth[key]) && breadth[key] >= 0 && breadth[key] <= 10000)
    || !breadth.total || !breadth.valid || breadth.total !== breadth.valid + breadth.missing + breadth.suspended
    || breadth.valid !== breadth.advancing + breadth.declining + breadth.unchanged
    || ![breadth.coverage, breadth.advancing_ratio, breadth.declining_ratio].every(Number.isFinite)
    || Math.abs(breadth.coverage - (breadth.valid + breadth.suspended) / breadth.total) > 1e-10 || breadth.coverage < .9
    || Math.abs(breadth.advancing_ratio - breadth.advancing / breadth.valid) > 1e-10
    || Math.abs(breadth.declining_ratio - breadth.declining / breadth.valid) > 1e-10) marketReferenceFail();
  for (const stamp of [breadth.quote_at_min, breadth.quote_at_max]) {
    if (!marketReferenceStamp(stamp, now) || new Date(Date.parse(stamp) + 28800000).toISOString().slice(0, 10) !== value.as_of
      || new Date(Date.parse(stamp) + 28800000).toISOString().slice(11, 16) < '15:00' || new Date(Date.parse(stamp) + 28800000).toISOString().slice(11, 16) >= '18:00' || Date.parse(stamp) > Date.parse(value.built_at)) marketReferenceFail();
  }
  if (Date.parse(breadth.quote_at_min) > Date.parse(breadth.quote_at_max)) marketReferenceFail();
  for (const [key, symbol] of [['large', 'sh000300'], ['small', 'sh000852']]) {
    const index = indices[key];
    if (!keys(index, 'symbol,date,close,ma20,ma60,return20,volume_ratio,trend') || index.symbol !== symbol || index.date !== value.as_of
      || ![index.close, index.ma20, index.ma60, index.return20, index.volume_ratio].every(Number.isFinite)
      || Math.min(index.close, index.ma20, index.ma60) <= 0 || index.volume_ratio <= 0 || index.return20 <= -1) marketReferenceFail();
    const trend = index.close > index.ma20 && index.ma20 > index.ma60 && index.return20 > 0 ? 'up'
      : index.close < index.ma20 && index.ma20 < index.ma60 && index.return20 < 0 ? 'down' : 'mixed';
    if (index.trend !== trend) marketReferenceFail();
  }
  const a = indices.large, b = indices.small, up = breadth.advancing_ratio;
  const checks = [
    ['broad', a.trend === 'up' && b.trend === 'up' && up >= .6],
    ['bear', a.trend === 'down' && b.trend === 'down' && breadth.declining_ratio >= .6],
    ['index', a.trend === 'up' && b.trend !== 'up' && (up < .5 || a.return20 - b.return20 >= .03)],
    ['hot_money', b.trend === 'up' && a.trend !== 'up' && up >= .55 && b.volume_ratio >= 1.1],
    ['choppy', [a, b].every(i => Math.abs(i.return20) <= .03 && Math.abs(i.close / i.ma20 - 1) <= .03 && i.volume_ratio < .8)],
  ].filter(([, hit]) => hit).map(([id]) => id);
  if (JSON.stringify(checks) !== JSON.stringify(classification.candidates) || !classification.missing.length) marketReferenceFail();
  const sources = ['akshare:stock_info_a_code_name', 'tencent:quotes', 'sina:index-sh000300', 'sina:index-sh000852'];
  if (!Array.isArray(value.sources) || value.sources.length !== 4 || new Set(value.sources.map(x => x.source)).size !== 4
    || value.sources.some(source => !keys(source, 'source,fetched_at,observation_date,fetch_status') || !sources.includes(source.source)
      || source.fetch_status !== 'network' || source.observation_date !== value.as_of || !marketReferenceStamp(source.fetched_at, now)
      || Date.parse(source.fetched_at) < Date.parse(value.as_of + 'T15:00:00+08:00')
      || Date.parse(source.fetched_at) > Date.parse(value.built_at))) marketReferenceFail();
  const digest = await cryptoProvider.subtle.digest('SHA-256', new TextEncoder().encode(canonicalMarketContext(value)));
  if (Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('') !== value.snapshot_id) marketReferenceFail();
  return { value, fresh: value.as_of === marketReferenceDay(now, calendar) };
}
export async function readMarketReferenceResponse(response, maximum = 65536) {
  if (!response.ok || Number(response.headers.get('content-length') || 0) > maximum) throw new Error('来源暂不可用');
  const reader = response.body?.getReader();
  if (!reader) throw new Error('来源响应不可读取');
  const chunks = []; let size = 0;
  try {
    for (;;) { const item = await reader.read(); if (item.done) break; size += item.value.length; if (size > maximum) throw new Error('来源响应过大'); chunks.push(item.value); }
  } finally { await reader.cancel().catch(() => {}); }
  const bytes = new Uint8Array(size); let cursor = 0;
  for (const chunk of chunks) { bytes.set(chunk, cursor); cursor += chunk.length; }
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
}

// 异步确认读写以账户代际隔离，切换账户后丢弃旧响应。
export function createReferenceConfirmations(options) {
  const state = { owner: null, actor: '', revision: 0, items: {}, loaded: false, busy: false, error: '' }; let generation = 0;
  function reset() {
    if (state.owner !== options.owner()) { generation++; Object.assign(state, { owner: options.owner(), actor: '', revision: 0, items: {}, loaded: false, busy: false, error: '' }); }
    return generation;
  }
  function validDocument(value) {
    return Number.isSafeInteger(value?.revision) && value.revision >= 0 && value.items && typeof value.items === 'object' && !Array.isArray(value.items)
      && Object.keys(value.items).length <= 101 && Object.entries(value.items).every(([key, item]) => item && /^[a-f0-9]{64}$/.test(item.snapshot_id)
        && marketReferenceDate(item.as_of) && marketReferenceStamp(item.confirmed_at, options.now())
        && (key === 'market' ? Object.hasOwn(MARKET_REGIME_LABELS, item.category) : /^price:[036]\d{5}$/.test(key) && item.code === key.slice(6) && Number.isFinite(item.target_price) && item.target_price > 0));
  }
  async function load() {
    const version = reset(); if (!state.owner || state.loaded || state.busy) return;
    state.busy = true;
    try {
      let value, actor = 'local';
      if (options.cloud) {
        const response = await options.fetch('/api/research-confirmations', { cache: 'no-store', redirect: 'manual', signal: AbortSignal.timeout(12000) });
        actor = response.headers.get('X-Research-Actor') || '';
        if (!/^[a-f0-9]{64}$/.test(actor)) throw new Error('账户绑定缺失');
        value = await readMarketReferenceResponse(response, 32768);
      } else value = JSON.parse(options.storage.getItem('touzi.research-confirmations.v1') || '{"revision":0,"items":{}}');
      if (!validDocument(value)) throw new Error('确认格式异常');
      if (version === reset()) Object.assign(state, { actor, revision: value.revision, items: value.items, loaded: true, error: '' });
    } catch { if (version === reset()) state.error = '个人确认暂不可用，请稍后重试'; }
    finally { if (version === reset()) state.busy = false; }
  }
  async function save(key, item) {
    const version = reset(); if (!state.owner || !state.actor || !state.loaded || state.busy) return false;
    const value = { revision: state.revision + 1, items: Object.assign({}, state.items, { [key]: item }) };
    if (!validDocument(value)) return false;
    state.busy = true;
    try {
      if (version !== reset()) return false;
      if (options.cloud) {
        const response = await readMarketReferenceResponse(await options.fetch('/api/research-confirmations', { method: 'PUT', cache: 'no-store', redirect: 'manual', signal: AbortSignal.timeout(12000), headers: { 'Content-Type': 'application/json', 'X-Research-Actor': state.actor }, body: JSON.stringify({ expected_revision: state.revision, items: value.items }) }), 32768);
        if (response.revision !== value.revision) throw new Error('保存版本异常');
      } else options.storage.setItem('touzi.research-confirmations.v1', JSON.stringify(value));
      if (version !== reset()) return false;
      Object.assign(state, { revision: value.revision, items: value.items, error: '' }); return true;
    } catch { if (version === reset()) Object.assign(state, { loaded: false, items: {}, error: '保存结果未确认，请重新读取后核对' }); return false; }
    finally { if (version === reset()) state.busy = false; }
  }
  return { state, reset, load, save };
}
function researchNode(doc, parent, tag, id, text) {
  const node = doc.createElement(tag); if (id) node.id = id; if (text) node.textContent = text; parent.appendChild(node); return node;
}
// 严格模型未命中时，仅对震荡且缩量的混合趋势提供待人工确认的倾向。
function marketChoppyHint(value) {
  if (!value || value.status !== 'undetermined' || value.classification.candidates.length) return null;
  const indices = [['沪深300', value.evidence.indices.large], ['中证1000', value.evidence.indices.small]];
  if (indices.some(([, index]) => index.trend !== 'mixed' || Math.abs(index.return20) > .03
    || Math.abs(index.close / index.ma20 - 1) > .03 || index.volume_ratio >= 1)) return null;
  return {
    support: indices.map(([name, index]) => name + '：近20日涨跌 ' + (index.return20 * 100).toFixed(2)
      + '%，距20日均线 ' + ((index.close / index.ma20 - 1) * 100).toFixed(2)
      + '%，成交量为前20日均量的 ' + (index.volume_ratio * 100).toFixed(1) + '%'),
    unmet: indices.filter(([, index]) => index.volume_ratio >= .8).map(([name, index]) => name
      + '成交量为前20日均量的 ' + (index.volume_ratio * 100).toFixed(1) + '%，未满足严格条件：低于80%')
  };
}
function marketConfirmationChoices(value) {
  if (!value) return [];
  return value.classification.candidates.length ? value.classification.candidates : marketChoppyHint(value) ? ['choppy'] : [];
}
export function createMarketResearch(doc, options) {
  const now = options.now || Date.now;
  const state = { value: null, error: '', loading: false, lastAttempt: null, price: null, priceError: '', priceLoading: false, priceCode: '' };
  const confirmations = createReferenceConfirmations({ ...options, now });
  const main = doc.querySelector('main'), nodes = {}; let marketHost = null, priceHost = null, signature = null, requestId = 0;
  if (main && /(?:^\/$|(?:index|macro)\.html$)/.test(options.path || '/')) {
    marketHost = doc.createElement('section'); marketHost.id = '__market-environment'; marketHost.className = 'card'; main.insertBefore(marketHost, main.firstChild);
    researchNode(doc, marketHost, 'h2', '', '当前市场行情');
    for (const [key, id] of [['title','candidate'],['status','status'],['evidence','evidence'],['reason','reason'],['missing','missing']]) nodes[key] = researchNode(doc, marketHost, 'p', '__market-' + id);
    nodes.title.style.fontSize = '20px'; nodes.title.style.fontWeight = '700';
    nodes.category = researchNode(doc, marketHost, 'select', '__market-confirm-category'); nodes.category.setAttribute('aria-label', '确认行情类别');
    nodes.confirm = researchNode(doc, marketHost, 'button', '__market-confirm', '确认本次行情'); nodes.confirm.type = 'button';
    nodes.confirmState = researchNode(doc, marketHost, 'p', '__market-confirm-state');
    nodes.confirm.addEventListener('click', async () => {
      const value = state.value;
      if (!value || state.error || value.as_of !== marketReferenceDay(now(), options.calendar) || !marketConfirmationChoices(value).includes(nodes.category.value)) return;
      await confirmations.save('market', { snapshot_id: value.snapshot_id, as_of: value.as_of, confirmed_at: new Date(now()).toISOString(), category: nodes.category.value }); render();
    });
    researchNode(doc, marketHost, 'p', '', '使用最近完整收盘数据。分类阈值为网站规则，游资类别仅为小盘活跃特征，题材与连板需复核。');
  }
  if (main) main.addEventListener('click', event => {
    const button = event.target?.closest?.('[data-reference-code]');
    const code = button && button.getAttribute('data-reference-code');
    if (code && /^(?:6\d{5}|[03]\d{5})$/.test(code)) selectPrice(code);
  });
  if (main && /(?:pick|my)\.html$/.test(options.path || '')) {
    priceHost = doc.createElement('section'); priceHost.id = '__price-reference'; priceHost.className = 'card'; main.insertBefore(priceHost, main.firstChild);
    researchNode(doc, priceHost, 'h2', '', '单股止盈参考价');
    const form = researchNode(doc, priceHost, 'form', '__price-form'), label = researchNode(doc, form, 'label', '', '股票代码 ');
    nodes.code = researchNode(doc, label, 'input', '__price-code'); nodes.code.type = 'text'; nodes.code.maxLength = 6; nodes.code.setAttribute('inputmode', 'numeric');
    const button = researchNode(doc, form, 'button', '', '查看参考价'); button.type = 'submit';
    form.addEventListener('submit', event => { event.preventDefault(); selectPrice(nodes.code.value); });
    const selected = researchNode(doc, priceHost, 'button', '__price-selected', '查看当前所选股票'); selected.type = 'button'; selected.addEventListener('click', () => selectPrice(options.selectedCode?.() || ''));
    nodes.price = researchNode(doc, priceHost, 'p', '__price-value'); nodes.price.style.fontSize = '22px'; nodes.price.style.fontWeight = '700';
    nodes.priceReason = researchNode(doc, priceHost, 'p', '__price-reason'); nodes.profit = researchNode(doc, priceHost, 'p', '__price-profit');
    nodes.priceConfirm = researchNode(doc, priceHost, 'button', '__price-confirm', '保存此参考价'); nodes.priceConfirm.type = 'button';
    nodes.priceSaved = researchNode(doc, priceHost, 'p', '__price-saved');
    nodes.priceConfirm.addEventListener('click', async () => {
      if (!usablePrice()) return;
      const value = state.price;
      await confirmations.save('price:' + value.code, { snapshot_id: value.snapshot_id, as_of: value.as_of, confirmed_at: new Date(now()).toISOString(), code: value.code, target_price: value.target_price }); render();
    });
    researchNode(doc, priceHost, 'p', '', '采用前60个有效交易日高点。盈利是达到参考价的情景测算，实际成交以交易结果为准。');
  }
  function usablePrice() { const x = state.price; const profit = x && options.profit?.(x.code, x.target_price); return !!x && profit?.positive !== false && x.status === 'ok' && !state.priceError && x.as_of === marketReferenceDay(now(), options.calendar) && x.code === state.priceCode && !!options.quoteFresh?.({price:x.reference_price,quote_ts:x.quote_at},now()); }
  function render() {
    confirmations.reset(); const value = state.value, fresh = value && !state.error && value.as_of === marketReferenceDay(now(), options.calendar);
    if (marketHost) {
      const hint = marketChoppyHint(value), savedMarket = confirmations.state.items.market;
      const hintConfirmed = fresh && savedMarket?.snapshot_id === value.snapshot_id && savedMarket.category === 'choppy';
      let title = value ? '模型候选：' + (MARKET_REGIME_LABELS[value.classification.candidate] || '待判定') : '行情待核验';
      if (hint) {
        title = '倾向鸡肋行情，待人工确认';
        if (!fresh) title = '历史参考：倾向鸡肋行情，需复核';
        else if (hintConfirmed) title = '倾向鸡肋行情（已人工确认）';
      }
      nodes.title.textContent = title;
      nodes.status.textContent = value ? (fresh ? '最近合格收盘' : '历史参考，当前待核验') + ' · 数据日 ' + value.as_of + ' · 生成 ' + value.built_at + (state.error ? ' · ' + state.error : '') : state.error || '等待市场日终证据发布';
      if (value) {
        const b = value.evidence.breadth, i = value.evidence.indices;
        nodes.evidence.textContent = '上涨 ' + b.advancing + ' / 下跌 ' + b.declining + ' / 平盘 ' + b.unchanged + '；有效 ' + b.valid + ' / 样本 ' + b.total + '，当日零成交/未交易 ' + b.suspended + '，缺失 ' + b.missing + '；覆盖率 ' + (b.coverage * 100).toFixed(1) + '%。沪深300近20日 ' + (i.large.return20 * 100).toFixed(2) + '%，量比 ' + i.large.volume_ratio.toFixed(2) + '；中证1000近20日 ' + (i.small.return20 * 100).toFixed(2) + '%，量比 ' + i.small.volume_ratio.toFixed(2);
        nodes.reason.textContent = hint ? '判断依据：两指数趋势混合、近20日涨跌及均线偏离均在3%内，且成交量低于前20日均量。' + hint.support.join('；') : value.classification.reasons.join('；');
        nodes.missing.textContent = (hint ? '未满足的严格条件：' + hint.unmet.join('；') + '。其他证据缺项：' : '') + value.classification.missing.join('；'); marketHost.setAttribute('data-market-snapshot', value.snapshot_id);
      }
      const choices = marketConfirmationChoices(value), next = choices.join('|');
      if (signature !== next) { signature = next; nodes.category.textContent = ''; for (const id of choices) { const option = researchNode(doc, nodes.category, 'option', '', MARKET_REGIME_LABELS[id]); option.value = id; } }
      nodes.confirm.disabled = !fresh || !choices.length || !confirmations.state.loaded || confirmations.state.busy;
      const saved = confirmations.state.items.market;
      nodes.confirmState.textContent = confirmations.state.error || (!confirmations.state.owner ? '登录后可保存个人确认' : saved ? '个人确认：' + MARKET_REGIME_LABELS[saved.category] + ' · ' + saved.as_of + (fresh && saved.snapshot_id === value?.snapshot_id ? '（对应当前证据）' : '（需复核）') : '尚未确认本次行情');
    }
    if (priceHost) {
      const price = state.price;
      nodes.price.textContent = state.priceLoading ? '正在测算…' : usablePrice() ? price.code + ' · ¥' + price.target_price.toFixed(2) : '—';
      nodes.priceReason.textContent = state.priceError || (price ? '数据日 ' + (price.as_of || '未知') + '；窗口 ' + (price.window_start || '未知') + ' 至 ' + (price.window_end || '未知') + '；高点日 ' + (price.high_date || '未知') + '；' + price.errors.join('；') + (!usablePrice() && price.status === 'ok' ? '参考已过期，需重新测算' : '') : '输入代码，或从持仓中选择股票');
      nodes.profit.textContent = price?.status === 'ok' && options.profit ? options.profit(price.code, price.target_price).text : '';
      nodes.priceConfirm.disabled = !usablePrice() || !confirmations.state.loaded || confirmations.state.busy;
      const saved = confirmations.state.items['price:' + state.priceCode];
      nodes.priceSaved.textContent = confirmations.state.error || (saved ? '已保存参考：¥' + saved.target_price.toFixed(2) + ' · ' + saved.as_of + (usablePrice() && saved.snapshot_id === price?.snapshot_id ? '' : '（需复核）') : '尚未保存参考价');
    }
  }
  async function refresh(force = false) {
    if (!marketHost && !priceHost) return false;
    render(); if (doc.hidden) return false; await confirmations.load();
    if (!marketHost || state.loading || !force && state.lastAttempt !== null && now() - state.lastAttempt < 300000) { render(); return false; }
    state.lastAttempt = now(); state.loading = true;
    try {
      const value = await readMarketReferenceResponse(await options.fetch(options.cloud ? '/api/market/environment' : MARKET_ENVIRONMENT_SOURCE, { cache: 'no-store', redirect: 'manual', signal: AbortSignal.timeout(12000) }));
      await validateMarketEnvironment(value, now(), options.calendar, options.crypto || globalThis.crypto);
      if (state.value && (value.as_of < state.value.as_of || Date.parse(value.built_at) < Date.parse(state.value.built_at))) throw new Error('市场版本倒退');
      state.value = value; state.error = ''; return true;
    } catch { state.error = '来源更新失败，保留原日期待复核'; return false; }
    finally { state.loading = false; render(); }
  }
  async function selectPrice(raw) {
    const code = String(raw || '').trim();
    if (!/^(?:6\d{5}|[03]\d{5})$/.test(code)) { state.priceError = '请输入支持的沪深A股六位代码'; render(); return false; }
    const current = ++requestId; state.priceCode = code; state.price = null; state.priceError = ''; state.priceLoading = true; if (nodes.code) nodes.code.value = code; render();
    try {
      const response = await options.fetch((options.cloud ? '' : 'https://a-share-long-term-dashboard.hybrid-klluq-3476.chatgpt.site') + '/api/price-target?code=' + code, { cache: 'no-store', redirect: 'manual', signal: AbortSignal.timeout(12000) });
      const value = await readMarketReferenceResponse(response.status === 503 ? new Response(response.body, { status: 200, headers: response.headers }) : response);
      if (value.schema_version !== 1 || value.kind !== 'touzi-price-target-v1' || value.code !== code || !['ok', 'unavailable'].includes(value.status)
        || !Array.isArray(value.errors) || value.errors.length > 20 || value.errors.some(x => typeof x !== 'string' || x.length > 1000)
        || value.status === 'ok' && (!/^[a-f0-9]{64}$/.test(value.snapshot_id) || !Number.isFinite(value.target_price) || !Number.isFinite(value.reference_price)
          || value.reference_price <= 0 || value.target_price <= value.reference_price || !marketReferenceDate(value.as_of) || value.as_of > marketReferenceDay(now(), options.calendar)
          || !marketReferenceStamp(value.quote_at, now()) || !options.quoteFresh?.({price:value.reference_price,quote_ts:value.quote_at},now())
          || !marketReferenceDate(value.window_start) || !marketReferenceDate(value.window_end) || !marketReferenceDate(value.high_date)
          || value.window_start > value.high_date || value.high_date > value.window_end || value.window_end >= value.as_of
          || value.errors.length || value.method !== 'prior-60-high-v1' || value.basis !== 'qfq-normalized-to-close' || !marketReferenceStamp(value.built_at, now()))) throw new Error('参考价未通过核验');
      if (current !== requestId) return false; state.price = value; return true;
    } catch { if (current === requestId) state.priceError = '参考价来源暂不可用，请稍后重试'; return false; }
    finally { if (current === requestId) { state.priceLoading = false; render(); } }
  }
  render(); return { state, confirmations, refresh, render, selectPrice };
}

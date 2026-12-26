import { calendarEvidenceMatches, calendarRuntime } from './market-calendar.mjs';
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
  calendar = calendarRuntime(calendar);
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
    || !calendarEvidenceMatches(value.trading_calendar, calendar, value.as_of) || !marketReferenceDay(now, calendar)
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

// 只测算计划，不写成交；买入费用逐笔归集，卖出费用每档独立计算。
export function buildPriceExitPlan(code, rows, scenarios, fees) {
  const unknown = text => ({ available: null, text, stages: [] });
  if (!rows.length) return unknown('未录入个人成本与股数；候选价格可查看，卖出股数及扣费后盈利待补录');
  let shares = 0, outlay = 0;
  for (const row of rows) {
    const buy = Number(row['买入价']), count = Number(row['股数']);
    if (!Number.isFinite(buy) || buy <= 0 || !Number.isSafeInteger(count) || count <= 0) return unknown('同股持仓有成本或股数缺失，卖出数量与盈利待核验');
    const amount = buy * count, fee = fees.buy(amount);
    if (!Number.isFinite(fee) || fee < 0) return unknown('买入费用参数无效，盈利待核验');
    outlay += amount + fee; shares += count;
  }
  if (!Number.isSafeInteger(shares) || !Number.isFinite(outlay) || outlay <= 0) return unknown('持仓合计无效，待核验');
  const star = code.startsWith('688');
  const first = star ? Math.floor(shares / 2) : Math.floor(shares / 2 / 100) * 100;
  if (first < (star ? 200 : 100)) return { available: false, text: '持仓 ' + shares + ' 股，不足以按本方案拆成两档；首档须满足' + (star ? '科创板200股最低申报数量' : '100股整手数量') + '，请另定退出数量', stages: [], total_shares: shares };
  const counts = [first, shares - first], stages = [];
  const cost = Math.round(outlay * 100) / 100;
  let allocated = 0;
  for (let i = 0; i < 2; i++) {
    const price = scenarios?.[i]?.price;
    if (!Number.isFinite(price) || price <= 0) return unknown('候选价格无效，待重新测算');
    const gross = Math.round(price * counts[i] * 100) / 100, sellFee = fees.sell(gross);
    if (!Number.isFinite(sellFee) || sellFee < 0) return unknown('卖出费用参数无效，盈利待核验');
    const charge = Math.round(sellFee * 100) / 100;
    const allocatedCost = i === 0 ? Math.round(cost * counts[i] / shares * 100) / 100 : cost - allocated;
    allocated += allocatedCost;
    const cash = Math.round((gross - charge) * 100) / 100;
    stages.push({ price, shares: counts[i], remaining: i ? 0 : counts[1], sell_fee: charge, cash, allocated_cost: allocatedCost, net: Math.round((cash - allocatedCost) * 100) / 100 });
  }
  const available = stages.every(x => x.net > 0);
  return { available, text: available ? '按当前录入持仓及费率测算；首档约一半（按申报数量取整），第二档卖完剩余。' : '至少一档扣费后不盈利，暂无适合这笔持仓的两档止盈计划', stages,
    total_shares: shares, cost_basis: cost, fee_key: fees.key,
    cash_total: stages.reduce((sum, x) => sum + x.cash, 0), net_total: Math.round((stages.reduce((sum, x) => sum + x.cash, 0) - cost) * 100) / 100 };
}

export function validPriceExitConfirmation(plan, finalPrice, code) {
  const expected = code?.startsWith('688') ? Math.floor(plan?.total_shares / 2) : Math.floor(plan?.total_shares / 2 / 100) * 100;
  return !!plan && typeof plan === 'object' && !Array.isArray(plan)
    && Object.keys(plan).sort().join(',') === 'cost_basis,fee_key,final_shares,first_price,first_shares,method,total_shares'
    && plan.method === 'trend-60-log-20-60-v1' && Number.isFinite(plan.first_price) && plan.first_price > 0 && plan.first_price < finalPrice
    && [plan.total_shares, plan.first_shares, plan.final_shares].every(x => Number.isSafeInteger(x) && x > 0)
    && plan.first_shares + plan.final_shares === plan.total_shares
    && plan.first_shares === expected && expected >= (code?.startsWith('688') ? 200 : 100)
    && Number.isFinite(plan.cost_basis) && plan.cost_basis > 0
    && typeof plan.fee_key === 'string' && plan.fee_key.length > 0 && plan.fee_key.length <= 256;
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
        && (key === 'market' ? Object.hasOwn(MARKET_REGIME_LABELS, item.category) : /^price:[036]\d{5}$/.test(key) && item.code === key.slice(6) && Number.isFinite(item.target_price) && item.target_price > 0
          && (item.exit_plan === undefined || validPriceExitConfirmation(item.exit_plan, item.target_price, item.code))));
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

// 解释层只综合已校验的证据，不改严格分类、个人确认或交易门槛。
export function marketAssessment(value) {
  if (!value?.evidence?.indices || !value.evidence.breadth) return null;
  const a = value.evidence.indices.large, b = value.evidence.indices.small, breadth = value.evidence.breadth;
  if (![a,b].every(i => i && ['close','ma20','ma60'].every(k => Number.isFinite(i[k]) && i[k] > 0) && Number.isFinite(i.volume_ratio) && i.volume_ratio >= 0 && Number.isFinite(i.return20))
    || !Number.isFinite(breadth.advancing_ratio) || !Number.isFinite(breadth.declining_ratio)) return null;
  const clip = (x, lo = 0, hi = 1) => Math.min(hi,Math.max(lo,x));
  const mean = xs => xs.reduce((sum,x) => sum+x,0)/xs.length;
  const direction = i => mean([clip((i.close/i.ma20-1)/.03,-1,1),clip((i.ma20/i.ma60-1)/.03,-1,1),clip(i.return20/.03,-1,1)]);
  const ta = direction(a), tb = direction(b), up = clip((breadth.advancing_ratio-.4)/.2), down = clip((breadth.declining_ratio-.4)/.2);
  const balance = 1-clip(Math.abs(breadth.advancing_ratio-breadth.declining_ratio)/.2);
  const activity = i => clip((i.volume_ratio-.8)/.3);
  const scores = {
    broad: mean([Math.max(ta,0),Math.max(tb,0),up]),
    bear: mean([Math.max(-ta,0),Math.max(-tb,0),down]),
    index: mean([Math.max(ta,0),clip(ta-tb),1-up]),
    hot_money: mean([Math.max(tb,0),clip(tb-ta),up,activity(b)]),
    choppy: mean([1-Math.abs(ta),1-Math.abs(tb),balance,1-mean([activity(a),activity(b)])])
  };
  const ranked = Object.keys(scores).sort((x,y) => scores[y]-scores[x]);
  const strict = value.classification?.candidate;
  const uniqueStrict = value.classification?.candidates?.length === 1 && MARKET_REGIME_LABELS[strict];
  const leaders = uniqueStrict ? [strict] : ranked.filter(k => scores[ranked[0]]-scores[k] < .1);
  const primary = leaders.length === 1 ? leaders[0] : null;
  const weak = !uniqueStrict && (leaders.length > 1 || scores[ranked[0]] < .5);
  const names = leaders.map(k => MARKET_REGIME_LABELS[k]);
  const profile = [a.volume_ratio < 1 && b.volume_ratio < 1 ? '缩量' : a.volume_ratio >= 1 && b.volume_ratio >= 1 ? '量能活跃' : '量能分化',
    a.trend === 'mixed' && b.trend === 'mixed' ? '震荡' : ta > .2 && tb > .2 ? '整体偏强' : ta < -.2 && tb < -.2 ? '整体偏弱' : '大小盘分化',
    b.return20-a.return20 >= .03 ? '小盘相对偏强' : a.return20-b.return20 >= .03 ? '权重相对偏强' : '大小盘表现接近'].join('、');
  const map = {
    broad: { quality:'好行情', response:'积极参与，满足交易计划时按风险预算提高仓位；满仓属于该类型的体系说明，须遵守个人资金与止损约束', period:'中长线' },
    index: { quality:'中性行情', response:'重点关注权重与强势方向，按计划分批参与', period:'中短线' },
    hot_money: { quality:'中性行情（特征倾向）', response:'重点跟踪有证据的强势方向；题材、涨停与连板未核验，先观察核实', period:'中短线' },
    choppy: { quality:'坏行情／机会偏少', response:'以休息或轻仓观察为主，减少低把握操作；已有持仓按原七条止损与计划管理', period:'等待机会，中期计划待环境改善后复核' },
    bear: { quality:'坏行情／防守优先', response:'控制风险，以休息或轻仓为主；已有持仓按原七条止损管理', period:'等待环境改善' }
  };
  const selected = primary ? map[primary] : {quality:'混合行情',response:'证据交织，先观察，等待主导方向清晰',period:'等待机会'};
  const pct = x => (x*100).toFixed(2)+'%';
  const supporting = [profile, '上涨 '+pct(breadth.advancing_ratio)+'、下跌 '+pct(breadth.declining_ratio),
    '沪深300近20日 '+pct(a.return20)+'、量比 '+a.volume_ratio.toFixed(2)+'；中证1000近20日 '+pct(b.return20)+'、量比 '+b.volume_ratio.toFixed(2)];
  const opposing = [];
  if (primary === 'choppy' && [a,b].some(i => Math.abs(i.return20) > .03)) opposing.push('个别指数20日涨跌超过3%，不是严格窄幅震荡');
  if (primary === 'broad' && [a,b].some(i => i.volume_ratio < 1)) opposing.push('成交量未同步放大，注意趋势延续证据');
  if (primary === 'bear' && breadth.advancing_ratio > .4) opposing.push('仍有较多上涨股票，注意反弹与分化');
  if (primary === 'index' && b.return20 > a.return20) opposing.push('近期小盘收益仍较强，权重优势尚需观察');
  if (leaders.includes('hot_money')) opposing.push('仅有小盘代理特征，题材集中度与连板未核验');
  if (!uniqueStrict) opposing.push('严格模型未形成唯一结论；综合倾向是工程解释，尚未回测验证');
  if (weak) opposing.push('多类支持接近或支持偏弱，先观察');
  return {version:'market-assessment-engineering-v1',primary,leaders,scores,weak,profile,
    title:(primary ? '偏向'+names[0] : '混合倾向：'+names.join('／'))+' · '+profile,
    ...selected,response:(weak && primary ? '证据偏弱，先观察；类型一般方法：' : '')+selected.response,supporting,opposing};
}
function marketConfirmationChoices(value) {
  if (!value) return [];
  return value.classification.candidates.length ? value.classification.candidates : marketChoppyHint(value) ? ['choppy'] : [];
}
export function createMarketResearch(doc, options) {
  const now = options.now || Date.now;
  const state = { value: null, error: '', loading: false, lastAttempt: null, lastSuccess: null, price: null, priceError: '', priceLoading: false, priceCode: '' };
  const confirmations = createReferenceConfirmations({ ...options, now });
  const main = doc.querySelector('main'), nodes = {}; let marketHost = null, priceHost = null, signature = null, requestId = 0;
  if (main && /(?:^\/$|(?:^|\/)(?:index|macro)(?:\.html)?\/?$)/.test(options.path || '/')) {
    marketHost = doc.createElement('section'); marketHost.id = '__market-environment'; marketHost.className = 'card'; main.insertBefore(marketHost, main.firstChild);
    researchNode(doc, marketHost, 'h2', '', '当前市场行情');
    for (const [key, id] of [['title','candidate'],['status','status'],['quality','quality'],['response','response'],['period','period'],['evidence','evidence'],['reason','reason'],['missing','missing']]) nodes[key] = researchNode(doc, marketHost, 'p', '__market-' + id);
    nodes.title.style.fontSize = '20px'; nodes.title.style.fontWeight = '700';
    marketHost.style.fontSize = '16px'; nodes.status.style.fontSize = '14px'; nodes.response.style.fontWeight = '600';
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
  if (main && /(?:^|\/)(?:pick|my)(?:\.html)?\/?$/.test(options.path || '')) {
    priceHost = doc.createElement('section'); priceHost.id = '__price-reference'; priceHost.className = 'card'; main.insertBefore(priceHost, main.firstChild);
    const priceDetails = researchNode(doc, priceHost, 'details', '__price-details');
    researchNode(doc, priceDetails, 'summary', '', '预测情景参考（不决定加减仓）');
    priceHost = priceDetails;
    researchNode(doc, priceHost, 'p', '', '以下数量和盈利仅用于比较假设情景。持仓动作以七条止损及本次人工复核为准，触及候选价不会自动生成交易。');
    const form = researchNode(doc, priceHost, 'form', '__price-form'), label = researchNode(doc, form, 'label', '', '股票代码 ');
    nodes.code = researchNode(doc, label, 'input', '__price-code'); nodes.code.type = 'text'; nodes.code.maxLength = 6; nodes.code.setAttribute('inputmode', 'numeric');
    const button = researchNode(doc, form, 'button', '', '查看参考价'); button.type = 'submit';
    form.addEventListener('submit', event => { event.preventDefault(); selectPrice(nodes.code.value); });
    const selected = researchNode(doc, priceHost, 'button', '__price-selected', '查看当前所选股票'); selected.type = 'button'; selected.addEventListener('click', () => selectPrice(options.selectedCode?.() || ''));
    nodes.price = researchNode(doc, priceHost, 'p', '__price-value'); nodes.price.style.fontSize = '22px'; nodes.price.style.fontWeight = '700';
    nodes.priceReason = researchNode(doc, priceHost, 'p', '__price-reason'); nodes.profit = researchNode(doc, priceHost, 'p', '__price-profit');
    const scroll = researchNode(doc, priceHost, 'div', ''); scroll.style.overflowX = 'auto';
    nodes.priceTable = researchNode(doc, scroll, 'table', '__price-exit-table'); nodes.priceTable.style.minWidth = '760px';
    nodes.invalidation = researchNode(doc, priceHost, 'p', '__price-invalidation');
    nodes.priceConfirm = researchNode(doc, priceHost, 'button', '__price-confirm', '保存两档情景参考'); nodes.priceConfirm.type = 'button';
    nodes.priceSaved = researchNode(doc, priceHost, 'p', '__price-saved');
    nodes.priceConfirm.addEventListener('click', async () => {
      if (!usablePrice()) return;
      const value = state.price, plan = exitPlan();
      if (plan?.available !== true) return;
      await confirmations.save('price:' + value.code, { snapshot_id: value.snapshot_id, as_of: value.as_of, confirmed_at: new Date(now()).toISOString(), code: value.code, target_price: value.target_price,
        exit_plan: { method: value.method, first_price: value.scenarios[0].price, total_shares: plan.total_shares, first_shares: plan.stages[0].shares, final_shares: plan.stages[1].shares, cost_basis: plan.cost_basis, fee_key: plan.fee_key } }); render();
    });
    researchNode(doc, priceHost, 'p', '', '未经回测验证，不保证达到候选价。20／60是未来交易日期限，不是历史高点。假设近期趋势与波动延续；区间为波动情景范围，不是置信区间或目标命中概率。盈利假设两档均按候选价成交，未计滑点；保存仅记录参考，不授权操作；实际交易后须更新持仓并重新复核七条规则。');
  }
  function freshPrice() { const x = state.price; return !!x && x.status === 'ok' && !state.priceError && x.as_of === marketReferenceDay(now(), options.calendar) && x.code === state.priceCode && !!options.quoteFresh?.({price:x.reference_price,quote_ts:x.quote_at},now()); }
  function exitPlan() { return state.price?.status === 'ok' ? options.exitPlan?.(state.price.code, state.price.scenarios) : null; }
  function usablePrice() { return freshPrice() && state.price.plan_available && exitPlan()?.available === true; }
  function render() {
    confirmations.reset(); const value = state.value, fresh = value && !state.error && value.as_of === marketReferenceDay(now(), options.calendar);
    if (marketHost) {
      const assessment = marketAssessment(value);
      nodes.title.textContent = assessment ? (fresh ? '当前判断：' : '历史参考（'+value.as_of+'），需复核：')+assessment.title : '当前行情待核验';
      nodes.quality.textContent = assessment ? '行情性质：'+assessment.quality+(fresh ? '' : '（历史参考）') : '';
      nodes.response.textContent = fresh && assessment ? '应对方式：'+assessment.response : '当前应对：等待最新合格证据；历史类型仅作参考';
      nodes.period.textContent = fresh && assessment ? '适合周期：'+assessment.period : '适合周期：待当前行情更新后复核';
      nodes.status.textContent = value ? (fresh ? '最近合格收盘' : '历史参考，当前待核验') + ' · 数据日 ' + value.as_of + ' · 生成 ' + value.built_at + (state.error ? ' · ' + state.error : '') : state.error || '等待市场日终证据发布';
      if (value) {
        const b = value.evidence.breadth, i = value.evidence.indices;
        nodes.evidence.textContent = '上涨 ' + b.advancing + ' / 下跌 ' + b.declining + ' / 平盘 ' + b.unchanged + '；有效 ' + b.valid + ' / 样本 ' + b.total + '，当日零成交/未交易 ' + b.suspended + '，缺失 ' + b.missing + '；覆盖率 ' + (b.coverage * 100).toFixed(1) + '%。沪深300近20日 ' + (i.large.return20 * 100).toFixed(2) + '%，量比 ' + i.large.volume_ratio.toFixed(2) + '；中证1000近20日 ' + (i.small.return20 * 100).toFixed(2) + '%，量比 ' + i.small.volume_ratio.toFixed(2);
        nodes.reason.textContent = assessment ? '判断依据：'+assessment.supporting.join('；') : '';
        nodes.missing.textContent = (assessment ? '反向信号：'+(assessment.opposing.join('；') || '仍需关注行情变化')+'。' : '')
          +'严格条件核验：'+value.classification.reasons.join('；')+'。证据缺项：'+value.classification.missing.join('；');
        marketHost.setAttribute('data-market-snapshot', value.snapshot_id);
      }
      const choices = marketConfirmationChoices(value), next = choices.join('|');
      if (signature !== next) { signature = next; nodes.category.textContent = ''; for (const id of choices) { const option = researchNode(doc, nodes.category, 'option', '', MARKET_REGIME_LABELS[id]); option.value = id; } }
      nodes.category.hidden = !choices.length; nodes.confirm.hidden = !choices.length;
      nodes.confirm.disabled = !fresh || !choices.length || !confirmations.state.loaded || confirmations.state.busy;
      const saved = confirmations.state.items.market;
      nodes.confirmState.textContent = confirmations.state.error || (!confirmations.state.owner ? '登录后可保存个人确认' : saved ? '个人确认：' + MARKET_REGIME_LABELS[saved.category] + ' · ' + saved.as_of + (fresh && saved.snapshot_id === value?.snapshot_id ? '（对应当前证据）' : '（需复核）') : '人工记录（可选）：未填写');
    }
    if (priceHost) {
      const price = state.price, plan = exitPlan(), current = freshPrice();
      const money = value => Number.isFinite(value) ? '¥' + value.toFixed(2) : '—';
      nodes.price.textContent = state.priceLoading ? '正在测算…' : current ? price.code + ' · 20日 ' + money(price.scenarios[0].price) + ' / 60日 ' + money(price.scenarios[1].price) : price?.status==='ok' ? '历史情景（'+price.as_of+'，当前计划待核验）：20日 '+money(price.scenarios[0].price)+' / 60日 '+money(price.scenarios[1].price) : '—';
      nodes.priceReason.textContent = (state.priceError?state.priceError+'；':'') + (price ? '数据日 ' + (price.as_of || '未知') + '；拟合窗口 ' + (price.window_start || '未知') + ' 至 ' + (price.window_end || '未知') + '；' + price.errors.join('；') + (price.status === 'ok' ? !current ? '数据已过期，需重新测算' : '依据：最近60个有效收盘价的对数线性趋势，日趋势 ' + ((Math.exp(price.model.slope_daily) - 1) * 100).toFixed(3) + '%；日波动 ' + (price.model.volatility_daily * 100).toFixed(2) + '%；以收盘 ' + money(price.model.anchor_price) + ' 推算，当前源报价 ' + money(price.reference_price) : '') : '输入代码，或从持仓中选择股票');
      nodes.priceTable.textContent = '';
      if (current) {
        const header = researchNode(doc, researchNode(doc, nodes.priceTable, 'thead'), 'tr');
        for (const title of ['假设情景（不触发交易）', '候选价', '波动情景区间', '卖出股数', '卖后剩余', '卖出费用', '预计到账', '分摊买入含费成本', '扣费后盈利']) researchNode(doc, header, 'th', '', title);
        const body = researchNode(doc, nodes.priceTable, 'tbody');
        price.scenarios.forEach((scenario, i) => {
          const stage = plan?.stages[i], row = researchNode(doc, body, 'tr');
          for (const text of [(i ? '未来60日／假设卖余股' : '未来20日／假设卖一半'), money(scenario.price), money(scenario.low) + '～' + money(scenario.high), stage ? stage.shares + ' 股' : '待核验', stage ? stage.remaining + ' 股' : '—', money(stage?.sell_fee), money(stage?.cash), money(stage?.allocated_cost), money(stage?.net)]) researchNode(doc, row, 'td', '', text);
        });
      }
      nodes.profit.textContent = current ? (price.plan_available ? '' : '暂无可用的向上止盈计划：' + price.plan_errors.join('；') + '。') + (plan?.text || '个人持仓尚未加载，数量与盈利待核验') + (Number.isFinite(plan?.net_total) ? ' 两档合计预计到账 ' + money(plan.cash_total) + '，扣费后净盈利 ' + money(plan.net_total) : '') : '';
      nodes.invalidation.textContent = current ? '失效条件：收盘跌破当前20日均线 ' + money(price.model.invalidation_price) + '、趋势转为非正、报价或复权基准失效、持仓或费率变化时须重算；超过对应期限未达价也须重算。候选价不等于触价保证，未来途中触价也不等于期末价格。' : '';
      nodes.priceConfirm.disabled = !usablePrice() || !confirmations.state.loaded || confirmations.state.busy;
      const saved = confirmations.state.items['price:' + state.priceCode];
      const matching = usablePrice() && saved?.snapshot_id === price?.snapshot_id && saved?.exit_plan
        && saved.target_price === price.target_price && saved.exit_plan.first_price === price.scenarios[0].price
        && saved.exit_plan.first_shares === plan.stages[0].shares && saved.exit_plan.final_shares === plan.stages[1].shares
        && plan?.total_shares === saved.exit_plan.total_shares && plan.cost_basis === saved.exit_plan.cost_basis && plan.fee_key === saved.exit_plan.fee_key;
      nodes.priceSaved.textContent = confirmations.state.error || (saved ? saved.exit_plan ? '已保存情景参考：20日 ' + money(saved.exit_plan.first_price) + ' 卖 ' + saved.exit_plan.first_shares + ' 股；60日 ' + money(saved.target_price) + ' 卖剩余 ' + saved.exit_plan.final_shares + ' 股 · ' + saved.as_of + (matching ? '' : '（需复核，不能当作当前可执行数量）') : '旧版历史参考：' + money(saved.target_price) + ' · ' + saved.as_of + '（不是预测，需重新测算）' : '尚未保存两档参考');
    }
  }
  async function refresh(force = false) {
    if (!marketHost && !priceHost && !options.checkMarket) return false;
    render(); if (doc.hidden) return false; if (marketHost || priceHost) await confirmations.load();
    if (!marketHost && !options.checkMarket || state.loading || !force && state.lastAttempt !== null && now() - state.lastAttempt < 300000) { render(); return false; }
    state.lastAttempt = now(); state.loading = true; options.onChange?.(state);
    try {
      const value = await readMarketReferenceResponse(await options.fetch(options.cloud ? '/api/market/environment' : MARKET_ENVIRONMENT_SOURCE, { cache: 'no-store', redirect: 'manual', signal: AbortSignal.timeout(12000) }));
      await validateMarketEnvironment(value, now(), options.calendar, options.crypto || globalThis.crypto);
      if (state.value && (value.as_of < state.value.as_of || Date.parse(value.built_at) < Date.parse(state.value.built_at))) throw new Error('市场版本倒退');
      state.value = value; state.error = ''; state.lastSuccess = now(); return true;
    } catch { state.error = '来源更新失败，保留原日期待复核'; return false; }
    finally { state.loading = false; render(); options.onChange?.(state); }
  }
  // 持仓表复用同一价格验证，仅缓存公开情景；私人股数和盈亏每次从当前台账计算。
  const holdingPrices = new Map(); let holdingLoading = false;
  async function readPrice(code) {
      const response = await options.fetch((options.cloud ? '' : 'https://a-share-long-term-dashboard.hybrid-klluq-3476.chatgpt.site') + '/api/price-target?code=' + code, { cache: 'no-store', redirect: 'manual', signal: AbortSignal.timeout(12000) });
      const value = await readMarketReferenceResponse(response.status === 503 ? new Response(response.body, { status: 200, headers: response.headers }) : response);
      if (value.schema_version !== 2 || value.kind !== 'touzi-price-target-v2' || value.code !== code || !['ok', 'unavailable'].includes(value.status)
        || !Array.isArray(value.errors) || value.errors.length > 20 || value.errors.some(x => typeof x !== 'string' || x.length > 1000)
        || value.status === 'ok' && (!/^[a-f0-9]{64}$/.test(value.snapshot_id) || !Number.isFinite(value.target_price) || !Number.isFinite(value.reference_price)
          || value.reference_price <= 0 || value.target_price <= 0 || !marketReferenceDate(value.as_of) || value.as_of > marketReferenceDay(now(), options.calendar)
          || !marketReferenceStamp(value.quote_at, now()) || !options.quoteFresh?.({price:value.reference_price,quote_ts:value.quote_at},now())
          || !marketReferenceDate(value.window_start) || !marketReferenceDate(value.window_end)
          || value.window_start >= value.window_end || value.window_end !== value.as_of
          || value.errors.length || value.method !== 'trend-60-log-20-60-v1' || value.basis !== 'qfq-normalized-to-close' || !marketReferenceStamp(value.built_at, now())
          || !validScenarios(value))) throw new Error('参考价未通过核验');
    return value;
  }
  function priceReference(code) {
    const item = holdingPrices.get(code);
    if (!item) return { loading: false, value: null, fresh: false, plan: null, error: '' };
    const value = item.value;
    const fresh = !item.error && value?.status === 'ok' && value.as_of === marketReferenceDay(now(), options.calendar)
      && !!options.quoteFresh?.({price:value.reference_price,quote_ts:value.quote_at},now());
    return { ...item, fresh, plan: fresh ? options.exitPlan?.(code,value.scenarios) : null };
  }
  async function loadHoldingPrices(codes) {
    if (holdingLoading || doc.hidden) return false;
    const pending = [...new Set(codes)].filter(code => /^(?:6\d{5}|[03]\d{5})$/.test(code)).slice(0,100)
      .filter(code => !holdingPrices.has(code) || now() - holdingPrices.get(code).attempt_at >= 300000);
    if (!pending.length) return false;
    holdingLoading = true;
    async function worker() {
      for (;;) {
        if (doc.hidden) return;
        const code = pending.shift(); if (!code) return;
        const previous=holdingPrices.get(code)?.value||null;
        holdingPrices.set(code,{value:previous,error:'',loading:true,attempt_at:now()});
        try { const value = await readPrice(code); if(value.status!=='ok')throw Error(value.errors.join('；')||'来源暂不可用'); holdingPrices.set(code,{value,error:'',loading:false,attempt_at:now()}); }
        catch { holdingPrices.set(code,{value:previous,error:'止盈参考来源暂不可用，保留原情景及日期作历史参考，当前可执行计划待核验',loading:false,attempt_at:now()}); }
        options.onPriceChange?.(code);
      }
    }
    try { await Promise.all([worker(),worker()]); return true; }
    finally { holdingLoading = false; }
  }
  async function selectPrice(raw) {
    if (priceHost) priceHost.open = true;
    const code = String(raw || '').trim();
    if (!/^(?:6\d{5}|[03]\d{5})$/.test(code)) { state.priceError = '请输入支持的沪深A股六位代码'; render(); return false; }
    const previous=state.priceCode===code?state.price:holdingPrices.get(code)?.value||null;
    const current = ++requestId; state.priceCode = code; state.price = previous; state.priceError = ''; state.priceLoading = true; if (nodes.code) nodes.code.value = code; render();
    try {
      const value = await readPrice(code);
      if(value.status!=='ok')throw Error(value.errors.join('；')||'来源暂不可用');
      if (current !== requestId) return false; state.price = value;
      holdingPrices.set(code,{value,error:'',loading:false,attempt_at:now()});options.onPriceChange?.(code);return true;
    } catch (error) { if (current === requestId) {
      state.priceError = '参考价来源暂不可用，保留原情景及日期作历史参考，当前可执行计划待核验：'+error.message;
      holdingPrices.set(code,{value:previous,error:state.priceError,loading:false,attempt_at:now()});options.onPriceChange?.(code);
    } return false; }
    finally { if (current === requestId) { state.priceLoading = false; render(); } }
  }
  render(); return { state, confirmations, refresh, render, selectPrice, priceReference, loadHoldingPrices };
}

function validScenarios(value) {
  const positive = x => Number.isFinite(x) && x > 0 && x < 1000000;
  const model = value.model;
  if (!model || model.sample_days !== 60 || !Number.isFinite(model.slope_daily) || !Number.isFinite(model.volatility_daily) || model.volatility_daily < 0
    || ![model.anchor_price, model.ma20, model.ma60, model.invalidation_price].every(positive)
    || model.invalidation_price !== model.ma20 || typeof value.plan_available !== 'boolean'
    || !Array.isArray(value.plan_errors) || value.plan_errors.length > 20 || value.plan_errors.some(x => typeof x !== 'string' || x.length > 1000)
    || !Array.isArray(value.scenarios) || value.scenarios.length !== 2) return false;
  if (!value.scenarios.every((x, i) => x && x.horizon === (i ? 60 : 20) && [x.price, x.low, x.high].every(positive) && x.low <= x.price && x.price <= x.high)) return false;
  const cents = x => Math.round(x * 100) / 100;
  if (!value.scenarios.every(x => {
    const center = model.anchor_price * Math.exp(model.slope_daily * x.horizon), width = model.volatility_daily * Math.sqrt(x.horizon);
    return x.price === cents(center) && x.low === cents(center * Math.exp(-width)) && x.high === cents(center * Math.exp(width));
  })) return false;
  const [first, final] = value.scenarios;
  const available = model.slope_daily > 0 && model.anchor_price > model.ma20 && model.ma20 > model.ma60
    && first.price > Math.max(value.reference_price, model.anchor_price) && final.price > first.price;
  return value.target_price === final.price && value.plan_available === available && (available ? !value.plan_errors.length : value.plan_errors.length > 0);
}

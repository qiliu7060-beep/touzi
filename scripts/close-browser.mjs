import { validateStockScoreBasis, scoreBasisText } from './score-continuity.mjs';
import { calendarRuntime, validCalendar } from './market-calendar.mjs';
// 展示排序只复制索引，不改写不可变快照或分片身份。
export function sortCloseIndex(index) {
  const actions = ['建仓', '接近建仓', '观望', '回避', '候选', '待核验'];
  const rank = action => { const value = actions.indexOf(action); return value < 0 ? actions.length : value; };
  const grade = item => ['A+','A','B','C','D'].includes(item.grade) ? ['A+','A','B','C','D'].indexOf(item.grade) : Number.isFinite(item.total) ? item.total >= 80 ? 0 : item.total >= 72 ? 1 : item.total >= 62 ? 2 : item.total >= 50 ? 3 : 4 : 5;
  const complete = item => item.capital_status === 'ok' && Number.isFinite(item.capital_score);
  return index.slice().sort((left, right) => rank(left.action) - rank(right.action)
    || grade(left) - grade(right)
    || Number(complete(right)) - Number(complete(left))
    || (complete(left) && complete(right) ? right.capital_score - left.capital_score : 0)
    || (Number.isFinite(right.total) ? right.total : -Infinity) - (Number.isFinite(left.total) ? left.total : -Infinity)
    || (left.code < right.code ? -1 : left.code > right.code ? 1 : 0));
}

// 共享公开资金合同；缺失能力保持未知，不能将部分分项归一化成完整资金分。
export function validateCapitalIndex(item) {
  if (item.capital_status === undefined && item.capital_score === undefined) return;
  if (!['ok','partial','unavailable'].includes(item.capital_status)
    || (item.capital_status === 'ok' ? !Number.isFinite(item.capital_score) || item.capital_score < 0 || item.capital_score > 100 : item.capital_score !== null)) throw new Error('资金索引未通过核验');
}
export function validateCapitalAnalysis(entry, item, day, builtAt) {
  validateCapitalIndex(item);
  const analysis = entry.capital_analysis;
  if (analysis === undefined) {
    if (item.capital_status !== undefined) throw new Error('资金能力与索引不一致');
    return;
  }
  if (!analysis || analysis.schema_version !== 1 || analysis.rule_version !== 'capital-ranking-v1'
    || !['ok','partial','unavailable'].includes(analysis.status) || analysis.as_of !== day
    || !Array.isArray(analysis.missing) || !analysis.missing.every(x => typeof x === 'string' && x.length <= 2000)
    || !analysis.parts || !analysis.evidence) throw new Error('资金评估格式或日期未通过核验');
  const weights = {volume_direction:.30,volume_activity:.10,households:.25,holder_change:.25,holder_continuity:.10};
  let total = 0, known = 0;
  for (const [key, weight] of Object.entries(weights)) {
    const part = analysis.parts[key];
    if (!part || part.weight !== weight || !['ok','missing'].includes(part.status)
      || typeof part.note !== 'string' || part.note.length > 5000
      || (part.status === 'ok' ? !Number.isFinite(part.score) || part.score < 0 || part.score > 100 : part.score !== null)) throw new Error('资金分项未通过核验');
    if (part.status === 'ok') { known++; total += part.score * weight; }
  }
  if (analysis.status === 'unavailable' && known !== 0 || analysis.status === 'partial' && known === 0
    || analysis.status === 'ok' && analysis.missing.length || analysis.status !== 'ok' && !analysis.missing.length) throw new Error('资金状态与缺项不一致');
  if (analysis.status === 'ok' ? known !== 5 || !Number.isFinite(analysis.score) || Math.abs(total-analysis.score) > .011
    : analysis.score !== null || known === 5) throw new Error('资金总分与覆盖不一致');
  if (item.capital_status !== analysis.status || item.capital_score !== analysis.score) throw new Error('资金明细与索引不一致');
  const limit=Date.parse(builtAt || day+'T23:59:59+08:00');
  const validDay=value=>typeof value==='string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value+'T12:00:00Z')) && new Date(value+'T12:00:00Z').toISOString().slice(0,10)===value;
  for (const [source,keys] of Object.entries({prices:['volume_direction','volume_activity'],households:['households'],holders:['holder_change','holder_continuity']})) {
    if (!keys.some(key=>analysis.parts[key].status==='ok')) continue;
    const evidence=analysis.evidence[source], fetched=Date.parse(evidence?.fetched_at);
    if (!evidence || typeof evidence.source!=='string' || !evidence.source || !['network','cache'].includes(evidence.fetch_status)
      || !Number.isFinite(fetched) || !/(?:Z|[+-]\d{2}:\d{2})$/.test(evidence.fetched_at)
      || fetched>limit+60000 || limit-fetched>7*86400000 || !Array.isArray(evidence.rows) || !evidence.rows.length) throw new Error('资金来源证据缺失或已过期');
    for (const row of evidence.rows) {
      const report=source==='prices'?row.date:row.report_date;
      if (!validDay(report) || report>day
        || source!=='prices' && (typeof row.disclosed_at!=='string' || !validDay(row.disclosed_at.slice(0,10)) || row.disclosed_at.slice(0,10)<report || row.disclosed_at.slice(0,10)>day)) throw new Error('资金报告或披露时点未通过核验');
    }
  }

}

export function closeCapitalEvidenceHTML(entry) {
  const a = entry?.capital_analysis;
  if (!a) return '<p>资金待评估：此历史评分未提供资金能力。</p>';
  const labels = {volume_direction:'20日量价方向',volume_activity:'相对量能与拥挤',households:'股东户数',holder_change:'可比流通股东变化',holder_continuity:'连续持有'};
  const sources = [['prices','成交量与量价','交易日收盘'],['households','股东户数','定期报告或临时披露'],['holders','十大流通股东','定期报告或临时披露']];
  const sourceRows = sources.map(([key,label,frequency]) => {
    const source = a.evidence?.[key] || {}, rows = Array.isArray(source.rows) ? source.rows : [];
    const reports = key === 'prices' ? rows.slice(-1) : rows.slice(0,3);
    const periods = reports.map(row => key === 'prices' ? row.date : row.report_date).filter(Boolean);
    const disclosures = reports.map(row => row.disclosed_at || '来源未提供');
    const status = {network:'网络获取成功',cache:'复用缓存（本次未重新取源）',failed:'来源获取失败'}[source.fetch_status] || '来源状态未提供';
    return '<tr data-capital-source="'+key+'"><th scope="row">'+label+'</th><td>'+frequency+'</td><td>'+closeEscape(periods.join('、') || '来源未提供')
      +'</td><td>'+closeEscape(key === 'prices' ? '不适用（市场日线）' : disclosures.join('、') || '来源未提供')
      +'</td><td>'+closeEscape(source.fetched_at || '来源未提供')+'</td><td>'+closeEscape(status)+'</td></tr>';
  }).join('');
  return '<p>独立资金评估：' + (a.status === 'ok' ? closeEscape(a.score.toFixed(2)) + ' / 100' : '待评估（资料不完整）')
    + ' · 截至 ' + closeEscape(a.as_of) + '；不改变基本面总分或建仓底线。</p><ul>'
    + Object.entries(labels).map(([key,label]) => { const p=a.parts?.[key]; return '<li>'+label+'：'+(p?.status === 'ok' ? closeEscape(p.score.toFixed(2)) : '待核验')+' · '+closeEscape(p?.note || '')+'</li>'; }).join('')
    + '</ul><p>'+closeEscape((a.missing || []).join('；'))+'</p><p>股东数据按最近已披露报告期，不代表当天增持；退出前十不等于清仓。</p>'
    + '<div style="overflow-x:auto"><table data-capital-source-dates><caption>资金数据更新频率与日期</caption><thead><tr><th>数据</th><th>来源发布频率</th><th>观测日 / 报告期</th><th>正式披露日</th><th>实际成功获取时间</th><th>取源状态</th></tr></thead><tbody>'+sourceRows+'</tbody></table></div>'
    + '<p class="small muted">报告期、披露日与获取时间分别保留；缓存复用期限不代表发布频率。获取时间变新不代表出现新报告；缺资料不按零分补齐。资金单项计算时间未独立提供；收盘批次生成时间另列，不能替代单项计算时间。</p>'
    + '<details><summary>资金来源与报告期证据</summary><pre>'+closeEscape(JSON.stringify(a.evidence,null,2))+'</pre></details>';
}

// 仅投影已发布日期；报价时间不是抓取时间，源更新时间不是正式披露日。
function closeSelectionDatesHTML(entry, snapshot) {
  const financial = entry.financial_analysis || {}, metrics = financial.metrics || {};
  const reports = [...new Set(Object.values(metrics).map(item => item?.report_date).filter(Boolean))];
  const unknown = '来源未提供';
  return '<div data-selection-dates><p>收盘评分日 '+closeEscape(snapshot?.score_date || unknown)+'；批次生成 '+closeEscape(snapshot?.built_at || unknown)
    +'。各指标独立计算时间未提供；本页读取时间另列，不代表重新评分。</p><ul>'
    + '<li>价格 / PE / PB：按交易日行情更新；本次报价时间 '+closeEscape(entry.quote_ts || unknown)+'；估值历史独立获取时间 '+unknown+'。</li>'
    + '<li>财务：按定期报告及更正披露；报告期 '+closeEscape(reports.join('、') || unknown)+'；实际获取 '+closeEscape(financial.fetched_at || unknown)
    +'；来源更新时间 '+closeEscape(financial.source_updated_at || unknown)+'；正式披露日 '+unknown+'。独立财务指标的报告期与取数时间见其来源明细。</li>'
    + '<li>分红：按事件更新；产业政策：按配置维护与事件更新。当前批次未提供这两类的独立获取及正式披露日期。</li></ul></div>';
}

// 收盘快照与实时价格分别管理；失败时只保留有原始日期的已核验历史结果。
function closeExpectedDate(calendar, now, calendarCheck) {
  if (!calendar || calendarCheck && !calendarCheck(calendar)) return null;
  calendar = calendarRuntime(calendar);
  const local = new Date(now + 28800000);
  let day = local.toISOString().slice(0, 10);
  if (day < calendar.start || day > calendar.end || !Array.isArray(calendar.closures)) return null;
  if (local.toISOString().slice(11, 16) < '15:00') day = new Date(Date.parse(day + 'T12:00:00Z') - 86400000).toISOString().slice(0, 10);
  for (let i = 0; i < 30; i++) {
    if (day < calendar.start) return null;
    const weekday = new Date(day + 'T12:00:00Z').getUTCDay();
    if (weekday !== 0 && weekday !== 6 && !calendar.closures.some(range => day >= range[0] && day <= range[1])) {
      return day;
    }
    day = new Date(Date.parse(day + 'T12:00:00Z') - 86400000).toISOString().slice(0, 10);
  }
  return null;
}

export function closeScoreIsCurrent(snapshot, now, calendarCheck) {
  return !!snapshot && snapshot.score_date === closeExpectedDate(snapshot.trading_calendar, now, calendarCheck);
}

// 仅紧邻上一交易日且来源核验成功时，将收盘后的等待说明为例行等待。
export function closeScoreAvailability(state, now, calendarCheck) {
  const snapshot = state.snapshot;
  if (!snapshot) return { kind: 'unavailable', message: state.error || '收盘评分尚未完成加载或发布' };
  if (state.sourceFailure) return { kind: 'source_error', message: '收盘评分来源核验失败，更新延迟，当前仅为历史结果：' + state.error };
  const expected = closeExpectedDate(snapshot.trading_calendar, now, calendarCheck);
  if (!expected) return { kind: 'calendar_error', message: '评分交易日历无法核验，当前仅为历史结果' };
  if (expected === snapshot.score_date && state.status === 'ok') return { kind: 'current', message: '最近合格收盘评分已核验' };
  const local = new Date(now + 28800000), day = local.toISOString().slice(0, 10);
  const previous = closeExpectedDate(snapshot.trading_calendar, Date.parse(day + 'T14:59:00+08:00'), calendarCheck);
  if (expected === day && snapshot.score_date === previous) {
    const beforeStart = local.toISOString().slice(11, 16) < '17:23';
    return { kind: beforeStart ? 'waiting' : 'pending', message: beforeStart
      ? '等待 ' + expected + ' 收盘评分（首轮计划北京时间17:23启动）'
      : expected + ' 收盘评分尚未发布；首轮计划北京时间17:23启动，完成时间以实际发布为准' };
  }
  return { kind: 'delayed', message: '公开收盘评分更新延迟，当前仅为历史结果；应有评分日期：' + expected };
}

// 可选canonical宏观快照是收盘评分证据，不追写独立当前宏观卡片。
export function validateCloseMacroBasis(manifest, checks, sellChecks) {
  if (!Object.hasOwn(manifest, 'macro_basis')) return;
  const b = manifest.macro_basis;
  const keys = ['schema_version','input_policy','snapshot_id','as_of','computed_at','score'];
  const stamp = typeof b?.computed_at === 'string' ? Date.parse(b.computed_at) : NaN;
  const rawDay = typeof b?.computed_at === 'string' ? b.computed_at.slice(0,10) : '';
  const dayStamp = Date.parse(rawDay+'T00:00:00Z');
  if (!b || typeof b !== 'object' || Array.isArray(b) || Object.keys(b).length !== keys.length || !keys.every(k => Object.hasOwn(b,k))
    || b.schema_version !== 1 || b.input_policy !== 'upstream-observed-live' || !/^[a-f0-9]{64}$/.test(b.snapshot_id || '')
    || b.as_of !== manifest.score_date || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/.test(b.computed_at || '')
    || !Number.isFinite(stamp) || !Number.isFinite(dayStamp) || new Date(dayStamp).toISOString().slice(0,10) !== rawDay
    || Number(b.computed_at.slice(11,13)) > 23 || Number(b.computed_at.slice(14,16)) > 59 || Number(b.computed_at.slice(17,19)) > 59
    || stamp > Date.parse(manifest.built_at)
    || new Date(stamp+28800000).toISOString().slice(0,10) !== b.as_of
    || !Number.isFinite(b.score) || b.score < 0 || b.score > 100) throw new Error('收盘宏观基准未通过核验');
  if (checks) {
    const macro = checks.filter(c => c.key === 'macro');
    if (macro.length !== 1 || macro[0].known !== true || macro[0].value !== b.score || !Number.isFinite(macro[0].threshold)
      || !Number.isFinite(manifest.plan?.buy_min_macro_score) || macro[0].threshold !== manifest.plan.buy_min_macro_score
      || macro[0].hit !== (b.score >= macro[0].threshold)) throw new Error('收盘宏观检查与冻结基准不一致');
  }
  for (const check of sellChecks || []) {
    if (['sell_macro_score','sell_macro_reduce_score'].includes(check.key)
      && (check.known !== true || check.value !== b.score || !Number.isFinite(manifest.plan?.[check.key])
        || check.threshold !== manifest.plan[check.key] || check.hit !== (b.score <= check.threshold))) throw new Error('收盘宏观卖出检查与冻结基准不一致');
  }
}
export function closeCanonicalUpgrade(old, next) {
  return !Object.hasOwn(old,'macro_basis') && !!next.macro_basis && old.score_date === next.score_date
    && Date.parse(next.built_at) > Date.parse(old.built_at);
}
function closeMacroText(snapshot) {
  const b = snapshot?.macro_basis;
  return b ? '本次评分采用宏观分 '+b.score+' · 计算时间 '+b.computed_at+' · 批次ID '+b.snapshot_id+'（日终冻结快照，独立当前宏观可能已推进）'
    : '本次评分采用历史宏观口径；宏观批次未提供';
}

export function validateCloseBrowserPayload(payload, now) {
  if (!payload || payload.schema_version !== 1 || payload.kind !== 'touzi-close-v1'
      || !/^\d{4}-\d{2}-\d{2}$/.test(payload.score_date || '')
      || !Number.isFinite(Date.parse(payload.built_at)) || Date.parse(payload.built_at) > now + 60000
      || !Number.isFinite(Date.parse(payload.quote_at)) || Date.parse(payload.quote_at) > Date.parse(payload.built_at)
      || new Date(Date.parse(payload.quote_at) + 28800000).toISOString().slice(0, 10) !== payload.score_date
      || new Date(Date.parse(payload.quote_at) + 28800000).toISOString().slice(11, 16) < '15:00'
      || !Array.isArray(payload.index) || !payload.index.length || payload.index.length > 10000 || !payload.entries || Array.isArray(payload.entries)) {
    throw new Error('收盘评分格式或日期未通过核验');
  }
  if (!validCalendar(payload.trading_calendar, payload.score_date)) throw new Error('收盘评分日历未通过核验');
  validateCloseMacroBasis(payload);
  const seen = new Set();
  payload.index.forEach(item => {
    if (!item || !/^\d{6}$/.test(item.code) || seen.has(item.code) || typeof item.name !== 'string'
        || !['建仓','接近建仓','观望','回避','待核验','候选'].includes(item.action)
        || item.name.length > 100 || item.total !== null && (!Number.isFinite(item.total) || item.total < 0 || item.total > 100)) {
      throw new Error('收盘评分索引未通过核验');
    }
    seen.add(item.code);
    validateCapitalIndex(item);
  });
  const universe = payload.universe || {};
  if (!['market_total','eligible_total','attempted','scored','failed','excluded'].every(key => Number.isSafeInteger(universe[key]) && universe[key] >= 0)
      || universe.scored !== payload.index.length || universe.attempted !== universe.scored + universe.failed
      || universe.eligible_total !== universe.attempted || universe.market_total !== universe.eligible_total + universe.excluded) {
    throw new Error('收盘评分覆盖数量不一致');
  }
  if (!payload.plan || !payload.fees || !['sell_stop_loss','sell_take_profit','reduce_ratio'].every(key => Number.isFinite(payload.plan[key]))
      || payload.plan.sell_stop_loss < -1 || payload.plan.sell_stop_loss >= 0 || payload.plan.sell_take_profit <= 0
      || payload.plan.reduce_ratio < 0 || payload.plan.reduce_ratio > 1
      || !['commission_min','commission_rate','stamp_duty_rate','transfer_fee_rate'].every(key => Number.isFinite(payload.fees[key]) && payload.fees[key] >= 0)) {
    throw new Error('收盘评分规则或费率缺失');
  }
  Object.keys(payload.entries).forEach(code => {
    const entry = payload.entries[code];
    if (!seen.has(code) || !entry || entry.code && entry.code !== code
        || entry.total !== null && (!Number.isFinite(entry.total) || entry.total < 0 || entry.total > 100)
        || !Number.isFinite(entry.price) || entry.price <= 0 || !Number.isFinite(Date.parse(entry.quote_ts))
        || Date.parse(entry.quote_ts) > Date.parse(payload.built_at)
        || new Date(Date.parse(entry.quote_ts) + 28800000).toISOString().slice(0, 10) !== payload.score_date
        || new Date(Date.parse(entry.quote_ts) + 28800000).toISOString().slice(11, 16) < '15:00'
        || !Array.isArray(entry.buy_checks) || !entry.buy_checks.length || entry.buy_checks.length > 40
        || !entry.buy_checks.every(check => check && typeof check.key === 'string' && typeof check.label === 'string'
          && typeof check.hit === 'boolean' && typeof check.known === 'boolean' && (!check.hit || check.known)) || !entry.sell_snapshot
        || !['exit','reduce','warn','missing','missing_warn'].every(key => Array.isArray(entry.sell_snapshot[key]) && entry.sell_snapshot[key].every(value => typeof value === 'string'))) {
      throw new Error('收盘评分明细未通过核验');
    }
    validateCloseMacroBasis(payload, entry.buy_checks, entry.sell_checks);
    validateStockScoreBasis(entry, payload.score_date, payload.built_at);
    const item = payload.index.find(value => value.code === code);
    if (entry.total !== item.total || entry.action !== item.action) throw new Error('收盘评分明细与索引不一致');
    validateCapitalAnalysis(entry, item, payload.score_date, payload.built_at);
    if (entry.action === '建仓' && entry.buy_checks.some(check => !check.hit || !check.known)) throw new Error('收盘建仓条件未全部通过');
  });
  return payload;
}

function closeEscape(value) {
  return String(value == null ? '' : value).replace(/[&<>"']/g, character => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[character]));
}

function closeSnapshotIdentity(payload) {
  return JSON.stringify(['kind', 'score_date', 'built_at', 'quote_at', 'universe', 'plan', 'fees', 'index', 'shards', 'macro_basis']
    .map(key => payload[key] === undefined ? null : payload[key]));
}

// 收盘后允许当日新公开风险首次提醒，旧收盘重复复核与个人成本变化继续抑制。
export function closePublicChanges(changed, previous, entries, snapshot, current, clock, financial) {
  if (!clock || clock.phase !== 'closed') return changed;
  if (!snapshot || !current || snapshot.score_date !== clock.day) return [];
  if (financial) return changed;
  return changed.flatMap(item => {
    const entry = entries[item.code], summary = entry && entry.sell_snapshot;
    if (!summary) return [];
    const exits = summary.exit || [], reductions = summary.reduce || [];
    const action = exits.length ? '清仓' : reductions.length ? '减仓' : '';
    const reasons = (action === '清仓' ? exits : reductions).filter(reason => item.reasons.includes(reason));
    const old = previous[item.code];
    if (!reasons.length || old && old.action === action && reasons.every(reason => old.reasons.includes(reason))) return [];
    return [Object.assign({}, item, { action, reasons })];
  });
}

export function createCloseBrowser(options) {
  const state = { snapshot: null, index: [], entries: {}, drafts: {}, query: '', action: '', page: 1, pageSize: 100,
    visible: [], status: 'waiting', error: '', sourceFailure: false, lastSuccess: null, lastAttempt: 0, loading: false, attempted: false };
  const request = options.fetch;
  const now = options.now || (() => Date.now());
  const pending = new Map(), parts = new Map();
  let viewRequest = 0;
  function notify() { if (options.onChange) options.onChange(state); }
  function matching() {
    const query = state.query.toLowerCase();
    return state.index.filter(item => (!query || item.code.includes(query) || item.name.toLowerCase().includes(query))
      && (!state.action || item.action === state.action));
  }
  function viewCodes() { return matching().slice((state.page - 1) * state.pageSize, state.page * state.pageSize).map(item => item.code); }
  function accept(payload, setVisible) {
    validateCloseBrowserPayload(payload, now());
    if (state.snapshot && payload.score_date === state.snapshot.score_date
        && closeSnapshotIdentity(payload) !== closeSnapshotIdentity(state.snapshot) && !closeCanonicalUpgrade(state.snapshot,payload)) {
      throw new Error('同日合格收盘评分不能被另一版本覆盖');
    }
    if (state.snapshot && (payload.score_date < state.snapshot.score_date
        || payload.score_date === state.snapshot.score_date && Date.parse(payload.built_at) < Date.parse(state.snapshot.built_at))) return false;
    const same = state.snapshot && payload.score_date === state.snapshot.score_date && payload.built_at === state.snapshot.built_at;
    state.attempted = true;
    state.entries = Object.assign(same ? state.entries : {}, payload.entries);
    state.snapshot = payload; state.index = sortCloseIndex(payload.index);
    state.status = payload.status === 'delayed' || !closeScoreIsCurrent(payload, now(), options.calendarCheck) ? 'delayed' : 'ok';
    state.error = Array.isArray(payload.errors) ? payload.errors.join('；') : '';
    state.sourceFailure = payload.source_failure === true || !!state.error && state.error !== '最新收盘评分尚未完成或超出已核验日历；当前显示历史收盘日期';
    if (!state.sourceFailure) state.lastSuccess = now();
    if (setVisible) state.visible = viewCodes();
    notify(); return true;
  }
  async function json(url, maximum) {
    const response = await request(url, { cache: 'no-store', redirect: 'manual', signal: AbortSignal.timeout(15000) });
    if (!response.ok) throw new Error('收盘评分来源暂不可用');
    if (Number(response.headers && response.headers.get('content-length') || 0) > maximum) throw new Error('收盘评分响应过大');
    if (response.arrayBuffer) {
      let bytes;
      if (response.body && response.body.getReader) {
        const reader = response.body.getReader(), chunks = [];
        let length = 0;
        try {
          for (;;) {
            const chunk = await reader.read(); if (chunk.done) break;
            length += chunk.value.byteLength;
            if (length > maximum) throw new Error('收盘评分响应过大');
            chunks.push(chunk.value);
          }
        } finally { await reader.cancel().catch(() => {}); }
        bytes = new Uint8Array(length);
        let offset = 0; chunks.forEach(chunk => { bytes.set(chunk, offset); offset += chunk.byteLength; });
      } else bytes = new Uint8Array(await response.arrayBuffer());
      if (bytes.byteLength > maximum) throw new Error('收盘评分响应过大');
      return { value: JSON.parse(new TextDecoder().decode(bytes)), bytes };
    }
    const value = await response.json();
    if (JSON.stringify(value).length > maximum) throw new Error('收盘评分响应过大');
    return { value, bytes: null };
  }
  async function staticPayload(codes, remote = false) {
    let base = '';
    let manifest;
    try { if (remote) throw new Error('检查规范源'); manifest = (await json('close-scores.json', 2 * 1024 * 1024)).value; }
    catch {
      base = 'https://raw.githubusercontent.com/qiliu7060-beep/touzi/close-data/';
      manifest = (await json(base + 'close-scores.json', 2 * 1024 * 1024)).value;
    }
    const shell = Object.assign({}, manifest, { entries: {} });
    validateCloseBrowserPayload(shell, now());
    if (!Array.isArray(manifest.shards) || manifest.shards.length > 1000) throw new Error('收盘评分分片目录缺失');
    const declared = new Map(), manifestCodes = new Set();
    manifest.shards.forEach(descriptor => {
      if (!descriptor || typeof descriptor.path !== 'string' || declared.has(descriptor.path)
          || !/^close-score-parts\/\d{4}-\d{2}-\d{2}-[a-f0-9]+-\d+\.json$/.test(descriptor.path)
          || !/^[a-f0-9]{64}$/.test(descriptor.sha256) || !Array.isArray(descriptor.codes)
          || !descriptor.codes.length || descriptor.codes.length > 100) throw new Error('收盘分片目录无效');
      declared.set(descriptor.path, descriptor);
      descriptor.codes.forEach(code => { if (!/^\d{6}$/.test(code) || manifestCodes.has(code)) throw new Error('收盘分片代码重复或无效'); manifestCodes.add(code); });
    });
    if (manifestCodes.size !== manifest.index.length || manifest.index.some(item => !declared.has(item.shard)
        || !declared.get(item.shard).codes.includes(item.code))) throw new Error('收盘目录与索引不一致');
    const index = new Map(manifest.index.map(item => [item.code, item]));
    const wanted = codes || sortCloseIndex(manifest.index).filter(item => (!state.query || (item.code + ' ' + item.name).toLowerCase().includes(state.query.toLowerCase()))
      && (!state.action || item.action === state.action)).slice((state.page - 1) * state.pageSize, state.page * state.pageSize).map(item => item.code);
    const paths = [...new Set(wanted.map(code => index.get(code) && index.get(code).shard).filter(Boolean))];
    const entries = {};
    // 分片逐个读取，避免多个4MiB响应同时占用内存。
    for (const path of paths) {
      const descriptor = manifest.shards.find(item => item.path === path);
      if (!/^close-score-parts\/\d{4}-\d{2}-\d{2}-[a-f0-9]+-\d+\.json$/.test(path)
          || !descriptor || !/^[a-f0-9]{64}$/.test(descriptor.sha256) || !Array.isArray(descriptor.codes) || descriptor.codes.length > 100) {
        throw new Error('收盘评分分片路径未通过核验');
      }
      const key = path + ':' + descriptor.sha256;
      let part = parts.get(key);
      if (!part) {
        const loaded = await json(base + path, 4 * 1024 * 1024);
        const crypto = options.crypto || (typeof globalThis !== 'undefined' && globalThis.crypto);
        if (!loaded.bytes || !crypto || !crypto.subtle) throw new Error('当前环境无法核验收盘分片摘要');
        const digest = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', loaded.bytes))).map(value => value.toString(16).padStart(2, '0')).join('');
        if (digest !== descriptor.sha256) throw new Error('收盘评分分片摘要不一致');
        part = loaded.value;
        if (part.schema_version !== 1 || part.kind !== 'touzi-close-part-v1' || part.score_date !== manifest.score_date
            || !part.entries || Object.keys(part.entries).length !== descriptor.codes.length
            || descriptor.codes.some(code => !Object.prototype.hasOwnProperty.call(part.entries, code)
              || !index.has(code) || index.get(code).shard !== path)) throw new Error('收盘评分分片内容不一致');
        // 完整分片校验后才进入缓存，不能仅验证本页选中的一行。
        validateCloseBrowserPayload(Object.assign({}, manifest, { entries: part.entries }), now());
        parts.set(key, part);
        if (parts.size > 30) parts.delete(parts.keys().next().value);
      }
      wanted.forEach(code => { if (part.entries[code]) entries[code] = part.entries[code]; });
    }
    const accepted = Object.assign({}, manifest, { entries, status: 'ok', errors: [] });
    if (!remote && !base && (!closeScoreIsCurrent(manifest, now(), options.calendarCheck) || !manifest.macro_basis)) {
      try { const latest = await staticPayload(codes, true);
        if (latest.score_date > manifest.score_date || closeCanonicalUpgrade(manifest,latest)) return latest;
        if (latest.score_date === manifest.score_date && closeSnapshotIdentity(latest) !== closeSnapshotIdentity(manifest)) throw new Error('同日收盘源冲突');
      } catch (error) {
        // 历史分片仍可展示，但规范源失败必须保留，不能冒充例行等待。
        accepted.source_failure = true;
        accepted.errors = ['收盘评分规范源核验失败：' + String(error.message || error)];
      }
    }
    return accepted;
  }
  async function load(codes) {
    const generation = codes ? 0 : ++viewRequest;
    if (!request) return false;
    if (codes && (!Array.isArray(codes) || codes.length > 100 || codes.some(code => !/^\d{6}$/.test(code)))) throw new Error('收盘评分股票查询无效');
    state.loading = true; state.attempted = true; state.lastAttempt = now();
    try {
      let payload;
      if (options.cloud) {
        const query = codes ? 'codes=' + codes.join(',') : 'page=' + state.page + '&page_size=' + state.pageSize
          + '&q=' + encodeURIComponent(state.query) + '&action=' + encodeURIComponent(state.action);
        payload = (await json('/api/scores/close?' + query, 8 * 1024 * 1024)).value;
      } else payload = await staticPayload(codes);
      if (!codes && generation !== viewRequest) return false;
      if (payload.status === 'unavailable') throw new Error((payload.errors || []).join('；') || '尚无合格收盘评分');
      return accept(payload, !codes);
    } catch (error) {
      if (codes || generation === viewRequest) {
        state.sourceFailure = true; state.error = String(error.message || error); state.status = state.snapshot ? 'delayed' : 'unavailable'; notify();
      }
      return false;
    } finally { state.loading = false; }
  }
  function ensure(codes) {
    const missing = [...new Set(codes)].filter(code => /^\d{6}$/.test(code) && state.index.some(item => item.code === code) && !state.entries[code]);
    if (!missing.length) return Promise.resolve(true);
    const key = missing.slice().sort().join(',');
    if (pending.has(key)) return pending.get(key);
    const result = (async () => {
      for (let i = 0; i < missing.length; i += 100) if (!await load(missing.slice(i, i + 100))) return false;
      return true;
    })().finally(() => pending.delete(key));
    pending.set(key, result); return result;
  }
  function remember(row) {
    const code = row.getAttribute('data-pick'), checkbox = row.querySelector('input[type=checkbox]');
    const price = row.querySelector('input.ip'), shares = row.querySelector('input.is');
    if (!/^\d{6}$/.test(code) || !checkbox || !price || !shares) return;
    state.drafts[code] = { code, name: row.getAttribute('data-name') || '', checked: checkbox.checked, price: price.value, shares: shares.value };
  }
  return { state, accept, load, ensure, matching, viewCodes, remember,
    availability: () => closeScoreAvailability(state, now(), options.calendarCheck),
    isCurrent: () => !!state.snapshot && state.status === 'ok' && closeScoreIsCurrent(state.snapshot, now(), options.calendarCheck),
    selected: () => Object.values(state.drafts).filter(item => item.checked),
    setView(query, action, page) { state.query = String(query || '').trim().slice(0, 80); state.action = String(action || ''); state.page = Math.max(1, Math.floor(page || 1)); return load(); },
    refresh(codes) { return load().then(async accepted => { if (accepted) return ensure(codes || []); return false; }); } };
}

// 两页共用发布值与门槛；只展示，不重新加权或按舍入数字重判。
export function closeSelectionAction(item, entry, snapshot) {
  if (item.action !== '建仓') return item.action;
  const checks = entry && entry.buy_checks;
  const required = ['total','quality','pe_percentile','pb_percentile','dividend_yield','pe_abs','graham','macro','debt_equity','capex_to_profit'];
  if (snapshot?.plan?.buy_max_rank_pct > 0) required.push('rank');
  // 索引只是排序摘要；完整明细通过既有校验并满足全部适用条件后才能展示建仓。
  return entry && entry.code === item.code && entry.action === item.action
    && Array.isArray(checks) && checks.length
    && checks.every(check => check && typeof check.key === 'string' && check.known === true && check.hit === true)
    && new Set(checks.map(check => check.key)).size === checks.length
    && required.every(key => checks.some(check => check.key === key)) ? '建仓' : '待核验';
}

export function closeSelectionEvidenceHTML(entry, snapshot) {
  if (!entry) return '<p>收盘指标与条件明细待加载</p>';
  const number = value => typeof value === 'number' && Number.isFinite(value) ? String(value) : '未提供';
  const checks = Array.isArray(entry.buy_checks) ? entry.buy_checks : [];
  const checkHTML = check => '<li data-selection-check="' + closeEscape(check.key) + '">' + closeEscape(check.label)
    + '：' + (!check.known ? '待核验' : check.hit ? '通过' : '未通过') + '；原值 ' + closeEscape(number(check.value))
    + '；阈值 ' + closeEscape(number(check.threshold)) + (check.note ? '；' + closeEscape(check.note) : '') + '</li>';
  const metrics = entry.financial_analysis && entry.financial_analysis.metrics || {};
  return '<p title="' + closeEscape(snapshot?.macro_basis?.snapshot_id || '') + '">' + closeEscape(closeMacroText(snapshot)) + '</p><p>企业评分：估值 ' + number(entry.valuation) + '；质量 ' + number(entry.quality) + '；分红 ' + number(entry.dividend)
    + '；行业政策 ' + number(entry.policy) + '。沿用发布总分，不重复计分。</p>'
    + (entry.score_basis ? '<p data-score-basis>'+closeEscape(scoreBasisText(entry.score_basis))+'。当前财务资格与来源健康另行核验，保留评分不表示旧财报在今天合格。</p>' : '')
    + closeSelectionDatesHTML(entry, snapshot) + closeCapitalEvidenceHTML(entry)
    + '<p>宏观择时门槛（收盘批次 ' + closeEscape(snapshot && snapshot.score_date || '未知') + ' 捕获；' + (snapshot?.macro_basis ? '采用上方冻结宏观批次' : '独立宏观来源版本未提供') + '）：</p><ul>'
    + (checks.filter(check => check.key === 'macro').map(checkHTML).join('') || '<li>宏观门槛未提供，待核验</li>') + '</ul>'
    + '<p>企业买入硬门槛（全部满足；高总分不替代底线）：</p><ul>' + (checks.filter(check => check.key !== 'macro').map(checkHTML).join('') || '<li>条件未提供，待核验</li>')
    + '</ul><p>共用财务指标（参与质量评分，并检查买入底线，不再加一次分）：</p><ul>'
    + ['debt_equity','capex_to_profit'].map(key => '<li>' + key + '：原值 ' + closeEscape(number(metrics[key] && metrics[key].value))
      + '；状态 ' + closeEscape(metrics[key] && metrics[key].status || 'missing') + '</li>').join('') + '</ul>';
}

export function updateCloseSelectionEvidence(doc, controller) {
  for (const row of Array.from(doc.querySelectorAll('tr[data-close-pick]'))) {
    const cell = row.querySelector('[data-pick-buy-checks]'); if (!cell) continue;
    const entry = controller.state.entries[row.getAttribute('data-pick')];
    const html = closeSelectionEvidenceHTML(entry, controller.state.snapshot);
    let details = cell.querySelector('[data-unified-selection-evidence]');
    if (!details) { details = doc.createElement('details'); details.setAttribute('data-unified-selection-evidence',''); cell.appendChild(details); }
    if (details.__selectionHTML !== html) { details.innerHTML = '<summary>统一评分与全部门槛依据</summary>' + html; details.__selectionHTML = html; }
  }
}

export function createCloseReportView(doc, controller, options = {}) {
  let host = null, body = null, ensuring = false, ensured = '';
  const history = doc.getElementById('sec-scores') || doc.getElementById('sec-track');
  if (!history || !options.isReportPage) return { render() {}, visibleCodes: () => [] };
  for (const id of ['sec-scores','sec-track']) {
    const section = doc.getElementById(id); if (!section || section.closest('[data-selection-history]')) continue;
    // 必须在接纳新CLOSE改写SITE之前捕获原批次，旧报告永不追写新日期。
    const historicalDate = section.getAttribute('data-score-as-of') || options.historyDate || '未提供';
    const historicalBuilt = section.getAttribute('data-score-built-at') || options.historyBuilt || '未提供';
    const archive = doc.createElement('details'), summary = doc.createElement('summary');
    archive.setAttribute('data-selection-history', id);
    summary.textContent = (id === 'sec-track' ? '报告生成时买卖跟踪（历史参考，不作为当前操作建议）' : '报告生成时评分（历史快照）') + ' · ' + historicalDate + ' · 生成 ' + historicalBuilt;
    section.parentNode.insertBefore(archive, section); archive.appendChild(summary); archive.appendChild(section);
    const oldHeading = section.querySelector('h2');
    if (oldHeading) oldHeading.textContent = id === 'sec-track' ? '报告生成时买卖跟踪（历史参考，不作为当前操作建议）' : '报告生成时企业评分（历史快照）';
    if (id === 'sec-track') for (const heading of Array.from(section.querySelectorAll('h3'))) {
      heading.textContent = '历史快照 · ' + heading.textContent.replace('需要动手的', '当时动作分类');
    }
    if (id === 'sec-track') for (const paragraph of Array.from(section.querySelectorAll('p'))) {
      if (paragraph.textContent.includes('这一节直接回答')) paragraph.textContent = '以下动作是报告生成时的历史记录，不作为当前买入或卖出建议。当前公开选股见统一收盘结果；个人持仓与卖出规则以我的持仓为准。';
    }
  }
  host = doc.getElementById('__close-report');
  if (!host) {
    const archive = history.closest('[data-selection-history]');
    host = doc.createElement('section'); host.id = '__close-report'; host.className = 'card'; archive.parentNode.insertBefore(host, archive);
    host.innerHTML = '<h2>当前统一选股结果（前50名）</h2><p id="__close-report-state"></p>'
      + '<p class="small">与勾选选股共用同一收盘评分及默认顺序。宏观负责择时门槛，企业分不再叠加宏观分；指标共用，风险底线保留。历史回测与下载仍保留原始日期。</p>'
      + '<div class="scroll"><table><thead><tr><th>代码</th><th>名称</th><th>收盘建议</th><th>总分</th><th>收盘价</th><th>收盘PE</th><th>收盘PB</th><th>收盘股息率%</th><th>估值分</th><th>质量分</th><th>分红分</th><th>行业政策分</th><th>统一条件与依据</th></tr></thead><tbody id="__close-report-rows"></tbody></table></div>';
  }
  body = doc.getElementById('__close-report-rows');
  function visibleCodes() { return controller.state.index.slice(0,50).map(item => item.code); }
  function render() {
    const state = controller.state, snapshot = state.snapshot, availability = controller.availability();
    doc.getElementById('__close-report-state').textContent = snapshot ? '收盘评分日 ' + snapshot.score_date + ' · 生成 ' + snapshot.built_at
      + ' · 已评分 ' + snapshot.universe.scored + '只 · 数据批次 ' + snapshot.score_date + '/' + snapshot.built_at
      + ' · ' + closeMacroText(snapshot) + ' · 模型版本 ' + (snapshot.model_version || '生产者未提供') + (controller.isCurrent() ? ' · 最近合格收盘' : ' · 历史参考：' + availability.message)
      : '当前统一评分尚未可用：' + (state.error || availability.message || '等待合格收盘发布');
    const html = state.index.slice(0,50).map(item => {
      const entry = state.entries[item.code], number = x => typeof x === 'number' ? x.toFixed(2) : '—';
      return '<tr data-report-code="' + closeEscape(item.code) + '"><td>' + closeEscape(item.code) + '</td><td>' + closeEscape(item.name) + '</td><td>' + closeEscape(closeSelectionAction(item, entry, snapshot)) + '</td>'
        + '<td data-selection-total="' + closeEscape(item.code) + '">' + number(item.total) + '</td>'
        + ['price','pe','pb','dy'].map(key => '<td data-selection-field="' + key + '">' + (entry && typeof entry[key] === 'number' ? entry[key].toFixed(key === 'price' ? 3 : 2) : '—') + '</td>').join('')
        + ['valuation','quality','dividend','policy'].map(key => '<td>' + number(entry && entry[key]) + '</td>').join('')
        + '<td style="white-space:normal;min-width:320px"><details><summary>统一评分与全部门槛依据</summary>' + closeSelectionEvidenceHTML(entry,snapshot) + '</details></td></tr>';
    }).join('');
    if (body.__selectionHTML !== html) {
      // 异步明细补齐或批次刷新时，按股票保留用户展开的依据。
      const expanded = new Set(Array.from(body.querySelectorAll('tr[data-report-code]'))
        .filter(row => row.querySelector('details')?.hasAttribute('open')).map(row => row.getAttribute('data-report-code')));
      body.innerHTML = html; body.__selectionHTML = html;
      Array.from(body.querySelectorAll('tr[data-report-code]')).forEach(row => {
        if (expanded.has(row.getAttribute('data-report-code'))) row.querySelector('details').setAttribute('open', '');
      });
    }
    const missing = visibleCodes().filter(code => !state.entries[code]);
    const identity = snapshot && snapshot.score_date + '/' + snapshot.built_at + '/' + missing.join(',');
    if (missing.length && !ensuring && ensured !== identity) {
      ensuring = true; ensured = identity;
      Promise.resolve(controller.ensure(missing)).finally(() => { ensuring = false; render(); });
    }
  }
  return { render, visibleCodes };
}

export function createCloseSelectionView(doc, controller, options) {
  const state = controller.state, rows = new Map();
  let host = null, body = null, signature = '';
  function capture() { if (body) Array.from(body.querySelectorAll('tr[data-pick]')).forEach(controller.remember); }
  function ensureHost() {
    if (host) return true;
    const original = Array.from(doc.querySelectorAll('tr[data-pick]'));
    if (!original.length && !options.isPickPage) return false;
    const main = doc.querySelector('main'); if (!main) return false;
    // 兼容旧发布HTML：说明位于旧卡片之外，接管后必须一并更新。
    const intro = main.querySelector('p.sub');
    if (intro) intro.textContent = '收盘评分固定在标明的交易日；适用行业须同时满足原买入条件、债务股权比率<0.8和五年资本开支比例<25%。行业豁免单列，不表示数值达标；缺失或过期时待核验。勾选、填写股数后可加入持仓。';
    original.forEach(row => {
      const checkbox = row.querySelector('input[type=checkbox]');
      const changed = checkbox && checkbox.checked || ['input.ip','input.is'].some(selector => {
        const input = row.querySelector(selector);
        return input && input.value !== (input.getAttribute('value') || '');
      });
      // 仅迁移用户修改；旧HTML的未编辑默认买入价不能压过最新收盘价。
      if (changed) controller.remember(row);
      const card = row.closest('.card'); if (card) { card.hidden = true; card.setAttribute('data-close-replaced', ''); }
    });
    // 选股页充分利用大屏宽度；窄屏仍在表格滚动容器内横向查看。
    if (options.isPickPage) main.setAttribute('data-close-pick-wide', '');
    host = doc.createElement('section'); host.id = '__close-selection'; host.className = 'card';
    host.innerHTML = '<style>main[data-close-pick-wide]{max-width:none}#__close-selection table{min-width:1680px}#__close-selection .close-total{min-width:240px;width:260px;white-space:normal}#__close-selection [data-quality-evidence]{font-size:12px;font-weight:400;line-height:1.5;white-space:normal;overflow-wrap:break-word}</style><h3>全 A 股收盘选股</h3><p class="small" id="__close-coverage"></p>'
      + '<p class="muted small">评分、买入条件和财务指标固定在标明的收盘日；适用行业须同时满足原买入条件、债务股权比率&lt;0.8和五年资本开支比例&lt;25%。行业豁免单列，不表示数值达标。盘中现价只用于行情和个人成本检查。</p>'
      + '<form id="__close-filter"><label>搜索股票（中文名称或代码） <input id="__close-query" type="search" maxlength="80" autocomplete="off"></label> '
      + '<label>收盘建议 <select id="__close-action"><option value="">全部</option><option>建仓</option><option>接近建仓</option><option>观望</option><option>回避</option><option>候选</option></select></label> <button type="submit" class="b">搜索</button></form>'
      + '<p id="__close-page-state" class="small" role="status"></p><div class="scroll"><table><thead><tr><th>选</th><th>代码</th><th>名称</th><th>收盘建议</th><th class="close-total">收盘总分</th><th>收盘价</th><th>收盘 PE</th><th>收盘 PB</th><th>收盘股息率%</th>'
      + '<th data-pick-financial-header="debt_equity">债务股权比率（优良&lt;0.8）</th><th data-pick-financial-header="capex_to_profit">五年资本开支÷净利润（达标&lt;25%）</th><th data-pick-buy-checks>收盘买入条件</th><th>买入价</th><th>股数</th><th>独立资金分</th></tr></thead><tbody id="__close-rows"></tbody></table></div>'
      + '<p><button id="__close-prev" type="button" class="b b2">上一页</button> <button id="__close-next" type="button" class="b b2">下一页</button> <span id="__close-selected" class="small"></span></p>';
    const firstCard = original[0] && original[0].closest('.card');
    if (firstCard) main.insertBefore(host, firstCard); else main.appendChild(host);
    Array.from(doc.querySelectorAll('button')).forEach(button => {
      const handler = button.getAttribute('onclick') || '';
      if (handler.includes("__pickAll('ready')")) button.textContent = '本页全选「建仓」';
      if (handler.includes("__pickAll('near')")) button.textContent = '本页全选「接近建仓」';
    });
    body = doc.getElementById('__close-rows');
    doc.getElementById('__close-filter').addEventListener('submit', event => {
      event.preventDefault(); const input = doc.getElementById('__close-query'); if (input.__composing) return;
      capture(); controller.setView(input.value, doc.getElementById('__close-action').value, 1);
    });
    const input = doc.getElementById('__close-query');
    input.addEventListener('compositionstart', () => { input.__composing = true; });
    input.addEventListener('compositionend', () => { input.__composing = false; });
    input.addEventListener('keydown', event => { if (event.key === 'Enter' && (event.isComposing || input.__composing || event.keyCode === 229)) event.preventDefault(); });
    doc.getElementById('__close-prev').addEventListener('click', () => { capture(); controller.setView(state.query, state.action, Math.max(1, state.page - 1)); });
    doc.getElementById('__close-next').addEventListener('click', () => { capture(); controller.setView(state.query, state.action, state.page + 1); });
    return true;
  }
  function render() {
    if (!ensureHost()) return;
    capture();
    const snapshot = state.snapshot, universe = snapshot && snapshot.universe;
    doc.getElementById('__close-coverage').textContent = snapshot ? '最近合格收盘评分：' + snapshot.score_date + ' · 生成 ' + snapshot.built_at
      + ' · ' + closeMacroText(snapshot) + ' · 市场 ' + universe.market_total + '只，粗筛通过 ' + universe.eligible_total + '只，尝试 ' + universe.attempted + '只，已评分 ' + universe.scored + '只，失败 ' + universe.failed + '只，粗筛排除 ' + universe.excluded + '只'
      + (snapshot.financial_coverage ? ' · 质量子项齐备 ' + snapshot.financial_coverage.quality.full + '只、部分可用 ' + snapshot.financial_coverage.quality.partial + '只（含行业豁免）；评分成功不等于完整财务核验' : ' · 财务覆盖统计待核验')
      + (state.status === 'delayed' ? ' · ' + controller.availability().message : '') : '尚无合格收盘评分，等待收盘数据发布。';
    const matches = controller.matching(), codes = controller.viewCodes();
    const nextSignature = (snapshot && snapshot.built_at || '') + '|' + codes.join(',');
    if (signature !== nextSignature) {
      while (body.firstChild) body.removeChild(body.firstChild);
      codes.forEach(code => {
        const item = state.index.find(value => value.code === code), entry = state.entries[code] || {};
        let row = rows.get(code);
        if (!row) {
          row = doc.createElement('tr'); row.setAttribute('data-pick', code); row.setAttribute('data-name', item.name); row.setAttribute('data-close-pick', '');
          row.innerHTML = '<td><input type="checkbox" aria-label="选择 ' + closeEscape(item.name) + '"></td><td>' + closeEscape(code) + '</td><td>' + closeEscape(item.name) + '</td>'
            + '<td></td><td></td><td></td><td></td><td></td><td></td><td class="small" data-pick-financial="debt_equity"></td><td class="small" data-pick-financial="capex_to_profit"></td><td class="small" data-pick-buy-checks></td><td><input type="text" class="ip" aria-label="' + closeEscape(code) + ' 买入价"></td><td><input type="text" class="is" aria-label="' + closeEscape(code) + ' 股数"></td><td data-capital-score></td>';
          const draft = state.drafts[code] || { checked: false, price: entry.price == null ? '' : Number(entry.price).toFixed(3), shares: '100' };
          row.querySelector('input[type=checkbox]').checked = draft.checked;
          row.querySelector('input.ip').value = draft.price; row.querySelector('input.is').value = draft.shares;
          ['change','input'].forEach(event => row.addEventListener(event, () => { controller.remember(row); row.className = row.querySelector('input[type=checkbox]').checked ? 'picked' : ''; renderSelected(); }));
          if (options.onReference) {
            const referenceButton = doc.createElement('button'); referenceButton.type = 'button'; referenceButton.textContent = '止盈参考价';
            referenceButton.addEventListener('click', () => options.onReference(code)); row.children[2].appendChild(referenceButton);
          }
          rows.set(code, row);
        }
        body.appendChild(row);
      });
      signature = nextSignature;
    }
    codes.forEach(code => {
      const row = rows.get(code), item = state.index.find(value => value.code === code), entry = state.entries[code];
      const cells = row.querySelectorAll('td');
      row.setAttribute('data-name', item.name); cells[2].textContent = item.name;
      cells[3].textContent = '';
      const actionPill = doc.createElement('span');
      const action = closeSelectionAction(item, entry, snapshot);
      actionPill.className = 'pill ' + ({'建仓':'great','接近建仓':'mid','观望':'weak','回避':'bad','候选':'mid','待核验':'mid'}[action] || 'mid');
      actionPill.textContent = action; cells[3].appendChild(actionPill);
      cells[4].className = 'close-total'; cells[4].setAttribute('style', 'font-size:18px;font-weight:700;min-width:240px;width:260px;white-space:normal');
      [['total',4],['price',5],['pe',6],['pb',7],['dy',8]].forEach(([key, column]) => { cells[column].textContent = entry && typeof entry[key] === 'number' ? entry[key].toFixed(key === 'price' ? 3 : 2) : key === 'total' && typeof item.total === 'number' ? item.total.toFixed(2) : '—'; });
      cells[4].title = '固定收盘评分 · ' + (snapshot && snapshot.score_date || '未知日期');
      const capitalCell = row.querySelector('[data-capital-score]');
      if (capitalCell) { capitalCell.textContent = item.capital_status === 'ok' && Number.isFinite(item.capital_score) ? item.capital_score.toFixed(2) : '资金待评估'; capitalCell.title = '资格及基本面评级优先，同组按完整资金分排序；缺项单列保留基本面顺序'; }
      const checks = entry && entry.buy_checks || [];
      let checkSummary = cells[11].querySelector('[data-selection-check-summary]');
      if (!checkSummary) { checkSummary = doc.createElement('span'); checkSummary.setAttribute('data-selection-check-summary', ''); cells[11].insertBefore(checkSummary, cells[11].firstChild); }
      checkSummary.textContent = checks.length ? checks.filter(check => !check.known || !check.hit).map(check => check.label + (check.note ? '（' + check.note + '）' : '')).join('；')
        || (item.action === '建仓' && action !== '建仓' ? '完整收盘买入条件待核验' : '收盘买入条件通过（含适用财务条件）') : '收盘条件明细待加载';
      row.className = row.querySelector('input[type=checkbox]').checked ? 'picked' : '';
    });
    doc.getElementById('__close-page-state').textContent = matches.length ? '共 ' + matches.length + '只，资金完整评估 ' + matches.filter(item => item.capital_status === 'ok').length + '只；第 ' + state.page + '/' + Math.ceil(matches.length / state.pageSize) + '页（每页' + state.pageSize + '只）' + (state.status === 'delayed' ? ' · ' + controller.availability().message : '') : state.error || (snapshot ? '没有匹配股票。' : '正在等待合格收盘评分。');
    doc.getElementById('__close-prev').disabled = state.page <= 1;
    doc.getElementById('__close-next').disabled = state.page * state.pageSize >= matches.length;
    // 只缓存少量离屏行；表单草稿独立按代码保存，避免浏览全市场后累积十万级DOM节点。
    if (rows.size > 300) {
      for (const [code] of rows) {
        if (rows.size <= 300) break;
        if (!codes.includes(code)) rows.delete(code);
      }
    }
    renderSelected();
    if (options.onRendered) options.onRendered();
  }
  function renderSelected() { const target = doc.getElementById('__close-selected'); if (target) target.textContent = '跨页已勾选 ' + controller.selected().length + '只；价格、股数按代码保留'; }
  function selectAll(which) {
    capture();
    // 明确只全选当前页，避免一次误加入数千笔；其他页已有勾选保留。
    if (which !== 'ready' && which !== 'near') {
      Object.values(state.drafts).forEach(draft => { draft.checked = false; });
      rows.forEach(row => { row.querySelector('input[type=checkbox]').checked = false; });
    } else rows.forEach((row, code) => {
      if (!controller.viewCodes().includes(code)) return;
      const item = state.index.find(value => value.code === code);
      row.querySelector('input[type=checkbox]').checked = closeSelectionAction(item, state.entries[code], state.snapshot) === (which === 'ready' ? '建仓' : '接近建仓'); controller.remember(row);
    });
    render();
  }
  return { render, capture, selectAll, selected() { capture(); return controller.selected(); }, visibleCodes: () => controller.viewCodes() };
}

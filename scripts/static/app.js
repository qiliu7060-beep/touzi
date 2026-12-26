/* ===========================================================================
 * 公网版（纯静态）网站的前端引擎。
 *
 * 本机版（scripts/serve.py）的实时能力来自后台线程 + /api/quotes。静态版没有
 * 后端，所以这一层把「服务器原来干的事」搬到浏览器里：
 *
 *   1. 行情：浏览器**直连腾讯** https://qt.gtimg.cn（实测返回
 *      `Access-Control-Allow-Origin: *`，所以任何域名的页面都能直接 fetch）。
 *   2. 持仓台账：存在**浏览器本地** localStorage，不上传任何地方。
 *      公共财务与宏观条件由定时发布计算；PE/PB 历史分位按有效报价重算；个人止损/止盈按报价和
 *      本地买入价现算。两者任一触发就给出减仓或清仓，未覆盖的股票不报平安。
 *   3. 钱（现价 / 市值 / 浮动盈亏 / 扣费后净盈利）用与 `touzi/portfolio.py`
 *      **逐行对齐**的公式现算 —— 费率、最低佣金、印花税、过户费、卖出比例、
 *      向下取整到 100 股，全部照抄，见下面 fee* / oneRow()。
 *
 * 页面上的价格类单元格都带 `data-q="代码.字段"`。apply() 与服务器版
 * scripts/webui.py 的 live_js() 是同一套约定（同一批字段名），
 * 所以同一份 HTML 在本机和公网两种模式下都能被正确改写。
 * =========================================================================== */
(function () {
  'use strict';
  // MARKET_CALENDAR_START (generated)
// 日历常量由 scripts/sync_live_runtime.py 从经核验公告数据生成。
const MARKET_CALENDAR = {"version":"cn-a-2026-2027-v1","start":"2026-01-01","end":"2027-12-31","exchanges":["SSE","SZSE","BSE"],"sources":["https://www.sse.com.cn/disclosure/announcement/general/c/c_20251222_10802507.shtml","https://www.szse.cn/disclosure/notice/general/t20251222_618087.html","https://www.bse.cn/important_news/200027428.html","https://www.sse.com.cn/disclosure/announcement/general/c/c_20261223_10841920.shtml","https://www.szse.cn/English/services/trading/calendar/","https://www.bse.cn/important_news/200030305.html"],"closures":[["2026-01-01","2026-01-04"],["2026-02-15","2026-02-23"],["2026-04-04","2026-04-06"],["2026-05-01","2026-05-05"],["2026-06-19","2026-06-21"],["2026-09-25","2026-09-27"],["2026-10-01","2026-10-07"],["2027-01-01","2027-01-03"],["2027-02-05","2027-02-13"],["2027-04-03","2027-04-05"],["2027-05-01","2027-05-05"],["2027-06-09","2027-06-09"],["2027-09-15","2027-09-15"],["2027-10-01","2027-10-07"]]};
const MARKET_CALENDAR_ARCHIVES = [{"version":"cn-a-2026-v1","start":"2026-01-01","end":"2026-12-31","exchanges":["SSE","SZSE","BSE"],"sources":["https://www.sse.com.cn/disclosure/announcement/general/c/c_20251222_10802507.shtml","https://www.szse.cn/disclosure/notice/general/t20251222_618087.html","https://www.bse.cn/important_news/200027428.html"],"closures":[["2026-01-01","2026-01-04"],["2026-02-15","2026-02-23"],["2026-04-04","2026-04-06"],["2026-05-01","2026-05-05"],["2026-06-19","2026-06-21"],["2026-09-25","2026-09-27"],["2026-10-01","2026-10-07"]]}];
const DAY_MS = 86400000;
const OFFSET_MS = 28800000;
/** @param {unknown} value */
function validCalendar(value, day = null) {
  const match = [MARKET_CALENDAR, ...MARKET_CALENDAR_ARCHIVES].find(item => JSON.stringify(value) === JSON.stringify(item));
  return !!match && (day === null || typeof day === 'string' && day >= match.start && day <= match.end);
}
// 历史日历只核验证据版本；跨年计算统一由最新已核验日历负责。
function calendarRuntime(calendar) {
  return validCalendar(calendar) ? MARKET_CALENDAR : calendar;
}
function calendarEvidenceMatches(value, runtime, day) {
  return validCalendar(runtime) ? validCalendar(value, day)
    : !!value && JSON.stringify(value) === JSON.stringify(runtime) && typeof day === 'string' && day >= value.start && day <= value.end;
}
/** @param {string} day */
function tradingDay(day) {
  if (day < MARKET_CALENDAR.start || day > MARKET_CALENDAR.end) return null;
  const weekday = new Date(day + 'T12:00:00+08:00').getUTCDay();
  return weekday !== 0 && weekday !== 6 && !MARKET_CALENDAR.closures.some(([a, b]) => day >= a && day <= b);
}
/** @param {string} day @param {number} direction */
function adjacentTradingDay(day, direction) {
  let stamp = Date.parse(day + 'T00:00:00Z');
  // 公告日历外及超过20个自然日均拒绝，不推测新年度或临时停市。
  for (let i = 0; i < 20; i++) {
    stamp += direction * DAY_MS;
    const candidate = new Date(stamp).toISOString().slice(0, 10);
    const open = tradingDay(candidate);
    if (open === null) return null;
    if (open) return candidate;
  }
  return null;
}
/** @param {number} now @param {unknown} calendar */
function marketClock(now, calendar) {
  if (!Number.isFinite(now) || !validCalendar(calendar)) return null;
  const local = new Date(now + OFFSET_MS), day = local.toISOString().slice(0, 10);
  const open = tradingDay(day);
  if (open === null) return null;
  const minute = local.getUTCHours() * 60 + local.getUTCMinutes();
  const phase = !open || minute < 570 || minute >= 900 ? 'closed'
    : minute >= 690 && minute < 780 ? 'break' : 'trading';
  const quoteDay = open && minute >= 570 ? day : adjacentTradingDay(day, -1);
  return quoteDay ? { day, phase, quoteDay, open } : null;
}
/** @param {{price:number,quote_ts:string}} quote @param {number} now @param {unknown} calendar */
function calendarQuoteFresh(quote, now, calendar) {
  const clock = marketClock(now, calendar), stamp = Date.parse(quote.quote_ts);
  if (!clock || !Number.isFinite(stamp) || !Number.isFinite(quote.price) || !(quote.price > 0) || stamp > now + 60000) return null;
  const local = new Date(stamp + OFFSET_MS), day = local.toISOString().slice(0, 10);
  const minute = local.getUTCHours() * 60 + local.getUTCMinutes();
  if (day !== clock.quoteDay || !tradingDay(day)) return null;
  if (clock.phase === 'trading') return now - stamp <= 120000 ? 'trading' : null;
  // 午休期间源服务可能更新时间戳；只表示最近报价，不表示午休新成交。
  if (clock.phase === 'break') return minute >= 688 && minute < 780 ? 'break' : null;
  return minute >= 900 && minute < 1080 ? 'closed' : null;
}
/** @param {number} built @param {string} quoteAt @param {unknown} calendar */
function calendarModelExpiry(built, quoteAt, calendar) {
  if (!Number.isFinite(built) || !validCalendar(calendar, new Date(built + OFFSET_MS).toISOString().slice(0, 10)) || !marketClock(built, calendar)) return null;
  // 只有生成时已核验的完整收盘基线才能跨休市；盘中模型仍保留36小时上限。
  if (calendarQuoteFresh({price:1,quote_ts:quoteAt}, built, calendar) !== 'closed') return built + 36 * 3600000;
  const day = new Date(Date.parse(quoteAt) + OFFSET_MS).toISOString().slice(0, 10);
  const next = adjacentTradingDay(day, 1);
  return next ? Date.parse(next + 'T09:30:00+08:00') : null;
}
/** @param {number} built @param {string} quoteAt @param {number} now @param {unknown} calendar */
function closedBaseline(built, quoteAt, now, calendar) {
  const expiry = calendarModelExpiry(built, quoteAt, calendar);
  return expiry !== null && built <= now + 60000 && now < expiry
    && now - built <= 20 * DAY_MS
    && calendarQuoteFresh({price:1,quote_ts:quoteAt}, built, calendar) === 'closed'
    && calendarQuoteFresh({price:1,quote_ts:quoteAt}, now, calendar) === 'closed';
}

// 可用指标、行业适用性和展示字段完整性分别统计，不将行情覆盖冒充财报覆盖。
/** @param {Record<string, any>} entries */
function financialCoverage(entries) {
  const result = {total:0, reports:{}, metrics:{}, quality:{full:0,partial:0,missing:0},
    fields:{expected:0,deducted_parent_missing:0}, reasons:{industry_unknown:0,amounts_missing:0}};
  for (const entry of Object.values(entries || {})) {
    result.total++;
    const a = entry.financial_analysis || {}, status = a.status || 'missing';
    result.reports[status] = (result.reports[status] || 0) + 1;
    for (const key of ['debt_equity','capex_to_profit','annual_net_profit','cumulative_net_profit']) {
      const state = (a.metrics && a.metrics[key] || {}).status || 'missing';
      const bucket = result.metrics[key] || (result.metrics[key] = {});
      bucket[state] = (bucket[state] || 0) + 1;
    }
    const covered = a.quality && a.quality.coverage;
    result.quality[covered === 1 ? 'full' : Number.isFinite(covered) && covered > 0 ? 'partial' : 'missing']++;
    result.fields.expected += 5;
    const years = a.years || [];
    result.fields.deducted_parent_missing += 5 - years.slice(0,5).filter(row => Number.isFinite(row.deducted_parent_net_profit)).length;
    if (!String(entry.industry || '').trim()) result.reasons.industry_unknown++;
    if (years.length !== 5 || years.some(row => ['revenue','operating_profit','net_profit','operating_cash_flow','capex'].some(key => !Number.isFinite(row[key])))) result.reasons.amounts_missing++;
  }
  return result;
}

// 仅验证公开评分依据；不能替代当前来源、财务资格或数值公式的核验。
function validateScoreBasis(value, scope, day, built) {
  if (value === undefined) return;
  const fail = () => { throw new Error('评分续用依据未通过核验'); };
  const keys = (x, names) => x && typeof x === 'object' && !Array.isArray(x)
    && Object.keys(x).sort().join('|') === names.slice().sort().join('|');
  const validDay = x => typeof x === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(x)
    && Number.isFinite(Date.parse(x)) && new Date(x).toISOString().slice(0,10) === x;
  const allowed = scope === 'macro' ? ['domestic_policy_rate','domestic_reserve_ratio','domestic_m1','domestic_m2']
    : scope === 'stock' ? ['policy','dividend_statistics','quality_window'] : [];
  const boundary = typeof built === 'number' ? built : Date.parse(built);
  if (!allowed.length || !validDay(day) || !Number.isFinite(boundary)
    || !keys(value,['schema_version','policy','components']) || value.schema_version !== 1 || value.policy !== 'unchanged-inputs-v1'
    || !value.components || typeof value.components !== 'object' || Array.isArray(value.components)) fail();
  for (const [key, item] of Object.entries(value.components)) {
    if (!allowed.includes(key) || !keys(item,['raw_id','config_id','formula_version','scoring_as_of','accepted_at','status'])
      || ![item.raw_id,item.config_id].every(id => typeof id === 'string' && id.length === 64 && !/[^a-f0-9]/.test(id))
      || typeof item.formula_version !== 'string' || item.formula_version.length < 1 || item.formula_version.length > 100 || /[^A-Za-z0-9._-]/.test(item.formula_version)
      || !['held','recomputed','bootstrap','legacy_reproduced'].includes(item.status)
      || !validDay(item.scoring_as_of) || item.scoring_as_of > day) fail();
    const match = typeof item.accepted_at === 'string' && item.accepted_at.match(/^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,6})?(Z|[+-](\d{2}):(\d{2}))$/);
    const stamp = Date.parse(item.accepted_at);
    if (!match || match[0] !== item.accepted_at || !validDay(match[1]) || +match[2] > 23 || +match[3] > 59 || +match[4] > 59
      || +(match[6] || 0) > 23 || +(match[7] || 0) > 59 || !Number.isFinite(stamp) || stamp > boundary
      || item.scoring_as_of > new Date(stamp + 28800000).toISOString().slice(0,10)) fail();
  }
}

function validateStockScoreBasis(entry, day, built) {
  validateScoreBasis(entry.score_basis, 'stock', day, built);
  const components = entry.score_basis?.components;
  if (!components) return;
  const fail = () => { throw new Error('个股评分续用依据与数值不一致'); };
  const exact = (x, names) => x && typeof x === 'object' && !Array.isArray(x) && Object.keys(x).sort().join('|') === names.slice().sort().join('|');
  if (components.dividend_statistics) {
    const stats=entry.valuation_detail?.dividend_statistics;
    if (!exact(stats,['dps_ttm','consecutive_years','dividend_count_detail']) || !Number.isFinite(stats.dps_ttm) || stats.dps_ttm < 0
      || !['consecutive_years','dividend_count_detail'].every(k=>Number.isSafeInteger(stats[k]) && stats[k]>=0)
      || !Number.isFinite(entry.price) || entry.price<=0 || !Number.isFinite(entry.dy)
      || Math.abs(entry.dy-stats.dps_ttm/entry.price*100)>1e-8*Math.max(1,Math.abs(entry.dy))) fail();
  }
  if (components.quality_window) {
    const quality=entry.financial_analysis?.quality, window=quality?.scoring_window, metrics=quality?.scoring_metrics;
    const anchor=components.quality_window.scoring_as_of, expectedEnd=Number(anchor.slice(0,4))-(anchor.slice(5)>='05-01'?1:2);
    if (quality?.scoring_as_of!==components.quality_window.scoring_as_of || !exact(window,['start_year','end_year','years'])
      || !Number.isSafeInteger(window.start_year) || !Number.isSafeInteger(window.end_year) || window.end_year-window.start_year!==4
      || window.start_year<1 || window.end_year!==expectedEnd
      || !Array.isArray(window.years) || window.years.length!==5 || !window.years.every((year,i)=>year===window.start_year+i)
      || !exact(metrics,['debt_equity','capex_to_profit']) || !Object.values(metrics).every(v=>v===null||Number.isFinite(v))) fail();
    const names=['roe','cashflow','debt','stability','capex'], weights=quality.weights, scores=quality.sub_scores;
    if (!exact(weights,names) || !exact(scores,names) || !Object.values(weights).every(v=>Number.isFinite(v)&&v>=0)
      || !Object.values(scores).every(v=>v===null||Number.isFinite(v)&&v>=0&&v<=100)) fail();
    const covered=names.reduce((sum,k)=>sum+(scores[k]===null?0:weights[k]),0);
    const expected=covered?names.reduce((sum,k)=>sum+(scores[k]===null?0:weights[k]*scores[k]/covered),0):null;
    if (expected===null ? entry.quality!==null : !Number.isFinite(entry.quality)||Math.abs(entry.quality-expected)>.011) fail();
  }
}

function scoreBasisText(value) {
  if (!value) return '';
  const names = {domestic_policy_rate:'国内政策利率',domestic_reserve_ratio:'存款准备金',domestic_m1:'M1动能',domestic_m2:'M2动能',policy:'行业政策',dividend_statistics:'分红统计',quality_window:'质量评分窗口'};
  const states = {held:'原始数据未变，保持原评分依据',recomputed:'依据新资料重新评分',bootstrap:'首次建立续分基准（没有旧原始身份证明）',legacy_reproduced:'按旧时点复现后建立基准（非旧原始身份证明）'};
  return Object.entries(value.components || {}).map(([key,item]) => (names[key] || key)+'：'+(states[item.status] || '依据待核验')
    +'；评分依据日 '+item.scoring_as_of+'；基准记录 '+item.accepted_at).join('；');
}

// 独立于评分覆盖率；旧快照不借用合并三表的时间。
function indicatorStamp(v) {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/.test(v)) return NaN;
  const day = Date.parse(v.slice(0, 10));
  if (!Number.isFinite(day) || new Date(day).toISOString().slice(0, 10) !== v.slice(0, 10)
    || Number(v.slice(11, 13)) >= 24 || Number(v.slice(14, 16)) >= 60 || Number(v.slice(17, 19)) >= 60) return NaN;
  return Date.parse(v);
}
function indicatorFreshness(e, now = Date.now()) {
  e = e || {};
  const fetched = indicatorStamp(e.fetched_at), checked = indicatorStamp(e.checked_at);
  if (e.time_status !== 'ok' || !Number.isFinite(fetched) || !Number.isFinite(checked)) return 'unknown';
  if (fetched > checked || checked > now + 60000 || !(e.ttl_seconds >= 0) || !Number.isFinite(e.ttl_seconds)) return 'invalid';
  return now - fetched >= e.ttl_seconds * 1000 ? 'stale' : 'fresh';
}

function qualitySourceSummary(entry) {
  const evidence = entry && entry.financial_analysis && entry.financial_analysis.quality && entry.financial_analysis.quality.indicator_evidence || {};
  const labels = {roe:'ROE', cashflow:'现金流', stability:'盈利稳定性'};
  return Object.keys(labels).map(key => {
    const e = evidence[key] || {}, state = indicatorFreshness(e);
    return labels[key] + '：' + (e.source_status === 'failed' ? (e.cache_status === 'stale_fallback' ? '来源失败，回退旧缓存；' : '来源失败；') : '')
      + (e.data_status === 'invalid_schema' ? '源数据结构异常；' : '')
      + (state === 'fresh' ? '取数时间在缓存TTL内（不代表报告期或正式披露已核验）' : state === 'stale' ? '缓存陈旧，待核验' : '取数时间未知或异常，待核验');
  }).join('；');
}

function qualitySourceHTML(entry) {
  const evidence = entry && entry.financial_analysis && entry.financial_analysis.quality && entry.financial_analysis.quality.indicator_evidence || {};
  const labels = {roe:'ROE', cashflow:'经营现金流÷净利润', stability:'盈利稳定性'};
  const states = {hit:'正常缓存命中', refreshed:'重新抓取成功', stale_fallback:'来源失败，回退旧缓存', source_failed:'来源失败，无可用缓存'};
  let html = '<details data-financial-detail="indicator-source"><summary>财务指标独立来源与新鲜度</summary><p>报告期是计算所用期间；实际取数时间是接口成功返回或缓存记录时间。正式披露时间未知，不以这两种时间替代。缓存TTL仅检查取数年龄，不保证上游已更新报告。</p>'
    + '<div style="overflow-x:auto"><table><thead><tr><th>指标</th><th>独立来源</th><th>实际参与的报告期</th><th>实际取数时间</th><th>缓存状态及检查时间</th><th>正式披露时间</th></tr></thead><tbody>';
  for (const key of Object.keys(labels)) {
    const e = evidence[key] || {};
    html += '<tr><th>' + labels[key] + '</th><td>' + pickFinancialEscape(e.source || '未知（旧快照未记录）')
      + '<br>' + pickFinancialEscape(e.api || '') + '</td><td>' + pickFinancialEscape((e.report_periods || []).join('、') || '未知')
      + (e.period_basis === 'quarterly_fallback' ? '（季度回退口径）' : '')
      + '</td><td>' + pickFinancialEscape(e.fetched_at || '未知')
      + '<br>' + pickFinancialEscape(e.fetched_at_basis === 'network_response' ? '接口成功返回时间' : e.fetched_at_basis === 'cache_saved_at' ? '缓存写入时间（复用元数据）' : '时间依据未知') + '<br>' + pickFinancialEscape(e.time_status || '未记录')
      + '</td><td>' + pickFinancialEscape(states[e.cache_status] || '未知') + '<br>检查于 ' + pickFinancialEscape(e.checked_at || '未知')
      + '<br>取数TTL ' + pickFinancialEscape(Number.isFinite(e.ttl_seconds) ? e.ttl_seconds / 86400 + '天' : '未知')
      + '</td><td>' + pickFinancialEscape(e.disclosed_at || '未知') + '</td></tr>';
  }
  return html + '</tbody></table></div>' + (entry?.score_basis?.components?.quality_window
    ? '<p data-quality-score-basis>'+pickFinancialEscape(scoreBasisText({components:{quality_window:entry.score_basis.components.quality_window}}))
      +'。质量评分沿用原窗口；当前财务资格、披露覆盖和来源健康仍独立核验。</p>' : '') + '</details>';
}

// 新字段可选以兼容旧快照；存在时不允许把未知/失败/陈旧伪装为新鲜。
function validateIndicatorEvidence(quality, built) {
  const evidence = quality && quality.indicator_evidence;
  if (evidence === undefined) return;
  if (!evidence || typeof evidence !== 'object' || Array.isArray(evidence)) throw new Error('财务指标来源结构无效');
  for (const [key, e] of Object.entries(evidence)) {
    if (!['roe','cashflow','stability'].includes(key) || !e || typeof e !== 'object' || !Array.isArray(e.report_periods)
      || e.report_periods.length > 50 || e.report_periods.some(p => typeof p !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(p)
        || !Number.isFinite(Date.parse(p)) || new Date(p).toISOString().slice(0,10) !== p)
      || e.disclosed_at !== null) throw new Error('财务指标报告期/披露时间无效');
    if (e.source !== undefined && (e.source !== 'sina-financial-analysis-indicator' || e.api !== 'akshare.stock_financial_analysis_indicator')) throw new Error('财务指标独立来源错误');
    if (e.cache_status !== undefined && !['hit','refreshed','stale_fallback','source_failed'].includes(e.cache_status)) throw new Error('财务指标缓存状态无效');
    if (e.source_status !== undefined && (e.source_status !== (['stale_fallback','source_failed'].includes(e.cache_status) ? 'failed' : 'ok'))) throw new Error('来源失败状态不一致');
    if (e.time_status !== undefined && !['ok','missing','unknown_timezone','future'].includes(e.time_status)) throw new Error('财务指标时间状态无效');
    if (e.time_status !== 'ok' && e.fetched_at != null) throw new Error('未知时间不能充当实际取数时间');
    if (e.checked_at !== undefined) {
      if (e.source !== 'sina-financial-analysis-indicator' || e.api !== 'akshare.stock_financial_analysis_indicator'
        || !['network_response','cache_saved_at'].includes(e.fetched_at_basis)
        || !['ok','missing','unknown_timezone','future'].includes(e.time_status)
        || !['hit','refreshed','stale_fallback','source_failed'].includes(e.cache_status)
        || !['ok','failed'].includes(e.source_status)
        || !/^fin_\d{6}_\d{4}$/.test(e.cache_key || '')
        || (e.cache_status === 'refreshed') !== (e.fetched_at_basis === 'network_response')) throw new Error('独立来源或取数依据缺失');
      const checked = indicatorStamp(e.checked_at);
      if (!Number.isFinite(checked) || checked > built + 60000 || !Number.isFinite(e.ttl_seconds) || e.ttl_seconds < 0) throw new Error('财务指标检查时间或TTL无效');
      const state = indicatorFreshness(e, checked);
      if (state === 'invalid' || e.time_status === 'ok' && state === 'unknown' || e.freshness !== state) throw new Error('财务指标新鲜度不一致');
      if (state !== 'unknown' && (!Number.isFinite(e.age_seconds) || e.age_seconds < 0
        || Math.abs(e.age_seconds - (checked - Date.parse(e.fetched_at)) / 1000) > .01)) throw new Error('财务指标缓存年龄不一致');
    } else if (e.freshness === 'fresh' || e.time_status === 'ok') throw new Error('财务指标缺少检查时间');
  }
}

// 从已发布子项推导展示证据；不重算分数、不填补缺项，兼容历史快照。
function qualityEvidence(entry) {
  const a = entry && entry.financial_analysis || {}, q = a.quality || {};
  const weights = q.weights || {}, scores = q.sub_scores || {}, metrics = a.metrics || {};
  const keys = ['roe','cashflow','debt','stability','capex'];
  const covered = keys.reduce((sum, k) => sum + (Number.isFinite(scores[k]) && Number.isFinite(weights[k]) ? weights[k] : 0), 0);
  const configured = keys.reduce((sum, k) => sum + (Number.isFinite(weights[k]) ? weights[k] : 0), 0);
  const statuses = {}, effective_weights = {}, pending = [], exempt = [];
  keys.forEach(k => {
    const metric = metrics[k === 'debt' ? 'debt_equity' : k === 'capex' ? 'capex_to_profit' : ''] || {};
    statuses[k] = Number.isFinite(scores[k]) ? 'scored' : metric.status === 'not_applicable' ? 'not_applicable' : metric.status || 'missing';
    effective_weights[k] = Number.isFinite(scores[k]) && covered > 0 ? weights[k] / covered : null;
    if (statuses[k] === 'not_applicable') exempt.push(k);
    else if (statuses[k] !== 'scored') pending.push(k);
  });
  return {coverage: configured > 0 ? covered / configured : null, effective_weights, statuses, pending, exempt};
}

function qualityEvidenceText(entry) {
  const e = qualityEvidence(entry), labels = {roe:'ROE',cashflow:'现金流',debt:'债务股权',stability:'盈利稳定性',capex:'五年资本开支'};
  const names = keys => keys.map(k => labels[k]).join('、');
  return '质量覆盖 ' + (e.coverage === null ? '未知' : (100 * e.coverage).toFixed(0) + '%')
    + (e.pending.length ? ' · 待核验：' + names(e.pending) + '；高分仅反映可用子项，不能视为完整财务核验'
      : e.exempt.length ? ' · 适用子项齐备；行业豁免单列，不表示数值优秀' : ' · 评分子项齐备（不代表全部财务字段已核验）')
    + (e.exempt.length ? ' · 行业豁免：' + names(e.exempt) : '')
    + ' · 独立取数核验：' + qualitySourceSummary(entry);
}

// 选股表只展示已有财务判断，不重新计算评分或增加买入否决条件。
function pickFinancialMetric(entry, key, mode) {
  const analysis = entry && entry.financial_analysis;
  const metric = analysis && entry.financial_capability !== false && analysis.metrics && analysis.metrics[key] || {};
  const debt = key === 'debt_equity';
  const finite = typeof metric.value === 'number' && Number.isFinite(metric.value);
  const value = finite ? (metric.value * (debt ? 1 : 100)).toFixed(2) + (debt ? ' 倍' : '%') : '—';
  const state = metric.status || 'missing';
  let status = '数据不足', reason = debt ? '缺少有效负债或合并股东权益' : '五年缺少完整年度或必要金额';
  if (!analysis || entry.financial_capability === false) {
    reason = entry && entry.financial_capability === false ? '旧模型未提供这项财务分析' : '当前评分未覆盖这项财务数据';
  } else if (state === 'not_applicable') {
    status = '行业不适用'; reason = '本行业不机械套用该通用标准';
  } else if (state === 'stale') {
    status = '旧数据'; reason = '财报获取时间或报告期已过期';
  } else if (state === 'invalid') {
    status = '无法计算';
    reason = debt && typeof metric.total_equity === 'number' && metric.total_equity <= 0
      ? '合并股东权益非正，比例无法计算'
      : !debt && typeof metric.net_profit_sum === 'number' && metric.net_profit_sum <= 0
        ? '五年累计净利润非正，比例无法计算' : '原始金额无效，比例无法核验';
  } else if (state === 'ok' && finite && typeof metric.excellent === 'boolean') {
    status = metric.excellent ? (debt ? '优良' : '达标') : (debt ? '未达优良标准' : '未达标');
    reason = '原始值' + (metric.excellent ? '严格低于' : '未严格低于') + (debt ? '0.8' : '25%') + '，不按显示舍入值判断';
  } else if (state === 'missing' && !String(entry && entry.industry || '').trim()) {
    status = '行业待核验'; reason = '行业归属未知，无法判断标准适用性';
  }
  const window = analysis && analysis.window || {};
  const period = debt ? '负债报告期 ' + (metric.report_date || '未知')
    : '五年窗口 ' + (window.start_year && window.end_year ? window.start_year + '—' + window.end_year : '未知');
  const source = period + ' · 获取 ' + (analysis && analysis.fetched_at || '未知');
  const qualifier = mode === 'close' ? '收盘快照（见评分日期）' : mode === 'history' ? '历史收盘快照（更新延迟）' : mode === 'verified' ? '本轮数据来源已核验' : mode === 'snapshot' ? '发布快照' : '待核验（上次数据）';
  if (!['verified', 'snapshot', 'close', 'history'].includes(mode)) {
    reason = '当前数据未通过核验；上次状态：' + status + '。' + reason;
    status = '待核验';
  }
  return { value, status, reason, source, qualifier, raw: finite ? String(metric.value) : '未知' };
}

function pickFinancialEscape(value) {
  return String(value).replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
}

function qualifyPickBuyText(node) {
  // 只改文字节点，保留既有预警span以及其它DOM引用。
  for (const child of Array.from(node.childNodes || [])) {
    if (child.nodeType === 3) child.nodeValue = child.nodeValue.replace(/全部通过/g, '原买入门槛通过');
    else qualifyPickBuyText(child);
  }
}

function updatePickFinancialColumns(doc, entries, modeFor) {
  const columns = [['debt_equity', '债务股权比率（优良<0.8）'],
    ['capex_to_profit', '五年资本开支÷净利润（达标<25%）']];
  const rows = Array.from(doc.querySelectorAll('tr[data-pick]'));
  // 兼容旧发布页的深色选中背景；只补样式，不改勾选行为和表单节点。
  if (rows.length && doc.head && !doc.querySelector('style[data-pick-selection-style]')) {
    const style = doc.createElement('style'); style.id = '__pick-selection-style'; style.setAttribute('data-pick-selection-style', '');
    style.textContent = 'tr[data-pick].picked{background:#e5f6ec;color:#1f2937}tr[data-pick].picked .muted{color:#526275}';
    doc.head.appendChild(style);
  }
  let updated = 0;
  for (const row of rows) {
    if (!row.closest || !row.querySelector || !row.insertBefore) continue;
    const table = row.closest('table'), header = table && table.querySelector('tr');
    if (!header) continue;
    const originalHeaders = Array.from(header.querySelectorAll('th')).filter(cell => !cell.hasAttribute('data-pick-financial-header'));
    const originalCells = Array.from(row.querySelectorAll('td')).filter(cell => !cell.hasAttribute('data-pick-financial'));
    const buyChecks = row.querySelector('[data-pick-buy-checks]') || originalCells[9];
    const buyHeader = header.querySelector('[data-pick-buy-checks]') || originalHeaders[9];
    if (!buyChecks || !buyHeader) continue;
    buyChecks.setAttribute('data-pick-buy-checks', '');
    buyHeader.setAttribute('data-pick-buy-checks', '');
    buyHeader.textContent = row.hasAttribute('data-close-pick') ? '收盘买入条件' : '原买入门槛（发布时）';
    qualifyPickBuyText(buyChecks);
    const entry = entries[row.getAttribute('data-pick')];
    const scoreCell = originalCells[4];
    if (scoreCell) {
      let evidence = scoreCell.querySelector('[data-quality-evidence]');
      if (!evidence) { evidence = doc.createElement('small'); evidence.setAttribute('data-quality-evidence', ''); scoreCell.appendChild(evidence); }
      evidence.style.display = 'block'; evidence.style.whiteSpace = 'normal';
      evidence.textContent = qualityEvidenceText(entry);
    }
    for (const [key, label] of columns) {
      let heading = header.querySelector('[data-pick-financial-header="' + key + '"]');
      if (!heading) {
        heading = doc.createElement('th'); heading.setAttribute('data-pick-financial-header', key);
        header.insertBefore(heading, buyHeader);
      }
      heading.textContent = label;
      heading.style.whiteSpace = 'normal'; heading.style.minWidth = '180px'; heading.style.width = '210px';
      let cell = row.querySelector('[data-pick-financial="' + key + '"]');
      if (!cell) {
        cell = doc.createElement('td'); cell.setAttribute('data-pick-financial', key); cell.className = 'small';
        row.insertBefore(cell, buyChecks);
      }
      const view = pickFinancialMetric(entry, key, modeFor(entry));
      cell.innerHTML = '<strong>' + pickFinancialEscape(view.value) + '</strong><br><b>' + pickFinancialEscape(view.status)
        + '</b><br><span>' + pickFinancialEscape(view.reason) + '</span><br><span class="muted">'
        + pickFinancialEscape(view.qualifier + ' · ' + view.source) + '</span>';
      cell.title = '未舍入原值 ' + view.raw + '；' + view.source;
      cell.style.minWidth = '180px'; cell.style.width = '210px'; cell.style.maxWidth = '240px';
      cell.style.whiteSpace = 'normal'; cell.style.overflowWrap = 'anywhere';
    }
    const card = table.closest('.card');
    if (card && !card.querySelector('[data-pick-financial-note]')) {
      const note = doc.createElement('p'); note.className = 'small muted'; note.setAttribute('data-pick-financial-note', '');
      note.textContent = row.hasAttribute('data-close-pick')
        ? '适用行业的两项财务指标同时作为收盘买入条件；行业豁免单列说明，不代表数值达标。财务预警仍只提示复核。窄屏可左右滑动。'
        : '此为旧发布页面；完整收盘选股以全 A 股收盘选股区域及其评分日期为准。';
      const scroll = table.closest('.scroll');
      if (scroll && scroll.parentNode === card) card.insertBefore(note, scroll);
      else card.appendChild(note);
    }
    updated++;
  }
  return updated;
}

// 展示排序只复制索引，不改写不可变快照或分片身份。
function sortCloseIndex(index) {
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
function validateCapitalIndex(item) {
  if (item.capital_status === undefined && item.capital_score === undefined) return;
  if (!['ok','partial','unavailable'].includes(item.capital_status)
    || (item.capital_status === 'ok' ? !Number.isFinite(item.capital_score) || item.capital_score < 0 || item.capital_score > 100 : item.capital_score !== null)) throw new Error('资金索引未通过核验');
}
function validateCapitalAnalysis(entry, item, day, builtAt) {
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

function closeCapitalEvidenceHTML(entry) {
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

function closeScoreIsCurrent(snapshot, now, calendarCheck) {
  return !!snapshot && snapshot.score_date === closeExpectedDate(snapshot.trading_calendar, now, calendarCheck);
}

// 仅紧邻上一交易日且来源核验成功时，将收盘后的等待说明为例行等待。
function closeScoreAvailability(state, now, calendarCheck) {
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
function validateCloseMacroBasis(manifest, checks, sellChecks) {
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
function closeCanonicalUpgrade(old, next) {
  return !Object.hasOwn(old,'macro_basis') && !!next.macro_basis && old.score_date === next.score_date
    && Date.parse(next.built_at) > Date.parse(old.built_at);
}
function closeMacroText(snapshot) {
  const b = snapshot?.macro_basis;
  return b ? '本次评分采用宏观分 '+b.score+' · 计算时间 '+b.computed_at+' · 批次ID '+b.snapshot_id+'（日终冻结快照，独立当前宏观可能已推进）'
    : '本次评分采用历史宏观口径；宏观批次未提供';
}

function validateCloseBrowserPayload(payload, now) {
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
function closePublicChanges(changed, previous, entries, snapshot, current, clock, financial) {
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

function createCloseBrowser(options) {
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
function closeSelectionAction(item, entry, snapshot) {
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

function closeSelectionEvidenceHTML(entry, snapshot) {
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

function updateCloseSelectionEvidence(doc, controller) {
  for (const row of Array.from(doc.querySelectorAll('tr[data-close-pick]'))) {
    const cell = row.querySelector('[data-pick-buy-checks]'); if (!cell) continue;
    const entry = controller.state.entries[row.getAttribute('data-pick')];
    const html = closeSelectionEvidenceHTML(entry, controller.state.snapshot);
    let details = cell.querySelector('[data-unified-selection-evidence]');
    if (!details) { details = doc.createElement('details'); details.setAttribute('data-unified-selection-evidence',''); cell.appendChild(details); }
    if (details.__selectionHTML !== html) { details.innerHTML = '<summary>统一评分与全部门槛依据</summary>' + html; details.__selectionHTML = html; }
  }
}

function createCloseReportView(doc, controller, options = {}) {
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

function createCloseSelectionView(doc, controller, options) {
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

// 同时用于静态站、云端与确定性金额测试；不读取个人台账。
const INVESTMENT_SOURCE = 'https://raw.githubusercontent.com/qiliu7060-beep/touzi/close-data/investment-context.json';
// 仅格式化展示；原始时间戳继续用于新鲜度、版本校验及悬停提示。
function formatInvestmentTime(stamp) {
  const milliseconds = Date.parse(stamp);
  if (!Number.isFinite(milliseconds)) return '未知';
  return new Date(milliseconds + 8 * 60 * 60 * 1000).toISOString().slice(0, 19).replace('T', ' ');
}
function investmentAllocation(text, position, score, factor) {
  if (typeof text !== 'string' || !/^[0-9]+(?:\.[0-9]{1,2})?$/.test(text) || Number(text) > 100000000) throw new Error('请输入0至100000000元，最多两位小数');
  if (![position,score,factor].every(Number.isFinite) || position < 0 || position > 1 || score < 0 || score > 100 || ![0,.5,.75,1].includes(factor)) throw new Error('分配参数待核验');
  const [whole, fraction = ''] = text.split('.');
  const cents = BigInt(whole)*BigInt(100)+BigInt((fraction+'00').slice(0,2));
  // 以百万分之一为合同精度；2/3单独保持精确有理数基准。
  let denominator = BigInt(1000000), numerator = BigInt(Math.round(position*1000000));
  if (Math.abs(position-2/3)<1e-12) { numerator=BigInt(2); denominator=BigInt(3); }
  if (score<=30) numerator=BigInt(0);
  let bn=denominator-numerator, bd=denominator;
  if (bn*BigInt(3)>bd) { bn=BigInt(1); bd=BigInt(3); }
  const stock=cents*numerator/denominator, bond=cents*bn*BigInt(factor*4)/(bd*BigInt(4));
  return {stock:Number(stock),bond:Number(bond),cash:Number(cents-stock-bond)};
}
function validateInvestment(value, now, calendar) {
  const fail=()=>{throw new Error('投资环境数据未通过核验');};
  if (!value || value.schema_version!==1 || value.kind!=='touzi-investment-v1' || value.rule_version!=='yield-trend-v1' || !calendarEvidenceMatches(value.trading_calendar,calendar,value.as_of)) fail();
  calendar = calendarRuntime(calendar);
  const keys=(x,list)=>x && Object.keys(x).sort().join('|')===list.split(',').sort().join('|');
  if(!keys(value,'schema_version,kind,rule_version,as_of,built_at,trading_calendar,macro,bond,errors') || !Array.isArray(value.errors) || value.errors.length) fail();
  const time=x=> typeof x==='string' && /(?:Z|[+-]\d{2}:\d{2})$/.test(x) && Number.isFinite(Date.parse(x)) && Date.parse(x)<=now+60000;
  if (!time(value.built_at) || !/^\d{4}-\d{2}-\d{2}$/.test(value.as_of || '')) fail();
  const m=value.macro,b=value.bond;
  const date=x=>typeof x==='string' && /^\d{4}-\d{2}-\d{2}$/.test(x) && Number.isFinite(Date.parse(x+'T12:00:00Z')) && new Date(x+'T12:00:00Z').toISOString().slice(0,10)===x;
  if(!date(value.as_of) || !date(b?.observation_date)) fail();
  if (!keys(m,'score,position,computed_at,status') || !keys(b,'yield_pct,observation_date,fetched_at,delta20_bp,delta60_bp,status,factor,reasons') || !Array.isArray(b.reasons) || !b.reasons.length || b.reasons.some(x=>typeof x!=='string'||x.length>500)) fail();
  if (!m || !b || !time(m.computed_at) || !time(b.fetched_at) || Date.parse(m.computed_at)>Date.parse(value.built_at) || Date.parse(b.fetched_at)>Date.parse(value.built_at) || !/^\d{4}-\d{2}-\d{2}$/.test(b.observation_date || '') || Date.parse(b.observation_date+'T00:00:00+08:00')>Date.parse(b.fetched_at)) fail();
  if (m.status!=='ok' || b.status!=='ok' || ![m.score,m.position,b.yield_pct,b.delta20_bp,b.delta60_bp,b.factor].every(Number.isFinite) || m.score<0 || m.score>100 || m.position<0 || m.position>1 || b.yield_pct<0 || b.yield_pct>100 || ![0,.5,.75,1].includes(b.factor)) fail();
  const local=new Date(now+28800000), today=local.toISOString().slice(0,10);
  const trading=day=>day>=calendar.start && day<=calendar.end && ![0,6].includes(new Date(day+'T12:00:00Z').getUTCDay()) && !calendar.closures.some(([a,z])=>day>=a&&day<=z);
  if (today<calendar.start || today>calendar.end || b.observation_date<calendar.start || b.observation_date>calendar.end || !trading(b.observation_date)) fail();
  let end=new Date(today+'T12:00:00Z');
  if (local.toISOString().slice(11,16)<'15:00') end=new Date(end.getTime()-86400000);
  const age=day=>{let n=0;for(let d=new Date(day+'T12:00:00Z');d<=end;d=new Date(d.getTime()+86400000)) {const t=d.toISOString().slice(0,10);if(t>day&&trading(t)) n++;}return n;};
  const macroDay=new Date(Date.parse(m.computed_at)+28800000).toISOString().slice(0,10);
  if (value.as_of!==new Date(Date.parse(value.built_at)+28800000).toISOString().slice(0,10)) fail();
  if (macroDay<calendar.start || macroDay>today || value.as_of!==macroDay) fail();
  return {value, fresh:age(b.observation_date)<=2&&age(macroDay)<=2&&age(new Date(Date.parse(b.fetched_at)+28800000).toISOString().slice(0,10))<=2};
}
function createInvestmentPanel(doc, options) {
  let host=doc.getElementById('__investment'), saved=null, error='', busy=false, attempted=0;
  function mount() {
    if(host) return true;
    const main=doc.querySelector('main');if(!main)return false;
    host=doc.createElement('section');host.id='__investment';host.className='card';
    host.innerHTML='<h2>本月投资分配</h2><label>本月计划投入总额（元） <input id="__investment-amount" type="text" inputmode="decimal" autocomplete="off" placeholder="例如 3000" maxlength="12"></label><p id="__investment-status" role="status"></p><div id="__investment-result" style="font-size:20px;font-weight:700;line-height:1.8"></div><p id="__investment-reason"></p><p class="small muted">债基：鹏华稳泰30天滚动持有债券A（012648）、西部利得祥逸债券C（675093）。仅分配新增资金，不自动交易。鹏华份额有30天滚动运作期，赎回以平台为准。趋势判断仅供参考，不代表未来收益。</p>';
    main.insertBefore(host,main.firstChild);
    doc.getElementById('__investment-amount').addEventListener('input',render);
    render();return true;
  }
  function render() {
    if(!host)return;
    if(options.context){const current=options.context();saved=current.value;error=current.error||'';}
    const status=doc.getElementById('__investment-status'),result=doc.getElementById('__investment-result'),reason=doc.getElementById('__investment-reason');
    if(!saved){status.textContent=error||'投资环境待更新；暂不生成自动投入建议。';result.textContent='股票：待核验　债基：待核验　预留现金：待计算';return;}
    let checked;try{checked=validateInvestment(saved,options.now(),options.calendar);}catch{status.textContent='历史数据待核验，暂停当前自动建议';result.textContent='股票：待核验　债基：待核验　现金：待计算';return;}
    const m=saved.macro,b=saved.bond,history=error||!checked.fresh;
    status.textContent=(history?'历史参考，暂停当前自动建议':'当前分配参考')+' · 宏观计算（北京时间） '+formatInvestmentTime(m.computed_at)+' · 国债观测 '+b.observation_date+' · 抓取（北京时间） '+formatInvestmentTime(b.fetched_at)+(error?' · '+error:'');
    const stage={1:'正常',0.75:'谨慎',0.5:'防守',0:'暂停'};
    reason.textContent='股票建议 '+(m.position*100).toFixed(1)+'%'+(m.score<=30?'，宏观分≤30，暂停新增股票投入':'')+'；国债10年收益率 '+b.yield_pct.toFixed(4)+'%，近20/60交易日 '+String(b.delta20_bp)+' / '+String(b.delta60_bp)+'基点；债基'+stage[b.factor]+'（投入系数 '+b.factor*100+'%）。'+b.reasons.join('；')+'。收益率下降通常利好已有债券价格，不能等同基金未来回报。';
    const text=doc.getElementById('__investment-amount').value;
    if(!text){result.textContent='输入总额后计算股票、债基和预留现金';return;}
    try {const a=investmentAllocation(text,m.position,m.score,b.factor);const total=a.stock+a.bond+a.cash;const percent=k=>total?'（'+(a[k]/total*100).toFixed(2)+'%）':'（0.00%）';result.textContent=(history?'历史示例：':'')+'股票 '+(a.stock/100).toFixed(2)+'元'+percent('stock')+'　债基 '+(a.bond/100).toFixed(2)+'元'+percent('bond')+'　预留现金 '+(a.cash/100).toFixed(2)+'元'+percent('cash');}
    catch(e){result.textContent=e.message;}
  }
  async function refresh(force=false) {
    if(!mount()||busy)return;
    if(options.refreshContext)return options.refreshContext(force);
    render();const now=options.now();if(!force&&attempted&&now-attempted<300000)return;
    attempted=now;busy=true;
    try {const response=await options.fetch(options.cloud?'/api/investment':INVESTMENT_SOURCE,{cache:'no-store',signal:AbortSignal.timeout(12000)});
      if(!response.ok)throw new Error('投资环境源暂不可用');
      const reader=response.body?.getReader();if(!reader)throw new Error('投资环境响应缺失');
      const chunks=[];let size=0;while(true){const part=await reader.read();if(part.done)break;size+=part.value.byteLength;if(size>65536){await reader.cancel();throw new Error('投资环境响应超限');}chunks.push(part.value);}
      const bytes=new Uint8Array(size);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.length;}const text=new TextDecoder().decode(bytes);
      const next=JSON.parse(text);validateInvestment(next,options.now(),options.calendar);
      if(saved&&(Date.parse(next.built_at)<Date.parse(saved.built_at) || next.bond.observation_date<saved.bond.observation_date || Date.parse(next.macro.computed_at)<Date.parse(saved.macro.computed_at) || Date.parse(next.bond.fetched_at)<Date.parse(saved.bond.fetched_at)))throw new Error('投资环境源版本倒退');
      saved=next;error='';
    }catch{error='更新失败，保留原始日期的历史参考';}finally{busy=false;render();}
  }
  return {refresh,render,mount};
}

// v2独立资产为总览、宏观详情和金额面板提供同一版本；旧v1接口保持原样。
const INVESTMENT_CONTEXT_SOURCE = 'https://raw.githubusercontent.com/qiliu7060-beep/touzi/close-data/investment-context-v2.json';
const INVESTMENT_CONTEXT_MAX_BYTES = 65536;
const MACRO_CONTEXT_MODULES = ['pmi', 'ppi', 'fed', 'cpi', 'gdp'];
const MACRO_CONTEXT_LABELS = { pmi: 'PMI（制造业景气）', ppi: 'PPI（工业品价格/盈利周期）', fed: '美联储潮汐（全球流动性）', cpi: 'CPI（通胀速度）', gdp: 'GDP（经济增长）', domestic: '国内资金环境（含M1/M2）' };
const MACRO_CONTEXT_INPUT_LABELS = {
  pmi_manufacturing: ['制造业PMI', '新浪宏观数据'], pmi_non_manufacturing: ['非制造业PMI', '新浪宏观数据'],
  cpi: ['CPI（居民消费价格）', '新浪宏观数据'], ppi: ['PPI（工业生产者价格）', '新浪宏观数据'],
  gdp: ['GDP（经济增长）', '新浪宏观数据'], cn_bond_10y: ['中国10年期国债收益率', '新浪国债数据'],
  policy_rate: ['美国短期市场利率代理', 'Yahoo市场数据'], us_10y: ['美国10年期国债收益率', 'Yahoo市场数据'],
  money_m1: ['M1同比', '东方财富（人民银行口径）'], money_m2: ['M2同比', '东方财富（人民银行口径）'],
  cn_policy_rate: ['央行主要政策利率', '公开市场操作数据'], cn_reserve_ratio: ['人民币全面准备金率', '东方财富准备金数据'],
  dollar: ['美元指数', 'Yahoo市场数据'], balance_sheet: ['美联储总资产', 'FRED经济数据'],
};
const MACRO_CONTEXT_FREQUENCIES = { monthly: '月度', quarterly: '季度', weekly: '周度', daily: '各源市场交易日', event: '事件更新' };
const MACRO_CONTEXT_INPUTS = {
  pmi_manufacturing: ['pmi', 'sina:cn_pmi_sina', 'monthly'],
  pmi_non_manufacturing: ['pmi', 'sina:cn_pmi_sina', 'monthly'],
  cpi: ['cpi', 'sina:cn_cpi_sina', 'monthly'],
  ppi: ['ppi', 'sina:cn_ppi_sina', 'monthly'],
  gdp: ['gdp', 'sina:cn_gdp_sina', 'quarterly'],
  cn_bond_10y: ['fed', 'sina:cn_bond_10y', 'daily'],
  policy_rate: ['fed', 'yahoo:^IRX', 'daily'],
  us_10y: ['fed', 'yahoo:^TNX', 'daily'],
  dollar: ['fed', 'yahoo:DX-Y.NYB', 'daily'],
  balance_sheet: ['fed', 'fred:WALCL', 'weekly'],
  money_m1: ['domestic','eastmoney:money-supply','monthly'], money_m2: ['domestic','eastmoney:money-supply','monthly'],
  cn_policy_rate: ['domestic','pbc:open-market-operations','daily'], cn_reserve_ratio: ['domestic','eastmoney:reserve-requirement','event'],
};

// 国内资金必须具有全部四项证据与完整子分，不能将缺项重新归一化。
function validateDomesticRule(rule) {
  const weights = {policy_rate:.30,reserve_ratio:.20,m1:.25,m2:.25}, d=rule.detail;
  if (!d || !macroContextKeys(d.sub_scores,Object.keys(weights)) || !macroContextKeys(d.weights,Object.keys(weights))
    || !d.parts || !Array.isArray(d.missing) || d.missing.length) macroContextFail();
  let score=0;
  for (const [key,weight] of Object.entries(weights)) {
    const value=d.sub_scores[key],part=d.parts[key];
    if (d.weights[key] !== weight || !Number.isFinite(value) || value<0 || value>100 || !part || part.status !== 'ok'
      || !Number.isFinite(part.score) || Math.abs(value-part.score)>.011) macroContextFail();
    score += value*weight;
  }
  if (Math.abs(score-rule.score)>.011) macroContextFail();
}
function domesticRuleText(rule) {
  const labels={policy_rate:'央行政策利率',reserve_ratio:'全面准备金率',m1:'M1增长动能',m2:'M2增长动能'};
  return Object.entries(labels).map(([key,label]) => {
    const part=rule.detail.parts[key];
    return label+' '+part.score.toFixed(2)+'分（国内资金权重'+(rule.detail.weights[key]*100).toFixed(0)+'%）：'+(part.note || '');
  }).join('；')+'。M1−M2差值与北向参与证据未额外加权。';
}
function macroInputText(id, input) {
  const label = MACRO_CONTEXT_INPUT_LABELS[id];
  const frequency = id === 'cn_policy_rate' ? '日度操作公告，利率调整按事件' : MACRO_CONTEXT_FREQUENCIES[input.frequency] || '来源未提供';
  return label[0] + ' · 来源 ' + label[1] + ' · 更新频率 ' + frequency + ' · 观测期 ' + input.observation_date + ' · 值 ' + input.value
    + ' · 实际获取（来源成功响应） ' + input.fetched_at + ' · 官方披露 ' + (input.release_at || '未知（来源未提供）')
    + ' · 来源更新时间 ' + (input.source_updated_at || '未知（来源未提供）')
    + (id === 'policy_rate' ? ' · ^IRX为市场利率代理，并非官方联邦基金利率' : '');
}
function macroRuleWeightText(macro, key) {
  return '权重 ' + (macro.weights[key] * 100).toFixed(1) + '% · 总分贡献 ' + (macro.rules[key].score * macro.weights[key]).toFixed(2);
}

function macroContextKeys(value, names) {
  return value && !Array.isArray(value) && typeof value === 'object'
    && Object.keys(value).sort().join('|') === names.slice().sort().join('|');
}
function macroContextFail() { throw new Error('宏观环境版本、来源或时间未通过核验'); }
function macroContextDate(value) {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
    && Number.isFinite(Date.parse(value + 'T12:00:00Z'))
    && new Date(value + 'T12:00:00Z').toISOString().slice(0, 10) === value;
}
function macroContextTime(value, now) {
  // Date.parse会悄悄修正2月30日、24:00等输入，先验证其原始日历与时钟字段。
  const parts = typeof value === 'string' && value.match(/^(\d{4}-\d{2}-\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(Z|[+-](\d{2}):(\d{2}))$/);
  return !!parts && macroContextDate(parts[1]) && Number(parts[2]) < 24 && Number(parts[3]) < 60
    && Number(parts[4] || 0) < 60 && Number(parts[6] || 0) < 24 && Number(parts[7] || 0) < 60
    && Number.isFinite(Date.parse(value)) && Date.parse(value) <= now + 60000;
}
function macroContextText(value, maximum = 1500) {
  return typeof value === 'string' && value.length > 0 && value.length <= maximum && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value);
}
function investmentContextProjection(value) {
  const macro = value.macro;
  return { schema_version: 1, kind: 'touzi-investment-v1', rule_version: value.rule_version,
    as_of: value.as_of, built_at: value.built_at, trading_calendar: value.trading_calendar,
    macro: { score: macro.score, position: macro.position, computed_at: macro.computed_at, status: macro.status },
    bond: value.bond, errors: value.errors };
}
// 结构/新鲜度检查可在每次渲染时执行；摘要仅在接受网络版本时检查一次。
function inspectInvestmentContext(value, now, calendar) {
  calendar = calendarRuntime(calendar);
  if (!macroContextKeys(value, ['schema_version','kind','rule_version','formula_version','input_policy','snapshot_id','as_of','built_at','trading_calendar','macro','bond','errors',...(Object.hasOwn(value || {},'score_basis') ? ['score_basis'] : [])])
      || value.schema_version !== 2 || value.kind !== 'touzi-investment-v2'
      || !['touzi-macro-v1','touzi-macro-v2-liquidity'].includes(value.formula_version) || value.input_policy !== 'upstream-observed-live'
      || !/^[a-f0-9]{64}$/.test(value.snapshot_id || '')) macroContextFail();
  const macro = value.macro;
  validateScoreBasis(value.score_basis, 'macro', value.as_of, macro?.computed_at);
  const liquidity = value.formula_version === 'touzi-macro-v2-liquidity';
  if (!liquidity && value.score_basis && Object.keys(value.score_basis.components).length) macroContextFail();
  const modules = liquidity ? [...MACRO_CONTEXT_MODULES,'domestic'] : MACRO_CONTEXT_MODULES;
  if (!macroContextKeys(macro, ['score','position','computed_at','status','regime','weights','rules','inputs','freshness'])
      || macro.freshness !== 'source-checked' || !macroContextText(macro.regime, 100)
      || !macroContextKeys(macro.weights, modules) || !macroContextKeys(macro.rules, modules)) macroContextFail();
  if (liquidity) { const expected={pmi:.24,ppi:.20,fed:.16,cpi:.12,gdp:.08,domestic:.20}; for (const [key,weight] of Object.entries(expected)) if (Math.abs(macro.weights[key]-weight)>1e-8) macroContextFail(); }
  const projection = investmentContextProjection(value);
  const checked = validateInvestment(projection, now, calendar);
  if (![value.built_at, macro.computed_at, value.bond.fetched_at].every(stamp => macroContextTime(stamp, now))) macroContextFail();
  let totalWeight = 0, totalScore = 0;
  for (const key of modules) {
    const rule = macro.rules[key], weight = macro.weights[key];
    if (!macroContextKeys(rule, key === 'domestic' ? ['rule','score','state','explain','detail'] : ['rule','score','state','explain']) || !macroContextText(rule.rule, 100)
        || !macroContextText(rule.state, 100) || !macroContextText(rule.explain, 5000)
        || !Number.isFinite(rule.score) || rule.score < 0 || rule.score > 100
        || !Number.isFinite(weight) || weight <= 0 || weight > 1) macroContextFail();
    if (key === 'domestic') validateDomesticRule(rule);
    totalWeight += weight; totalScore += rule.score * weight;
  }
  if (Math.abs(totalWeight - 1) > 1e-8 || Math.abs(totalScore - macro.score) > 0.011) macroContextFail();
  for (const [key, part] of [['domestic_policy_rate','policy_rate'],['domestic_reserve_ratio','reserve_ratio'],['domestic_m1','m1'],['domestic_m2','m2']]) {
    const basis = value.score_basis?.components[key];
    if (basis && macro.rules.domestic.detail.parts[part].observation_date > basis.scoring_as_of) macroContextFail();
  }
  if (!macro.inputs || typeof macro.inputs !== 'object' || Array.isArray(macro.inputs)
      || Object.keys(macro.inputs).length > 16) macroContextFail();
  for (const id of ['pmi_manufacturing','cpi','ppi','gdp','cn_bond_10y']) if (!Object.hasOwn(macro.inputs, id)) macroContextFail();
  if (liquidity) for (const id of ['money_m1','money_m2','cn_policy_rate','cn_reserve_ratio']) if (!Object.hasOwn(macro.inputs,id)) macroContextFail();
  if (!liquidity && Object.values(macro.inputs).some(input => input.module === 'domestic')) macroContextFail();
  if (!['policy_rate','us_10y','dollar','balance_sheet'].some(id => Object.hasOwn(macro.inputs, id))) macroContextFail();
  let fresh = checked.fresh;
  for (const [id, input] of Object.entries(macro.inputs)) {
    const expected = MACRO_CONTEXT_INPUTS[id];
    if (!expected || !macroContextKeys(input, ['module','source','frequency','observation_date','value','fetched_at','fetch_status','release_at','source_updated_at','availability_policy'])
        || input.module !== expected[0] || input.source !== expected[1] || input.frequency !== expected[2]
        || input.availability_policy !== 'upstream-observed-live' || input.fetch_status !== 'network'
        || !macroContextDate(input.observation_date) || !Number.isFinite(input.value) || Math.abs(input.value) > 2 ** 53
        || !macroContextTime(input.fetched_at, now) || Date.parse(input.fetched_at) > Date.parse(macro.computed_at)
        || input.observation_date > new Date(Date.parse(input.fetched_at) + 28800000).toISOString().slice(0, 10)) macroContextFail();
    for (const key of ['release_at','source_updated_at']) {
      if (input[key] !== null && (!macroContextTime(input[key], now) || Date.parse(input[key]) > Date.parse(input.fetched_at))) macroContextFail();
    }
    // 核验实际抓取日，而不是用新的计算时间复活旧输入；月度观测期保持其真实频率。
    const fetchedDay = new Date(Date.parse(input.fetched_at) + 28800000).toISOString().slice(0, 10);
    if (fetchedDay < calendar.start || fetchedDay > calendar.end) { fresh = false; continue; }
    // 国债观测日可能晚于另一来源的获取日；只使用交易日年龄，不冒充其网络因果顺序。
    const local = new Date(now + 28800000);
    let end = local.toISOString().slice(0, 10);
    if (local.toISOString().slice(11,16) < '15:00') end = new Date(Date.parse(end+'T12:00:00Z')-86400000).toISOString().slice(0,10);
    let age = 0;
    for (let day = fetchedDay; day <= end; day = new Date(Date.parse(day+'T12:00:00Z')+86400000).toISOString().slice(0,10)) {
      if (day > fetchedDay && ![0,6].includes(new Date(day+'T12:00:00Z').getUTCDay()) && !calendar.closures.some(([a,b])=>day>=a&&day<=b)) age++;
    }
    if (age > 2) fresh = false;
  }
  const bondInput = macro.inputs.cn_bond_10y;
  if (bondInput.observation_date !== value.bond.observation_date || bondInput.fetched_at !== value.bond.fetched_at || bondInput.value !== value.bond.yield_pct) macroContextFail();
  return { value, projection, fresh };
}
// 数字以binary64编码参与摘要，避免Python/JavaScript科学计数法的序列化差异。
function canonicalInvestmentContext(value) {
  function transform(item) {
    if (typeof item === 'number') {
      if (!Number.isFinite(item) || Math.abs(item) > 2 ** 53) macroContextFail();
      const buffer = new ArrayBuffer(8), view = new DataView(buffer);
      view.setFloat64(0, Object.is(item, -0) ? 0 : item, false);
      return { $number: Array.from(new Uint8Array(buffer), byte => byte.toString(16).padStart(2, '0')).join('') };
    }
    if (Array.isArray(item)) return item.map(transform);
    if (item && typeof item === 'object') return Object.fromEntries(Object.keys(item).sort().map(key => [key, transform(item[key])]));
    return item;
  }
  const unsigned = Object.fromEntries(Object.entries(value).filter(([key]) => key !== 'snapshot_id'));
  return JSON.stringify(transform(unsigned));
}
async function validateInvestmentContext(value, now, calendar, cryptoProvider = globalThis.crypto) {
  calendar = calendarRuntime(calendar);
  const checked = inspectInvestmentContext(value, now, calendar);
  if (!cryptoProvider?.subtle) macroContextFail();
  const digest = await cryptoProvider.subtle.digest('SHA-256', new TextEncoder().encode(canonicalInvestmentContext(value)));
  const actual = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
  if (actual !== value.snapshot_id) macroContextFail();
  return checked;
}
async function readInvestmentResponse(response) {
  if (!response.ok || Number(response.headers.get('content-length') || 0) > INVESTMENT_CONTEXT_MAX_BYTES) throw new Error('宏观环境来源暂不可用');
  const reader = response.body?.getReader();
  if (!reader) throw new Error('宏观环境响应缺失');
  const chunks = []; let size = 0;
  try {
    for (;;) {
      const item = await reader.read(); if (item.done) break;
      size += item.value.byteLength;
      if (size > INVESTMENT_CONTEXT_MAX_BYTES) throw new Error('宏观环境响应超限');
      chunks.push(item.value);
    }
  } finally { await reader.cancel().catch(() => {}); }
  const bytes = new Uint8Array(size); let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
}
function macroContextRollback(previous, next) {
  if (Date.parse(next.built_at) < Date.parse(previous.built_at)
      || Date.parse(next.macro.computed_at) < Date.parse(previous.macro.computed_at)
      || next.bond.observation_date < previous.bond.observation_date
      || Date.parse(next.bond.fetched_at) < Date.parse(previous.bond.fetched_at)) return true;
  for (const [id, old] of Object.entries(previous.macro.inputs)) {
    const input = next.macro.inputs[id];
    if (input && (input.observation_date < old.observation_date || Date.parse(input.fetched_at) < Date.parse(old.fetched_at))) return true;
  }
  return next.built_at === previous.built_at && next.snapshot_id !== previous.snapshot_id;
}
function macroContextElement(doc, tag, className, text) {
  const node = doc.createElement(tag); if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}
// 仅改宏观所属节点，保留持仓、金额输入、勾选草稿及details展开状态。
function createMacroEnvironment(doc, options) {
  const state = { value: null, error: '', loading: false, lastAttempt: null, lastSuccess: null, status: 'waiting' };
  const now = options.now || (() => Date.now());
  const overview = [], rules = new Map(), inputs = new Map();
  let detail = null, detailStatus = null, detailSummary = null, detailSources = null, report = null, forcePending = false;
  const panel = createInvestmentPanel(doc, { ...options, now,
    context: () => {
      if (!state.value) return { value: null, error: state.error };
      try {
        const checked = inspectInvestmentContext(state.value, now(), options.calendar);
        return { value: checked.projection, error: state.error || (checked.fresh ? '' : '宏观输入仅作历史参考') };
      } catch { return { value: investmentContextProjection(state.value), error: state.error || '历史宏观版本已超出可核验范围' }; }
    }, refreshContext: force => refresh(force) });
  function bind() {
    // 同时兼容已发布旧 HTML，避免长说明挤压标题或时间溢出卡片。
    if (!doc.getElementById('__macro-card-style')) {
      const host = doc.head || doc.querySelector('main');
      if (host) {
        const style = macroContextElement(doc, 'style', '',
          '[data-macro-card]{min-width:0}' +
          '[data-macro-card] .kv{display:flex;flex-direction:column;align-items:flex-start;gap:6px}' +
          '[data-macro-card] .kv b{flex-shrink:0}' +
          '[data-macro-card] .kv span{overflow-wrap:anywhere}' +
          '[data-macro-card="computed_at"] .big{font-size:20px;line-height:1.5;letter-spacing:0;overflow-wrap:normal;word-break:normal}');
        style.setAttribute('id', '__macro-card-style'); host.appendChild(style);
      }
    }
    if (!overview.length && doc.querySelectorAll) {
      for (const card of doc.querySelectorAll('main .grid5 .card')) {
        const label = card.querySelector('.kv b');
        const key = card.getAttribute('data-macro-card') || ({ '宏观背景分': 'score', '目标仓位': 'position', '决策时点': 'computed_at', '宏观计算时间': 'computed_at' })[label?.textContent.trim()];
        if (!['score','position','computed_at'].includes(key)) continue;
        const value = card.querySelector('[data-macro-value="' + key + '"]') || card.querySelector('.big');
        const note = card.querySelector('[data-macro-note="' + key + '"]') || card.querySelector('.kv span');
        if (value) { card.setAttribute('data-macro-card', key); overview.push({ key, card, label, value, note }); }
      }
    }
    const path = options.path || doc.location?.pathname || '';
    // 旧首页仍可能带有“宏观不能更新”的生成时说明，仅接管精确标题下的对应段落。
    if (/(?:^|\/)(?:index(?:\.html)?)?\/?$/.test(path) && doc.querySelectorAll) {
      for (const heading of doc.querySelectorAll('main .card h3')) {
        if (heading.textContent.trim() !== '数据新鲜度') continue;
        const card = heading.closest('.card');
        for (const paragraph of card?.querySelectorAll('p') || []) {
          if (paragraph.hasAttribute('data-macro-freshness-copy') || !paragraph.textContent.includes('宏观')) continue;
          const hadLink = !!paragraph.querySelector('a');
          paragraph.textContent = '页面可见时每五分钟读取统一宏观已发布批次，总分、仓位与分项使用同一版本。PMI、CPI、PPI、M1、M2为月度，GDP为季度；新数据发布后可重新评分。观测期、来源成功获取、计算与本页读取时间分别显示；本页读取成功不代表后台重新检查了全部来源。历史报告保留原日期。';
          paragraph.setAttribute('data-macro-freshness-copy', 'true');
          if (hadLink) { const link = macroContextElement(doc, 'a', '', '查看数据新鲜度'); link.setAttribute('href', 'data.html'); paragraph.appendChild(link); }
        }
      }
    }
    const isDataPage = /(?:^|\/)data(?:\.html)?\/?$/.test(path);
    if (!report && /(?:^|\/)report(?:\.html)?\/?$/.test(path)) {
      const history = doc.getElementById('sec-macro');
      if (history?.parentNode) {
        report = doc.querySelector('[data-report-domestic]');
        if (!report) {
          report = macroContextElement(doc, 'section', 'card'); report.setAttribute('data-report-domestic', 'true');
          report.appendChild(macroContextElement(doc, 'h3', '', '当前宏观总分与国内资金环境'));
          for (const [key, tag, className] of [['status','p','small muted'],['total','p','big'],['domestic','p','big'],['weight','p','small'],['parts','p','small'],['sources','div','small'],['reference','p','small muted']]) {
            const node = macroContextElement(doc, tag, className); node.setAttribute('data-report-domestic-' + key, 'true'); report.appendChild(node);
            if (key === 'status') node.setAttribute('role', 'status');
          }
          const siblings = Array.from(history.parentNode.children);
          history.parentNode.insertBefore(report, siblings[siblings.indexOf(history) + 1] || null);
        }
      }
    }
    if (!detail && (isDataPage || /(?:^|\/)macro(?:\.html)?\/?$/.test(path))) {
      let root = doc.querySelector('[data-macro-current]') || doc.getElementById('sec-macro');
      if (isDataPage) {
        const main = doc.querySelector('main');
        if (main) {
          root = macroContextElement(doc, 'section', ''); root.setAttribute('data-macro-current', 'true'); main.insertBefore(root, main.firstChild);
          const old = doc.getElementById('sec-freshness');
          if (old) { const note = macroContextElement(doc, 'p', 'small muted', '以下原始新鲜度表为历史发布快照；当前宏观输入见上方独立版本与实际获取时间。'); old.insertBefore(note, old.firstChild); }
        }
      }
      if (root && !root.hasAttribute('data-macro-history') && !root.closest('[data-macro-history]')) {
        for (const node of Array.from(root.children || [])) node.hidden = true;
        detail = macroContextElement(doc, 'div', 'card'); detail.setAttribute('data-macro-live-details', 'true');
        detail.appendChild(macroContextElement(doc, 'h3', '', '当前宏观评分与输入来源'));
        detailStatus = macroContextElement(doc, 'p', 'small muted'); detailStatus.setAttribute('role', 'status'); detail.appendChild(detailStatus);
        detailSummary = macroContextElement(doc, 'p', 'big'); detail.appendChild(detailSummary);
        const grid = macroContextElement(doc, 'div', 'grid grid5'); grid.hidden = isDataPage; detail.appendChild(grid);
        for (const key of [...MACRO_CONTEXT_MODULES,'domestic']) {
          const card = macroContextElement(doc, 'section', 'card'); card.setAttribute('data-macro-rule', key);
          card.appendChild(macroContextElement(doc, 'h4', '', MACRO_CONTEXT_LABELS[key]));
          const score = macroContextElement(doc, 'p', 'big'); card.appendChild(score);
          const weight = macroContextElement(doc, 'p', 'small muted'); card.appendChild(weight);
          const status = macroContextElement(doc, 'p', 'small'); card.appendChild(status);
          const explain = macroContextElement(doc, 'p', 'small muted'); card.appendChild(explain);
          grid.appendChild(card); rules.set(key, { card, score, weight, status, explain });
        }
        const sourceBox = macroContextElement(doc, 'details', ''); sourceBox.setAttribute('data-macro-sources', 'true');
        sourceBox.appendChild(macroContextElement(doc, 'summary', '', '逐项更新频率与日期：观测期、获取与披露'));
        detailSources = macroContextElement(doc, 'div', 'small'); sourceBox.appendChild(detailSources); detail.appendChild(sourceBox);
        detail.appendChild(macroContextElement(doc, 'p', 'small muted', '源已检查以逐项成功获取时间为准，不保证来源已包含全部官方最新发布。月度、季度或事件数据可能沿用原观测期；获取时间变新不代表新增观测。分数按所示批次展示，未知披露时间标为来源未提供。下方历史检验、政策与下载保留各自原始日期。'));
        root.appendChild(detail);
      }
    }
  }
  function render() {
    bind(); panel.mount();
    let checked = null;
    if (state.value) {
      try { checked = inspectInvestmentContext(state.value, now(), options.calendar); }
      catch { state.error = '历史宏观版本已超出可核验范围'; }
    }
    const value = state.value, macro = value?.macro, history = !!(state.error || checked && !checked.fresh);
    state.status = !value ? state.error ? 'unavailable' : 'waiting' : history ? 'historical' : 'ok';
    const statusText = !value ? state.error || '宏观环境待核验，等待新版本'
      : (history ? '历史参考，暂停当前自动建议' : '源已检查（以逐项获取时间为准）') + ' · 宏观计算（北京时间） ' + formatInvestmentTime(macro.computed_at)
        + (state.error ? ' · ' + state.error : '') + (value?.formula_version === 'touzi-macro-v1' ? ' · 历史公式：未包含国内资金及M1/M2计分' : '');
    for (const item of overview) {
      if (item.key === 'computed_at' && item.label) item.label.textContent = '宏观计算时间（北京时间）';
      item.value.textContent = !value ? '待核验' : item.key === 'score' ? macro.score.toFixed(2)
        : item.key === 'position' ? (macro.position * 100).toFixed(1) + '%' : formatInvestmentTime(macro.computed_at);
      if (item.key === 'computed_at') item.value.setAttribute('title', macro?.computed_at || '待核验');
      if (item.note) item.note.textContent = statusText + (item.key === 'score' && macro ? ' · ' + macro.regime : '');
      item.card.setAttribute('data-macro-status', state.status);
      if (value) item.card.setAttribute('data-macro-snapshot', value.snapshot_id);
    }
    if (report) {
      // 当前资金区块位于历史宏观之后、选股之前；不覆盖历史报告的原分数和日期。
      const text = (key, value) => { report.querySelector('[data-report-domestic-' + key + ']').textContent = value; };
      const rule = macro?.rules.domestic;
      report.setAttribute('data-macro-status', state.status);
      if (value) report.setAttribute('data-macro-snapshot', value.snapshot_id);
      text('status', statusText + (value?.score_basis ? '；' + scoreBasisText(value.score_basis) : '') + '。上方报告快照保留原日期；此处使用独立宏观已发布批次。');
      text('total', macro ? '当前批次宏观总分 ' + macro.score.toFixed(2) + ' / 100' : '宏观总分待核验');
      text('domestic', rule ? '国内资金 ' + rule.score.toFixed(2) + ' / 100' : value ? '该历史公式未覆盖国内资金及M1/M2计分' : '国内资金待核验');
      text('weight', rule ? macroRuleWeightText(macro, 'domestic') : '');
      text('parts', rule ? rule.explain + '。' + domesticRuleText(rule) : '');
      const sources = report.querySelector('[data-report-domestic-sources]');
      for (const node of Array.from(sources.children)) node.hidden = true;
      if (rule) for (const [id, input] of Object.entries(macro.inputs)) {
        if (input.module !== 'domestic') continue;
        let node = sources.querySelector('[data-report-domestic-input="' + id + '"]');
        if (!node) { node = macroContextElement(doc, 'p', 'small muted'); node.setAttribute('data-report-domestic-input', id); sources.appendChild(node); }
        node.hidden = false; node.textContent = macroInputText(id, input);
      }
      text('reference', rule ? (rule.detail.reference_note || '') + ' 北向仅作已证实的参与度与披露状态参考，不推算净流入，不另计分。缺失项不补造；无新原始输入时保留原评分依据。' : '等待包含国内资金的完整宏观版本，缺项不按0分计。');
    }
    if (detail) {
      detailStatus.textContent = statusText + (value?.score_basis ? '；' + scoreBasisText(value.score_basis) + '。本轮取源核验时间与原评分依据日分别保留。' : '');
      detailSummary.textContent = !value ? '待核验' : macro.score.toFixed(2) + ' / 100 · 目标仓位 ' + (macro.position * 100).toFixed(1) + '% · ' + macro.regime;
      detail.setAttribute('data-macro-status', state.status);
      if (value) detail.setAttribute('data-macro-snapshot', value.snapshot_id);
      for (const [key, row] of rules) {
        const rule = macro?.rules[key];
        row.card.hidden = key === 'domestic' && !rule;
        row.score.textContent = rule ? rule.score.toFixed(2) + ' / 100' : '待核验';
        row.weight.textContent = rule ? macroRuleWeightText(macro, key) : '';
        row.status.textContent = rule?.state || '等待完整宏观版本';
        row.explain.textContent = (rule?.explain || '') + (key === 'domestic' && rule ? '\n' + domesticRuleText(rule) : '');
      }
      for (const [id, node] of inputs) node.hidden = !macro || !Object.hasOwn(macro.inputs, id);
      if (macro) for (const [id, input] of Object.entries(macro.inputs)) {
        let node = inputs.get(id);
        if (!node) { node = macroContextElement(doc, 'p', 'small muted'); node.setAttribute('data-macro-input', id); detailSources.appendChild(node); inputs.set(id, node); }
        node.hidden = false;
        node.setAttribute('data-macro-source', input.source);
        node.textContent = macroInputText(id, input);
      }
    }
    panel.render();
    if (options.onChange) options.onChange(state);
  }
  async function refresh(force = false) {
    render();
    if (doc.hidden) return false;
    if (state.loading) { if (force) forcePending = true; return false; }
    const clock = now();
    if (!force && state.lastAttempt !== null && clock >= state.lastAttempt && clock - state.lastAttempt < 300000) return false;
    state.lastAttempt = clock; state.loading = true; forcePending = false; render();
    try {
      const response = await options.fetch(options.cloud ? '/api/investment/context' : INVESTMENT_CONTEXT_SOURCE,
        { cache: 'no-store', redirect: 'manual', signal: AbortSignal.timeout(12000) });
      const next = await readInvestmentResponse(response);
      await validateInvestmentContext(next, now(), options.calendar, options.crypto || globalThis.crypto);
      if (state.value && macroContextRollback(state.value, next)) throw new Error('宏观环境版本倒退');
      state.value = JSON.parse(JSON.stringify(next)); state.error = ''; state.lastSuccess = now(); return true;
    } catch {
      state.error = '更新失败，保留原始日期的历史参考'; return false;
    } finally {
      state.loading = false; render();
      if (forcePending && !doc.hidden) { forcePending = false; state.lastAttempt = null; }
    }
  }
  function invalidate() { state.lastAttempt = null; if (state.loading) forcePending = true; }
  render();
  return { state, refresh, render, invalidate };
}

// 市场环境独立于宏观评分；日终证据与个人确认分别管理。
const MARKET_ENVIRONMENT_SOURCE = 'https://raw.githubusercontent.com/qiliu7060-beep/touzi/close-data/market-environment-v1.json';
const MARKET_REGIME_LABELS = { broad: '普涨行情（牛市）', bear: '垃圾行情（熊市）', choppy: '鸡肋行情', index: '指数行情', hot_money: '游资行情（特征候选）' };
function marketReferenceFail() { throw new Error('行情证据未通过核验'); }
function marketReferenceDate(value) {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
}
function marketReferenceStamp(value, now) {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/.test(value)
    && marketReferenceDate(value.slice(0, 10)) && Number(value.slice(11, 13)) < 24 && Number(value.slice(14, 16)) < 60 && Number(value.slice(17, 19)) < 60 && Date.parse(value) <= now + 60000;
}
function marketReferenceDay(now, calendar) {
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
function canonicalMarketContext(value) {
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
async function validateMarketEnvironment(value, now, calendar, cryptoProvider = globalThis.crypto) {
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
async function readMarketReferenceResponse(response, maximum = 65536) {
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
function buildPriceExitPlan(code, rows, scenarios, fees) {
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

function validPriceExitConfirmation(plan, finalPrice, code) {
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
function createReferenceConfirmations(options) {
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
function marketAssessment(value) {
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
function createMarketResearch(doc, options) {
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

/** @param {unknown} code */
function supportedPriceCode(code) {
  // 沪深普通A股与科创板/创业板代码前缀，排除指数、基金、B股与存托凭证。
  return typeof code === 'string' && /^(?:00[0-3]|30[01]|60[0135]|688)\d{3}$/.test(code);
}


const HR_DAY = 86400000;
function HRkeys(x, keys) { return !!x && typeof x==='object' && !Array.isArray(x) && Object.keys(x).sort().join(',')===keys.slice().sort().join(','); }
function HRday(x) { return typeof x==='string' && /^\d{4}-\d{2}-\d{2}$/.test(x) && Number.isFinite(Date.parse(x)) && new Date(x).toISOString().slice(0,10)===x; }
function HRstamp(x,now) { return typeof x==='string' && /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.test(x) && HRday(x.slice(0,10)) && Number.isFinite(Date.parse(x)) && Date.parse(x)<=now+60000; }
function HRprice(x) { return typeof x==='number' && Number.isFinite(x) && x>0 && x<1e6; }
function HRvaluation(x,now) {
  return HRkeys(x,['known','low','as_of','source','detail']) && typeof x.known==='boolean'
    && (x.known ? typeof x.low==='boolean' && HRday(x.as_of) : x.low===null && (x.as_of===null||HRday(x.as_of)))
    && (x.as_of===null || x.as_of<=new Date(now+28800000).toISOString().slice(0,10))
    && typeof x.source==='string' && x.source.length<=500 && typeof x.detail==='string' && x.detail.length<=2000;
}
function validHoldingValuationBaseline(x,now=Date.now()) {
  return HRkeys(x,['code','as_of','recorded_at','origin','position_key','valuation']) && supportedPriceCode(x.code)
    && HRday(x.as_of) && HRstamp(x.recorded_at,now) && x.origin==='review'
    && typeof x.position_key==='string' && x.position_key.length>0 && x.position_key.length<=32768
    && HRvaluation(x.valuation,Date.parse(x.recorded_at)) && x.valuation.known && x.valuation.as_of===x.as_of
    && x.as_of<=new Date(Date.parse(x.recorded_at)+28800000).toISOString().slice(0,10);
}
function freezeHoldingValuationBaseline({code,valuation,position_key,now=Date.now()}) {
  if(!HRvaluation(valuation,now)||!valuation.known||now-Date.parse(valuation.as_of+'T00:00:00+08:00')>7*HR_DAY)return null;
  const x={code,as_of:valuation.as_of,recorded_at:new Date(now).toISOString(),origin:'review',position_key,valuation:structuredClone(valuation)};
  return validHoldingValuationBaseline(x,now)?x:null;
}
function validHoldingBaseline(x,now=Date.now()) {
  return HRkeys(x,['code','method','snapshot_id','as_of','recorded_at','anchor_price','target20','target60','origin','position_key','valuation_at_start'])
    && supportedPriceCode(x.code) && x.method==='trend-60-log-20-60-v1' && /^[a-f0-9]{64}$/.test(x.snapshot_id)
    && HRday(x.as_of) && HRstamp(x.recorded_at,now) && x.as_of<=new Date(Date.parse(x.recorded_at)+28800000).toISOString().slice(0,10)
    && [x.anchor_price,x.target20,x.target60].every(HRprice) && x.target20>x.anchor_price && x.target60>x.target20
    && x.origin==='review' && typeof x.position_key==='string' && x.position_key.length>0 && x.position_key.length<=32768
    && HRvaluation(x.valuation_at_start,Date.parse(x.recorded_at));
}
function freezeHoldingBaseline({code,target,position_key,valuation,now=Date.now()}) {
  if(target?.schema_version!==2||target.kind!=='touzi-price-target-v2'||target.status!=='ok'||target.code!==code||target.method!=='trend-60-log-20-60-v1'||!target.plan_available
    ||target.as_of!==HRlatest(now,MARKET_CALENDAR)||!HRstamp(target.built_at,now)||now-Date.parse(target.built_at)>7*HR_DAY
    ||!calendarQuoteFresh({price:target.reference_price,quote_ts:target.quote_at},now,MARKET_CALENDAR)) return null;
  const model=target.model;
  if(!model||model.sample_days!==60||![model.slope_daily,model.volatility_daily].every(Number.isFinite)||model.slope_daily<=0||model.volatility_daily<0
    ||![model.anchor_price,model.ma20,model.ma60].every(HRprice)||!(model.anchor_price>model.ma20&&model.ma20>model.ma60)
    ||!Array.isArray(target.scenarios)||target.scenarios.length!==2)return null;
  for(const horizon of [20,60]){
    const item=target.scenarios.find(x=>x.horizon===horizon),center=model.anchor_price*Math.exp(model.slope_daily*horizon),width=model.volatility_daily*Math.sqrt(horizon);
    if(!item||![item.price,item.low,item.high].every(HRprice)||Math.abs(item.price-Math.round(center*100)/100)>.00001
      ||Math.abs(item.low-Math.round(center*Math.exp(-width)*100)/100)>.00001||Math.abs(item.high-Math.round(center*Math.exp(width)*100)/100)>.00001)return null;
  }
  const initial=HRvaluation(valuation,now)&&(!valuation.known||now-Date.parse(valuation.as_of+'T00:00:00+08:00')<=7*HR_DAY)?structuredClone(valuation):{known:false,low:null,as_of:null,source:'',detail:'建立基准时估值未核验'};
  const result={code,method:target.method,snapshot_id:target.snapshot_id,as_of:target.as_of,recorded_at:new Date(now).toISOString(),anchor_price:target.model?.anchor_price,
    target20:target.scenarios?.find(x=>x.horizon===20)?.price,target60:target.scenarios?.find(x=>x.horizon===60)?.price,origin:'review',position_key,valuation_at_start:initial};
  return validHoldingBaseline(result,now)?result:null;
}
function HRopen(day,calendar) { return marketClock(Date.parse(day+'T16:00:00+08:00'),calendar)?.open===true; }
function HRlatest(now,calendar) {
  const clock=marketClock(now,calendar);if(!clock)return null;
  let stamp=Date.parse(clock.day+'T12:00:00Z');
  if(clock.open&&new Date(now+28800000).toISOString().slice(11,16)>='15:00')return clock.day;
  for(let i=0;i<25;i++){stamp-=HR_DAY;const day=new Date(stamp).toISOString().slice(0,10);if(day<calendar.start)return null;if(HRopen(day,calendar))return day;}
  return null;
}
function validateHoldingEvidence(x,code,now,calendar) {
  if(!validCalendar(calendar)||!x||x.schema_version!==1||x.kind!=='touzi-holding-evidence-v1'||x.status!=='ok'||x.code!==code
    ||x.basis!=='qfq-and-raw'||typeof x.source!=='string'||!x.source||x.as_of!==HRlatest(now,calendar)||!HRstamp(x.built_at,now)
    ||now-Date.parse(x.built_at)>20*HR_DAY||x.as_of!==HRlatest(Date.parse(x.built_at),calendar)||!HRstamp(x.quote_at,Date.parse(x.built_at))||!HRstamp(x.quote_at,now)||!Array.isArray(x.bars)||!x.bars.length||x.bars.length>400
    ||!Array.isArray(x.errors)||x.errors.length
    ||x.warnings!==undefined&&(!Array.isArray(x.warnings)||x.warnings.length>20||x.warnings.some(v=>typeof v!=='string'||v.length>1000))
    ||x.source_state!==undefined&&!['fresh','retained'].includes(x.source_state))return false;
  let previous='';
  for(const bar of x.bars){if(!HRkeys(bar,['day','close','qfq_close','volume'])||!HRday(bar.day)||bar.day<=previous||bar.day>x.as_of||!HRopen(bar.day,calendar)
    ||![bar.close,bar.qfq_close].every(HRprice)||!Number.isFinite(bar.volume)||bar.volume<0)return false;previous=bar.day;}
  const last=x.bars.at(-1);
  return last.day===x.as_of&&last.volume>0&&!!calendarQuoteFresh({price:last.close,quote_ts:x.quote_at},Date.parse(x.built_at),calendar);
}
function evaluateHoldingReview({code,baseline,history,calendar,now=Date.now(),valuation,valuation_baseline,macro,attainment='any-close'}) {
  const result={expectation:{known:false,hit:null,reason:'缺少固定预测基准',elapsed:null,achieved_on:null},reason:{known:false,hit:null,reason:'建立基准时低估值理由未核验'},trend:null,suggestions:[],missing:[]};
  const evidence=validateHoldingEvidence(history,code,now,calendar);
  if(evidence){
    const sample=history.bars.filter(x=>x.volume>0).slice(-60);
    const present=new Set(history.bars.map(x=>x.day));
    let continuous=sample.length===60;
    if(continuous)for(let stamp=Date.parse(sample[0].day+'T12:00:00Z');stamp<=Date.parse(history.as_of+'T12:00:00Z');stamp+=HR_DAY){
      const day=new Date(stamp).toISOString().slice(0,10);if(HRopen(day,calendar)&&!present.has(day)){continuous=false;break;}
    }
    if(continuous){
      const logs=sample.map(x=>Math.log(x.qfq_close)),mean=logs.reduce((a,b)=>a+b,0)/60;
      const slope=logs.reduce((s,v,i)=>s+(i-29.5)*(v-mean),0)/logs.reduce((s,_,i)=>s+(i-29.5)**2,0);
      const factor=sample.at(-1).close/sample.at(-1).qfq_close,close=sample.at(-1).close;
      const ma20=sample.slice(-20).reduce((s,x)=>s+x.qfq_close*factor,0)/20,ma60=sample.reduce((s,x)=>s+x.qfq_close*factor,0)/60;
      result.trend={as_of:history.as_of,close,ma20,ma60,slope_daily:slope,weak:close<ma20&&ma20<ma60&&slope<=0};
      result.suggestions.push('走势证据 '+history.as_of+'：收盘 '+close.toFixed(2)+'，MA20 '+ma20.toFixed(2)+'，MA60 '+ma60.toFixed(2)+'，日趋势 '+(slope*100).toFixed(3)+'%（对数斜率）');
      const macroValid=macro?.known===true&&Number.isFinite(macro.score)&&macro.score>=0&&macro.score<=100&&HRday(macro.as_of)&&macro.as_of<=new Date(now+28800000).toISOString().slice(0,10)&&Date.parse(new Date(now+28800000).toISOString().slice(0,10))-Date.parse(macro.as_of)<=7*HR_DAY;
      result.suggestions.push(macroValid&&macro.score<45&&result.trend.weak?'宏观低于45分且个股走势偏弱，建议优先复核风险和仓位；此项不直接触发退出'
        :macroValid&&macro.score<45?'宏观低于45分，但个股未形成弱势组合；信号有分歧，建议谨慎观察仓位，不因单一宏观分自动退出'
        :result.trend.weak?'个股收盘低于20日、60日均线且趋势偏弱，建议加强风险观察'+(macroValid?'；宏观未低于45分，信号有分歧':'')
        :'个股走势未满足弱势组合，继续观察已有止损条件');
      if(macroValid)result.suggestions.push('宏观证据 '+macro.as_of+'：总分 '+macro.score.toFixed(1)+'/100；'+(macro.detail||'按已核验当前宏观评估'));
      else result.missing.push('当前宏观证据待核验，不能形成宏观与走势联合建议');
    }else result.missing.push(sample.length<60?'个股走势不足60个有效收盘':'个股走势窗口存在缺失交易日日线，不能推断连续趋势');
  }else result.missing.push('个股收盘证据缺失、过期或未通过核验');
  const targetValid=validHoldingBaseline(baseline,now)&&baseline.code===code;
  const independent=validHoldingValuationBaseline(valuation_baseline,now)&&valuation_baseline.code===code;
  const initial=independent?valuation_baseline.valuation:valuation_baseline===undefined&&targetValid?baseline.valuation_at_start:null;
  const initialDay=independent?valuation_baseline.as_of:targetValid?baseline.as_of:null;
  if(initial?.known&&initial.low===false)result.reason={known:true,hit:false,reason:'本次建档时不符合低估值门槛；低估值理由变化规则不适用'};
  else if(initial?.known&&initial.low===true&&HRvaluation(valuation,now)&&valuation.known&&valuation.as_of>=initialDay&&Date.parse(new Date(now+28800000).toISOString().slice(0,10))-Date.parse(valuation.as_of)<=7*HR_DAY)
    result.reason={known:true,hit:!valuation.low,reason:valuation.low?'PE/PB低估值门槛仍成立：'+valuation.detail:'原低估值理由已不满足：'+valuation.detail};
  if(!targetValid)return result;
  if(!evidence){result.expectation.reason='收盘证据未核验，不能判定预期失败';return result;}
  const anchor=history.bars.find(x=>x.day===baseline.as_of);
  if(!anchor||Math.abs(anchor.close-baseline.anchor_price)>.011){result.expectation.reason='固定基准收盘缺失或普通价格发生修订，待核验';return result;}
  const days=[];
  for(let stamp=Date.parse(baseline.as_of+'T12:00:00Z')+HR_DAY;stamp<=Date.parse(history.as_of+'T12:00:00Z');stamp+=HR_DAY){
    const day=new Date(stamp).toISOString().slice(0,10);if(day<calendar.start||day>calendar.end){result.expectation.reason='复核期超出核验日历';return result;}if(HRopen(day,calendar))days.push(day);
  }
  result.expectation.elapsed=days.length;
  const first60=days.slice(0,60),rows=new Map(history.bars.map(x=>[x.day,x]));
  if(first60.some(day=>!rows.has(day))){result.expectation.reason='复核期存在缺失日线，不能认定未达预期';return result;}
  if(attainment!=='any-close'){result.expectation.reason='目标达标口径尚待确定';return result;}
  const achieved=first60.find(day=>{const bar=rows.get(day);return bar.volume>0&&bar.qfq_close/anchor.qfq_close*baseline.anchor_price>=baseline.target60-.0000001;});
  if(achieved)result.expectation={known:true,hit:false,reason:'60交易日期间已收盘达到固定目标（复权映射至基准）',elapsed:days.length,achieved_on:achieved};
  else if(days.length>=60)result.expectation={known:true,hit:true,reason:'60个交易日已满，期间有效收盘未达到固定目标',elapsed:days.length,achieved_on:null};
  else result.expectation={known:true,hit:false,reason:days.length>=20?'已满20交易日，仅提示进度；60日主复核尚未到期':'60交易日主复核尚未到期',elapsed:days.length,achieved_on:null};
  return result;
}


const HP_LIMIT = 1e10;
const HP_CHECKS = ['bad_market_adverse','unclear_adverse','expectation_failed','no_progress','reason_changed'];
function HPkeys(x, keys) { return !!x && typeof x === 'object' && !Array.isArray(x) && Object.keys(x).sort().join(',') === keys.slice().sort().join(','); }
function HPday(x) { return typeof x === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(x) && Number.isFinite(Date.parse(x)) && new Date(x).toISOString().slice(0,10) === x; }
function HPstamp(x, now) { return typeof x === 'string' && /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.test(x) && HPday(x.slice(0,10)) && Number.isFinite(Date.parse(x)) && Date.parse(x) <= now+60000; }
function HPmoney(x, signed=false, positive=false) { return x === null || typeof x === 'number' && Number.isFinite(x) && Math.abs(x) <= HP_LIMIT && (signed || x>=0) && (!positive || x>0) && Math.abs(x*100-Math.round(x*100))<.0001; }
function HPshares(x, positive=false) { return x === null || Number.isSafeInteger(x) && x>=(positive?1:0) && x<=1e9; }
function HPcent(x) { return Number.isFinite(x) && Math.abs(x)<=HP_LIMIT ? Math.round(x*100) : null; }
function HPvalue(x) { return x === null ? null : x/100; }
function HPnum(x) { return x===null || x===undefined || String(x).trim()==='' ? NaN : Number(x); }
function HPopen(day, calendar) { return !!calendar && HPday(day) && day>=calendar.start && day<=calendar.end && Array.isArray(calendar.closures) && ![0,6].includes(new Date(day+'T12:00:00Z').getUTCDay()) && !calendar.closures.some(([a,b])=>day>=a&&day<=b); }
function validAutomaticBinding(x,now) {
  return HPkeys(x,['position_key','fees_key','shares','recorded_at']) && typeof x.position_key==='string'&&x.position_key.length>0&&x.position_key.length<=32768
    && typeof x.fees_key==='string'&&x.fees_key.length>0&&x.fees_key.length<=256 && x.shares!==null&&HPshares(x.shares,true)&&HPstamp(x.recorded_at,now);
}
function buildAutomaticHoldingPlan({code,plan,lots,fees_key,target,valuation,now=Date.now()}) {
  if(plan!=null&&(!validHoldingPlan(plan,now)||plan.code!==code))return null;
  const rows=(Array.isArray(lots)?lots:[]).filter(x=>String(x['代码'])===code),day=new Date(now+28800000).toISOString().slice(0,10);
  if(!rows.length||rows.some(x=>!HPday(x['买入日期'])||x['买入日期']>day||!Number.isFinite(HPnum(x['买入价']))||HPnum(x['买入价'])<=0||HPnum(x['买入价'])>=1e6||!Number.isSafeInteger(HPnum(x['股数']))||HPnum(x['股数'])<=0))return null;
  const key=holdingPositionKey(rows),shares=rows.reduce((n,x)=>n+HPnum(x['股数']),0),base=plan||defaultHoldingPlan(code);
  let binding=base.automatic_binding||null;
  if(!binding&&base.automatic){binding={position_key:base.position_key,fees_key:base.fees_key,shares:base.reviewed_shares,recorded_at:base.reviewed_at};}
  if(!binding)binding={position_key:key,fees_key,shares,recorded_at:new Date(now).toISOString()};
  if(!validAutomaticBinding(binding,now)||binding.position_key!==key||binding.fees_key!==fees_key||binding.shares!==shares)return null;
  const x={...structuredClone(base),schema_version:3,automatic:base.automatic||null,valuation_baseline:base.valuation_baseline||null,automatic_binding:binding};
  if(!x.valuation_baseline&&base.automatic?.valuation_at_start?.known){
    const b=base.automatic;x.valuation_baseline={code,as_of:b.valuation_at_start.as_of,recorded_at:b.recorded_at,origin:'review',position_key:b.position_key,valuation:structuredClone(b.valuation_at_start)};
  }
  if(!x.valuation_baseline)x.valuation_baseline=freezeHoldingValuationBaseline({code,valuation,position_key:key,now});
  if(!x.automatic)x.automatic=freezeHoldingBaseline({code,target,position_key:key,valuation,now});
  if(!x.automatic&&!x.valuation_baseline)return null;
  return validHoldingPlan(x,now)&&JSON.stringify(x)!==JSON.stringify(plan)?x:null;
}
function validHoldingAccount(x, now=Date.now()) {
  return HPkeys(x,['schema_version','nav','cash','recorded_at']) && x.schema_version===1 && HPmoney(x.nav) && HPmoney(x.cash)
    && (x.nav===null || x.cash===null || x.cash<=x.nav) && (x.recorded_at===null ? x.nav===null&&x.cash===null : HPstamp(x.recorded_at,now));
}
function validHoldingPlan(x, now=Date.now()) {
  return HPkeys(x,['schema_version','code','cycle_id','capital_base','realized_pnl','buy_reason','expectation','review_on','checks','allow_add','add_budget','available_shares','reviewed_at','position_key','fees_key','reviewed_shares',...(x?.schema_version>=2?['automatic']:[]),...(x?.schema_version===3?['valuation_baseline','automatic_binding']:[])])
    && [1,2,3].includes(x.schema_version) && (x.schema_version===1 || x.automatic===null || validHoldingBaseline(x.automatic,now)&&x.automatic.code===x.code) && (x.schema_version!==3 || (x.valuation_baseline===null || validHoldingValuationBaseline(x.valuation_baseline,now)&&x.valuation_baseline.code===x.code) && (x.automatic_binding===null || validAutomaticBinding(x.automatic_binding,now)) && (!(x.automatic||x.valuation_baseline) || x.automatic_binding!==null) && (!x.automatic || x.automatic.position_key===x.automatic_binding.position_key) && (!x.valuation_baseline || x.valuation_baseline.position_key===x.automatic_binding.position_key)) && supportedPriceCode(x.code) && typeof x.cycle_id==='string' && /^[A-Za-z0-9-]{1,64}$/.test(x.cycle_id)
    && HPmoney(x.capital_base,false,true) && HPmoney(x.realized_pnl,true) && typeof x.buy_reason==='string' && x.buy_reason.length<=512
    && typeof x.expectation==='string' && x.expectation.length<=512 && (x.review_on===null || HPday(x.review_on))
    && HPkeys(x.checks,HP_CHECKS) && HP_CHECKS.every(k=>x.checks[k]===null || typeof x.checks[k]==='boolean')
    && typeof x.allow_add==='boolean' && HPmoney(x.add_budget) && HPshares(x.available_shares) && HPshares(x.reviewed_shares,true)
    && (x.position_key===null || typeof x.position_key==='string' && x.position_key.length>0 && x.position_key.length<=32768)
    && (x.fees_key===null || typeof x.fees_key==='string' && x.fees_key.length>0 && x.fees_key.length<=256)
    && (x.reviewed_at===null ? x.position_key===null&&x.fees_key===null&&x.reviewed_shares===null
      : HPstamp(x.reviewed_at,now) && x.position_key!==null && x.fees_key!==null && x.reviewed_shares!==null);
}
function defaultHoldingPlan(code) {
  return {schema_version:1,code,cycle_id:'initial-'+code,capital_base:null,realized_pnl:null,buy_reason:'',expectation:'',review_on:null,
    checks:Object.fromEntries(HP_CHECKS.map(k=>[k,null])),allow_add:false,add_budget:null,available_shares:null,
    reviewed_at:null,position_key:null,fees_key:null,reviewed_shares:null};
}
function holdingPositionKey(lots) {
  return JSON.stringify(lots.map(r=>[String(r['代码']||''),String(r['买入日期']||''),HPnum(r['买入价']),HPnum(r['股数'])])
    .sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b))));
}
function holdingFeeKey(raw={}) {
  return JSON.stringify([raw.commission_rate==null?.00025:raw.commission_rate,raw.commission_min==null?5:raw.commission_min,
    raw.stamp_duty_rate==null?.0005:raw.stamp_duty_rate,raw.transfer_fee_rate==null?.00001:raw.transfer_fee_rate]);
}

function evaluateHoldingPolicy(input) {
  const {code,quote,calendar,fees}=input, now=input.now==null?Date.now():input.now;
  const day=Number.isFinite(now)?new Date(now+28800000).toISOString().slice(0,10):'';
  const missing=[],warnings=[];
  // 缺省仅兼容纯函数旧调用；真实页面必须明确私人资料读取状态。
  const readState=input.plan_read_state===undefined?'ready':input.plan_read_state;
  const readReady=readState==='ready';
  if(!readReady)missing.push(readState==='loading'?'个人计划正在读取，尚未核验':'个人计划读取失败或状态未核验');
  const position={shares:null,cost:null,buy_fee:null,tradable_shares:null};
  const proposal={side:'none',desired_shares:null,shares:null,remaining_shares:null,amount:null,fee:null,cash_delta:null,cash_after:null,nav_after:null,weight_after:null,cost_allocated:null,net_pnl:null,post_cost:null,liquidation_pnl:null};
  const result={code,action:'待复核',status:'pending',rules:[],historical_risks:[],price:null,quote_at:quote?.quote_ts||null,position,stops:{capital5:null,position10:null},proposal,missing,warnings,review_matches:false,proposal_key:''};
  const lots=Array.isArray(input.lots)?input.lots.filter(r=>String(r['代码'])===code):[];
  let q=0,cost=0,buyFee=0,eligible=0,validLots=lots.length>0,quantityKnown=lots.length>0,datesKnown=!!calendar&&day>=calendar.start&&day<=calendar.end;
  const feeValid=fees && typeof fees.buy==='function' && typeof fees.sell==='function' && typeof fees.key==='string' && fees.key.length>0;
  const feeCents=(amount,sell)=>{if(!feeValid)return null;try{const n=(sell?fees.sell:fees.buy)(amount);return n>=0?HPcent(n):null;}catch{return null;}};
  if(!supportedPriceCode(code)){missing.push('不支持的股票代码');return result;}
  if(!lots.length)missing.push('缺少该股实际持仓');
  for(const lot of lots){
    const sh=HPnum(lot['股数']),buy=HPnum(lot['买入价']),date=String(lot['买入日期']||'');
    if(!HPshares(sh,true)||sh===null){validLots=false;quantityKnown=false;continue;}
    q+=sh;
    if(!HPday(date)||date>day||date>=calendar?.start&&!HPopen(date,calendar)){datesKnown=false;}
    else if(date<day)eligible+=sh;
    if(!Number.isFinite(buy)||buy<=0||buy>1e6){validLots=false;continue;}
    const amount=HPcent(buy*sh),fee=amount===null?null:feeCents(amount/100,false);
    if(amount===null||fee===null){validLots=false;continue;}
    cost+=amount+fee;buyFee+=fee;
  }
  if(!Number.isSafeInteger(q)||q>1e9){validLots=false;quantityKnown=false;}
  if(cost>HP_LIMIT*100)validLots=false;
  if(quantityKnown){position.shares=q;position.tradable_shares=datesKnown?eligible:null;}
  if(validLots){position.cost=cost/100;position.buy_fee=buyFee/100;}
  else missing.push('持仓成本、股数或费用缺失/无效，不能剔除批次凑齐');
  if(!feeValid)missing.push('手续费配置待核验');
  if(!datesKnown)missing.push('买入日期或交易日历待核验，可卖股数未知');
  const fresh=!!input.quote_fresh && String(quote?.code||'')===code && Number.isFinite(quote?.price) && quote.price>0 && quote.price<1e6
    && typeof quote.quote_ts==='string' && HPstamp(quote.quote_ts.replace(' ','T').replace(/(?<!Z|[+-]\d\d:\d\d)$/,'+08:00'),now);
  // 源时间是否适合交易时段由调用方既有日历检查决定，本层仍核对代码和时间格式。
  if(fresh)result.price=quote.price;else missing.push('当前行情未通过代码、源时间及新鲜度核验');
  const minute=Number.isFinite(now)?new Date(now+28800000).toISOString().slice(11,16):'';
  if(fresh&&(!HPopen(day,calendar)||!(minute>='09:30'&&minute<'11:30'||minute>='13:00'&&minute<'15:00')))warnings.push('当前非连续交易时段，最近报价和股数仅作计划参考，不代表即时可成交');
  const rawPlan=input.plan, plan=validHoldingPlan(rawPlan,now)&&rawPlan.code===code?rawPlan:null;
  if(rawPlan!=null&&!plan)missing.push('个人计划格式无效，需重新核对');
  const key=holdingPositionKey(lots);
  const review=!!plan&&quantityKnown&&!!plan.reviewed_at&&plan.position_key===key&&plan.fees_key===fees?.key&&plan.reviewed_shares===q;
  result.review_matches=review;
  const auto=plan?.schema_version>=2;
  const binding=plan?.schema_version===3?plan.automatic_binding:null;
  const autoMatches=!!binding&&binding.position_key===key&&binding.fees_key===fees?.key&&binding.shares===q;
  const automaticReview=auto||input.automatic_evidence?evaluateHoldingReview({code,baseline:auto?plan.automatic:null,calendar,now,history:input.automatic_evidence?.history,valuation:input.automatic_evidence?.valuation,valuation_baseline:plan?.schema_version===3?plan.valuation_baseline:undefined,macro:input.automatic_evidence?.macro,attainment:'any-close'}):null;
  result.automatic_review=automaticReview;
  if(automaticReview)warnings.push(...automaticReview.suggestions);
  if(plan?.reviewed_at)result.historical_risks=HP_CHECKS.flatMap((field,i)=>plan.checks[field]===true&&(!review||auto&&[4,6].includes(i+2))?[{id:i+2,reviewed_at:plan.reviewed_at}]:[]);
  if(!review)missing.push('持仓或费率尚未确认，或已变化；请更新已实现盈亏并重新复核');
  const sellNet=priceCents=>{
    if(!validLots)return null;const gross=priceCents*q;if(!Number.isSafeInteger(gross)||gross>HP_LIMIT*100)return null;
    const fee=feeCents(gross/100,true);return fee===null?null:gross-fee-cost;
  };
  const net=fresh&&validLots?sellNet(Math.round(quote.price*100)):null;
  if(fresh&&validLots&&net===null)missing.push('当前市值或卖出费用超出可计算范围');
  const conditions=['单股本轮累计含费净亏达到固定资金基准5%','行情不好且走势不利','看不懂走势且走势不利','买入未达到预期','复核期到且长期没有行情','买入理由消失、变化或被澄清','当前持仓含费净亏严格超过10%'];
  const rules=conditions.map((condition,i)=>({id:i+1,condition,known:false,hit:null,reason:'待补录或确认'}));result.rules=rules;
  function known(id,hit,reason){Object.assign(rules[id-1],{known:true,hit,reason});}
  const capital=plan?.capital_base==null?null:HPcent(plan.capital_base), realized=plan?.realized_pnl==null?null:HPcent(plan.realized_pnl);
  if(review&&net!==null&&capital!==null&&capital>0&&realized!==null)known(1,-(net+realized)*100>=capital*5,'已实现净盈亏加当前平仓情景，与本轮固定基准比较');
  else missing.push('第1条需固定资金基准、当前持仓复核及本轮已实现净盈亏（无卖出确认0）');
  if(net!==null)known(7,-net*100>cost*10,'当前全部平仓净盈亏除以当前含费成本；等于10%不触发');
  for(const [i,field] of HP_CHECKS.entries()){
    const id=i+2;
    if(auto&&[4,6].includes(id)){
      const assessment=id===4?automaticReview.expectation:automaticReview.reason;
      if(readReady&&(plan.schema_version===3?autoMatches:review&&plan.automatic?.position_key===key)&&assessment.known)known(id,assessment.hit,assessment.reason);
      else missing.push('第'+id+'条自动复核待核验：'+(plan.schema_version===3?!autoMatches?'自动建档绑定的持仓或费率已变化，需明确新一轮/复核':assessment.reason:!review?'持仓/费用复核已变化':plan.automatic?.position_key!==key?'缺少与当前持仓匹配的固定基准':assessment.reason));
      continue;
    }
    if(review&&plan.checks[field]!==null){
      if(id===5&&plan.checks[field]===true){
        if(plan.review_on)known(5,day>=plan.review_on,day>=plan.review_on?'已到复核日且本人确认长期无行情':'本人确认无行情，但尚未到复核日');
        else missing.push('第5条缺少复核日期');
      }else known(id,plan.checks[field],'本人确认于 '+plan.reviewed_at);
    }else missing.push('第'+id+'条主观条件待本人确认');
  }
  // 查找满足风险条件的最高分位价格，保持>=5%与>10%的不同等号语义。
  function threshold(predicate){
    if(!validLots)return null;
    const atLow=sellNet(1);if(atLow===null||!predicate(atLow))return null;
    let lo=1,hi=Math.min(99999999,Math.max(2,Math.ceil(cost/q)*2));
    while(hi<99999999){const v=sellNet(hi);if(v===null||!predicate(v))break;hi=Math.min(99999999,hi*2);}
    const vHi=sellNet(hi);if(vHi===null||predicate(vHi))return null;
    while(lo+1<hi){const m=Math.floor((lo+hi)/2),value=sellNet(m);if(value===null)return null;if(predicate(value))lo=m;else hi=m;}
    return lo/100;
  }
  if(validLots){result.stops.position10=threshold(v=>-v*100>cost*10);
    if(review&&capital!==null&&capital>0&&realized!==null)result.stops.capital5=threshold(v=>-(realized+v)*100>=capital*5);}
  if(rules[0].known&&result.stops.capital5===null)rules[0].reason+='；有效价格范围内没有单一触发价，当前命中状态仍按净盈亏检查';
  if(rules[6].known&&result.stops.position10===null)rules[6].reason+='；有效价格范围内没有单一触发价';
  const exits=rules.filter(r=>[1,2,3,7].includes(r.id)&&r.hit===true),reduces=rules.filter(r=>[4,5,6].includes(r.id)&&r.hit===true);
  const complete=rules.every(r=>r.known),star=code.startsWith('688');
  if(exits.length)result.action='退出';
  else if(reduces.length)result.action='减仓';
  else if(result.historical_risks.length)result.action='历史风险待确认';
  else if(complete&&fresh&&readReady)result.action='持有';
  else if(readReady&&(rawPlan==null||plan)&&validLots&&quantityKnown&&fresh&&rules[6].known&&rules[6].hit===false)result.action='持有观察';
  result.proposal_key=JSON.stringify([code,plan?.cycle_id,plan?.reviewed_at,key,fees?.key,plan?.automatic?.snapshot_id||null,plan?.valuation_baseline?.recorded_at||null,plan?.automatic_binding||null,result.action,rules.filter(r=>r.hit).map(r=>r.id)]);
  if(!quantityKnown){result.status='pending';return result;}
  if(result.action==='退出'||result.action==='减仓'){
    proposal.side='sell';
    const reductionShares=plan?.schema_version===3&&reduces.some(r=>[4,6].includes(r.id))?binding?.shares:plan?.reviewed_shares;
    const desired=result.action==='退出'?q:star?Math.floor(reductionShares/2):Math.floor(reductionShares/2/100)*100;
    proposal.desired_shares=desired;
    if(result.action==='减仓'&&desired<(star?200:100)){warnings.push('数量不足以按申报规则减半，请人工调整；未擅自改为全部退出');result.status='partial';return result;}
    let available=position.tradable_shares;
    if(plan?.available_shares!==null&&plan?.available_shares!==undefined){
      if(plan.available_shares>q){missing.push('填写的可卖股数超过持仓，需核对');available=null;}
      else if(available!==null)available=Math.min(available,plan.available_shares);
    }
    if(available===null){result.status='partial';return result;}
    let count=Math.min(desired,available);
    // 全部可卖余额可以一次卖完余股；部分卖出不得拆分余股或低于科创板最低量。
    if(count!==q)count=star?(count>=200?count:0):Math.floor(count/100)*100;
    proposal.shares=count;proposal.remaining_shares=q-count;
    if(count<desired)warnings.push('T+1或可卖数量限制：本次仅能按可卖估算处理，剩余部分仍需退出/复核');
    if(!fresh){result.status='partial';return result;}
    if(count>0){
      const gross=HPcent(count*result.price),fee=gross===null?null:feeCents(gross/100,true);
      if(gross!==null&&fee!==null){
        Object.assign(proposal,{amount:gross/100,fee:fee/100,cash_delta:(gross-fee)/100});
        if(validLots){const allocated=Math.round(cost*count/q);Object.assign(proposal,{cost_allocated:allocated/100,net_pnl:(gross-fee-allocated)/100,post_cost:(cost-allocated)/100});}
      }
    }else Object.assign(proposal,{amount:0,fee:0,cash_delta:0,cost_allocated:validLots?0:null,net_pnl:null,post_cost:validLots?cost/100:null});
  }else if(result.action==='持有'||result.action==='持有观察'){
    proposal.desired_shares=0;proposal.shares=0;proposal.remaining_shares=q;proposal.post_cost=cost/100;proposal.fee=0;proposal.cash_delta=0;
    if(result.action==='持有'&&complete&&readReady&&review&&plan?.allow_add){
      const account=validHoldingAccount(input.account,now)?input.account:null;
      if(plan.add_budget===null||account?.cash===null||!account){missing.push('允许加仓但尚缺本次预算或当前可用现金');}
      else{
        const budget=Math.min(HPcent(plan.add_budget),HPcent(account.cash)),step=star?1:100;
        let lo=0,hi=Math.min(1e9,Math.floor(budget/(result.price*100)/step));
        const affordable=units=>{const gross=HPcent(units*step*result.price),fee=gross===null?null:feeCents(gross/100,false);return gross!==null&&fee!==null&&gross+fee<=budget;};
        while(lo<hi){const mid=Math.ceil((lo+hi)/2);if(affordable(mid))lo=mid;else hi=mid-1;}
        const count=lo*step;
        if(count>=(star?200:100)&&q+count<=1e9){
          const gross=HPcent(count*result.price),fee=feeCents(gross/100,false),newCost=cost+gross+fee,newQ=q+count;
          if(newCost<=HP_LIMIT*100){result.action='加仓';const endGross=HPcent(newQ*result.price),endFee=endGross===null?null:feeCents(endGross/100,true);
            Object.assign(proposal,{side:'buy',desired_shares:count,shares:count,remaining_shares:newQ,amount:gross/100,fee:fee/100,cash_delta:-(gross+fee)/100,post_cost:newCost/100,
              liquidation_pnl:endGross!==null&&endFee!==null?(endGross-endFee-newCost)/100:null});}
          else missing.push('加仓后成本超出可计算范围');
        }else warnings.push('预算或可用现金不足以满足最小申报股数，本次不加仓');
      }
    }
  }
  const account=validHoldingAccount(input.account,now)?input.account:null;
  if(account?.cash!==null&&account&&proposal.cash_delta!==null)proposal.cash_after=HPvalue(HPcent(account.cash+proposal.cash_delta));
  if(account?.nav!==null&&account&&proposal.fee!==null&&fresh){
    if(account.nav+0.005<q*result.price){missing.push('账户资产基准小于当前持仓市值，请更新');}
    else{const nav=HPcent(account.nav-proposal.fee);if(nav!==null&&nav>0&&proposal.remaining_shares!==null){proposal.nav_after=nav/100;proposal.weight_after=proposal.remaining_shares*result.price/(nav/100);}}
  }else missing.push('操作后仓位需当前账户资产基准');
  result.status=['待复核','历史风险待确认'].includes(result.action)?'pending':result.action==='持有观察'||missing.length||warnings.length?'partial':'ok';
  result.proposal_key=JSON.stringify([code,plan?.cycle_id,plan?.reviewed_at,key,fees?.key,result.action,rules.filter(r=>r.hit).map(r=>r.id)]);
  return result;
}




function hpBrowserNode(doc,parent,tag,id,text) {
  const node=doc.createElement(tag);if(id)node.id=id;if(text)node.textContent=text;if(parent)parent.appendChild(node);return node;
}
async function hpBrowserRead(response,maximum=4*1024*1024) {
  if(!response.ok)throw Error('请求失败（'+response.status+'）');
  if(Number(response.headers.get('content-length')||0)>maximum)throw Error('响应超限');
  const reader=response.body?.getReader();if(!reader)throw Error('响应不可读取');
  let size=0;const chunks=[];
  try{for(;;){const r=await reader.read();if(r.done)break;size+=r.value.length;if(size>maximum)throw Error('响应超限');chunks.push(r.value);}}
  finally{await reader.cancel().catch(()=>{});}
  const bytes=new Uint8Array(size);let at=0;for(const x of chunks){bytes.set(x,at);at+=x.length;}
  return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
}
function createHoldingPolicy(doc,options) {
  const now=options.now||Date.now;
  const automaticMode=typeof options.getReviewContext==='function';
  const evidence=new Map();let evidenceGeneration=null;
  const state={owner:null,actor:'',loaded:false,busy:false,error:'',uncertain:false,account:{revision:0,settings:null},plans:{},code:''};
  let automaticGeneration=null,automaticQueued=false,automaticUncertain=false;
  let generation=0,lastAttempt=null,accountDirty=false,planDirty=false,newRound=false,notifying=false,selectorKey='';
  const nodes={},main=doc.querySelector('main');let host=null;
  function lots(code=state.code){return (options.getLedger?.()||[]).filter(r=>String(r['代码'])===code);}
  function codes(){return [...new Set((options.getLedger?.()||[]).map(r=>String(r['代码'])))].sort();}
  function feeKey(){return holdingFeeKey(options.getFees?.()||{});}
  function reset(){
    const raw=options.owner?.();
    // /api/me仅公开displayName；无稳定ID时使用对象身份作本页会话代际，服务端actor绑定才决定读写主体。
    const owner=raw&&typeof raw==='object'?(raw.userId||raw.id||raw.user_id||raw):raw||null;
    if(owner!==state.owner){
      generation++;Object.assign(state,{owner,actor:'',loaded:false,busy:false,error:'',uncertain:false,account:{revision:0,settings:null},plans:{},code:''});
      evidence.clear();evidenceGeneration=null;automaticGeneration=null;automaticUncertain=false;
      lastAttempt=null;accountDirty=false;planDirty=false;newRound=false;selectorKey='';clearFields();
    }
    return generation;
  }
  function notify(){if(notifying)return;notifying=true;try{options.onChange?.();}finally{notifying=false;}}
  function clearFields(){
    for(const key of ['nav','cash','capital_base','realized_pnl','buy_reason','expectation','review_on','add_budget','available_shares'])if(nodes[key])nodes[key].value='';
    for(const key of ['bad_market_adverse','unclear_adverse','expectation_failed','no_progress','reason_changed'])if(nodes[key])nodes[key].value='';
    if(nodes.allow_add)nodes.allow_add.checked=false;
  }
  function input(parent,key,label,type='text'){
    const field=hpBrowserNode(doc,parent,'label','',label+' ');
    const node=hpBrowserNode(doc,field,'input','__holding-'+key);node.type=type;
    if(type==='text'){node.setAttribute('inputmode','decimal');node.maxLength=20;}
    node.addEventListener('input',()=>{if(['nav','cash'].includes(key))accountDirty=true;else planDirty=true;});
    return nodes[key]=node;
  }
  function button(parent,id,text,handler){const node=hpBrowserNode(doc,parent,'button',id,text);node.type='button';node.addEventListener('click',handler);return node;}
  if(main&&/(?:^|\/)my(?:\.html)?\/?$/.test(options.path||'')){
    host=hpBrowserNode(doc,null,'section','__holding-policy');host.className='card';main.insertBefore(host,main.firstChild);
    hpBrowserNode(doc,host,'h2','','持仓操作计划');
    hpBrowserNode(doc,host,'p','','系统自动核验价格风险；预期和低估值理由按数据复核，资金及行情主观判断仍待你确认，“持有观察”仅表示已核验部分未触发退出，不代表七条都安全。建议不会自动交易或修改持仓；实际成交后，请更新台账及本轮已实现净盈亏，再复核计划。');
    const account=hpBrowserNode(doc,host,'fieldset','');account.style.display='grid';account.style.gap='12px';hpBrowserNode(doc,account,'legend','','账户资料（按填写基准估算仓位）');
    input(account,'nav','当前账户总资产（元）');input(account,'cash','可用现金（元）');
    nodes.accountSave=button(account,'__holding-account-save','保存账户资料',()=>saveAccount());
    nodes.accountInfo=hpBrowserNode(doc,account,'p','__holding-account-info');
    const plan=hpBrowserNode(doc,host,'fieldset','');plan.style.display='grid';plan.style.gap='12px';hpBrowserNode(doc,plan,'legend','','每只股票的确认');
    const label=hpBrowserNode(doc,plan,'label','','持仓股票 ');nodes.code=hpBrowserNode(doc,label,'select','__holding-code');nodes.code.setAttribute('aria-label','选择持仓股票');
    nodes.code.addEventListener('change',()=>select(nodes.code.value));
    input(plan,'capital_base','本轮首次建仓时账户总资金（元）');
    input(plan,'realized_pnl','本轮已实现净盈亏（元，无卖出请确认填0）');
    for(const [key,title] of [['buy_reason',automaticMode?'买入理由备注（选填；低估值由系统核验）':'买入理由'],['expectation',automaticMode?'预期备注（选填；目标由系统冻结）':'买入预期']]){
      const label=hpBrowserNode(doc,plan,'label','',title+' ');nodes[key]=hpBrowserNode(doc,label,'textarea','__holding-'+key);nodes[key].maxLength=512;
      nodes[key].addEventListener('input',()=>{planDirty=true;});
    }
    input(plan,'review_on','长期无行情的复核日期','date');
    const flags=[['bad_market_adverse','② 行情不好且走势对我不利'],['unclear_adverse','③ 看不懂走势且走势对我不利'],['expectation_failed','④ 没有实现买入预期'],['no_progress','⑤ 长时间没有行情'],['reason_changed','⑥ 买入理由不存在、变化或被澄清']];
    for(const [key,title] of flags){
      const label=hpBrowserNode(doc,plan,'label','',title+' ');if(automaticMode&&['expectation_failed','reason_changed'].includes(key))label.hidden=true;nodes[key]=hpBrowserNode(doc,label,'select','__holding-'+key);
      for(const [value,text] of [['','待确认'],['false','否'],['true','是']]){const option=hpBrowserNode(doc,nodes[key],'option','',text);option.value=value;option.setAttribute('value',value);}
      nodes[key].addEventListener('change',()=>{planDirty=true;});
    }
    const add=hpBrowserNode(doc,plan,'label','','我确认本次是正常回调，买入理由仍成立，允许按预算加仓 ');
    nodes.allow_add=hpBrowserNode(doc,add,'input','__holding-allow_add');nodes.allow_add.type='checkbox';nodes.allow_add.addEventListener('change',()=>{planDirty=true;});
    input(plan,'add_budget','本次加仓预算（元，选填）');input(plan,'available_shares','券商可卖股数（选填，不填按买入日估算）');
    nodes.planSave=button(plan,'__holding-plan-save','保存并复核本次计划',()=>savePlan());
    nodes.newRound=button(plan,'__holding-new-round','开始新一轮／更正资金基准',()=>{
      const confirm=options.confirm||globalThis.confirm;if(typeof confirm!=='function'||!confirm('重新设置本轮资料会清空主观确认、已实现盈亏和资金基准。请确认确为新一轮或需要更正记录；持仓本身不会改变。'))return;
      newRound=true;planDirty=false;hydratePlan(true);state.error='本轮资料已清空，填写并保存后生效';render();
    });
    nodes.reload=button(host,'__holding-reload','重新读取并核对保存结果',()=>refresh(true));
    nodes.status=hpBrowserNode(doc,host,'p','__holding-status');nodes.status.setAttribute('role','status');
    nodes.action=hpBrowserNode(doc,host,'h3','__holding-action');
    nodes.rules=hpBrowserNode(doc,host,'div','__holding-rules');
    nodes.automatic=hpBrowserNode(doc,host,'p','__holding-automatic');
    nodes.result=hpBrowserNode(doc,host,'p','__holding-result');nodes.details=hpBrowserNode(doc,host,'p','__holding-details');
    hpBrowserNode(doc,host,'p','','第1条按本轮累计净亏达到初始总资金5%；第7条按当前持仓含费净亏严格超过10%。第4—6条本次只建议减半一次，多个条件不叠加。扣费净盈亏可为负；报价、费用和资产基准均是测算，实际可买卖数量与交割以券商为准。');
  }
  function hydrateAccount(force=false){
    if(!host||accountDirty&&!force)return;const a=state.account.settings;
    nodes.nav.value=a?.nav??'';nodes.cash.value=a?.cash??'';accountDirty=false;
  }
  function hydratePlan(force=false){
    if(!host||planDirty&&!force)return;
    if(!state.code)return;
    const plan=!newRound&&state.plans[state.code]?.plan||defaultHoldingPlan(state.code);
    for(const key of ['capital_base','realized_pnl','buy_reason','expectation','review_on','add_budget','available_shares'])nodes[key].value=plan[key]??'';
    for(const key of Object.keys(plan.checks))nodes[key].value=plan.checks[key]===null?'':String(plan.checks[key]);
    nodes.allow_add.checked=plan.allow_add;nodes.capital_base.readOnly=!newRound&&plan.capital_base!==null;
    planDirty=false;
  }
  function reviewContext(code){
    try{return options.getReviewContext?.(code)||{};}catch{return {};}
  }
  // 只读取公开历史，私人基准和持仓不传给来源。每股节流并限制两个请求。
  async function refreshEvidence(force=false){
    const version=reset();if(!automaticMode||!state.owner||doc.hidden||evidenceGeneration===version)return false;
    const pending=codes().slice(0,100).filter(code=>!evidence.has(code)||force||now()-evidence.get(code).attempt_at>=300000);
    if(!pending.length)return false;evidenceGeneration=version;
    async function worker(){
      for(;;){
        if(version!==reset()||doc.hidden)return;
        const code=pending.shift();if(!code)return;
        const prior=evidence.get(code)?.value;
        const retained=()=>validateHoldingEvidence(prior,code,now(),options.calendar)?prior:null;
        evidence.set(code,{value:retained(),error:'正在更新历史收盘证据',attempt_at:now()});
        let invalidatePrevious=false;
        try{
          const base=options.cloud?'':'https://a-share-long-term-dashboard.hybrid-klluq-3476.chatgpt.site';
          const response=await options.fetch(base+'/api/holding-evidence?code='+code,{cache:'no-store',redirect:'manual',signal:AbortSignal.timeout(12000)});
          if(!response.ok){
            invalidatePrevious=true;
            if(response.status===503){
              const failed=await hpBrowserRead(new Response(response.body,{status:200,headers:response.headers}),256*1024);
              invalidatePrevious=failed?.failure?.kind!=='transport'||failed.failure.invalidate_previous!==false;
              throw Error(Array.isArray(failed.errors)?failed.errors.join('；'):'历史来源暂不可用');
            }
            throw Error('历史接口请求失败（'+response.status+'）');
          }
          invalidatePrevious=true;
          const value=await hpBrowserRead(response,256*1024);
          if(!validateHoldingEvidence(value,code,now(),options.calendar)){invalidatePrevious=true;throw Error('历史收盘日期、价格或来源未通过核验');}
          if(version!==reset())return;
          evidence.set(code,{value,error:(value.warnings||[]).join('；'),attempt_at:now()});
        }catch(error){if(version!==reset())return;const value=invalidatePrevious?null:retained();evidence.set(code,{value,error:(value?'历史来源刷新失败，继续使用仍有效的已核验收盘证据：':'自动复核历史待核验：')+error.message,attempt_at:now()});}
      }
    }
    try{await Promise.all([worker(),worker()]);if(version===reset()){render();notify();}return true;}
    finally{if(evidenceGeneration===version)evidenceGeneration=null;}
  }
  function evaluate(code,quote){
    reset();const q=quote||(options.getQuotes?.()||{})[code]||null;
    const readState=state.loaded&&!state.uncertain?'ready':state.error||state.uncertain?'error':'loading';
    return evaluateHoldingPolicy({code,lots:lots(code),plan:state.plans[code]?.plan||null,account:state.account.settings,plan_read_state:readState,
      quote:q,now:now(),calendar:options.calendar,quote_fresh:!!q&&!!options.quoteFresh?.(q,now()),
      fees:{buy:options.buyFees,sell:options.sellFees,key:feeKey()},
      automatic_evidence:automaticMode?{...reviewContext(code),history:evidence.get(code)?.value||null}:undefined});
  }
  function render(){
    reset();scheduleAutomatic();if(!host)return;
    const list=codes(),key=list.join('|');
    if(selectorKey!==key){
      selectorKey=key;nodes.code.textContent='';
      for(const code of list){const option=hpBrowserNode(doc,nodes.code,'option','',code);option.value=code;option.setAttribute('value',code);}
      if(!list.includes(state.code)){state.code=list[0]||'';newRound=false;planDirty=false;hydratePlan(true);}
      nodes.code.value=state.code;
    }
    nodes.status.textContent=state.error||(!state.owner?'登录后可保存个人计划':!state.loaded?'正在读取个人计划…':automaticMode?'人工项随保存复核更新；自动项按数据复核，固定目标不随行情刷新移动':'主观状态仅在你保存复核时更新；行情刷新不会再次减半');
    nodes.accountInfo.textContent=state.account.settings?.recorded_at?'资产基准填写于 '+state.account.settings.recorded_at+'，仓位按此基准估算':'尚未填写资产与现金；仓位百分比待补录';
    const disabled=!state.owner||!state.loaded||state.busy||state.uncertain;
    for(const key of ['code','nav','cash','capital_base','realized_pnl','buy_reason','expectation','review_on','add_budget','available_shares','allow_add','bad_market_adverse','unclear_adverse','expectation_failed','no_progress','reason_changed'])nodes[key].disabled=state.busy;
    nodes.accountSave.disabled=disabled;nodes.planSave.disabled=disabled||!state.code;nodes.newRound.disabled=disabled||!state.code;nodes.reload.disabled=state.busy;
    if(!state.code){nodes.action.textContent='请先录入持仓';nodes.rules.textContent='';nodes.result.textContent='';nodes.details.textContent='';return;}
    const r=evaluate(state.code),p=r.proposal||{},fmt=x=>Number.isFinite(x)?'¥'+x.toFixed(2):'待补录',qty=x=>Number.isSafeInteger(x)?x+' 股':'待核验';
    nodes.action.textContent=state.code+' · '+r.action;
    const stored=state.plans[state.code]?.plan,baseline=stored?.automatic,valuationBaseline=stored?.valuation_baseline, auto=r.automatic_review,capital=reviewContext(state.code).capital;
    const binding=stored?.automatic_binding,bindingMatches=!binding||binding.position_key===holdingPositionKey(lots())&&binding.fees_key===feeKey()&&binding.shares===lots().reduce((n,x)=>n+Number(x['股数']),0);
    const historical=evidence.get(state.code)?.value;
    const historyPeriod=historical?'；收盘证据日 '+historical.as_of+'，实际获取 '+historical.built_at+(validateHoldingEvidence(historical,state.code,now(),options.calendar)?'（仍在有效收盘期）':'（已过期，仅作历史参考）'):'';
    nodes.automatic.textContent=automaticMode?(baseline?'固定参考：'+baseline.as_of+'（从复核日建立，非补填买入时预测）；20日 ¥'+baseline.target20.toFixed(2)+'，60日 ¥'+baseline.target60.toFixed(2)+'。':'固定预测尚待合格上行情景；取得证据后系统自动建档。')+(valuationBaseline?(bindingMatches?'估值理由已独立启用':'估值理由已建档，绑定失配待复核')+'（建档 '+valuationBaseline.recorded_at+'，估值日 '+valuationBaseline.as_of+'）：'+(valuationBaseline.valuation.low?'首次符合低估值门槛。':'首次不符合低估值门槛，本轮理由变化规则不适用。'):'估值理由待合格证据，系统将独立建档。')+(!bindingMatches?'自动建档绑定的持仓或费率已变化，第4/6条待明确新一轮/复核。':'')+'20个交易日只提示进度，60个交易日主复核。'+(auto?[auto.expectation?.reason,auto.reason?.reason,...(auto.suggestions||[])].filter(Boolean).join('；'):'')+'；'+(evidence.get(state.code)?.error||'')+historyPeriod+(capital?'；个股资金参考：'+(capital.detail||capital.status||'待核验')+'（不作为强制卖出条件）':''):'旧版人工复核计划';
    nodes.rules.textContent='';
    if(r.action==='持有观察')hpBrowserNode(doc,nodes.rules,'p','','条件性观察：价格止损已核验未触发；下列未确认项仍未覆盖，不能据此自动加仓。');
    for(const risk of r.historical_risks||[])hpBrowserNode(doc,nodes.rules,'p','','历史人工记录第'+risk.id+'条（'+risk.reviewed_at+'）；'+(stored?.schema_version>=2&&[4,6].includes(risk.id)?'旧版人工风险记录保留，需明确复核/新轮处理。':'持仓或费率变化后待重新确认，不作为当前触发或重复减半依据。'));
    for(const item of auto?.missing||[])hpBrowserNode(doc,nodes.rules,'p','','自动建议缺项：'+item);
    for(const rule of r.rules||[])hpBrowserNode(doc,nodes.rules,'p','',rule.id+' · '+rule.condition+'：'+(!rule.known?'待确认':rule.hit?'已触发':'未触发')+'；'+(rule.reason||''));
    const noPlan=['待复核','历史风险待确认'].includes(r.action);
    nodes.result.textContent='参考操作价 '+fmt(r.price)+'；'+(noPlan?'未生成操作计划；当前持股 '+qty(r.position?.shares):p.side==='none'?'本次无交易（0 股）；持股 '+qty(p.remaining_shares):'计划 '+qty(p.desired_shares)+'；当前可操作 '+qty(p.shares)+'；操作后 '+qty(p.remaining_shares))+'；仓位 '+(Number.isFinite(p.weight_after)?(p.weight_after*100).toFixed(2)+'%（按填写资产估算）':'待填写账户总资产');
    nodes.details.textContent='行情源时间 '+(r.quote_at||'未知')+'；5%累计亏损参考价 '+fmt(r.stops?.capital5)+'；10%净亏参考价 '+fmt(r.stops?.position10)+'；本次金额 '+fmt(p.amount)+'；费用 '+fmt(p.fee)+(p.side==='sell'?'；预计到账 ':'；预计现金变化 ')+fmt(p.cash_delta)+'；本次卖出净盈亏 '+(p.side==='sell'?fmt(p.net_pnl):'不涉及卖出，未实现盈利')+'；操作后现金 '+fmt(p.cash_after)+'；操作后持仓含费成本 '+fmt(p.post_cost)+'；按现价全部退出的情景净盈亏 '+fmt(p.liquidation_pnl)+'。'+[...(r.missing||[]),...(r.warnings||[])].join('；');
  }
  function select(code){
    reset();if(!codes().includes(code))return false;state.code=code;planDirty=false;newRound=false;hydratePlan(true);render();return true;
  }
  function validRevision(x){return Number.isSafeInteger(x)&&x>=0;}
  function checkDocuments(a,p){
    if(!a||!validRevision(a.revision)||a.settings!==null&&!validHoldingAccount(a.settings,now()))throw Error('账户资料格式异常');
    if(!p?.plans||typeof p.plans!=='object'||Array.isArray(p.plans)||Object.keys(p.plans).length>100)throw Error('持仓计划格式异常');
    for(const [code,item] of Object.entries(p.plans))if(!item||!validRevision(item.revision)||item.plan?.code!==code||!validHoldingPlan(item.plan,now()))throw Error('持仓计划格式异常');
  }
  async function refresh(force=false){
    const version=reset();render();
    if(automaticMode)void refreshEvidence(force);
    if(!state.owner||state.busy||state.loaded&&!force||state.uncertain&&!force||!force&&lastAttempt!==null&&now()-lastAttempt<30000)return false;
    const readback=force&&state.uncertain;
    lastAttempt=now();state.busy=true;render();
    try{
      let account,plans,actor='local';
      if(options.cloud){
        const init={cache:'no-store',redirect:'manual',signal:AbortSignal.timeout(12000)};
        const responses=await Promise.all([options.fetch('/api/holding-account',init),options.fetch('/api/holding-plans',init)]);
        actor=responses[0].headers.get('X-Holding-Actor')||'';
        if(!/^[a-f0-9]{64}$/.test(actor)||responses[1].headers.get('X-Holding-Actor')!==actor)throw Error('当前账户绑定缺失或已变化');
        [account,plans]=await Promise.all([hpBrowserRead(responses[0],65536),hpBrowserRead(responses[1])]);
      }else{
        account=JSON.parse(options.storage.getItem('touzi.holding-account.v1')||'{"revision":0,"settings":null}');
        plans=JSON.parse(options.storage.getItem('touzi.holding-plans.v1')||'{"plans":{}}');
      }
      checkDocuments(account,plans);if(version!==reset())return false;
      Object.assign(state,{account,plans:plans.plans,actor,loaded:true,error:'',uncertain:false});
      if(readback)newRound=false;
      // 自动补另一只股票失败后的读回只更新已存资料，不丢弃当前未提交的草稿。
      const forceHydrate=readback&&!automaticUncertain;
      hydrateAccount(forceHydrate);hydratePlan(forceHydrate);automaticUncertain=false;notify();return true;
    }catch(error){if(version===reset()){state.error='个人计划读取失败：'+error.message;state.loaded=false;}return false;}
    finally{if(version===reset()){state.busy=false;render();}}
  }
  function numberValue(node){const s=String(node.value).trim();return s===''?null:Number(s);}
  async function persist(kind,value,{automatic=false,code=state.code}={}){
    const version=reset();if(!state.owner||!state.loaded||state.busy||state.uncertain)return false;
    const prior=kind==='account'?state.account:state.plans[code]||{revision:0,plan:null};
    if(!validRevision(prior.revision)||!state.actor)return false;
    state.busy=true;state.error='';render();
    try{
      const revision=prior.revision+1;
      if(options.cloud){
        const body=JSON.stringify({expected_revision:prior.revision,[kind==='account'?'settings':'plan']:value});
        if(new TextEncoder().encode(body).length>65536)throw Error('资料超过保存上限');
        if(version!==reset())return false;
        const response=await options.fetch(kind==='account'?'/api/holding-account':'/api/holding-plans?code='+code,{method:'PUT',cache:'no-store',redirect:'manual',signal:AbortSignal.timeout(12000),headers:{'Content-Type':'application/json','X-Holding-Actor':state.actor},body});
        const result=await hpBrowserRead(response,65536);if(result.revision!==revision)throw Error('保存版本不一致');
      }else{
        if(kind==='account')options.storage.setItem('touzi.holding-account.v1',JSON.stringify({revision,settings:value}));
        else options.storage.setItem('touzi.holding-plans.v1',JSON.stringify({plans:{...state.plans,[code]:{revision,plan:value}}}));
      }
      if(version!==reset())return false;
      if(kind==='account'){state.account={revision,settings:value};accountDirty=false;hydrateAccount(true);}
      else{state.plans={...state.plans,[code]:{revision,plan:value}};if(!automatic){newRound=false;planDirty=false;}if(state.code===code&&!newRound&&!planDirty)hydratePlan(true);}
      notify();return true;
    }catch(error){if(version===reset()){automaticUncertain=automatic;state.uncertain=true;state.loaded=false;state.error='保存结果未确认，请点击“重新读取并核对保存结果”后再操作。'+error.message;}return false;}
    finally{if(version===reset()){state.busy=false;render();}}
  }
  function scheduleAutomatic(){
    if(!automaticMode||automaticQueued||automaticGeneration!==null||!state.owner||!state.loaded||state.busy||state.uncertain||newRound)return;
    automaticQueued=true;
    Promise.resolve().then(()=>{automaticQueued=false;return ensureAutomatic();}).catch(()=>{});
  }
  async function ensureAutomatic(){
    const version=reset();
    if(!automaticMode||automaticGeneration!==null||!state.owner||!state.loaded||state.busy||state.uncertain||newRound)return false;
    automaticGeneration=version;let changed=false;
    try{
      for(const code of codes().slice(0,100)){
        if(version!==reset()||!state.loaded||state.busy||state.uncertain||newRound)break;
        // 编辑草稿优先；未编辑股票可以独立建档，不切换当前选择。
        if(code===state.code&&planDirty)continue;
        const context=reviewContext(code),plan=buildAutomaticHoldingPlan({code,plan:state.plans[code]?.plan||null,lots:lots(code),fees_key:feeKey(),target:context.target,valuation:context.valuation,now:now()});
        if(plan){if(!await persist('plan',plan,{automatic:true,code}))break;changed=true;}
      }
      return changed;
    }finally{if(automaticGeneration===version)automaticGeneration=null;}
  }
  async function saveAccount(){
    reset();if(!host)return false;
    const value={schema_version:1,nav:numberValue(nodes.nav),cash:numberValue(nodes.cash),recorded_at:new Date(now()).toISOString()};
    if(!validHoldingAccount(value,now())){state.error='请核对账户资产和现金：金额应有效，现金不能超过账户总资产';render();return false;}
    return persist('account',value);
  }
  async function savePlan(){
    reset();if(!host||!state.code)return false;
    const current=state.plans[state.code]?.plan,base=!newRound&&current||defaultHoldingPlan(state.code);
    const plan={...base,code:state.code};
    if(automaticMode){plan.schema_version=3;plan.automatic=base.automatic||null;plan.valuation_baseline=base.valuation_baseline||null;plan.automatic_binding=base.automatic_binding||null;}
    if(newRound||!current)plan.cycle_id='round-'+now().toString(36)+'-'+Math.random().toString(36).slice(2,10);
    for(const key of ['capital_base','realized_pnl','add_budget','available_shares'])plan[key]=numberValue(nodes[key]);
    for(const key of ['buy_reason','expectation'])plan[key]=nodes[key].value.trim();
    plan.review_on=nodes.review_on.value||null;plan.allow_add=!!nodes.allow_add.checked;
    if(Object.keys(base.checks).some(key=>!['','true','false'].includes(nodes[key].value))){state.error='主观状态只能选择是、否或待确认';render();return false;}
    plan.checks=Object.fromEntries(Object.keys(base.checks).map(key=>[key,nodes[key].value===''?null:nodes[key].value==='true']));
    plan.reviewed_at=new Date(now()).toISOString();plan.position_key=holdingPositionKey(lots());plan.fees_key=feeKey();
    const shares=lots().reduce((sum,r)=>sum+Number(r['股数']),0);plan.reviewed_shares=Number.isSafeInteger(shares)&&shares>0?shares:null;
    if(automaticMode){
      // 人工保存不替换任何已冻结目标或独立理由，也不重新签署旧自动绑定。
      plan.checks.expectation_failed=base.checks.expectation_failed;plan.checks.reason_changed=base.checks.reason_changed;
      const context=reviewContext(state.code);
      const established=buildAutomaticHoldingPlan({code:state.code,plan:base,lots:lots(),fees_key:feeKey(),target:context.target,valuation:context.valuation,now:now()});
      if(established){plan.automatic=established.automatic;plan.valuation_baseline=established.valuation_baseline;plan.automatic_binding=established.automatic_binding;}
      else if(!plan.automatic_binding&&base.automatic){plan.automatic_binding={position_key:base.position_key,fees_key:base.fees_key,shares:base.reviewed_shares,recorded_at:base.reviewed_at};}
    }
    if(!validHoldingPlan(plan,now())){state.error='计划资料无效，请核对资金、股数、日期和备注；无卖出请确认已实现净盈亏填0';render();return false;}
    if(!newRound&&current?.capital_base!==null&&current?.capital_base!==undefined&&plan.capital_base!==current.capital_base){state.error='本轮资金基准已固定，请使用“开始新一轮／更正资金基准”';render();return false;}
    return persist('plan',plan);
  }
  reset();render();
  return {state,refresh,refreshEvidence,render,evaluate,select,saveAccount,savePlan,ensureAutomatic};
}


// 页面读取状态与数据本身的时间分离；不请求数据、不改变策略门槛。
function freshnessStamp(value) {
  if (value === null || value === undefined || value === '') return null;
  const stamp = typeof value === 'number' ? value : Date.parse(value);
  return Number.isFinite(stamp) && stamp > 0 ? stamp : null;
}
function freshnessDay(stamp) { return new Date(stamp + 28800000).toISOString().slice(0,10); }
function freshnessExpected(now, calendar, calendarCheck) {
  if (!Number.isFinite(now) || !calendar || calendarCheck && !calendarCheck(calendar)
    || !Array.isArray(calendar.closures)) return null;
  let day = freshnessDay(now);
  if (day < calendar.start || day > calendar.end) return null;
  const minute = new Date(now + 28800000).toISOString().slice(11,16);
  if (minute < '15:00') day = new Date(Date.parse(day+'T12:00:00Z')-86400000).toISOString().slice(0,10);
  for (let i=0;i<40;i++) {
    if(day < calendar.start) return null;
    const weekday=new Date(day+'T12:00:00Z').getUTCDay();
    if(weekday!==0&&weekday!==6&&!calendar.closures.some(r=>day>=r[0]&&day<=r[1])) return day;
    day=new Date(Date.parse(day+'T12:00:00Z')-86400000).toISOString().slice(0,10);
  }
  return null;
}
function buildFreshnessStatus({now,calendar,calendarCheck,close,macro,market,quotes}={}) {
  const expected=freshnessExpected(now,calendar,calendarCheck);
  const today=Number.isFinite(now)?freshnessDay(now):null;
  const previous=today?freshnessExpected(Date.parse(today+'T14:59:00+08:00'),calendar,calendarCheck):null;
  const minute=Number.isFinite(now)?new Date(now+28800000).toISOString().slice(11,16):'';
  const items=[];
  for(const [id,label,state,start] of [['close','收盘评分',close,'17:23'],['macro','宏观环境',macro,'17:35'],['market','行情分类',market,'17:45']]) {
    const value=id==='close'?state?.snapshot:state?.value;
    const date=id==='close'?value?.score_date:value?.as_of;
    const built=value?.built_at||null, stamp=freshnessStamp(built);
    const item={id,label,status:'unavailable',severity:'warning',message:'尚无有效数据，页面将自动检查',data_date:date||null,built_at:built,
      last_attempt_at:freshnessStamp(state?.lastAttempt),last_success_at:freshnessStamp(state?.lastSuccess),expected_date:expected};
    const failed=id==='close'?(state?.sourceFailure||!!state?.error&&state.sourceFailure!==false):!!state?.error;
    if(failed){item.status='error';item.severity='error';item.message='读取或来源核验失败；保留原日期的最近有效结果，自动重试。'+(state.error||'来源读取失败');}
    else if(!expected){item.status='unknown';item.message='交易日历无法核验，数据仅作历史参考';}
    else if(!value){item.status=state?.loading?'loading':'unavailable';item.message=state?.loading?'正在检查数据，尚未成功核验':'尚无有效数据，页面将自动检查';}
    else if(!/^\d{4}-\d{2}-\d{2}$/.test(date||'')||stamp===null||stamp>now+60000||date>today){item.status='invalid';item.severity='error';item.message='数据日期或生成时间无效，不能作为当前结果';}
    else if(date>=expected){item.status='current';item.severity='ok';item.message='最近应有批次已读取核验';
      if(state?.status==='historical'){item.status='stale';item.severity='warning';item.message='输入证据已过期，保留历史参考';}}
    else if(expected===today&&date===previous){item.status=minute<start?'waiting':'pending';item.severity=minute<start?'info':'warning';
      item.message=minute<start?'等待当日更新；首轮计划北京时间'+start+'启动':'当日新批次尚未发布，仍显示'+date+'数据；页面自动检查。首轮计划'+start+'启动，完成以实际发布为准';}
    else {item.status='stale';item.message='数据过期 / 更新延迟；应有数据日 '+expected+'，当前仍为 '+date+'，自动检查恢复';}
    if(id==='macro') {
      item.message+='。月/季及事件观测期与取源、计算时间分别保留，逐项频率见宏观详情';
      item.computed_at=value?.macro?.computed_at||null;
      const fetched=Object.values(value?.macro?.inputs||{}).map(input=>freshnessStamp(input.fetched_at)).filter(stamp=>stamp!==null);
      item.source_fetched_from=fetched.length?Math.min(...fetched):null;
      item.source_fetched_to=fetched.length?Math.max(...fetched):null;
    }
    if(id==='close') item.message+='。正式评分按交易日收盘批次，股东及财务资料按披露周期更新';
    items.push(item);
  }
  const q=quotes||{}, total=Number.isSafeInteger(q.total)&&q.total>=0?q.total:null;
  const valid=Number.isSafeInteger(q.valid)&&q.valid>=0&&total!==null&&q.valid<=total?q.valid:null;
  const quote={id:'quotes',label:'现价与价格止损',status:'unavailable',severity:'warning',message:'报价尚未核验',data_date:null,built_at:null,
    last_attempt_at:freshnessStamp(q.lastAttempt),last_success_at:freshnessStamp(q.lastSuccess),expected_date:null,
    source_from:q.source_from||null,source_to:q.source_to||null};
  if(total===0){Object.assign(quote,{status:'idle',severity:'info',message:'无跟踪标的，无需请求报价'});}
  else if(q.error){Object.assign(quote,{status:'error',severity:'error',message:'报价读取失败或部分缺失：'+q.error+'；有效 '+(valid??'未知')+' / '+(total??'未知')+'，自动重试'});}
  else if(total!==null&&valid===total&&total>0){Object.assign(quote,{status:'current',severity:'ok',message:'有效报价 '+valid+' / '+total+'；逐股源时间及价格止损独立核验'});}
  else if(total!==null){quote.message='报价过期、缺失或待核验；有效 '+(valid??'未知')+' / '+total+'，自动检查';quote.status='stale';}
  items.push(quote);
  const order=['ok','info','warning','error'];
  return {severity:items.reduce((v,x)=>order.indexOf(x.severity)>order.indexOf(v)?x.severity:v,'ok'),items};
}
function freshnessTime(value) {
  const stamp=freshnessStamp(value);
  return stamp===null?'尚无成功记录 / 未提供':new Date(stamp+28800000).toISOString().slice(0,19).replace('T',' ');
}
function createFreshnessPanel(doc) {
  let host=null,summary=null;const rows=new Map();
  const colors={ok:'#166534',info:'#1e40af',warning:'#92400e',error:'#b91c1c'};
  function node(parent,tag,text){const el=doc.createElement(tag);if(text)el.textContent=text;if(parent)parent.appendChild(el);return el;}
  function render(model){
    const main=doc.querySelector('main');if(!main||!doc.createElement)return;
    if(!host){host=doc.getElementById('__data-freshness');if(!host){host=node(null,'section');host.id='__data-freshness';host.className='card';main.insertBefore(host,main.firstChild);}
      const heading=node(host,'h2','数据自动更新状态');heading.style.margin='0 0 6px';summary=node(host,'p');summary.style.margin='4px 0';summary.setAttribute('role','status');
      const explanation=node(host,'p','以下时间均为北京时间。观测 / 报告期、来源成功获取、评分计算、批次生成与本页读取时间不同。本页读取成功不代表后台今天重新检查了全部来源；缺少今日合格结果时保持待核验，不推断失败原因。页面保留最近有效分数及原日期；获取时间变新不代表新增观测，启动时间不保证完成时间。');explanation.className='small';explanation.style.margin='4px 0';explanation.style.fontSize='14px';}
    // 其他模块可能在前面挂载卡片，保持状态区在页面顶部。
    if(main.firstChild!==host)main.insertBefore(host,main.firstChild);
    host.setAttribute('data-freshness-severity',model.severity);host.style.border='2px solid '+colors[model.severity];
    summary.textContent=model.severity==='error'?'更新检查失败，请留意以下异常':model.severity==='warning'?'部分数据尚未更新或已过期，请留意以下状态':'自动检查已启用';
    summary.style.fontWeight='700';summary.style.color=colors[model.severity];
    for(const item of model.items){let row=rows.get(item.id);if(!row){const box=node(host,'div');box.setAttribute('data-freshness-item',item.id);box.style.padding='6px 0';box.style.fontSize='14px';box.style.borderTop='1px solid #d1d5db';row={box,title:node(box,'strong'),message:node(box,'span'),times:node(box,'p')};rows.set(item.id,row);}
      row.box.setAttribute('data-freshness-status',item.status);row.title.textContent=item.label;row.title.style.color=colors[item.severity];row.message.textContent=' · '+item.message;row.times.style.margin='2px 0 0';row.times.style.fontSize='14px';
      row.times.textContent=(item.id==='quotes'?'行情源时间 '+freshnessTime(item.source_from)+' ～ '+freshnessTime(item.source_to):'数据日 '+(item.data_date||'未提供')+'；最后生成时间 '+freshnessTime(item.built_at))
        +(item.id==='macro'?'；宏观计算 '+freshnessTime(item.computed_at)+'；逐源成功获取范围 '+freshnessTime(item.source_fetched_from)+' ～ '+freshnessTime(item.source_fetched_to):'')
        +'；本页最近读取成功 '+freshnessTime(item.last_success_at)+'；本页最近尝试 '+freshnessTime(item.last_attempt_at);row.times.className='small';
    }
  }
  return {render};
}
  // MARKET_CALENDAR_END

  // Node 里跑单元测试时没有 window / document，所以全部做存在性判断。
  var W = (typeof window !== 'undefined') ? window : {};
  var HAS_DOM = (typeof document !== 'undefined' && !!document.getElementById);
  var SITE = (typeof window !== 'undefined' && window.__SITE__) || {};
  var ENTRIES = SITE.entries || {};
  var FEES = SITE.fees || {};
  var PLAN = SITE.plan || {};
  var BENCHMARKS = SITE.benchmarks || { instruments: [] };
  var IV = (SITE.interval || 15) * 1000;
  var LEDGER_KEY = 'touzi.ledger.v1';


  // 本页读取时间与数据源时间分开；只复用现有调度链，不另起定时器。
  var FRESHNESS_PANEL = null;
  var QUOTE_FRESHNESS = { lastAttempt: null, lastSuccess: null, error: '' };
  function renderDataFreshness() {
    if (!HAS_DOM || !document.querySelector || !document.createElement || typeof createFreshnessPanel !== 'function') return;
    var intro = document.querySelector('main p.sub');
    if (intro && /宏观评分每周|开盘后和收盘后发布/.test(intro.textContent || '')) {
      intro.textContent = intro.textContent.replace(/个股评分在交易日开盘后和收盘后发布，宏观评分每周更新一次(?:，页面显示实际生成时间。)?/, '评分与行情判断每个交易日收盘后自动更新，宏观每天检查来源；页面明确显示数据时间和更新异常。');
    }
    if (!FRESHNESS_PANEL) FRESHNESS_PANEL = createFreshnessPanel(document);
    var codes = typeof wantedCodes === 'function' ? wantedCodes() : [], quotes = QUOTES || {}, times = [], valid = 0;
    codes = codes.filter(function (code, i) { return codes.indexOf(code) === i; });
    codes.forEach(function (code) {
      var q = quotes[code];
      if (!q || String(q.code || '') !== code) return;
      var time = sourceTime(q.quote_ts);
      if (isFinite(time) && time <= Date.now() + 60000) times.push(time);
      if (quoteFresh(q, Date.now())) valid++;
    });
    FRESHNESS_PANEL.render(buildFreshnessStatus({ now: Date.now(), calendar: MARKET_CALENDAR, calendarCheck: validCalendar,
      close: CLOSE && CLOSE.state, macro: INVESTMENT_VIEW && INVESTMENT_VIEW.state, market: MARKET_RESEARCH && MARKET_RESEARCH.state,
      quotes: { total: codes.length, valid: valid, source_from: times.length ? Math.min.apply(null, times) : null,
        source_to: times.length ? Math.max.apply(null, times) : null, lastAttempt: QUOTE_FRESHNESS.lastAttempt,
        lastSuccess: QUOTE_FRESHNESS.lastSuccess, error: QUOTE_FRESHNESS.error } }));
  }
  function receivedFreshnessQuotes(quotes, error) {
    QUOTE_FRESHNESS.error = error || '';
    var valid = !error && wantedCodes().some(function (code) {
      var quote = quotes && quotes[code];
      return !!quote && String(quote.code || '') === code && quoteFresh(quote, Date.now());
    });
    if (valid) QUOTE_FRESHNESS.lastSuccess = Date.now();
    renderDataFreshness();
  }

  // 公共评分只读取不可变收盘结果；实时价格永远不重算这些分数。
  var CLOSE_VIEW = null;
  var CLOSE_REPORT = null;
  var REPORT_ORIGINAL = {as_of:SITE.as_of,built_at:SITE.built_at};
  var CLOSE = createCloseBrowser({ cloud: false,
    fetch: typeof fetch === 'function' ? function (url, init) { return fetch(url, init); } : null,
    now: function () { return Date.now(); }, calendarCheck: validCalendar, onChange: applyCloseState });

  function closeCatalog() {
    if (!CLOSE.state.snapshot) { return ENTRIES; }
    var catalog = {};
    CLOSE.state.index.forEach(function (item) { catalog[item.code] = item; });
    return catalog;
  }
  function closeLoaded(entry) { return !!(entry && entry.__close_loaded); }
  function applyCloseState(state) {
    if (state.snapshot) {
      var snapshot = state.snapshot, next = {};
      state.index.forEach(function (item) {
        next[item.code] = Object.assign({}, item, state.entries[item.code] || {},
          { __close_loaded: !!state.entries[item.code], __live_model: 'touzi-close-v1' });
      });
      ENTRIES = next; SITE.entries = next;
      SITE.trading_calendar = snapshot.trading_calendar; SITE.as_of = snapshot.score_date;
      SITE.built_at = snapshot.built_at; SITE.quote_at = snapshot.quote_at;
      PLAN = snapshot.plan; FEES = snapshot.fees; SITE.plan = PLAN; SITE.fees = FEES;
      
    }
    if (HAS_DOM) {
      renderCloseSelection(); renderPickFinancials(); renderFinancials(); refreshBuildState(); renderDataFreshness();
      // 评分与报价异步到达；只用当前账户已加载的台账/报价重算，不另起网络链。
      var payload = withSummary(buildPayload());
      var signature = structSig(payload);
      if (signature !== LAST_SIG) { LAST_SIG = signature; renderLive(); renderKpi(); }
      apply(payload);
      renderStaticFinancialAlerts();
    }
  }
  function renderCloseReport() {
    if (!HAS_DOM || !document.createElement || !document.querySelectorAll) return;
    if (!CLOSE_REPORT) CLOSE_REPORT = createCloseReportView(document,CLOSE,{isReportPage:/(?:^|\/)report(?:\.html)?\/?$/.test(W.location && W.location.pathname || ''),historyDate:REPORT_ORIGINAL.as_of,historyBuilt:REPORT_ORIGINAL.built_at});
    CLOSE_REPORT.render();
  }
  function renderCloseSelection() {
    renderCloseReport();
    if (!HAS_DOM || !document.createElement || !document.querySelectorAll) { return; }
    if (!CLOSE_VIEW) {
      var path = W.location && W.location.pathname || '';
      CLOSE_VIEW = createCloseSelectionView(document, CLOSE, { onReference: function (code) { W.__referencePrice(code); }, isPickPage: /(?:^|\/)pick(?:\.html)?\/?$/.test(path),
        onRendered: function () { renderPickFinancials(); } });
      var originalAll = W.__pickAll;
      W.__pickAll = function (which) {
        if (document.getElementById('__close-selection')) { CLOSE_VIEW.selectAll(which); }
        else if (originalAll) { originalAll(which); }
      };
    }
    CLOSE_VIEW.render();
  }
  function closeExtraCodes() {
    var codes = LEDGER.map(function (row) { return String(row['代码']); });
    var select = HAS_DOM && document.getElementById('__financialcode');
    if (select && select.value) { codes.push(select.value); }
    return codes;
  }
  var MARKET_RESEARCH = null;
  function refreshMarketResearch() {
    if (!HAS_DOM || !document.querySelector || !document.createElement) return;
    if (!MARKET_RESEARCH) MARKET_RESEARCH = createMarketResearch(document, {
      cloud: false, now: Date.now, path: (W.location && W.location.pathname) || '', calendar: MARKET_CALENDAR,
      owner: function () { return 'local'; }, storage: W.localStorage,
      fetch: function (url, init) { return fetch(url, init); },
      quoteFresh: function (quote, now) { return calendarQuoteFresh(quote, now, MARKET_CALENDAR); },
      checkMarket: true, onChange: function () { renderDataFreshness(); },
      onPriceChange: function () { renderLive(); renderDataFreshness(); },
      selectedCode: function () { var el = document.getElementById('__financialcode'); return el && el.value || ''; },
      exitPlan: function (stockCode, scenarios) {
        var rows = LEDGER.filter(function (h) { return String(h['代码']) === stockCode; });
        return buildPriceExitPlan(stockCode, rows, scenarios, { buy: buyFees, sell: sellFees,
          key: JSON.stringify([FEES.commission_rate == null ? .00025 : FEES.commission_rate, FEES.commission_min == null ? 5 : FEES.commission_min, FEES.stamp_duty_rate == null ? .0005 : FEES.stamp_duty_rate, FEES.transfer_fee_rate == null ? .00001 : FEES.transfer_fee_rate]) });
      }
    });
    MARKET_RESEARCH.refresh();
    if (/(?:^|\/)my(?:\.html)?\/?$/.test((W.location && W.location.pathname) || '')) {
      MARKET_RESEARCH.loadHoldingPrices(LEDGER.map(function (h) { return String(h['代码']); }));
    }
  }
  W.__referencePrice = function (stockCode) {
    refreshMarketResearch();
    if (MARKET_RESEARCH) MARKET_RESEARCH.selectPrice(stockCode);
    var panel = HAS_DOM && document.getElementById('__price-reference');
    if (panel && panel.scrollIntoView) panel.scrollIntoView({ block: 'start', behavior: 'smooth' });
  };

  // 静态站与云端站共用日历新鲜度口径，避免持仓动作使用不存在的云端适配器。
  function quoteFresh(quote, now) {
    var at = quote && sourceTime(quote.quote_ts);
    return !!quote && isFinite(at) && !!calendarQuoteFresh({price:quote.price,quote_ts:new Date(at).toISOString()}, now, MARKET_CALENDAR);
  }
  var HOLDING_POLICY = null;
  // 自动复核只消费已接受的当前证据，不把索引摘要或旧快照当作完整估值。
  function holdingReviewContext(code) {
    var at = Date.now(), entry = ENTRIES[code], snapshot = CLOSE.state.snapshot;
    var valuation = { known: false, low: null, as_of: null, source: '个股5年历史与收盘估值门槛', detail: '等待最近合格收盘的完整PE/PB估值依据' };
    var capital = { status: 'unavailable', score: null, as_of: null, detail: '个股资金面待评估，仅作辅助参考' };
    if (snapshot && CLOSE.isCurrent() && closeLoaded(entry)) {
      var detail = entry.valuation_detail || {}, checks = entry.buy_checks || [];
      var keys = ['pe_percentile', 'pb_percentile', 'pe_abs', 'graham'];
      var selected = keys.map(function (key) { return checks.find(function (check) { return check.key === key; }); });
      var known = detail.pe_percentile_source === '个股5年历史' && detail.pb_percentile_source === '个股5年历史'
        && Number.isFinite(entry.pe) && entry.pe > 0 && Number.isFinite(entry.pb) && entry.pb > 0
        && selected.every(function (check) { return check && check.known === true && Number.isFinite(check.value) && Number.isFinite(check.threshold); });
      if (known) {
        valuation.known = true; valuation.as_of = snapshot.score_date;
        valuation.low = selected.every(function (check) { return check.value >= 0 && check.value <= check.threshold; });
        valuation.detail = '按最近合格收盘复核（非盘中重算）：' + selected.map(function (check) {
          return check.label + '；实际 ' + check.value + '，门槛 ' + check.threshold + (check.value <= check.threshold ? '，通过' : '，未通过');
        }).join('；');
      }
      var analysis = entry.capital_analysis;
      if (analysis) {
        capital.status = analysis.status; capital.as_of = analysis.as_of;
        capital.score = analysis.status === 'ok' && Number.isFinite(analysis.score) ? analysis.score : null;
        capital.detail = capital.score !== null ? '个股资金分 ' + capital.score.toFixed(1) + '/100；仅作辅助参考，不直接触发卖出'
          : '个股资金面待评估：' + (analysis.missing || []).join('；');
      }
    }
    var macro = { known: false, score: null, as_of: null, detail: '含国内资金面的当前宏观证据待核验' };
    var state = INVESTMENT_VIEW && INVESTMENT_VIEW.state;
    if (state && state.value && !state.error && state.value.formula_version === 'touzi-macro-v2-liquidity') {
      try {
        var checked = inspectInvestmentContext(state.value, at, MARKET_CALENDAR);
        if (checked.fresh) macro = { known: true, score: state.value.macro.score, as_of: state.value.as_of,
          detail: '宏观总分 ' + state.value.macro.score.toFixed(1) + '/100（已含国内资金面）；数据核验于 ' + state.value.macro.computed_at };
      } catch { /* 核验失败保留未知，不能用历史分代替当前证据。 */ }
    }
    var reference = MARKET_RESEARCH && MARKET_RESEARCH.priceReference(code);
    return { valuation: valuation, macro: macro, capital: capital, target: reference && reference.fresh ? reference.value : null };
  }
  function refreshHoldingPolicy() {
    if (!HAS_DOM || !document.querySelector || !document.createElement) { return Promise.resolve(false); }
    if (!HOLDING_POLICY) HOLDING_POLICY = createHoldingPolicy(document, {
      cloud: false, path: (W.location && W.location.pathname) || '', owner: function () { return 'local'; },
      storage: W.localStorage, now: Date.now, calendar: MARKET_CALENDAR,
      fetch: function (url, init) { return fetch(url, init); },
      getLedger: function () { return LEDGER; }, getQuotes: function () { return QUOTES; }, getFees: function () { return FEES; },
      buyFees: buyFees, sellFees: sellFees, quoteFresh: quoteFresh,
      getReviewContext: holdingReviewContext,
      onChange: function () { if (window.__renderAll) { window.__renderAll(); } }
    });
    return HOLDING_POLICY.refresh();
  }
  function holdingPolicyEvaluation(code, quote, now) {
    if (HOLDING_POLICY) { return HOLDING_POLICY.evaluate(code, quote); }
    var q = quote || QUOTES[code];
    return evaluateHoldingPolicy({ code: code, lots: LEDGER, plan: null, account: null, plan_read_state: 'loading',
      quote: q, now: now == null ? Date.now() : now, calendar: MARKET_CALENDAR,
      quote_fresh: quoteFresh(q, now == null ? Date.now() : now),
      fees: { buy: buyFees, sell: sellFees, key: holdingFeeKey(FEES) } });
  }
  // 新私人策略按同股合并；旧oneRow保留既有导出/离线财务比较合同，不再驱动用户主动作。
  function holdingPolicyRow(code) {
    var first = LEDGER.filter(function (h) { return String(h['代码']) === code; })[0] || {};
    var d = holdingPolicyEvaluation(code), p = d.position, op = d.proposal;
    var quantity = p.shares, cost = p.cost, price = d.price;
    var base = cost !== null && p.buy_fee !== null ? cost - p.buy_fee : null;
    var mv = price !== null && quantity !== null ? price * quantity : null;
    var pnl = mv !== null && base !== null ? mv - base : null;
    var hits = d.rules.filter(function (r) { return r.hit === true; });
    var checked = d.rules.filter(function (r) { return r.known; });
    var uncovered = d.rules.filter(function (r) { return !r.known; });
    var history = d.historical_risks || [];
    var coverage = '已核验 ' + checked.length + '/7 条'
      + (checked.length ? '：' + checked.map(function (r) { return '第' + r.id + '条' + (r.hit ? '已触发' : '未触发'); }).join('、') : '')
      + (uncovered.length ? '；未覆盖：' + uncovered.map(function (r) { return '第' + r.id + '条'; }).join('、') : '');
    var note = '七条止损 · ' + coverage + '；行情 ' + (d.quote_at || '待报价')
      + (d.action === '持有观察' ? '；本次无交易，仅按已核验条件观察，不代表七条全部安全' : '')
      + (hits.length ? '；' + hits.map(function (r) { return '第' + r.id + '条：' + r.condition; }).join('；') : '')
      + (history.length ? '；历史人工条件记录：' + history.map(function (r) { return '第' + r.id + '条（' + r.reviewed_at + '）'; }).join('、') + '；持仓或费率变化后须重新确认，不作为当前触发或重复减半依据' : '')
      + (d.missing.length ? '；待核验：' + d.missing.join('；') : '')
      + (d.warnings.length ? '；' + d.warnings.join('；') : '');
    return { code: code, name: first['名称'] || (ENTRIES[code] && ENTRIES[code].name) || '',
      buyDate: first['买入日期'] || '', buyPrice: base !== null && quantity > 0 ? base / quantity : null,
      shares: quantity, costAmount: base, buyFee: p.buy_fee, costWithFees: cost, price: price, mv: mv,
      pnl: pnl, pnl_pct: pnl !== null && base > 0 ? pnl / base * 100 : null,
      action: d.action, decision_pending: /^(待复核|历史风险待确认)$/.test(d.action), decision_note: note, coverage_note: coverage,
      triggers: hits.map(function (r) { return '第' + r.id + '条 ' + r.condition; }).join('；'),
      level: /^(退出|减仓)$/.test(d.action) ? 'act' : /^(待复核|历史风险待确认)$/.test(d.action) ? 'na' : /^(加仓|持有观察)$/.test(d.action) ? 'watch' : 'ok',
      alert: note, sellPct: op.side === 'sell' && op.shares !== null && quantity > 0 ? op.shares / quantity * 100 : 0,
      sellShares: op.side === 'sell' ? op.shares : 0, buyShares: op.side === 'buy' ? op.shares : 0,
      sellAmount: op.side === 'sell' ? op.amount : null, sellFee: op.side === 'sell' ? op.fee : null,
      netIn: op.side === 'sell' && op.amount !== null && op.fee !== null ? op.amount - op.fee : null,
      net_profit: op.net_pnl, net_profit_pct: op.net_pnl !== null && op.cost_allocated > 0 ? op.net_pnl / op.cost_allocated * 100 : null,
      afterShares: op.remaining_shares, afterWeight: op.weight_after === null ? null : op.weight_after * 100,
      operationAmount: op.amount, operationFee: op.fee, operation_price: op.side === 'buy' || op.side === 'sell' ? price : null, policy: d };
  }

  var INVESTMENT_VIEW = null;
  function refreshInvestment() {
    if (!HAS_DOM || !document.querySelector || !document.createElement) return;
    if (!INVESTMENT_VIEW) INVESTMENT_VIEW = createMacroEnvironment(document, {cloud: false, now: Date.now, path: (W.location && W.location.pathname) || '', calendar: MARKET_CALENDAR, fetch: function(url, init) { return fetch(url, init); }, onChange: function () { renderDataFreshness(); }});
    INVESTMENT_VIEW.refresh();
  }
  function loadCloseScores(force) {
    if (CLOSE.state.loading) { return Promise.resolve(false); }
    // 轮询只是检查是否发布了新的收盘文件，不会重新计算任何评分。
    if (!force && CLOSE.state.lastAttempt && Date.now() - CLOSE.state.lastAttempt < 300000) {
      return CLOSE.ensure(closeExtraCodes());
    }
    return CLOSE.refresh(closeExtraCodes());
  }
  function selectFinancialClose(code) {
    var entry = ENTRIES[code];
    if (CLOSE.state.snapshot && !closeLoaded(entry)) {
      updateFinancialBody(null);
      CLOSE.ensure([code]).then(function () {
        var select = document.getElementById('__financialcode');
        if (select && select.value === code) { selectFinancialClose(code); }
      });
    } else { updateFinancialBody(entry); }
  }
  function closePickDrafts() {
    if (!CLOSE_VIEW || !document.getElementById('__close-selection')) { return null; }
    return CLOSE_VIEW.selected();
  }

  /* ---------------------------------------------------------------- 行情 */

  // 与 touzi/data/stock.py 的 to_tx_symbol 一致
  function txSym(code) {
    var c = String(code || '').trim();
    if (/^(60|68|90|11|5)/.test(c)) { return 'sh' + c; }
    if (/^(4|8|92)/.test(c)) { return 'bj' + c; }
    return 'sz' + c;
  }

  // 腾讯 v_sh600519="1~贵州茅台~600519~1255.79~..." 的字段下标，
  // 与 touzi/data/stock.py 的 _TX_FIELDS 逐个对齐（88 个字段）。
  var F = {
    name: 1, code: 2, price: 3, prev_close: 4, open: 5,
    quote_time: 30, change: 31, change_pct: 32, high: 33, low: 34,
    volume_lots: 36, amount_wan: 37, turnover_rate: 38, pe_ttm: 39,
    amplitude: 43, float_mktcap_yi: 44, total_mktcap_yi: 45, pb: 46
  };
  var NUM = ['price', 'prev_close', 'open', 'change', 'change_pct', 'high', 'low',
    'volume_lots', 'amount_wan', 'turnover_rate', 'pe_ttm', 'amplitude',
    'float_mktcap_yi', 'total_mktcap_yi', 'pb'];

  function decodeGBK(buf) {
    try { return new TextDecoder('gbk').decode(buf); }
    catch (e) { return new TextDecoder('utf-8').decode(buf); }   // 名字会乱码，数字照样对
  }

  function parseQuoteText(text) {
    var out = {}, parts = String(text).split(';');
    for (var i = 0; i < parts.length; i++) {
      var p = parts[i].trim();
      if (p.indexOf('=') < 0) { continue; }
      var body = p.slice(p.indexOf('=') + 1).replace(/"/g, '');
      var f = body.split('~');
      if (f.length <= F.pb) { continue; }
      var row = {};
      for (var k in F) { if (Object.prototype.hasOwnProperty.call(F, k)) { row[k] = f[F[k]]; } }
      if (!row.code) { continue; }
      for (var j = 0; j < NUM.length; j++) {
        var raw = String(row[NUM[j]] || '').trim();
        var v = raw ? Number(raw) : NaN;
        row[NUM[j]] = isFinite(v) ? v : null;
      }
      row.name = String(row.name || '').trim();
      row.code = String(row.code).trim();
      var t = String(row.quote_time || '');
      row.quote_ts = t.length >= 14 ? (t.slice(0, 4) + '-' + t.slice(4, 6) + '-' + t.slice(6, 8) + ' ' +
        t.slice(8, 10) + ':' + t.slice(10, 12) + ':' + t.slice(12, 14)) : '';
      out[row.code] = row;
    }
    return out;
  }

  function chunk(arr, n) {
    var out = [];
    for (var i = 0; i < arr.length; i += n) { out.push(arr.slice(i, i + n)); }
    return out;
  }

  function fetchQuotes(codes, cb) {
    var uniq = [], seen = {};
    for (var i = 0; i < codes.length; i++) {
      var c = String(codes[i] || '').trim();
      if (!/^\d{6}$/.test(c) || seen[c]) { continue; }
      seen[c] = 1; uniq.push(c);
    }
    if (!uniq.length) { cb({}, ''); return; }
    var batches = chunk(uniq, 60), got = {}, errs = [], left = batches.length;
    batches.forEach(function (b) {
      var url = 'https://qt.gtimg.cn/q=' + b.map(txSym).join(',');
      fetch(url, { cache: 'no-store' })
        .then(function (r) { return r.arrayBuffer(); })
        .then(function (buf) {
          var one = parseQuoteText(decodeGBK(buf));
          for (var k in one) { if (Object.prototype.hasOwnProperty.call(one, k)) { got[k] = one[k]; } }
        })
        .catch(function (e) { errs.push(String(e && e.message || e)); })
        .then(function () {
          left -= 1;
          if (left === 0) { cb(got, errs.join(' / ')); }
        });
    });
  }

  /* --------------------------------------------------------------- 费率 */
  // 逐行对齐 touzi/portfolio.py 的 FeeModel
  function commission(amount) {
    if (!(amount > 0)) { return 0; }
    var min = FEES.commission_min == null ? 5.0 : FEES.commission_min;
    var rate = FEES.commission_rate == null ? 0.00025 : FEES.commission_rate;
    return Math.max(amount * rate, min);
  }
  function buyFees(amount) {
    if (!(amount > 0)) { return 0; }
    return commission(amount) + amount * (FEES.transfer_fee_rate == null ? 0.00001 : FEES.transfer_fee_rate);
  }
  function sellFees(amount) {
    if (!(amount > 0)) { return 0; }
    return commission(amount)
      + amount * (FEES.stamp_duty_rate == null ? 0.0005 : FEES.stamp_duty_rate)
      + amount * (FEES.transfer_fee_rate == null ? 0.00001 : FEES.transfer_fee_rate);
  }
  function sellRatioFor(action) {
    var rr = PLAN.reduce_ratio == null ? 0.5 : Number(PLAN.reduce_ratio);
    if (!(rr >= 0)) { rr = 0.5; }
    rr = Math.min(1, Math.max(0, rr));
    if (action === '清仓') { return 1.0; }
    if (action === '减仓') { return rr; }
    return 0;
  }
  function planSellShares(shares, ratio, lot) {
    lot = lot || 100;
    var sh = Math.max(0, Math.floor(shares));
    if (sh <= 0 || ratio <= 0) { return 0; }
    if (ratio >= 1) { return sh; }
    var raw = Math.floor(sh * ratio);
    if (raw >= lot) { raw = Math.floor(raw / lot) * lot; }
    if (raw <= 0) { raw = Math.min(sh, lot); }
    return Math.max(1, Math.min(sh, raw));
  }

  function num(v) { return (typeof v === 'number' && isFinite(v)) ? v : NaN; }
  function r2(v) { return isFinite(v) ? Math.round(v * 100) / 100 : null; }

  function sourceTime(value) {
    var text = String(value || '');
    return Date.parse(text.includes('T') ? text : text.replace(' ', 'T') + '+08:00');
  }

  // 在动作旁保留真实来源时间；未知原因不能被笼统的“缺少现价”覆盖。
  function quoteIssue(q, code, now, valid) {
    if (valid) { return ''; }
    if (!q) { return '尚未取得该股报价'; }
    if (String(q.code || '') !== String(code)) { return '报价代码缺失或与持仓不一致'; }
    if (!(num(q.price) > 0)) { return '报价价格缺失、非正或异常'; }
    var at = sourceTime(q.quote_ts);
    if (!isFinite(at)) { return '行情源时间缺失或格式异常'; }
    if (at > now + 60000) { return '行情源时间超前超过一分钟'; }
    var clock = SITE.trading_calendar !== undefined ? marketClock(now, SITE.trading_calendar) : null;
    if (SITE.trading_calendar !== undefined && !clock) { return '交易日历无效或当前年份尚未核验'; }
    var local = new Date(at + 28800000).toISOString();
    if (clock && local.slice(0, 10) !== clock.quoteDay) { return '行情源日期不是当前所需交易日 ' + clock.quoteDay; }
    if (clock && clock.phase === 'break') { return '午休报价源时间不在当天11:28至13:00之前'; }
    if (now - at > 120000 && (!clock || clock.phase === 'trading')) { return '行情源时间已延迟超过两分钟'; }
    return '报价未通过当前交易时段及源时间核验';
  }
  function publicScoreIssue() {
    if (CLOSE && CLOSE.state.attempted) {
      var message = CLOSE.state.snapshot ? '公开收盘评分更新延迟，当前仅为历史结果'
        : '公开收盘评分尚未完成加载或来源不可用';
      return message + (CLOSE.state.error ? '：' + CLOSE.state.error : '');
    }
    return '公开评分未通过来源及时间核验';
  }
  function decisionNote(decision, quote) {
    var day = CLOSE.state.snapshot ? CLOSE.state.snapshot.score_date : SITE.as_of;
    var clock = SITE.trading_calendar !== undefined ? marketClock(Date.now(), SITE.trading_calendar) : null;
    return '评分日期：' + (day || '未知') + '；行情源时间：' + (quote && quote.quote_ts || '未知')
      + (clock && clock.phase === 'break' ? '（午休最近报价，非新成交）' : '')
      + (decision.triggers ? '；触发：' + decision.triggers : '')
      + (decision.warn ? '；' + decision.warn : '');
  }

  function publicScoreFresh(now) {
    if (CLOSE && CLOSE.state.attempted) { return CLOSE.isCurrent(); }
    if (SITE.trading_calendar !== undefined && !(typeof LIVE !== 'undefined' && LIVE.attempted)) {
      var built = sourceTime(SITE.built_at), quoteStamp = sourceTime(SITE.quote_at);
      var context = marketClock(now, SITE.trading_calendar);
      if (!context || !isFinite(built) || !isFinite(quoteStamp) || built > now + 60000
        || !(Number(SITE.quote_coverage) >= 0.9) || String(SITE.as_of) !== String(SITE.quote_at).slice(0, 10)) { return false; }
      var sourceISO = new Date(quoteStamp).toISOString();
      var expiry = calendarModelExpiry(built, sourceISO, SITE.trading_calendar);
      var ref = closedBaseline(built, sourceISO, now, SITE.trading_calendar) ? built : now;
      return expiry !== null && now < expiry && ref - built <= 36 * 3600000
        && ref - quoteStamp <= 36 * 3600000 && calendarQuoteFresh({price:1,quote_ts:sourceISO}, now, SITE.trading_calendar) !== null;
    }
    var age = Date.parse(String(SITE.as_of || '') + 'T00:00:00+08:00');
    var quoteAt = Date.parse(String(SITE.quote_at || '').replace(' ', 'T') + '+08:00');
    var coverage = Number(SITE.quote_coverage);
    if (!isFinite(age) || !isFinite(quoteAt) || now - age > 7 * 86400000
      || now - age < -86400000 || quoteAt > now + 5 * 60000
      || !isFinite(coverage) || coverage < 0.9) { return false; }
    var local = new Date(now + 8 * 3600000), quote = new Date(quoteAt + 8 * 3600000);
    var today = local.toISOString().slice(0, 10), day = quote.toISOString().slice(0, 10);
    var time = local.toISOString().slice(11, 16), quoteTime = quote.toISOString().slice(11, 16);
    if (String(SITE.as_of) !== day) { return false; }
    if (local.getUTCDay() >= 1 && local.getUTCDay() <= 5) {
      if (time >= '16:00' && (day !== today || quoteTime < '15:00')) { return false; }
      if (time >= '10:30' && time < '15:00'
        && (day !== today || quoteTime < '09:30')) { return false; }
    }
    return true;
  }

  // 估值和个人成本条件必须来自同一只股票的可核验报价；交易中最多容忍两分钟延迟。
  // 非交易时段仅接受最近工作日收盘报价，节假日无法核验时保守标为未知。
  function valuationQuoteValid(quote, code, now) {
    if (SITE.trading_calendar !== undefined) {
      var quoteAt = quote && sourceTime(quote.quote_ts);
      return !!quote && quote.code === code && isFinite(quoteAt) && calendarQuoteFresh({price:quote.price,
        quote_ts:new Date(quoteAt).toISOString()}, now, SITE.trading_calendar) !== null;
    }
    if (!quote || quote.code !== code || !(num(quote.price) > 0)) { return false; }
    var text = String(quote.quote_ts || '');
    if (!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(text)) { return false; }
    var at = Date.parse(text.replace(' ', 'T') + '+08:00');
    if (!isFinite(at) || at > now + 60000
      || new Date(at + 8 * 3600000).toISOString().slice(0, 19).replace('T', ' ') !== text) { return false; }
    var local = new Date(now + 8 * 3600000), day = local.getUTCDay();
    var today = local.toISOString().slice(0, 10), time = local.toISOString().slice(11, 19);
    var qt = text.slice(11), date = text.slice(0, 10);
    if (day >= 1 && day <= 5 && date === today && time >= '11:30:00' && time < '13:00:00') {
      return qt >= '11:28:00' && qt < '13:00:00';
    }
    if (qt < '09:25:00' || qt > '15:05:00'
      || (qt > '11:35:00' && qt < '13:00:00')) { return false; }
    if (day >= 1 && day <= 5 && time >= '09:30:00' && time < '15:10:00') {
      if (date !== today) { return false; }
      return now - at <= 120000;
    }
    if (day >= 1 && day <= 5 && time >= '15:10:00') {
      return date === today && qt >= '15:00:00';
    }
    do { local.setUTCDate(local.getUTCDate() - 1); }
    while (local.getUTCDay() === 0 || local.getUTCDay() === 6);
    return date === local.toISOString().slice(0, 10) && qt >= '15:00:00';
  }

  function sellDecision(h, e, quote) {
    var snap = e.sell_snapshot;
    var fresh = publicScoreFresh(Date.now()) && (!CLOSE.state.snapshot || closeLoaded(e));
    var exit = snap && fresh ? (snap.exit || []).slice() : [];
    var reduce = snap && fresh ? (snap.reduce || []).slice() : [];
    var warn = snap && fresh ? (snap.warn || []).slice() : [];
    if (snap && fresh && Array.isArray(snap.missing_warn)) {
      warn = warn.concat(snap.missing_warn.map(function (label) {
        return '预警数据待核验：' + label;
      }));
    }
    var missing = !snap ? ['本轮没有该股公共评分数据']
      : !fresh ? [publicScoreIssue()]
        : Array.isArray(snap.missing) ? snap.missing.slice() : ['公开评分未提供数据覆盖清单'];
    var code = String(h['代码'] || ''), history = (SITE.thr || {})[code];
    var now = Date.now(), validQuote = valuationQuoteValid(quote, code, now);
    (CLOSE.state.snapshot ? [] : ['pe', 'pb']).forEach(function (metric) {
      var key = 'sell_' + metric + '_percentile';
      var label = snap && snap.percentile_labels && snap.percentile_labels[key];
      label = label || metric.toUpperCase() + ' 回到自身历史分位 ≥ '
        + (Number(PLAN[key]) * 100).toFixed(0) + '%';
      var item = history && history[metric];
      var age = history && Date.parse(history.as_of + 'T00:00:00+08:00');
      var value = num(quote && quote[metric === 'pe' ? 'pe_ttm' : 'pb']);
      var known = validQuote && history && history.source === '个股5年历史'
        && isFinite(age) && now - age >= 0 && now - age <= 7 * 86400000
        && item && item.known === true && num(item.samples) >= 5
        && num(item.boundary) >= 0 && num(item.percentile) === num(PLAN[key])
        && value > 0;
      if (known) {
        // 只替换这条分位规则；其他公共快照条件继续生效。
        exit = exit.filter(function (x) { return x !== label; });
        missing = missing.filter(function (x) { return x !== label; });
        if (value > item.boundary) { exit.push(label + '（实时报价）'); }
      } else {
        missing.push(metric.toUpperCase() + ' 历史分位实时判断无法完成：'
          + (!validQuote ? '报价缺失、异常或过期'
            : !(value > 0) ? '估值缺失或非正值' : '有效个股五年历史阈值缺失或过期')
          + '；公共快照仍按发布时间判断');
      }
    });
    var price = num(quote && quote.price);
    var buy = Number(h['买入价']);
    var hasPrice = isFinite(price) && price > 0 && validQuote;
    var hasCost = isFinite(buy) && buy > 0;
    if (hasPrice && hasCost) {
      var pnl = price / buy - 1;
      var stop = Number(PLAN.sell_stop_loss);
      var take = Number(PLAN.sell_take_profit);
      if (isFinite(stop) && pnl <= stop) {
        exit.push('相对买入价浮亏 ≤ ' + (stop * 100).toFixed(0) + '%（当前 '
          + (pnl * 100).toFixed(2) + '%）');
      }
      if (isFinite(take) && pnl >= take) {
        reduce.push('相对买入价浮盈 ≥ +' + (take * 100).toFixed(0) + '%（当前 +'
          + (pnl * 100).toFixed(2) + '%）');
      }
    }
    if (!hasPrice || !hasCost) {
      if (!hasPrice) { missing.push(quoteIssue(quote, code, now, validQuote) + '，个人止损/止盈待核验'); }
      if (!hasCost) { missing.push('缺少买入价，无法判断个人止损/止盈'); }
    }
    if (exit.length) { return { action: '清仓', triggers: exit.join('；'), warn: warn.concat(missing).join('；') }; }
    if (reduce.length) { return { action: '减仓', triggers: reduce.join('；'), warn: warn.concat(missing).join('；') }; }
    if (missing.length) {
      return { action: '无法评估', triggers: '', warn: warn.concat(missing).join('；') };
    }
    return { action: '一切照旧', triggers: '', warn: warn.join('；') };
  }

  /* --------------------------------------------------- 单笔：与 _one() 对齐 */
  function oneRow(h, quote) {
    var shares = Number(h['股数']) || 0;
    var buy = h['买入价'] == null || String(h['买入价']).trim() === '' ? NaN : Number(h['买入价']);
    var hasCost = isFinite(buy) && buy > 0;
    var costAmount = hasCost ? buy * shares : NaN;
    var bf = hasCost ? buyFees(costAmount) : NaN;
    var costWithFees = costAmount + bf;
    var e = ENTRIES[String(h['代码'])] || {};
    var price = num(quote && quote.price);
    var hasPrice = isFinite(price) && price > 0;
    var hasShares = shares > 0;

    var mv = (hasPrice && hasShares) ? price * shares : NaN;
    var unreal = isFinite(mv) ? mv - costAmount : NaN;
    var unrealPct = (isFinite(unreal) && costAmount > 0) ? unreal / costAmount * 100 : NaN;

    var decision = sellDecision(h, e, quote);
    var action = decision.action;
    var ratio = sellRatioFor(action);
    var sellSh = planSellShares(shares, ratio);
    var sellAmount = NaN, sellFee = NaN, netIn = NaN, netProfit = NaN, netPct = NaN;
    if (hasPrice && sellSh > 0) {
      sellAmount = price * sellSh;
      sellFee = sellFees(sellAmount);
      netIn = sellAmount - sellFee;
      var partCost = shares > 0 ? costWithFees * (sellSh / shares) : NaN;
      netProfit = isFinite(partCost) ? netIn - partCost : NaN;
      if (isFinite(netProfit) && shares > 0 && sellSh > 0 && costWithFees > 0) {
        netPct = netProfit / (costWithFees * (sellSh / shares)) * 100;
      }
    }

    var al = alertFor(action, ratio, sellSh, netProfit, netPct,
      decision.triggers, decision.warn, hasPrice, hasShares);

    return {
      code: String(h['代码']),
      name: String(h['名称'] || e.name || ''),
      buyDate: h['买入日期'] || '',
      buyPrice: hasCost ? buy : null,
      shares: hasShares ? shares : null,
      costAmount: hasShares && isFinite(costAmount) ? costAmount : null,
      buyFee: hasShares && isFinite(bf) ? bf : null,
      costWithFees: hasShares && isFinite(costWithFees) ? costWithFees : null,
      price: hasPrice ? price : null,
      mv: isFinite(mv) ? mv : null,
      pnl: isFinite(unreal) ? unreal : null,
      pnl_pct: isFinite(unrealPct) ? unrealPct : null,
      action: action || '无法评估',
      decision_note: decisionNote(decision, quote),
      level: al[1],
      alert: al[0],
      sellPct: ratio > 0 ? Math.round(ratio * 1000) / 10 : 0,
      sellShares: sellSh,
      sellAmount: isFinite(sellAmount) ? sellAmount : null,
      sellFee: isFinite(sellFee) ? sellFee : null,
      netIn: isFinite(netIn) ? netIn : null,
      net_profit: isFinite(netProfit) ? netProfit : null,
      net_profit_pct: isFinite(netPct) ? netPct : null
    };
  }

  // 逐行对齐 touzi/portfolio.py 的 Portfolio._alert
  function alertFor(action, ratio, sellSh, netProfit, netPct, triggers, warn, hasPrice, hasShares) {
    var money = '';
    if (isFinite(netProfit)) {
      money = '。这部分扣费后净盈利 ¥' + fmtMoney(netProfit) + '（' + (netPct >= 0 ? '+' : '') + netPct.toFixed(2) + '%）';
    }
    if (action === '清仓') {
      return ['🚨 **清仓条件已触发**：' + (hasShares ? ('卖出全部 ' + sellSh + ' 股（100%）。') : '请补填股数。')
        + '触发：' + triggers + (hasPrice ? money : '。现价不可用，无法计算成交金额'), 'act'];
    }
    if (action === '减仓') {
      return ['⚠️ **减仓条件已触发**：' + (hasShares ? ('建议卖出 ' + sellSh + ' 股（' + Math.round(ratio * 100) + '%）。') : '请补填股数。')
        + '触发：' + triggers + (hasPrice ? money : '。现价不可用，无法计算成交金额'), 'act'];
    }
    if (action === '无法评估') { return ['无法评估：' + (warn || '本轮没有完整卖出判断所需的数据'), 'na']; }
    if (!hasShares) { return ['没填股数，无法计算卖出金额；请在台账里补上股数。', 'watch']; }
    if (action === '一切照旧') {
      return [warn ? ('一切照旧；但需留意：' + warn) : '一切照旧：当前已核验的卖出条件均未触发', warn ? 'watch' : 'hold'];
    }
    if (action === '加仓') { return ['买入门槛全部通过、无卖出条件触发，且未到止损止盈——可考虑加仓', 'watch']; }
    if (warn) { return ['继续持有。留意：' + warn, 'watch']; }
    if (action === '持有') { return ['继续持有，卖出条件均未触发', 'hold']; }
    return ['继续持有（规则给的动作是「' + action + '」）', 'hold'];
  }

  // 逐行对齐 _summarize：只对**有现价**的行求和
  function summarize(rows) {
    function sum(key) {
      var t = 0, n = 0;
      for (var i = 0; i < rows.length; i++) {
        if (rows[i].mv === null) { continue; }
        var v = rows[i][key];
        if (typeof v === 'number' && isFinite(v)) { t += v; n += 1; }
      }
      return [t, n];
    }
    var c = sum('costWithFees'), m = sum('mv');
    var completeCost = c[1] === m[1];
    var unreal = completeCost ? m[0] - c[0] : NaN;
    var act = 0, watch = 0, na = 0;
    for (var i = 0; i < rows.length; i++) {
      if (rows[i].level === 'act') { act += 1; }
      else if (rows[i].level === 'watch') { watch += 1; }
      else if (rows[i].level === 'na') { na += 1; }
    }
    return {
      '持仓只数': rows.length,
      '有现价只数': m[1],
      '无现价只数': rows.length - m[1],
      '总成本(含费)': completeCost ? r2(c[0]) : null,
      '总市值': r2(m[0]),
      '总浮动盈亏': r2(unreal),
      '总浮动盈亏%': completeCost && c[0] > 0 ? r2(unreal / c[0] * 100) : null,
      '需要动手': act, '留意': watch, '无法评估': na
    };
  }

  /* ------------------------------------------------------- 台账（本地） */
  var LEDGER = [];

  function loadLedger() {
    try {
      var raw = localStorage.getItem(LEDGER_KEY);
      if (raw) { LEDGER = JSON.parse(raw) || []; return; }
    } catch (e) { }
    LEDGER = (SITE.seed_holdings || []).slice();
    if (LEDGER.length) { saveLedger().catch(function () { window.__toast('初始持仓未能保存到本地，请导出 CSV 备份。'); }); }
  }
  var HOLD_BUSY = false, HOLD_DIALOG = null;
  function saveLedger(rows) {
    rows = rows || LEDGER;
    try { localStorage.setItem(LEDGER_KEY, JSON.stringify(rows)); return Promise.resolve(); }
    catch (error) { return Promise.reject(error); }
  }
  function requireAccount() { return true; }
  // 候选台账只有持久化成功才替换当前可见数据，所有入口共享提交锁。
  function commitLedger(rows, success, message) {
    if (HOLD_BUSY) { window.__toast('正在保存，请稍后'); return Promise.resolve(false); }
    HOLD_BUSY = true;
    if (message) { message.textContent = '正在保存…'; }
    if (HOLD_DIALOG) { HOLD_DIALOG.querySelectorAll('button, input').forEach(function (e) { e.disabled = true; }); }
    return saveLedger(rows).then(function () {
      LEDGER = rows; HOLD_BUSY = false;
      // 持久化已成功，后续渲染故障不能伪装成写入失败或诱导重复提交。
      try { window.__renderAll(); success(); }
      catch {
        closeHoldingDialog();
        window.__toast('持仓已保存，但页面更新失败，请刷新查看。');
      }
      return true;
    }, function (error) {
      HOLD_BUSY = false;
      var text = '保存失败：' + String(error.message || error) + '。原持仓未变，请重试。';
      if (message) { message.textContent = text; }
      window.__toast(text); return false;
    }).then(function (ok) {
      if (HOLD_DIALOG) { HOLD_DIALOG.querySelectorAll('button, input').forEach(function (e) { e.disabled = false; }); }
      return ok;
    });
  }
  function cleanCode(v) {
    var s = String(v == null ? '' : v).trim().toUpperCase();
    s = s.replace(/^(SH|SZ|BJ)/, '').replace(/\.(SH|SZ|BJ)$/, '');
    return s;
  }
  // 与 serve.py 的 upsert 一致的覆盖键：代码 + 买入日期 + 买入价
  function upsert(row, rows) {
    for (var i = 0; i < rows.length; i++) {
      if (String(rows[i]['代码']) === String(row['代码'])
        && String(rows[i]['买入日期'] || '') === String(row['买入日期'] || '')
        && String(rows[i]['买入价'] || '') === String(row['买入价'] || '')) {
        rows[i] = row; return 'upsert';
      }
    }
    rows.push(row); return 'add';
  }

  /* ------------------------------------------------ 汇总成服务器版载荷形状 */
  var QUOTES = {};

  function wantedCodes() {
    var codes = [], seen = {};
    function push(c) {
      c = String(c || '').trim();
      if (/^\d{6}$/.test(c) && !seen[c]) { seen[c] = 1; codes.push(c); }
    }
    for (var i = 0; i < LEDGER.length; i++) { push(LEDGER[i]['代码']); }
    if (HAS_DOM) {
      var cells = document.querySelectorAll('[data-q]');
      for (var j = 0; j < cells.length; j++) {
        push(String(cells[j].getAttribute('data-q')).split('.')[0]);
      }
    }
    if (CLOSE_VIEW) { CLOSE_VIEW.visibleCodes().forEach(push); }
    if (CLOSE_REPORT) { CLOSE_REPORT.visibleCodes().forEach(push); }
    var selected = HAS_DOM && document.getElementById('__financialcode');
    if (selected && selected.value) { push(selected.value); }
    return codes;
  }

  function buildPayload(err) {
    var rows = [], holdings = {};
    var seenPolicy = {};
    for (var i = 0; i < LEDGER.length; i++) {
      var code = String(LEDGER[i]['代码']); if (seenPolicy[code]) { continue; } seenPolicy[code] = true;
      var r = holdingPolicyRow(code); rows.push(r);
      holdings[r.code] = {
        price: r.price, mv: r.mv, pnl: r.pnl, pnl_pct: r.pnl_pct, net_profit: r.net_profit,
        net_profit_pct: r.net_profit_pct, decision_note: r.decision_note,
        afterShares: r.afterShares, afterWeight: r.afterWeight, operationAmount: r.operationAmount,
        operationFee: r.operationFee, operation_price: r.operation_price, netIn: r.netIn
      };
    }
    var s = summarize(rows);
    var codes = Object.keys(QUOTES);
    var qt = '';
    for (var k = 0; k < codes.length; k++) {
      var t = QUOTES[codes[k]].quote_ts || '';
      if (t > qt) { qt = t; }
    }
    return {
      rows: rows,
      quotes: QUOTES,
      holdings: holdings,
      summary: {},
      meta: {
        count: codes.length,
        quote_time: qt || '',
        error: err || null,
        source: 'tencent'
      },
      summaryRows: s
    };
  }

  // 服务器版 /api/quotes 的 summary 只在**有持仓**时给合计（空台账就是 {}），
  // 而且键名是**英文**（mv / pnl / pnl_pct / cost）——页面上写的是
  // data-q="summary.mv"。_summarize 出来的那份是中文键，必须在这里换名，
  // 否则「合计」那一行和 KPI 卡片会永远停在初值上（页面不会报任何错）。
  function withSummary(p) {
    if (p.meta.count && LEDGER.length) {
      var s = p.summaryRows || {};
      p.summary = {
        mv: s['总市值'], pnl: s['总浮动盈亏'], pnl_pct: s['总浮动盈亏%'],
        cost: s['总成本(含费)']
      };
    }
    return p;
  }

  /* ------------------------------------------------------ 数字格式化 */
  function fmtMoney(v) {
    var neg = v < 0, a = Math.abs(v);
    var s = a.toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    return (neg ? '-' : '') + s;
  }
  function esc(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;')
      .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function mdInline(s) {
    var parts = String(s == null ? '' : s).split('**'), out = '';
    for (var i = 0; i < parts.length; i++) { out += (i % 2) ? '<b>' + esc(parts[i]) + '</b>' : esc(parts[i]); }
    return out;
  }
  function dash(v, nd) {
    if (v === null || v === undefined || (typeof v === 'number' && !isFinite(v))) { return '—'; }
    return fmtMoney(Number(v));
  }

  /* --------------------------------------------------------- apply() */
  // 与 scripts/webui.py 的 live_js() 同一套约定（data-q / data-nd / data-suffix / data-kind）
  function fmt(v, nd, suffix) {
    if (v === null || v === undefined || (typeof v === 'number' && isNaN(v))) { return null; }
    var s = Number(v).toLocaleString('zh-CN', { minimumFractionDigits: nd, maximumFractionDigits: nd });
    return s + (suffix || '');
  }
  function flash(el, up) {
    el.classList.remove('flash-up', 'flash-dn');
    void el.offsetWidth;
    el.classList.add(up ? 'flash-up' : 'flash-dn');
    setTimeout(function () { el.classList.remove('flash-up', 'flash-dn'); }, 1200);
  }
  function lookup(d, code, field) {
    var bag = (code === 'summary') ? d.summary
      : (code === 'meta') ? d.meta
        : (d.quotes && d.quotes[code] && (field in d.quotes[code])) ? d.quotes[code]
          : (d.holdings && d.holdings[code]) ? d.holdings[code] : null;
    if (!bag || !(field in bag)) { return undefined; }
    return bag[field];
  }
  function apply(d) {
    var cells = document.querySelectorAll('[data-q]');
    for (var i = 0; i < cells.length; i++) {
      var el = cells[i], spec = el.getAttribute('data-q').split('.');
      var v = lookup(d, spec[0], spec[1]);
      if (v === undefined) { continue; }
      if (el.getAttribute('data-kind') === 'text') {
        var t = (v === null || v === undefined) ? '—' : String(v);
        if (el.textContent !== t) { el.textContent = t; flash(el, true); }
        continue;
      }
      var nd = parseInt(el.getAttribute('data-nd') || '2', 10);
      var txt = fmt(v, nd, el.getAttribute('data-suffix') || '');
      if (txt === null) { continue; }
      var old = parseFloat((el.textContent || '').replace(/[,%]/g, ''));
      if (el.textContent !== txt) { el.textContent = txt; if (!isNaN(old)) { flash(el, Number(v) >= old); } }
    }
    var ts = document.getElementById('__livets');
    if (ts && d.meta && d.meta.quote_time) { ts.textContent = d.meta.quote_time; }
    var st = document.getElementById('__livestate');
    var dot = document.getElementById('__dot');
    if (st && d.meta) {
      if (d.meta.error) { st.textContent = '报价失败'; }
      else if (!d.meta.count) { st.textContent = '无实时标的'; }
      else { st.textContent = '实时 ' + d.meta.count + ' 只'; }
      if (dot) { dot.className = 'dot ' + (d.meta.error ? 'bad' : (d.meta.count ? 'ok' : 'wait')); }
    }
  }

  window.__toast = function (msg) {
    var t = document.getElementById('__toast');
    if (!t) { return; }
    t.textContent = msg; t.style.display = 'block';
    clearTimeout(t.__t); t.__t = setTimeout(function () { t.style.display = 'none'; }, 4000);
  };

  /* ------------------------------------------- 我的持仓：台账 + 实时盈亏 */
  var TONE = { '持有观察': 'mid', '历史风险待确认': 'mid', '退出': 'bad', '待复核': 'mid', '清仓': 'bad', '减仓': 'weak', '持有': 'good', '加仓': 'great',
    '一切照旧': 'good', '无法评估': 'mid' };
  var LEDGER_COLS = ['代码', '名称', '买入日期', '买入价', '股数', '备注'];

  function renderLedger() {
    var host = document.getElementById('__ledger');
    if (!host) { return; }
    if (!LEDGER.length) {
      host.innerHTML = '<tr><td colspan="8" class="muted">还没有任何持仓。'
        + '可以在上面的表单里录入，或去「选股 · 勾选建仓」打勾加入。</td></tr>';
      var n0 = document.getElementById('__ledgernote');
      if (n0) { n0.textContent = '共 0 行。这台浏览器还没有存过持仓。'; }
      return;
    }
    var h = ['<tr><th>#</th><th>代码</th>'];
    for (var c = 1; c < LEDGER_COLS.length; c++) { h.push('<th>' + esc(LEDGER_COLS[c]) + '</th>'); }
    h.push('<th>操作</th></tr>');
    var nOk = 0;
    for (var i = 0; i < LEDGER.length; i++) {
      var r = LEDGER[i], code = String(r['代码'] || '');
      var ok = /^\d{6}$/.test(code);
      if (ok) { nOk += 1; }
      h.push('<tr data-idx="' + i + '"><td>' + i + '</td><td><code>' + esc(code) + '</code>'
        + (ok ? '' : ' <span class="pill bad">代码非法，会被跳过</span>') + '</td>');
      for (var c2 = 1; c2 < LEDGER_COLS.length; c2++) { h.push('<td>' + esc(r[LEDGER_COLS[c2]] || '') + '</td>'); }
      h.push('<td><button class="b b2" type="button" onclick="__holdEdit(' + i + ')">编辑</button> '
        + '<button class="b b2" type="button" onclick="__holdDel(' + i + ')">删除</button>'
        + '</td></tr>');
    }
    host.innerHTML = h.join('');
    var n = document.getElementById('__ledgernote');
    if (n) {
      n.textContent = '共 ' + LEDGER.length + ' 行，其中 ' + nOk + ' 条会被跟踪。'
        + (nOk < LEDGER.length ? '代码不是 6 位数字的行会被跳过。' : '')
        + '台账只存在你这台浏览器的本地存储里，不会上传到任何地方。';
    }
  }

  function holdingPriceReferenceHTML(code) {
    if (!/^(?:6\d{5}|[03]\d{5})$/.test(code)) { return '止盈情景仅支持沪深A股'; }
    var reference = MARKET_RESEARCH && MARKET_RESEARCH.priceReference(code);
    if (!reference || reference.loading) { return '止盈情景测算中…'; }
    var value = reference.value;
    if (reference.error) { return esc(reference.error); }
    if (!value || value.status !== 'ok') { return esc(value && value.errors.join('；') || '暂无止盈参考数据'); }
    if (!reference.fresh) { return '历史情景已过期，请更新后复核'; }
    var plan = reference.plan;
    if (!value.plan_available || !plan || plan.available !== true) {
      return '暂无有效向上止盈方案。20日情景 ¥' + dash(value.scenarios[0].price,2)
        + '；60日情景 ¥' + dash(value.scenarios[1].price,2) + '。'
        + esc((value.plan_errors || []).join('；') || plan && plan.text || '持仓数量或成本待核验');
    }
    return plan.stages.map(function (stage,i) {
      return '<div style="border-left:3px solid #2f6fed;background:#f3f7ff;padding:8px 10px;margin:6px 0">'
        + '<strong>' + (i ? '第二档：到 ¥' : '第一档：到 ¥') + dash(value.scenarios[i].price,2)
        + (i ? ' 卖完剩余' : ' 约卖一半') + '（' + stage.shares + '股）</strong>'
        + '<br><small>' + (i ? '60日止盈参考' : '20日止盈参考') + '；假设卖出后余 ' + stage.remaining
        + ' 股；扣费后净盈亏 ¥' + dash(stage.net,2) + '</small></div>';
    }).join('') + '<small>数据日 ' + esc(value.as_of) + '；仅情景参考，不自动卖出，不保证达价。</small>';
  }

  function renderLive() {
    var host = document.getElementById('__live');
    if (!host) { return; }
    var main = host.closest && host.closest('main');
    if (main) { main.style.maxWidth = 'none'; main.style.width = '100%'; }
    var p = withSummary(buildPayload());
    if (!LEDGER.length) { host.innerHTML = '<tr><td>先录入实际持仓，再补齐每股确认及资金资料。</td></tr>'; return; }
    var h = ['<tr><th>股票</th><th>现价</th><th>参考操作交易价／止损线</th><th>止盈参考价与分档动作</th><th>动作与触发条件</th><th>计划股数</th><th>本次估算可操作</th><th>操作后股数</th><th>操作后仓位</th><th>本次金额</th><th>手续费</th><th>预计到账</th><th>本次卖出净盈亏</th></tr>'];
    p.rows.forEach(function (r) {
      var d = r.policy, op = d.proposal;
      var operationPrice = op.side === 'buy' || op.side === 'sell' ? r.price : null;
      h.push('<tr><td><code>' + esc(r.code) + '</code><br>' + esc(r.name)
        + '<br><button type="button" onclick="__holdingSelect(\'' + esc(r.code) + '\')">复核计划</button>'
        + '<br><button type="button" data-reference-code="' + esc(r.code) + '">查看止盈依据</button><p class="small">持有 ' + (r.shares === null ? '待核验' : r.shares + '股') + '</p></td>'
        + '<td><b data-q="' + esc(r.code) + '.price" data-nd="2">' + dash(r.price, 2) + '</b>'
        + '<p class="small" style="white-space:normal;min-width:120px">报价时间 <span data-q="' + esc(r.code) + '.quote_ts" data-kind="text">' + esc(d.quote_at || '待报价') + '</span></p></td>'
        + '<td style="white-space:normal;min-width:170px">' + (operationPrice === null ? '尚无已确认交易动作' : (op.side === 'buy' ? '加仓测算价 ¥' : '卖出测算价 ¥') + '<b data-q="' + esc(r.code) + '.operation_price" data-nd="2">' + dash(operationPrice,2) + '</b>')
        + '<p class="small">以当前有效报价估算，非挂单或保证成交价。</p><p>10%净亏触发参考 ¥' + dash(d.stops.position10,2)
        + '</p><p>累计5%亏损触发参考 ' + (d.stops.capital5 === null ? '待填资金与已实现盈亏' : '¥' + dash(d.stops.capital5,2)) + '</p></td>'
        + '<td style="white-space:normal;min-width:260px;max-width:340px">' + holdingPriceReferenceHTML(r.code) + '</td>'
        + '<td><span class="pill ' + (TONE[r.action] || 'mid') + '">' + esc(r.action) + '</span>'
        + '<p class="small" style="white-space:normal;min-width:220px;max-width:320px">' + esc(r.coverage_note) + (r.action === '持有观察' ? '；本次无交易' : r.action === '历史风险待确认' ? '；旧人工记录需重新确认，未生成操作计划' : '') + '</p><details><summary>规则与待补资料</summary><p class="small" style="min-width:220px;max-width:320px;white-space:normal" data-q="' + esc(r.code) + '.decision_note" data-kind="text">' + esc(r.decision_note) + '</p></details></td>'
        + '<td>' + (op.desired_shares === null ? (r.shares === null ? '股数待补录' : '未生成操作计划') : op.desired_shares + ' 股') + '</td>'
        + '<td>' + (op.shares === null ? '未生成操作计划' : op.shares + ' 股') + '</td>'
        + '<td data-q="' + esc(r.code) + '.afterShares" data-nd="0">' + dash(r.afterShares, 0) + '</td>'
        + '<td data-q="' + esc(r.code) + '.afterWeight" data-nd="2" data-suffix="%">' + (r.afterWeight === null ? '待填资产基准' : dash(r.afterWeight, 2) + '%') + '</td>'
        + '<td data-q="' + esc(r.code) + '.operationAmount" data-nd="2">' + dash(r.operationAmount, 2) + '</td>'
        + '<td data-q="' + esc(r.code) + '.operationFee" data-nd="2">' + dash(r.operationFee, 2) + '</td>'
        + '<td data-q="' + esc(r.code) + '.netIn" data-nd="2">' + dash(r.netIn, 2) + '</td>'
        + '<td data-q="' + esc(r.code) + '.net_profit" data-nd="2">' + (r.net_profit === null ? '不涉及卖出或待核验' : dash(r.net_profit, 2)) + '</td></tr>');
    });
    host.innerHTML = h.join('');
  }

  // 台账变化（录入/删除/导入/打勾加入）→ 重画表格骨架，再让 apply() 填数字。
  // 顺手立刻催一次行情：不然刚录入完最多要等 15 秒才看到价格。
  window.__renderAll = function () {
    refreshHoldingPolicy();
    if (HOLDING_POLICY) { HOLDING_POLICY.render(); }
    var p = withSummary(buildPayload());
    LAST_SIG = structSig(p);
    renderLedger(); renderLive(); renderKpi();
    apply(p);
    scheduleComparison();
    tickSoon();
  };

  W.__holdingSelect = function (code) {
    refreshHoldingPolicy();
    if (HOLDING_POLICY) { HOLDING_POLICY.select(code); }
    var section = HAS_DOM && document.getElementById('__holding-policy');
    if (section && section.scrollIntoView) { section.scrollIntoView({ block: 'start', behavior: 'smooth' }); }
  };

  /* --------------------------------------------------- KPI 卡片（/ 与 /my） */
  function kpiCard(label, value, note, qkey, cls, nd, suffix) {
    var attr = qkey ? (' data-q="' + qkey + '" data-nd="' + (nd == null ? 2 : nd) + '"'
      + (suffix ? ' data-suffix="' + suffix + '"' : '')) : '';
    return '<div class="card"><div class="kv"><b>' + esc(label) + '</b>'
      + '<span class="muted small">' + esc(note) + '</span></div>'
      + '<div class="big' + (cls || '') + '"' + attr + '>' + esc(value) + '</div></div>';
  }

  function renderKpi() {
    var host = document.getElementById('__kpi');
    if (!host) { return; }
    var p = withSummary(buildPayload());
    var s = p.summaryRows;
    var live = LEDGER.length > 0;
    var nPx = s['有现价只数'] || 0;
    var wait = nPx ? null : '待报价';
    function money(key, nd) {
      if (!live) { return '—'; }
      if (!nPx) { return wait; }
      return dash(s[key], nd);
    }
    var pnl = (live && nPx) ? s['总浮动盈亏'] : null;
    var pcls = (pnl !== null && pnl >= 0) ? ' v-good' : ' v-bad';
    var cards = [
      kpiCard('持仓只数', live ? String(s['持仓只数']) : '0', '', '', '', 0),
      kpiCard('总成本（含费）', money('总成本(含费)'), '', '', '', 2),
      kpiCard('总市值', money('总市值'), (live && nPx) ? '实时' : '', live && nPx ? 'summary.mv' : '', '', 2),
      kpiCard('浮动盈亏', money('总浮动盈亏'), '', live && nPx ? 'summary.pnl' : '', pcls, 2),
      kpiCard('浮动盈亏%', (live && nPx && s['总浮动盈亏%'] !== null) ? fmtMoney(s['总浮动盈亏%']) : '—', '',
        live && nPx ? 'summary.pnl_pct' : '', '', 2, '%'),
      kpiCard('需要动手', live ? String(s['需要动手'] || 0) : '—',
        live ? ('留意 ' + (s['留意'] || 0) + ' 只') : '', '', '', 0)
    ];
    host.innerHTML = cards.join('');
  }

  /* ----------------------------------------- 持仓 vs 四等分 ETF 收益对比 */
  var HISTORY = {};
  var COMPARE_SIG = '';
  var COMPARE_BUSY = false;

  function historyUrl(code) {
    return 'https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param='
      + encodeURIComponent(txSym(code) + ',week,,,1000,qfq');
  }

  function parseHistory(payload, code) {
    var bag = payload && payload.data && payload.data[txSym(code)];
    if (!bag) { return []; }
    var raw = bag.qfqweek || bag.week || bag.qfqday || bag.day || [];
    var out = [];
    for (var i = 0; i < raw.length; i++) {
      var px = Number(raw[i] && raw[i][2]);
      var dt = String(raw[i] && raw[i][0] || '').slice(0, 10);
      if (/^\d{4}-\d{2}-\d{2}$/.test(dt) && isFinite(px) && px > 0) { out.push([dt, px]); }
    }
    return out;
  }

  function fetchHistory(code) {
    if (HISTORY[code]) { return HISTORY[code]; }
    HISTORY[code] = fetch(historyUrl(code), { cache: 'no-store' })
      .then(function (r) { if (!r.ok) { throw new Error('HTTP ' + r.status); } return r.json(); })
      .then(function (o) { return parseHistory(o, code); })
      .catch(function () { return []; });
    return HISTORY[code];
  }

  function pointOnOrAfter(prices, date) {
    for (var i = 0; i < prices.length; i++) { if (prices[i][0] >= date) { return prices[i]; } }
    return null;
  }

  function etfBuy(state, price, lotSize) {
    if (!(price > 0) || !(state.cash > 0)) { return; }
    var shares = Math.floor(state.cash / price / lotSize) * lotSize;
    while (shares > 0 && shares * price + commission(shares * price) > state.cash + 0.00001) {
      shares -= lotSize;
    }
    if (shares <= 0) { return; }
    var amount = shares * price;
    state.cash -= amount + commission(amount);
    state.shares += shares;
  }

  function comparisonData(ledger, histories, benchmark) {
    var ins = (benchmark && benchmark.instruments) || [];
    if (ins.length !== 4) { return { error: '四只 ETF 的历史行情不完整，请重新发布网站后再试。' }; }
    var lots = [], total = 0;
    for (var i = 0; i < ledger.length; i++) {
      var h = ledger[i], buy = Number(h['买入价']), shares = Number(h['股数']);
      var date = String(h['买入日期'] || '').slice(0, 10), code = String(h['代码'] || '');
      if (!(buy > 0) || !(shares > 0) || !/^\d{4}-\d{2}-\d{2}$/.test(date)) { continue; }
      var cost = buy * shares + buyFees(buy * shares);
      lots.push({ code: code, date: date, buy: buy, shares: shares, cost: cost });
      total += cost;
    }
    if (!lots.length) { return { error: '至少需要一笔填了买入日期、买入价和股数的持仓。' }; }
    lots.sort(function (a, b) { return a.date < b.date ? -1 : (a.date > b.date ? 1 : 0); });

    var dateSet = {};
    for (var j = 0; j < ins.length; j++) {
      var bp = ins[j].prices || [];
      for (var k = 0; k < bp.length; k++) { if (bp[k][0] >= lots[0].date) { dateSet[bp[k][0]] = 1; } }
    }
    var dates = Object.keys(dateSet).sort();
    if (!dates.length) { return { error: '你的买入日期晚于基准行情日期，请更新网站数据。' }; }

    var personalLots = [], missed = 0;
    for (var l = 0; l < lots.length; l++) {
      var hp = histories[lots[l].code] || [];
      var anchor = pointOnOrAfter(hp, lots[l].date);
      if (!anchor) { missed += 1; continue; }
      personalLots.push({ lot: lots[l], prices: hp, anchorDate: anchor[0],
        anchor: anchor[1], cursor: -1, price: NaN });
    }

    var states = [], cursors = [];
    for (var s = 0; s < 4; s++) { states.push({ cash: 0, shares: 0, price: NaN }); cursors.push(-1); }
    var nextFlow = 0, contributed = 0, lotSize = Number(benchmark.lot_size) || 100;
    var series = [{ label: '我的持仓', color: '#e5e7eb', points: [] }];
    for (var z = 0; z < ins.length; z++) {
      series.push({ label: ins[z].label, color: ins[z].color, points: [] });
    }
    series.push({ label: '四等分组合', color: '#a78bfa', points: [] });

    for (var d = 0; d < dates.length; d++) {
      var day = dates[d];
      while (nextFlow < lots.length && lots[nextFlow].date <= day) {
        contributed += lots[nextFlow].cost;
        for (var a = 0; a < 4; a++) { states[a].cash += lots[nextFlow].cost / 4; }
        nextFlow += 1;
      }
      for (var x = 0; x < 4; x++) {
        var xp = ins[x].prices || [];
        while (cursors[x] + 1 < xp.length && xp[cursors[x] + 1][0] <= day) {
          cursors[x] += 1; states[x].price = Number(xp[cursors[x]][1]);
        }
        etfBuy(states[x], states[x].price, lotSize);
      }
      if (!(contributed > 0)) { continue; }

      var actualValue = 0, actualInvested = 0;
      for (var p = 0; p < personalLots.length; p++) {
        var pl = personalLots[p], pp = pl.prices;
        while (pl.cursor + 1 < pp.length && pp[pl.cursor + 1][0] <= day) {
          pl.cursor += 1; pl.price = Number(pp[pl.cursor][1]);
        }
        if (pl.anchorDate <= day && isFinite(pl.price) && pl.price > 0) {
          var gross = pl.lot.buy * pl.lot.shares * (pl.price / pl.anchor);
          actualValue += gross - sellFees(gross);
          actualInvested += pl.lot.cost;
        }
      }
      if (actualInvested > 0) {
        series[0].points.push([day, (actualValue / actualInvested - 1) * 100]);
      }

      var combined = 0;
      for (var q = 0; q < 4; q++) {
        var market = (states[q].shares > 0 && isFinite(states[q].price))
          ? states[q].shares * states[q].price : 0;
        var value = states[q].cash + market - (market > 0 ? commission(market) : 0);
        combined += value;
        series[q + 1].points.push([day, (value / (contributed / 4) - 1) * 100]);
      }
      series[5].points.push([day, (combined / contributed - 1) * 100]);
    }

    var summaries = [];
    for (var si = 0; si < series.length; si++) {
      var pts = series[si].points, last = pts.length ? pts[pts.length - 1][1] : null;
      summaries.push({ label: series[si].label, color: series[si].color, returnPct: last });
    }
    return { series: series, summaries: summaries, invested: total, missed: missed,
      start: dates[0], end: dates[dates.length - 1] };
  }

  function downsample(points, max) {
    if (points.length <= max) { return points; }
    var out = [], step = (points.length - 1) / (max - 1);
    for (var i = 0; i < max; i++) { out.push(points[Math.round(i * step)]); }
    return out;
  }

  function renderComparison(result) {
    var host = document.getElementById('__compare');
    if (!host) { return; }
    if (result.error) { host.innerHTML = '<p class="muted small">' + esc(result.error) + '</p>'; return; }
    var all = [], minT = Infinity, maxT = -Infinity, minY = 0, maxY = 0;
    for (var i = 0; i < result.series.length; i++) {
      var pts = downsample(result.series[i].points, 240), arr = [];
      for (var j = 0; j < pts.length; j++) {
        var t = Date.parse(pts[j][0] + 'T00:00:00Z'), y = Number(pts[j][1]);
        if (!isFinite(t) || !isFinite(y)) { continue; }
        arr.push([t, y]); minT = Math.min(minT, t); maxT = Math.max(maxT, t);
        minY = Math.min(minY, y); maxY = Math.max(maxY, y);
      }
      all.push(arr);
    }
    if (!(maxT > minT)) { host.innerHTML = '<p class="muted small">可用历史点不足，暂时无法画图。</p>'; return; }
    if (maxY - minY < 1) { maxY += 0.5; minY -= 0.5; }
    var w = 920, h = 390, left = 66, right = 18, top = 20, bottom = 44;
    function xx(t) { return left + (t - minT) / (maxT - minT) * (w - left - right); }
    function yy(v) { return top + (maxY - v) / (maxY - minY) * (h - top - bottom); }
    var svg = ['<svg class="compare-chart" viewBox="0 0 ' + w + ' ' + h + '" role="img" aria-label="收益率折线图">'];
    for (var gy = 0; gy <= 4; gy++) {
      var val = maxY - (maxY - minY) * gy / 4, py = yy(val);
      svg.push('<line x1="' + left + '" y1="' + py.toFixed(1) + '" x2="' + (w - right) + '" y2="' + py.toFixed(1) + '" stroke="#263244" stroke-width="1"/>');
      svg.push('<text x="' + (left - 8) + '" y="' + (py + 4).toFixed(1) + '" text-anchor="end" fill="#9ca3af" font-size="11">' + val.toFixed(1) + '%</text>');
    }
    for (var si = 0; si < all.length; si++) {
      var coords = all[si].map(function (p) { return xx(p[0]).toFixed(1) + ',' + yy(p[1]).toFixed(1); }).join(' ');
      svg.push('<polyline points="' + coords + '" fill="none" stroke="' + result.series[si].color
        + '" stroke-width="' + (si === 0 || si === 5 ? 2.8 : 1.7) + '" opacity="' + (si === 0 || si === 5 ? 1 : 0.78) + '"/>');
    }
    var zeroY = yy(0);
    if (zeroY >= top && zeroY <= h - bottom) {
      svg.push('<line x1="' + left + '" y1="' + zeroY.toFixed(1) + '" x2="' + (w - right) + '" y2="' + zeroY.toFixed(1) + '" stroke="#6b7280" stroke-dasharray="5 4"/>');
    }
    svg.push('<text x="' + left + '" y="' + (h - 12) + '" fill="#9ca3af" font-size="11">' + esc(result.start) + '</text>');
    svg.push('<text x="' + (w - right) + '" y="' + (h - 12) + '" text-anchor="end" fill="#9ca3af" font-size="11">' + esc(result.end) + '</text></svg>');
    var legend = ['<div class="compare-legend">'];
    for (var lg = 0; lg < result.series.length; lg++) {
      legend.push('<span><i style="background:' + result.series[lg].color + '"></i>' + esc(result.series[lg].label) + '</span>');
    }
    legend.push('</div>');
    var rows = ['<div class="scroll compare-summary"><table><tr><th>方案</th><th class="num">期末收益率</th></tr>'];
    for (var sm = 0; sm < result.summaries.length; sm++) {
      var rv = result.summaries[sm].returnPct;
      rows.push('<tr><td><span style="color:' + result.summaries[sm].color + '">●</span> '
        + esc(result.summaries[sm].label) + '</td><td class="num ' + (rv >= 0 ? 'v-good' : 'v-bad') + '">'
        + (rv === null ? '—' : ((rv >= 0 ? '+' : '') + rv.toFixed(2) + '%')) + '</td></tr>');
    }
    rows.push('</table></div>');
    var note = '<p class="compare-note">投入金额按你的台账合计：<b>¥' + fmtMoney(result.invested) + '</b>。'
      + '每笔现金流在对应日期同步四等分；ETF 按 100 份整手买入，零头保留现金。'
      + esc(BENCHMARKS.fee_note || '')
      + '“我的持仓”使用腾讯前复权周线按买入日锚定，并按当前股票费率模拟期末卖出。'
      + (result.missed ? ('有 ' + result.missed + ' 笔缺少历史行情，未纳入“我的持仓”曲线。') : '')
      + '标普500与纳指使用境内 ETF 代理，包含汇率、溢折价及跟踪误差，不等同于指数本身。</p>';
    host.innerHTML = legend.join('') + svg.join('') + rows.join('') + note;
  }

  function scheduleComparison() {
    var host = document.getElementById('__compare');
    if (!host || COMPARE_BUSY) { return; }
    var sig = JSON.stringify(LEDGER.map(function (r) {
      return [r['代码'], r['买入日期'], r['买入价'], r['股数']];
    }));
    if (sig === COMPARE_SIG) { return; }
    COMPARE_SIG = sig;
    if (!LEDGER.length) { renderComparison({ error: '录入持仓后，这里会按相同投入日期和金额自动生成对比。' }); return; }
    var codes = [], seen = {};
    for (var i = 0; i < LEDGER.length; i++) {
      var code = String(LEDGER[i]['代码'] || '');
      if (/^\d{6}$/.test(code) && !seen[code]) { seen[code] = 1; codes.push(code); }
    }
    host.innerHTML = '<p class="muted small">正在获取 ' + codes.length + ' 只持仓的历史周线并计算…</p>';
    COMPARE_BUSY = true;
    Promise.all(codes.map(function (c) { return fetchHistory(c).then(function (p) { return [c, p]; }); }))
      .then(function (pairs) {
        var histories = {};
        for (var j = 0; j < pairs.length; j++) { histories[pairs[j][0]] = pairs[j][1]; }
        renderComparison(comparisonData(LEDGER, histories, BENCHMARKS));
      })
      .catch(function (e) { renderComparison({ error: '历史行情获取失败：' + String(e && e.message || e) }); })
      .then(function () { COMPARE_BUSY = false; });
  }

  /* ------------------------------------------------------------- 表单 */
  function el(id) { return document.getElementById(id); }

  window.__holdClear = function () {
    ['f_idx', 'f_code', 'f_name', 'f_price', 'f_shares', 'f_note'].forEach(function (k) {
      if (el(k)) { el(k).value = ''; }
    });
    if (el('f_date')) { el('f_date').value = today(); }
    if (el('f_msg')) { el('f_msg').textContent = ''; }
  };

  function today() {
    var d = new Date();
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }

  function closeHoldingDialog() {
    if (HOLD_BUSY) { return; }
    if (HOLD_DIALOG) {
      var previous = HOLD_DIALOG._previousFocus;
      HOLD_DIALOG.remove(); HOLD_DIALOG = null;
      if (previous && previous.isConnected && previous.focus) { previous.focus(); }
      else if (el('f_code')) { el('f_code').focus(); }
    }
  }
  function holdingDialog(i, deleting) {
    if (!requireAccount() || HOLD_BUSY || !LEDGER[i]) { return; }
    closeHoldingDialog();
    var snapshot = JSON.stringify(LEDGER), row = LEDGER[i];
    var dialog = document.createElement('dialog'); HOLD_DIALOG = dialog;
    dialog._previousFocus = document.activeElement;
    dialog.setAttribute('aria-labelledby', '__holdtitle');
    dialog.style.cssText = 'max-width:520px;width:calc(100% - 40px);border:1px solid #ccd5df;border-radius:12px;padding:24px;color:#172b40';
    dialog.innerHTML = '<h2 id="__holdtitle">' + (deleting ? '确认删除持仓' : '编辑持仓') + '</h2><p>'
      + esc(row['代码']) + ' ' + esc(row['名称']) + ' · ' + esc(row['买入日期']) + ' · 买入价 ' + esc(row['买入价'])
      + ' · 股数 ' + esc(row['股数']) + '</p>';
    var inputs = {};
    if (!deleting) { LEDGER_COLS.forEach(function (key) {
      var label = document.createElement('label'), input = document.createElement('input');
      label.textContent = key + ' '; input.value = row[key] || '';
      input.setAttribute('aria-label', key); input.style.cssText = 'display:block;width:100%;margin:6px 0 12px;box-sizing:border-box';
      if (key === '买入日期') { input.type = 'date'; }
      label.appendChild(input); dialog.appendChild(label); inputs[key] = input;
    }); }
    var msg = document.createElement('p'); msg.setAttribute('role', 'status'); dialog.appendChild(msg);
    var cancel = document.createElement('button'); cancel.type = 'button'; cancel.textContent = '取消'; cancel.onclick = closeHoldingDialog;
    var submit = document.createElement('button'); submit.type = 'button'; submit.textContent = deleting ? '确认删除' : '保存修改';
    submit.onclick = function () {
      if (HOLD_BUSY) { return; }
      if (JSON.stringify(LEDGER) !== snapshot) { msg.textContent = '持仓已发生变化，请取消并重新打开。'; return; }
      var rows = LEDGER.slice();
      if (deleting) { rows.splice(i, 1); }
      else {
        var draft = {}; LEDGER_COLS.forEach(function (k) { draft[k] = inputs[k].value.trim(); });
        draft['代码'] = cleanCode(draft['代码']);
        var error = holdingError(draft); if (error) { msg.textContent = error; return; }
        rows[i] = draft;
      }
      commitLedger(rows, function () { closeHoldingDialog(); window.__toast(deleting ? '已删除持仓' : '已保存修改'); }, msg);
    };
    dialog.appendChild(cancel); dialog.appendChild(submit); document.body.appendChild(dialog);
    dialog.addEventListener('cancel', function (event) { event.preventDefault(); closeHoldingDialog(); });
    dialog.showModal(); (deleting ? cancel : inputs['代码']).focus();
  }
  function holdingError(row) {
    if (!/^\d{6}$/.test(row['代码'])) { return '代码必须是 6 位数字。'; }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(row['买入日期'])) { return '请填写买入日期。'; }
    if (!isFinite(Number(row['买入价'])) || Number(row['买入价']) <= 0) { return '买入价必须大于零。'; }
    if (!Number.isSafeInteger(Number(row['股数'])) || Number(row['股数']) <= 0) { return '股数必须是正整数。'; }
    if (row['名称'].length > 100 || row['备注'].length > 1000) { return '名称或备注过长。'; }
    return '';
  }
  window.__holdEdit = function (i) { holdingDialog(i, false); };
  window.__holdDel = function (i) { holdingDialog(i, true); };
  window.__holdSave = function () {
    if (!requireAccount() || HOLD_BUSY) { return; }
    var code = cleanCode(el('f_code').value), row = {
      '代码': code, '名称': el('f_name').value.trim() || (ENTRIES[code] && ENTRIES[code].name) || '',
      '买入日期': el('f_date').value || '', '买入价': el('f_price').value.trim(),
      '股数': el('f_shares').value.trim(), '备注': el('f_note').value.trim()
    };
    var error = holdingError(row); if (error) { el('f_msg').textContent = error; return; }
    var rows = LEDGER.slice(), how = upsert(row, rows);
    return commitLedger(rows, function () {
      el('f_msg').textContent = how === 'upsert' ? '已覆盖同一笔（代码+日期+价都相同）。' : '已新增一笔。';
      window.__toast('已保存持仓');
    }, el('f_msg'));
  };

  /* ------------------------------------------- 导入 / 导出 / 清空（本地） */
  window.__holdExport = function () {
    var lines = ['代码,名称,买入日期,买入价,股数,备注'];
    for (var i = 0; i < LEDGER.length; i++) {
      lines.push(LEDGER_COLS.map(function (c) {
        var v = String(LEDGER[i][c] == null ? '' : LEDGER[i][c]);
        return /[",\n]/.test(v) ? ('"' + v.replace(/"/g, '""') + '"') : v;
      }).join(','));
    }
    var blob = new Blob(['\ufeff' + lines.join('\r\n') + '\r\n'], { type: 'text/csv;charset=utf-8' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'holdings.csv';
    document.body.appendChild(a); a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 500);
    window.__toast('已导出 ' + LEDGER.length + ' 行，存到你电脑的下载文件夹');
  };

  function parseCsv(text) {
    text = String(text).replace(/^\ufeff/, '');
    var rows = [], row = [], cur = '', q = false;
    for (var i = 0; i < text.length; i++) {
      var ch = text[i];
      if (q) {
        if (ch === '"') { if (text[i + 1] === '"') { cur += '"'; i += 1; } else { q = false; } }
        else { cur += ch; }
      } else if (ch === '"') { q = true; }
      else if (ch === ',') { row.push(cur); cur = ''; }
      else if (ch === '\n') { row.push(cur); rows.push(row); row = []; cur = ''; }
      else if (ch !== '\r') { cur += ch; }
    }
    if (cur !== '' || row.length) { row.push(cur); rows.push(row); }
    return rows.filter(function (r) { return r.some(function (x) { return String(x).trim() !== ''; }); });
  }

  window.__holdImport = function () {
    if (HOLD_BUSY) { return; }
    var candidate = LEDGER.slice();
    var box = el('f_import');
    if (!box) { return; }
    var rows = parseCsv(box.value || '');
    if (!rows.length) { window.__toast('没读到内容：把 holdings.csv 里的行粘进来'); return; }
    var head = rows[0].map(function (x) { return String(x).trim(); });
    var idx = {};
    LEDGER_COLS.forEach(function (c) { idx[c] = head.indexOf(c); });
    if (idx['代码'] < 0) { window.__toast('第一行得是表头，且要有「代码」这一列'); return; }
    var added = 0, bad = 0;
    for (var i = 1; i < rows.length; i++) {
      var r = rows[i], code = cleanCode(r[idx['代码']]);
      if (!/^\d{6}$/.test(code)) { bad += 1; continue; }
      var o = {};
      LEDGER_COLS.forEach(function (c) { o[c] = idx[c] >= 0 ? String(r[idx[c]] == null ? '' : r[idx[c]]).trim() : ''; });
      o['代码'] = code;
      upsert(o, candidate); added += 1;
    }
    return commitLedger(candidate, function () {
      box.value = ''; window.__toast('导入完成：' + added + ' 行，跳过 ' + bad + ' 行');
    });
  };

  window.__holdWipe = function () {
    if (HOLD_BUSY) { return; }
    if (!confirm('确认清空这台浏览器里存的全部持仓？（导出一份就不会丢）')) { return; }
    return commitLedger([], function () { window.__toast('已清空本地台账'); });
  };

  window.__pickAdd = function () {
    if (HOLD_BUSY) { return; }
    var candidate = LEDGER.slice();
    var drafts = closePickDrafts();
    var trs = document.querySelectorAll('tr[data-pick]');
    var date = el('__pdate') ? el('__pdate').value : today();
    var note = el('__pnote') ? el('__pnote').value : '';
    var n = 0;
    for (var i = 0; i < (drafts ? drafts.length : trs.length); i++) {
      if (drafts) {
        var draft = drafts[i];
        var draftRow = { '代码': cleanCode(draft.code), '名称': draft.name, '买入日期': date,
          '买入价': String(draft.price || '').trim(), '股数': String(draft.shares || '').trim(), '备注': note };
        if (!/^\d{6}$/.test(draftRow['代码'])) { continue; }
        upsert(draftRow, candidate); n += 1; continue;
      }
      var cb = trs[i].querySelector('input[type=checkbox]');
      if (!cb || !cb.checked) { continue; }
      var code = trs[i].getAttribute('data-pick');
      var o = {
        '代码': cleanCode(code), '名称': trs[i].getAttribute('data-name') || '',
        '买入日期': date,
        '买入价': (trs[i].querySelector('input.ip').value || '').trim(),
        '股数': (trs[i].querySelector('input.is').value || '').trim(),
        '备注': note
      };
      if (!/^\d{6}$/.test(o['代码'])) { continue; }
      upsert(o, candidate); n += 1;
    }
    if (!n) { window.__toast('先勾选至少一只股票'); return; }
    return commitLedger(candidate, function () { window.__toast('已加入 ' + n + ' 笔'); location.href = 'my.html'; });
  };

  /* ------------------------------------------------------------- 主循环 */
  var BUSY = false;
  var TIMER = null;
  var LAST_SIG = '';

  // 只用一个定时器。原来 tick() 末尾无条件 setTimeout(tick)，再手动催一次就会
  // 变成两条自调度链，每个周期抓两次行情——所以统一走 schedule()。
  function schedule(ms) {
    if (TIMER) { clearTimeout(TIMER); }
    TIMER = setTimeout(tick, ms);
  }
  function tickSoon() { schedule(50); }

  // 「骨架」指纹：行数 / 每行的代码与股数 / 动作 / 有没有现价 / 有几行有现价。
  // 只要它没变，就**只调 apply() 就地改数字**，不重画表格——
  // 重画会把闪色动画和用户选中的文字都冲掉，而且白费力气。
  function structSig(p) {
    var parts = [LEDGER.length, (p.summaryRows && p.summaryRows['有现价只数']) || 0];
    for (var i = 0; i < p.rows.length; i++) {
      var r = p.rows[i];
      parts.push(r.code, r.shares, r.action, r.level, r.price === null ? 0 : 1, r.buyShares, r.sellShares, r.afterShares);
    }
    return parts.join('|');
  }

  function tick() {
    TIMER = null;
    renderDataFreshness();
    if (BUSY || document.hidden) { schedule(IV); return; }
    refreshBuildState();
    renderPickFinancials();
    BUSY = true;
    loadCloseScores(false);
    refreshInvestment();
    refreshMarketResearch();
    refreshHoldingPolicy();
    QUOTE_FRESHNESS.lastAttempt = Date.now(); renderDataFreshness();
    fetchQuotes(wantedCodes(), function (q, err) {
      QUOTES = q; receivedFreshnessQuotes(q, err);
      if (HOLDING_POLICY) { HOLDING_POLICY.render(); }
      var p = withSummary(buildPayload(err));
      var sig = structSig(p);
      apply(p);
      renderStaticFinancialAlerts();
      if (sig !== LAST_SIG) {          // 结构变了才重画（例如「待报价」变成有价）
        LAST_SIG = sig;
        renderLedger(); renderLive(); renderKpi();
      }
      BUSY = false;
      schedule(IV);
    });
  }

  function refreshBuildState() {
    var bs = document.getElementById('__buildstate');
    if (!bs) { return; }
    if (CLOSE.state.attempted) {
      bs.textContent = CLOSE.state.snapshot ? '收盘评分 · ' + CLOSE.state.snapshot.score_date + (CLOSE.isCurrent() ? ' · 最近合格收盘' : ' · 更新延迟，保留历史结果') : '收盘评分尚未发布';
      if (CLOSE.state.error) { bs.textContent += ' · ' + CLOSE.state.error; }
      return;
    }
    bs.textContent = (publicScoreFresh(Date.now()) ? '' : '⚠️ 评分待新行情核验；')
      + '评分生成于 ' + (SITE.built_at || '—')
      + '；行情报价 ' + (SITE.quote_at || '—') + '（北京时间）';
  }

  function checkPublishedScore() {
    var active = document.activeElement;
    if (document.hidden || (active && /^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName))) {
      setTimeout(checkPublishedScore, 60000);
      return;
    }
    var script = document.createElement('script');
    script.src = 'site.js?poll=' + Math.floor(Date.now() / 300000);
    script.onload = function () {
      script.remove();
      var latest = window.__SITE__ || {};
      if (latest.built_at && latest.built_at !== SITE.built_at) {
        var key = 'touzi_last_score_reload';
        try {
          if (sessionStorage.getItem(key) === latest.built_at) {
            var notice = document.getElementById('__buildstate');
            if (notice) { notice.textContent = '发现新评分，请手动刷新页面'; }
            return;
          }
          sessionStorage.setItem(key, latest.built_at);
        } catch (e) {
          var fallback = document.getElementById('__buildstate');
          if (fallback) { fallback.textContent = '发现新评分，请手动刷新页面'; }
          return;
        }
        window.location.reload();
        return;
      }
      window.__SITE__ = SITE;
      // 收盘快照在唯一行情调度链中检查，不再用site.js轮询触发整页重载。
    };
    script.onerror = function () {
      script.remove();
      window.__SITE__ = SITE;
      setTimeout(checkPublishedScore, 300000);
    };
    document.head.appendChild(script);
  }

  /* ------------------------------ 公共企业财务详情：只展示后端判定 */
  // 静态站仅对本浏览器台账提醒；公开财报快照过期时保留旧提醒并标记待核验。
  var FINANCIAL_ALERTS = {};
  function renderStaticFinancialAlerts() {
    if (!HAS_DOM || document.hidden) { return; }
    var main = document.querySelector('main'); if (!main) { return; }
    var host = document.getElementById('__staticfinancialalerts');
    if (!host) { host = document.createElement('section'); host.id = '__staticfinancialalerts'; host.className = 'card'; main.appendChild(host); }
    var next = {}, changed = [], seen = {};
    LEDGER.forEach(function (h) {
      var code = h['代码']; if (seen[code]) { return; } seen[code] = true;
      var e = ENTRIES[code], snap = e && e.sell_snapshot, old = FINANCIAL_ALERTS[code];
      var valid = publicScoreFresh(Date.now()) && e && e.financial_capability && snap && Array.isArray(snap.financial_missing);
      var checks = valid ? (e.sell_checks || []).filter(function (c) {
        return /^(sell_debt_equity|sell_equity_nonpositive|sell_capex_to_profit|sell_annual_loss|sell_cumulative_loss)$/.test(c.key) && c.known && c.hit;
      }) : [];
      var complete = valid && !snap.financial_missing.length;
      var keys = checks.map(function (c) { return c.key; }).sort(), reasons = checks.map(function (c) { return c.label; });
      if (old && !complete) { keys = Array.from(new Set(keys.concat(old.keys))).sort(); reasons = Array.from(new Set(reasons.concat(old.reasons))); }
      if (reasons.length) {
        next[code] = { keys: keys, reasons: reasons, pending: !complete, name: h['名称'] || '' };
        if (checks.length && (!old || old.keys.join('|') !== keys.join('|'))) { changed.push(code + '：财务预警、提示复核'); }
      }
    });
    FINANCIAL_ALERTS = next;
    host.innerHTML = Object.keys(next).length ? '<h3>财务预警、提示复核</h3>' + Object.keys(next).map(function (code) {
      var a = next[code]; return '<p><strong>' + esc(code + ' ' + a.name) + (a.pending ? '（上次触发，当前待核验）' : '')
        + '</strong>：' + esc(a.reasons.join('；')) + '</p>';
    }).join('') + '<p class="small muted">财报为发布快照；仅网页可见时检查，关闭后不提醒。财务预警不直接给出减仓或清仓建议。</p>' : '';
    host.hidden = !Object.keys(next).length;
    if (changed.length && window.__toast) { window.__toast(changed.join('；')); }
  }

  function financialNumber(value, factor, suffix) {
    return typeof value === 'number' && isFinite(value) ? (value * factor).toFixed(2) + (suffix || '') : '暂无数据';
  }
  function financialCoverageHTML() {
    var coverage = CLOSE.state.snapshot && CLOSE.state.snapshot.financial_coverage || financialCoverage(ENTRIES), labels = {debt_equity:'债务股权比率',capex_to_profit:'五年资本开支比例',annual_net_profit:'年度净利润',cumulative_net_profit:'五年累计净利润'};
    var html = '<details data-financial-detail="coverage"><summary>本页财报覆盖：' + coverage.total + '只股票（当前评分集合，并非全市场）</summary>';
    html += '<p>报告/指标总体状态：已核验 ' + (coverage.reports.ok || 0) + '只，部分数据 ' + (coverage.reports.partial || 0)
      + '只，数据不足 ' + (coverage.reports.missing || 0) + '只，旧数据 ' + (coverage.reports.stale || 0)
      + '只，异常或无效 ' + (coverage.reports.invalid || 0) + '只，行业不适用 ' + (coverage.reports.not_applicable || 0)
      + '只；质量子项全部可用 ' + coverage.quality.full + '只、部分可用 ' + coverage.quality.partial + '只、全部缺失 '
      + coverage.quality.missing + '只。已核验不代表所有展示字段完整。</p>';
    html += '<div class="table-wrap"><table><thead><tr><th>指标</th><th>可用</th><th>缺失/待核验</th><th>行业不适用</th><th>异常/不可计算</th><th>旧数据</th></tr></thead><tbody>';
    Object.keys(labels).forEach(function (key) { var item = coverage.metrics[key] || {};
      html += '<tr><th>' + labels[key] + '</th><td>' + (item.ok || 0) + '</td><td>' + ((item.missing || 0)+(item.partial || 0))
        + '</td><td>' + (item.not_applicable || 0) + '</td><td>' + (item.invalid || 0) + '</td><td>' + (item.stale || 0) + '</td></tr>'; });
    html += '</tbody></table></div><p>行业归属缺失 ' + coverage.reasons.industry_unknown + '只（可能已有财报金额，但通用阈值适用性无法确认）；年度基础金额不完整 '
      + coverage.reasons.amounts_missing + '只。扣非归母净利润缺失 ' + coverage.fields.deducted_parent_missing + '/' + coverage.fields.expected
      + '个年度单元格，当前适配器未覆盖可靠字段。缺失不补零，行业不适用不算取数失败。</p></details>';
    return html;
  }
  function updateFinancialBody(entry) {
    var host = document.getElementById('__financialbody'), expanded = {};
    // 定时刷新保留用户展开的统计/明细，不能每15秒把正在阅读的内容折叠。
    if (host.querySelectorAll) { Array.prototype.forEach.call(host.querySelectorAll('details[data-financial-detail]'), function (detail) {
      expanded[detail.getAttribute('data-financial-detail')] = detail.open;
    }); }
    host.innerHTML = financialCoverageHTML() + financialHTML(entry);
    if (host.querySelectorAll) { Array.prototype.forEach.call(host.querySelectorAll('details[data-financial-detail]'), function (detail) {
      var key = detail.getAttribute('data-financial-detail');
      if (Object.prototype.hasOwnProperty.call(expanded, key)) { detail.open = expanded[key]; }
    }); }
  }
  function financialHTML(entry) {
    var a = entry && entry.financial_analysis;
    if (!a) { return '<p>本股尚无企业财务数据（尚未加载或来源缺失），无法判断；请核对收盘评分日期和覆盖状态。</p>'; }
    var states = { ok: '已核验', partial: '部分数据', missing: '数据不足', stale: '旧缓存/已过期',
      invalid: '财务异常或口径无效', not_applicable: '行业不适用' };
    function state(value) { return states[value] || '待核验'; }
    var metrics = a.metrics || {}, debt = metrics.debt_equity || {}, capex = metrics.capex_to_profit || {};
    function verdict(metric, good, bad) {
      if (metric.status !== 'ok') { return state(metric.status); }
      return metric.excellent === true ? good : metric.excellent === false ? bad : '无法判断';
    }
    var win = a.window || {}, rows = a.years || [], years = win.years || [];
    var quality = a.quality || {};
    var byYear = {}; rows.forEach(function (row) { byYear[row.fiscal_year] = row; });
    var html = '<p><strong>' + esc(state(a.status)) + '</strong> · 五年窗口：' + esc(win.start_year || '未知')
      + '—' + esc(win.end_year || '未知') + '（完整财年）</p>'
      + '<p><strong>' + esc(qualityEvidenceText(entry)) + '</strong></p>'
      + qualitySourceHTML(entry)
      + '<p>本股质量评分覆盖：' + financialNumber(quality.coverage, 100, '%') + '（可用子项权重；不代表财报字段完整率）</p>'
      + '<p>债务股权比率：<strong>' + financialNumber(debt.value, 1, ' 倍') + '</strong> · '
      + esc(verdict(debt, '优良', '未达优良标准')) + ' · 报告期 ' + esc(debt.report_date || '未知')
      + '<br>五年累计资本开支÷累计净利润：<strong>' + financialNumber(capex.value, 100, '%')
      + '</strong> · ' + esc(verdict(capex, '达标', '未达标')) + '</p>'
      + '<p class="small muted">总负债÷合并股东权益（含少数股东权益）严格低于0.8为优良；五年累计资本开支÷累计合并净利润严格低于25%为达标。'
      + '结论使用未舍入原值；显示值可能接近阈值。低资本开支只提供竞争力线索，不能单独证明持续竞争优势。</p>';
    html += '<div style="overflow-x:auto" tabindex="0" role="region" aria-label="五年企业财务表"><table><caption>金额：人民币亿元；缺失不补零，季度累计数据不相加</caption>'
      + '<thead><tr><th scope="col">财年/报告期</th><th scope="col">营业收入</th><th scope="col">营业利润</th><th scope="col">合并净利润</th>'
      + '<th scope="col">扣非归母净利润</th><th scope="col">净利率</th><th scope="col">经营现金流净额</th><th scope="col">资本开支</th>'
      + '<th scope="col">资本开支÷净利润</th></tr></thead><tbody>';
    years.forEach(function (year) {
      var r = byYear[year] || {};
      html += '<tr><th scope="row">' + esc(year) + '<br><span class="small muted">' + esc(r.report_date || '未取得年报') + '</span></th>';
      ['revenue', 'operating_profit', 'net_profit', 'deducted_parent_net_profit'].forEach(function (key) {
        var sourceNote = '';
        if (key === 'deducted_parent_net_profit' && r.deducted_parent_evidence) {
          var de = r.deducted_parent_evidence;
          var version = de.display_version;
          var labels = {original: '原披露', restated: '已核验追溯调整', matched_document: '与核验公告一致'};
          var reasons = {unrecognized_amount_version: '供应商金额与已核验版本均不一致', version_unverified: '年度版本待核验'};
          sourceNote = '<br><span class="small muted">' + esc(version ? (labels[version.version] || '公告版本待核验')
            : de.status === 'missing' ? '缺失 · ' + (reasons[de.reason] || de.reason || '来源待核验')
            : de.status === 'stale' ? '旧缓存/已过期 · 新浪 NPCUT · 版本待核验' : '新浪关键指标 NPCUT · 版本待核验');
          if (version) {
            var documentURL = String(version.document_url || '');
            var locator = '公告 ' + version.document_date + ' · PDF 第 ' + version.pdf_page + ' 页';
            sourceNote += '<br>' + (/^https:\/\/(?:static\.cninfo\.com\.cn|www\.vanke\.com)\//.test(documentURL)
              ? '<a href="' + esc(documentURL) + '#page=' + esc(version.pdf_page) + '">' + esc(locator) + '</a>' : esc(locator));
            if (de.supplier_cache_stale) sourceNote += '<br>新浪缓存已过期';
          }
          if (de.amount_exact != null) {
            sourceNote += '<br>新浪 NPCUT 原值：' + esc(de.amount_exact) + ' 元'
              + (de.supplier_version === 'original' ? '（调整前）' : '');
          }
          sourceNote += '<br>获取：' + esc(de.fetched_at || '未知') + '<br>供应商公告日：' + esc(de.supplier_disclosed_date || '未知')
            + '（未独立核验）</span>';
        }
        html += '<td>' + financialNumber(r[key], 1e-8) + (key === 'net_profit' && r[key] < 0 ? '（亏损）' : '') + sourceNote + '</td>';
      });
      html += '<td>' + financialNumber(r.net_margin, 100, '%') + '</td><td>' + financialNumber(r.operating_cash_flow, 1e-8)
        + '</td><td>' + financialNumber(r.capex, 1e-8) + '</td><td>' + financialNumber(r.capex_to_profit, 100, '%') + '</td></tr>';
    });
    html += '</tbody></table></div><p class="small">五年累计净利润：' + financialNumber(capex.net_profit_sum, 1e-8, '亿元')
      + ' · 五年累计资本开支：' + financialNumber(capex.capex_sum, 1e-8, '亿元') + '。资本开支口径：购建固定资产、无形资产和其他长期资产支付的现金；净利润非正时比例无法判断。</p>';
    if ((a.loss_years || []).length) { html += '<p>亏损年份：' + esc(a.loss_years.join('、')) + '</p>'; }
    var evidence = qualityEvidence(entry);
    var q = a.quality || {}, labels = { roe: 'ROE', cashflow: '经营现金流÷净利润', debt: '债务股权比率', stability: '盈利稳定性', capex: '五年资本开支比例' };
    html += '<details data-financial-detail="quality"><summary>质量评分明细与覆盖率：' + financialNumber(q.coverage, 100, '%') + '</summary>'
      + '<p class="small">缺失或行业不适用项在可用项内重新归一化，覆盖率反映原权重中有数据参与的比例。</p>'
      + '<p class="small">总分折算列按配置的质量权重展示；总分其他模块缺失并归一化时，实际贡献会变化。</p>'
      + '<div style="overflow-x:auto"><table><thead><tr><th>子项</th><th>配置权重</th><th>有效权重</th><th>状态</th><th>子项分</th><th>质量分贡献</th><th>总分折算</th></tr></thead><tbody>';
    Object.keys(labels).forEach(function (key) {
      var c = (q.contributions || {})[key], weight = (SITE.stock_weights || {}).quality;
      html += '<tr><th scope="row">' + labels[key] + '</th><td>' + financialNumber((q.weights || {})[key], 100, '%')
        + '</td><td>' + financialNumber(evidence.effective_weights[key], 100, '%') + '</td><td>' + esc(evidence.statuses[key] === 'scored' ? '参与评分' : state(evidence.statuses[key]))
        + '</td><td>' + financialNumber((q.sub_scores || {})[key], 1) + '</td><td>' + financialNumber(c, 1)
        + '</td><td>' + (typeof c === 'number' && typeof weight === 'number' ? financialNumber(c * weight, 1) : '暂无数据') + '</td></tr>';
    });
    html += '</tbody></table></div><p>未计分子项（行业豁免与待核验分列见上方提示）：' + esc((q.missing || []).map(function (key) { return labels[key] || key; }).join('、') || '无') + '</p></details>';
    var warnings = entry.sell_snapshot && entry.sell_snapshot.financial_warn || [];
    html += '<p>财务预警：' + esc(warnings.length ? warnings.join('；') : a.status === 'ok' ? '本轮新增财务条件未触发' : '数据不足或不适用，请核对指标状态')
      + '。财务预警提示复核；总分变化仍参与原有减仓、清仓规则。</p>';
    html += '<p class="small muted">来源：' + esc(a.source || '未知') + ' · 币种：' + esc(a.currency || '未知')
      + ' · 原始单位：' + esc(a.unit || '未知') + ' · 报表口径：' + esc(a.statement_scope === 'consolidated' ? '合并报表' : a.statement_scope || '未知')
      + '<br>实际获取：' + esc(a.fetched_at || '未知') + ' · 来源更新时间：' + esc(a.source_updated_at || '未知（不以获取时间代替披露日）')
      + '<br>财报随交易日数据任务检查更新，休市保留最近合格快照，行情刷新不会产生新财报。'
      + ((a.notes || []).length ? '<br>' + esc(a.notes.join('；')) : '') + '</p>';
    return html;
  }
  function financialSearch(confirm) {
    var input = document.getElementById('__financialsearch');
    var select = document.getElementById('__financialcode');
    var results = document.getElementById('__financialresults');
    var message = document.getElementById('__financialmessage');
    if (!input || input.__composing) { return; }
    var query = input.value.trim().toLowerCase();
    var catalog = closeCatalog();
    var matches = query ? Object.keys(catalog).sort().filter(function (code) {
      return code.indexOf(query) !== -1 || String(catalog[code].name || '').toLowerCase().indexOf(query) !== -1;
    }) : [];
    results.innerHTML = '';
    if (!query) { message.textContent = '可输入中文名称或股票代码搜索，也可直接下拉选择。'; return; }
    if (!matches.length) { message.textContent = '当前评分覆盖股票中没有匹配结果，请检查名称或代码。'; return; }
    if (confirm && matches.length === 1) {
      select.value = matches[0];
      selectFinancialClose(matches[0]);
      message.textContent = '已选择 ' + matches[0] + ' ' + (ENTRIES[matches[0]].name || '');
      return;
    }
    message.textContent = '找到 ' + matches.length + ' 只股票，请选择：';
    matches.forEach(function (code) {
      var button = document.createElement('button');
      button.type = 'button'; button.className = 'b b2';
      button.textContent = code + ' ' + (ENTRIES[code].name || '');
      button.style.margin = '4px';
      button.addEventListener('click', function () {
        select.value = code;
        updateFinancialBody(ENTRIES[code]);
        results.innerHTML = '';
        message.textContent = '已选择 ' + code + ' ' + (ENTRIES[code].name || '');
        input.focus();
      });
      results.appendChild(button);
    });
  }

  function renderPickFinancials() {
    if (!HAS_DOM || !document.querySelectorAll) { return; }
    updatePickFinancialColumns(document, ENTRIES, function (entry) {
      return CLOSE.state.snapshot && closeLoaded(entry) ? (CLOSE.isCurrent() ? 'close' : 'history') : publicScoreFresh(Date.now()) ? 'snapshot' : 'pending';
    });
    updateCloseSelectionEvidence(document,CLOSE);
  }

  function renderFinancials() {
    renderPickFinancials();
    if (!HAS_DOM) { return; }
    var main = document.querySelector('main'); if (!main) { return; }
    var host = document.getElementById('__financials');
    if (!host) {
      host = document.createElement('section'); host.id = '__financials'; host.className = 'card';
      host.innerHTML = '<h3>企业财务分析</h3>'
        + '<form id="__financialform" style="margin-bottom:12px"><label for="__financialsearch">搜索股票（中文名称或代码）</label> '
        + '<input id="__financialsearch" type="search" maxlength="100" placeholder="例如：平安银行 或 000001" autocomplete="off" aria-describedby="__financialmessage" style="max-width:100%"> '
        + '<button class="b b1" type="submit">确定</button></form>'
        + '<p id="__financialmessage" class="muted" role="status">可输入中文名称或股票代码搜索，也可直接下拉选择。</p>'
        + '<div id="__financialresults" role="group" aria-label="匹配股票" style="max-height:180px;overflow:auto"></div>'
        + '<label for="__financialcode">选择股票</label> '
        + '<select id="__financialcode" style="max-width:100%"></select>'
        + '<p class="muted">年度更新：每年5月1日，五年窗口向前滚动一年；交易日数据任务检查新财报及更正，休市保留最近合格快照，来源和任务延迟可能影响显示。财报不是固定不变的数据，行情刷新也不代表新财报已披露。</p>'
        + '<div id="__financialbody"></div>';
      main.appendChild(host);
      var input = document.getElementById('__financialsearch');
      input.addEventListener('compositionstart', function () { input.__composing = true; });
      input.addEventListener('compositionend', function () { input.__composing = false; financialSearch(false); });
      input.addEventListener('input', function () { financialSearch(false); });
      input.addEventListener('keydown', function (event) {
        if (event.key === 'Enter' && (event.isComposing || input.__composing || event.keyCode === 229)) { event.preventDefault(); }
      });
      document.getElementById('__financialform').addEventListener('submit', function (event) {
        event.preventDefault();
        if (!input.__composing) { financialSearch(true); }
      });
      document.getElementById('__financialcode').addEventListener('change', function () {
        selectFinancialClose(this.value);
        document.getElementById('__financialresults').innerHTML = '';
        document.getElementById('__financialmessage').textContent = '已选择 ' + this.value + ' ' + (ENTRIES[this.value].name || '');
      });
    }
    var select = document.getElementById('__financialcode'), selected = select.value;
    var catalog = closeCatalog();
    var codes = Object.keys(catalog).sort();
    var options = codes.map(function (code) { return '<option value="' + esc(code) + '">' + esc(code + ' ' + (catalog[code].name || '')) + '</option>'; }).join('');
    if (select.innerHTML !== options) {
      select.innerHTML = options;
      if (ENTRIES[selected]) { select.value = selected; }
      financialSearch(false);
    }
    selectFinancialClose(select.value);
  }

  function boot() {
    renderDataFreshness();
    renderCloseSelection();
    renderFinancials();
    loadLedger();
    refreshBuildState();
    if (document.getElementById('__ledger') || document.getElementById('__kpi')) { window.__renderAll(); }
    var d = el('f_date'); if (d && !d.value) { d.value = today(); }
    var pd = el('__pdate'); if (pd && !pd.value) { pd.value = today(); }
    tick();
    setTimeout(checkPublishedScore, 300000);
  }

  if (HAS_DOM) {
    // 切回这个标签页就立刻刷一次，别让用户对着旧价格发呆
    document.addEventListener('visibilitychange', function () {
      renderDataFreshness();
      if (!document.hidden) { CLOSE.state.lastAttempt = 0; if (INVESTMENT_VIEW) INVESTMENT_VIEW.invalidate(); tickSoon(); }
    });
    if (document.readyState === 'loading') { document.addEventListener('DOMContentLoaded', boot); }
    else { boot(); }
  }

  // 给 Node 单元测试用
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { closeState: CLOSE, renderCloseSelection: renderCloseSelection, loadCloseScores: loadCloseScores, closePickDrafts: closePickDrafts, publicScoreFresh: publicScoreFresh, qualityEvidence: qualityEvidence, qualityEvidenceText: qualityEvidenceText, pickFinancialMetric: pickFinancialMetric, renderPickFinancials: renderPickFinancials, financialHTML: financialHTML, renderFinancials: renderFinancials, parseQuoteText: parseQuoteText, oneRow: oneRow, sellDecision: sellDecision,
      summarize: summarize, valuationQuoteValid: valuationQuoteValid,
      planSellShares: planSellShares, sellRatioFor: sellRatioFor, buyFees: buyFees,
      sellFees: sellFees, txSym: txSym, alertFor: alertFor, parseHistory: parseHistory,
      comparisonData: comparisonData };
    module.exports.closePublicChanges = closePublicChanges;
    module.exports.createMacroEnvironment = createMacroEnvironment;
    module.exports.createMarketResearch = createMarketResearch;
    module.exports.createCloseReportView = createCloseReportView;
    module.exports.closeSelectionEvidenceHTML = closeSelectionEvidenceHTML;
    module.exports.updateCloseSelectionEvidence = updateCloseSelectionEvidence;
    module.exports.createHoldingPolicy = createHoldingPolicy;
    module.exports.evaluateHoldingPolicy = evaluateHoldingPolicy;
    module.exports.holdingPositionKey = holdingPositionKey;
    module.exports.holdingFeeKey = holdingFeeKey;
    module.exports.defaultHoldingPlan = defaultHoldingPlan;
    module.exports.buildPriceExitPlan = buildPriceExitPlan;
    module.exports.validateMarketEnvironment = validateMarketEnvironment;
    module.exports.validateInvestmentContext = validateInvestmentContext;
  }
})();


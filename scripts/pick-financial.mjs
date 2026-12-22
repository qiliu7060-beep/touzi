import { scoreBasisText } from './score-continuity.mjs';
// 独立于评分覆盖率；旧快照不借用合并三表的时间。
function indicatorStamp(v) {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/.test(v)) return NaN;
  const day = Date.parse(v.slice(0, 10));
  if (!Number.isFinite(day) || new Date(day).toISOString().slice(0, 10) !== v.slice(0, 10)
    || Number(v.slice(11, 13)) >= 24 || Number(v.slice(14, 16)) >= 60 || Number(v.slice(17, 19)) >= 60) return NaN;
  return Date.parse(v);
}
export function indicatorFreshness(e, now = Date.now()) {
  e = e || {};
  const fetched = indicatorStamp(e.fetched_at), checked = indicatorStamp(e.checked_at);
  if (e.time_status !== 'ok' || !Number.isFinite(fetched) || !Number.isFinite(checked)) return 'unknown';
  if (fetched > checked || checked > now + 60000 || !(e.ttl_seconds >= 0) || !Number.isFinite(e.ttl_seconds)) return 'invalid';
  return now - fetched >= e.ttl_seconds * 1000 ? 'stale' : 'fresh';
}

export function qualitySourceSummary(entry) {
  const evidence = entry && entry.financial_analysis && entry.financial_analysis.quality && entry.financial_analysis.quality.indicator_evidence || {};
  const labels = {roe:'ROE', cashflow:'现金流', stability:'盈利稳定性'};
  return Object.keys(labels).map(key => {
    const e = evidence[key] || {}, state = indicatorFreshness(e);
    return labels[key] + '：' + (e.source_status === 'failed' ? (e.cache_status === 'stale_fallback' ? '来源失败，回退旧缓存；' : '来源失败；') : '')
      + (e.data_status === 'invalid_schema' ? '源数据结构异常；' : '')
      + (state === 'fresh' ? '取数时间在缓存TTL内（不代表报告期或正式披露已核验）' : state === 'stale' ? '缓存陈旧，待核验' : '取数时间未知或异常，待核验');
  }).join('；');
}

export function qualitySourceHTML(entry) {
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
export function validateIndicatorEvidence(quality, built) {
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
export function qualityEvidence(entry) {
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

export function qualityEvidenceText(entry) {
  const e = qualityEvidence(entry), labels = {roe:'ROE',cashflow:'现金流',debt:'债务股权',stability:'盈利稳定性',capex:'五年资本开支'};
  const names = keys => keys.map(k => labels[k]).join('、');
  return '质量覆盖 ' + (e.coverage === null ? '未知' : (100 * e.coverage).toFixed(0) + '%')
    + (e.pending.length ? ' · 待核验：' + names(e.pending) + '；高分仅反映可用子项，不能视为完整财务核验'
      : e.exempt.length ? ' · 适用子项齐备；行业豁免单列，不表示数值优秀' : ' · 评分子项齐备（不代表全部财务字段已核验）')
    + (e.exempt.length ? ' · 行业豁免：' + names(e.exempt) : '')
    + ' · 独立取数核验：' + qualitySourceSummary(entry);
}

// 选股表只展示已有财务判断，不重新计算评分或增加买入否决条件。
export function pickFinancialMetric(entry, key, mode) {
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

export function updatePickFinancialColumns(doc, entries, modeFor) {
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

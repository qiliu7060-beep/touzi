// 仅验证公开评分依据；不能替代当前来源、财务资格或数值公式的核验。
export function validateScoreBasis(value, scope, day, built) {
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

export function validateStockScoreBasis(entry, day, built) {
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

export function scoreBasisText(value) {
  if (!value) return '';
  const names = {domestic_policy_rate:'国内政策利率',domestic_reserve_ratio:'存款准备金',domestic_m1:'M1动能',domestic_m2:'M2动能',policy:'行业政策',dividend_statistics:'分红统计',quality_window:'质量评分窗口'};
  const states = {held:'原始数据未变，保持原评分依据',recomputed:'依据新资料重新评分',bootstrap:'首次建立续分基准（没有旧原始身份证明）',legacy_reproduced:'按旧时点复现后建立基准（非旧原始身份证明）'};
  return Object.entries(value.components || {}).map(([key,item]) => (names[key] || key)+'：'+(states[item.status] || '依据待核验')
    +'；评分依据日 '+item.scoring_as_of+'；基准记录 '+item.accepted_at).join('；');
}

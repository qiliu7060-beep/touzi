/* 无网络、无DOM：执行实际财务表渲染器，核验独立来源、旧缓存及HTML转义。 */
const assert = require('node:assert/strict');
global.window = {__SITE__: {entries: {}, stock_weights: {quality: .3}}};
const {financialHTML} = require('../scripts/static/app.js');
const entry = {financial_analysis: {
  status: 'ok', window: {start_year: 2021, end_year: 2025, years: [2021,2022,2023,2024,2025]},
  years: [{fiscal_year: 2025, report_date: '2025-12-31', deducted_parent_net_profit: -45393719289.83,
    deducted_parent_evidence: {status: 'stale', fetched_at: '2026-11-01T10:00:00+08:00',
      supplier_disclosed_date: '2026-04-01'}}], metrics: {}, quality: {},
  source: 'sina-finance-report', fetched_at: '2026-11-06T10:00:00+08:00'
}};
let html = financialHTML(entry);
assert.match(html, /-453\.94/);
assert.match(html, /旧缓存\/已过期 · 新浪 NPCUT/);
assert.match(html, /获取：2026-11-01T10:00:00\+08:00/);
assert.match(html, /供应商公告日：2026-04-01（未独立核验）/);
const row = entry.financial_analysis.years[0];
row.deducted_parent_net_profit = null;
row.deducted_parent_evidence = {status: 'missing', reason: '<script>bad</script>'};
html = financialHTML(entry);
assert.match(html, /缺失 · &lt;script&gt;bad&lt;\/script&gt;/);
assert.ok(!html.includes('<script>bad</script>'));
row.deducted_parent_net_profit = 0;
row.deducted_parent_evidence = {status: 'ok', fetched_at: '2026-11-06T10:00:00+08:00'};
assert.match(financialHTML(entry), /0\.00<br><span class="small muted">新浪关键指标 NPCUT/);
// 兼容旧快照：没有新增证据结构仍可渲染。
delete row.deducted_parent_evidence;
assert.doesNotThrow(() => financialHTML(entry));
console.log('Deducted profit renderer checks passed');
row.deducted_parent_net_profit = 52556464900.24;
row.deducted_parent_evidence = {status: 'ok', supplier_version: 'original', amount_exact: '52581102656.24',
  display_version: {version: 'restated', document_date: '2024-04-03', pdf_page: 5,
    document_url: 'https://static.cninfo.com.cn/finalpage/2024-04-03/1219506510.PDF'}};
html = financialHTML(entry);
assert.match(html, /已核验追溯调整/);
assert.match(html, /1219506510\.PDF#page=5/);
assert.match(html, /52581102656\.24 元（调整前）/);
row.deducted_parent_evidence.display_version.document_url = 'javascript:alert(1)';
assert.ok(!financialHTML(entry).includes('javascript:alert'));

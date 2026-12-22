import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { createHash, webcrypto } from 'node:crypto';
const local = new URL('../lib/score-continuity.mjs',import.meta.url);
const prefix = existsSync(local) ? '../lib/' : '../../scripts/';
const {validateScoreBasis,validateStockScoreBasis,scoreBasisText} = await import(new URL(prefix+'score-continuity.mjs',import.meta.url));
const macro = await import(new URL(prefix+'investment-browser.mjs',import.meta.url));
const {closeSelectionEvidenceHTML} = await import(new URL(prefix+'close-browser.mjs',import.meta.url));
const {qualitySourceHTML} = await import(new URL(prefix+'pick-financial.mjs',import.meta.url));
const basis = key => ({schema_version:1,policy:'unchanged-inputs-v1',components:{[key]:{raw_id:'a'.repeat(64),config_id:'b'.repeat(64),formula_version:'clock-v1',scoring_as_of:'2026-05-01',accepted_at:'2026-05-02T01:00:00Z',status:'held'}}});
const built='2026-11-16T18:00:00+08:00';
assert.doesNotThrow(()=>validateScoreBasis(undefined,'macro','2026-11-16',built));
assert.doesNotThrow(()=>validateScoreBasis(basis('domestic_policy_rate'),'macro','2026-11-16',built));
for (const key of ['domestic_m1','domestic_m2']) {
 validateScoreBasis(basis(key),'macro','2026-11-16',built);
 assert.match(scoreBasisText(basis(key)),/M[12]动能/);
}
assert.doesNotThrow(()=>validateScoreBasis({...basis('policy'),components:{}},'stock','2026-11-16',built));
for(const status of ['held','recomputed','bootstrap','legacy_reproduced']) {
 const value=basis('policy');value.components.policy.status=status;
 validateScoreBasis(value,'stock','2026-11-16',built);
 assert.match(scoreBasisText(value),/评分依据日 2026-05-01/);
}
for(const change of [x=>x.extra=true,x=>x.components.policy.result={},x=>x.components.policy.raw_id='z'.repeat(64),
 x=>x.components.policy.raw_id='a'.repeat(64)+'\n',x=>x.components.policy.formula_version='clock-v1\n',x=>x.components.policy.accepted_at+='\n',
 x=>x.components.policy.config_id='',x=>x.components.policy.status='fresh',x=>x.components.policy.formula_version='<img>',
 x=>x.components.policy.scoring_as_of='2026-02-30',x=>x.components.policy.scoring_as_of='2026-11-17',
 x=>x.components.policy.accepted_at='2026-11-17T00:00:00Z',x=>x.components.policy.accepted_at='2026-02-30T00:00:00Z',
 x=>x.components.policy.accepted_at='2026-05-02T24:00:00Z',x=>x.components.policy.accepted_at='2026-05-02T00:00:00',
 x=>x.components.policy.accepted_at='2026-05-02T00:00:00+25:00',x=>x.components.policy.accepted_at='2026-04-01T00:00:00Z']) {
 const bad=basis('policy');change(bad);assert.throws(()=>validateScoreBasis(bad,'stock','2026-11-16',built));
}
assert.throws(()=>validateScoreBasis(basis('policy'),'macro','2026-11-16',built));
const fixture=JSON.parse(readFileSync(new URL('./macro-context-fixture.json',import.meta.url),'utf8'));
const signed=value=>{value.snapshot_id=createHash('sha256').update(macro.canonicalInvestmentContext(value)).digest('hex');return value;};
const dated=structuredClone(fixture);dated.score_basis={schema_version:1,policy:'unchanged-inputs-v1',components:{}};
assert.deepEqual(macro.investmentContextProjection(dated),macro.investmentContextProjection(fixture));
await macro.validateInvestmentContext(signed(dated),Date.parse(built),fixture.trading_calendar,webcrypto);
dated.score_basis.components.unknown=basis('policy').components.policy;
await assert.rejects(macro.validateInvestmentContext(signed(dated),Date.parse(built),fixture.trading_calendar,webcrypto));
const liquid=JSON.parse(readFileSync(new URL('./macro-liquidity-fixture.json',import.meta.url),'utf8'));
liquid.score_basis={schema_version:1,policy:'unchanged-inputs-v1',components:{}};
for (const [key,part] of [['domestic_policy_rate','policy_rate'],['domestic_reserve_ratio','reserve_ratio'],['domestic_m1','m1'],['domestic_m2','m2']]) {
 const item=basis(key).components[key];
 item.scoring_as_of=liquid.macro.rules.domestic.detail.parts[part].observation_date;
 item.accepted_at=liquid.macro.computed_at;
 liquid.score_basis.components[key]=item;
}
await macro.validateInvestmentContext(signed(liquid),Date.parse(built),liquid.trading_calendar,webcrypto);
const impossible=structuredClone(liquid);
impossible.score_basis.components.domestic_m1.scoring_as_of='2025-01-01';
await assert.rejects(macro.validateInvestmentContext(signed(impossible),Date.parse(built),liquid.trading_calendar,webcrypto),'原观测期不能晚于评分依据日');
const sameScore=liquid.macro.score, originalDay=liquid.score_basis.components.domestic_policy_rate.scoring_as_of;
liquid.macro.inputs.cn_policy_rate.fetched_at='2026-11-16T17:59:00+08:00';
await macro.validateInvestmentContext(signed(liquid),Date.parse(built),liquid.trading_calendar,webcrypto);
assert.equal(liquid.macro.score,sameScore);assert.equal(liquid.score_basis.components.domestic_policy_rate.scoring_as_of,originalDay);
liquid.macro.score++;
await assert.rejects(macro.validateInvestmentContext(signed(liquid),Date.parse(built),liquid.trading_calendar,webcrypto),'续分依据不能绕过分项数值验算');
const entry={score_basis:basis('policy'),buy_checks:[],sell_checks:[]};
const text=closeSelectionEvidenceHTML(entry,{score_date:'2026-11-16',built_at:built});
assert.match(text,/data-score-basis/);assert.match(text,/保持原评分依据/);assert.match(text,/当前财务资格与来源健康另行核验/);
const binding={score_basis:{...basis('policy'),components:{...basis('dividend_statistics').components,...basis('quality_window').components}},
 price:10,dy:5,quality:60,valuation_detail:{dividend_statistics:{dps_ttm:.5,consecutive_years:3,dividend_count_detail:4}},
 financial_analysis:{quality:{scoring_as_of:'2026-05-01',scoring_window:{start_year:2021,end_year:2025,years:[2021,2022,2023,2024,2025]},
 scoring_metrics:{debt_equity:.6,capex_to_profit:.1},weights:{roe:.2,cashflow:.2,debt:.2,stability:.2,capex:.2},sub_scores:{roe:60,cashflow:60,debt:60,stability:60,capex:60}}}};
validateStockScoreBasis(binding,'2026-11-16',built);
for(const change of [x=>x.dy++,x=>delete x.valuation_detail.dividend_statistics,x=>x.valuation_detail.dividend_statistics.dividend_count_detail=-1,
 x=>x.financial_analysis.quality.scoring_as_of='2026-05-02',x=>x.financial_analysis.quality.scoring_window.end_year++,
 x=>x.financial_analysis.quality.scoring_window.years[0]++,x=>x.financial_analysis.quality.scoring_metrics.extra=true,x=>x.quality++,
 x=>x.financial_analysis.quality.sub_scores.roe=101]) {
 const bad=structuredClone(binding);change(bad);assert.throws(()=>validateStockScoreBasis(bad,'2026-11-16',built));
}
// 当前健康状态仍由原财务验证器判断，不借续用元数据把失败改成ok。
binding.financial_analysis.status='stale';validateStockScoreBasis(binding,'2026-11-16',built);assert.equal(binding.financial_analysis.status,'stale');
const financial={score_basis:basis('quality_window')};
assert.match(qualitySourceHTML(financial),/data-quality-score-basis/);
financial.score_basis.components.quality_window.scoring_as_of='<img src=x onerror=alert(1)>';
assert.doesNotMatch(qualitySourceHTML(financial),/<img/);assert.match(qualitySourceHTML(financial),/&lt;img/);
console.log('Score basis: strict schema/time/scope, legacy projection/digest and escaped independent-health display passed');

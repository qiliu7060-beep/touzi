import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
const load=async name=>{const local=new URL('../lib/'+name,import.meta.url);return import(existsSync(local)?local.href:new URL('../../scripts/'+name,import.meta.url).href);};
const {MARKET_CALENDAR,marketClock}=await load('market-calendar.mjs');
const {validHoldingBaseline,freezeHoldingBaseline,evaluateHoldingReview,validateHoldingEvidence}=await load('holding-review.mjs');
const {validHoldingPlan,defaultHoldingPlan,holdingPositionKey,evaluateHoldingPolicy}=await load('holding-policy.mjs');
const code='600989',calendar=MARKET_CALENDAR;
const days=[];
for(let at=Date.parse('2026-06-01T12:00:00Z');days.length<90;at+=86400000){const day=new Date(at).toISOString().slice(0,10);if(marketClock(Date.parse(day+'T16:00:00+08:00'),calendar)?.open)days.push(day);}
const lots=[{'代码':code,'买入日期':days[0],'买入价':10,'股数':1000}],key=holdingPositionKey(lots);
const valuation={known:true,low:true,as_of:days[0],source:'个股5年历史',detail:'PE/PB门槛均通过'};
const baseline={code,method:'trend-60-log-20-60-v1',snapshot_id:'a'.repeat(64),as_of:days[0],recorded_at:days[0]+'T17:00:00+08:00',anchor_price:10,target20:11,target60:12,origin:'review',position_key:key,valuation_at_start:valuation};
function fixture(n=60){const day=days[n],now=Date.parse(day+'T17:00:00+08:00');return {code,baseline:structuredClone(baseline),calendar,now,valuation:{...valuation,as_of:day},macro:{known:true,score:40,as_of:day},attainment:'any-close',history:{schema_version:1,kind:'touzi-holding-evidence-v1',code,status:'ok',as_of:day,built_at:new Date(now).toISOString(),quote_at:day+'T15:00:00+08:00',source:'tencent',basis:'qfq-and-raw',bars:days.slice(0,n+1).map(day=>({day,close:10,qfq_close:10,volume:100})),errors:[]}};}
assert.ok(validHoldingBaseline(baseline));
const v2={...defaultHoldingPlan(code),schema_version:2,automatic:baseline};assert.ok(validHoldingPlan(v2));
assert.equal(validHoldingPlan({...v2,extra:1}),false);assert.equal(validHoldingPlan({...v2,automatic:{...baseline,target60:10}}),false);
let input=fixture();assert.ok(validateHoldingEvidence(input.history,code,input.now,calendar));
assert.equal(evaluateHoldingReview(input).expectation.hit,true);
assert.match(evaluateHoldingReview(input).suggestions.join('；'),/宏观低于45分，但个股未形成弱势组合/);
for(const n of [19,20,59]){const r=evaluateHoldingReview(fixture(n));assert.equal(r.expectation.hit,false);assert.equal(r.expectation.elapsed,n);if(n>=20)assert.match(r.expectation.reason,/20/);}
input=fixture();input.history.bars[10].close=12;input.history.bars[10].qfq_close=12;
assert.equal(evaluateHoldingReview(input).expectation.hit,false);assert.equal(evaluateHoldingReview(input).expectation.achieved_on,days[10]);
// 第60日后才上涨，不能倒补期限内已达。
input=fixture(70);input.history.bars[65].qfq_close=15;assert.equal(evaluateHoldingReview(input).expectation.hit,true);
input=fixture();input.history.bars[10].qfq_close=13;input.history.bars[10].volume=0;assert.equal(evaluateHoldingReview(input).expectation.hit,true);
input=fixture();input.history.bars.splice(10,1);assert.equal(evaluateHoldingReview(input).expectation.known,false);
input=fixture(70);input.history.bars.splice(20,1);assert.equal(evaluateHoldingReview(input).trend,null,'60有效K之间缺失日线不能压缩成连续趋势');
assert.match(evaluateHoldingReview(input).missing.join('；'),/缺失交易日/);
input=fixture();input.history.bars[0].close=9.9;assert.equal(evaluateHoldingReview(input).expectation.known,false);
input=fixture();input.attainment=null;assert.equal(evaluateHoldingReview(input).expectation.known,false);
// 分红送转后的普通价格不直接与旧目标相减；按基准日复权价映射。
input=fixture();for(const b of input.history.bars){b.qfq_close=5;b.close=10;}input.history.bars[30].qfq_close=6;input.history.bars[30].close=6;input.history.bars.at(-1).close=5;
assert.equal(evaluateHoldingReview(input).expectation.hit,false);
input=fixture();input.valuation.low=false;assert.equal(evaluateHoldingReview(input).reason.hit,true);
input.baseline.valuation_at_start={known:false,low:null,as_of:null,source:'',detail:''};assert.equal(evaluateHoldingReview(input).reason.known,false);
input=fixture();input.history.as_of=days[59];assert.equal(validateHoldingEvidence(input.history,code,input.now,calendar),false);
input=fixture();input.history.bars.at(-1).volume=0;assert.equal(validateHoldingEvidence(input.history,code,input.now,calendar),false);
// 自动风险与旧费用、优先级、减半数共用引擎；改变持仓后不能沿用基准再次减半。
input=fixture();const plan={...v2,reviewed_at:new Date(input.now).toISOString(),position_key:key,fees_key:'zero',reviewed_shares:1000,capital_base:100000,realized_pnl:0};
const args={code,lots,plan,now:input.now,calendar,quote:{code,price:10,quote_ts:input.history.quote_at},quote_fresh:true,fees:{buy:()=>0,sell:()=>0,key:'zero'},automatic_evidence:input};
let r=evaluateHoldingPolicy(args);assert.equal(r.action,'减仓');assert.equal(r.proposal.shares,500);assert.equal(r.rules[3].hit,true);
assert.equal(evaluateHoldingPolicy(args).proposal_key,r.proposal_key);
assert.notEqual(evaluateHoldingPolicy({...args,lots:[{...lots[0],'股数':500}]}).action,'减仓');
assert.equal(evaluateHoldingPolicy({...args,plan_read_state:'error'}).rules[3].known,false);
assert.equal(evaluateHoldingPolicy({...args,quote:{...args.quote,price:8}}).action,'退出');
const noPlan=evaluateHoldingPolicy({...args,plan:null});
assert.ok(noPlan.automatic_review.trend,'无私人计划也可根据真实证据给独立走势建议');
assert.equal(noPlan.rules[3].known,false);assert.equal(noPlan.rules[5].known,false);
// 冻结只允许已核验向上情景；有限公式错值不能被保存。
const startNow=Date.parse(days[0]+'T17:00:00+08:00'),slope=.003;
const scenarios=[20,60].map(horizon=>({horizon,price:Math.round(10*Math.exp(slope*horizon)*100)/100,low:Math.round(10*Math.exp(slope*horizon)*100)/100,high:Math.round(10*Math.exp(slope*horizon)*100)/100}));
const target={schema_version:2,kind:'touzi-price-target-v2',status:'ok',code,method:baseline.method,plan_available:true,as_of:days[0],built_at:new Date(startNow).toISOString(),quote_at:days[0]+'T15:00:00+08:00',reference_price:10,snapshot_id:'a'.repeat(64),model:{sample_days:60,anchor_price:10,ma20:9,ma60:8,slope_daily:slope,volatility_daily:0},scenarios};
assert.ok(freezeHoldingBaseline({code,target,valuation,position_key:key,now:startNow}));
assert.equal(freezeHoldingBaseline({code,target:{...target,scenarios:[{...scenarios[0],price:40},scenarios[1]]},valuation,position_key:key,now:startNow}),null);
console.log('Holding automatic review: frozen strict v2, 20/60 sessions, first60 close, split mapping, missing unknown, valuation, stable half and priority passed');

// 历史按完整收盘期核验；实时报价仍不得借此延长两分钟门槛。
{
 const start=Date.parse('2026-12-16T09:35:00+08:00');
 const history={schema_version:1,kind:'touzi-holding-evidence-v1',code,status:'ok',as_of:'2026-12-15',built_at:new Date(start).toISOString(),quote_at:new Date(start).toISOString(),source:'tencent',basis:'qfq-and-raw',bars:[{day:'2026-12-15',close:10,qfq_close:10,volume:100}],errors:[]};
 for(const seconds of [0,119,121,240,300,3600])assert.equal(validateHoldingEvidence(history,code,start+seconds*1000,calendar),true,'同完整收盘期不受包内旧实时quote年龄影响');
 assert.equal(validateHoldingEvidence(history,code,Date.parse('2026-12-16T15:00:00+08:00'),calendar),false,'新收盘时旧历史失效');
 assert.equal(validateHoldingEvidence({...history,quote_at:'2026-12-16T09:30:00+08:00'},code,start,calendar),false,'获取时已过期报价不能靠历史复用变有效');
 assert.equal(validateHoldingEvidence({...history,built_at:'2026-12-16T15:01:00+08:00'},code,Date.parse('2026-12-16T15:02:00+08:00'),calendar),false,'包在新收盘期生成却仍只有昨日历史不可用');
 assert.equal(validateHoldingEvidence({...history,warnings:['upstream_http:503'],source_state:'retained'},code,start+300000,calendar),true);
 assert.equal(validateHoldingEvidence({...history,warnings:[{}]},code,start,calendar),false);
 assert.equal(validateHoldingEvidence({...history,built_at:new Date(start+60000).toISOString(),quote_at:new Date(start+120000).toISOString()},code,start,calendar),false,'未来容差不可在built和quote间叠加');
 assert.equal(validateHoldingEvidence(history,code,Date.parse('2027-01-04T10:00:00+08:00'),calendar),false);
}

// 当日宏观与昨日完整收盘可联合建议；未来宏观不可借此通过。
{
 const x=fixture(60),today=days[61];x.now=Date.parse(today+'T09:35:00+08:00');x.macro={known:true,score:40,as_of:today};
 let r=evaluateHoldingReview(x);assert.match(r.suggestions.join('；'),new RegExp('宏观证据 '+today));
 x.macro.as_of=days[62];r=evaluateHoldingReview(x);assert.ok(r.missing.some(v=>v.includes('宏观证据待核验')));
 x.macro.as_of=days[50];r=evaluateHoldingReview(x);assert.ok(r.missing.some(v=>v.includes('宏观证据待核验')));
}

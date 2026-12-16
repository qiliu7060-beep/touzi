import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
const helper=new URL('../lib/holding-policy.mjs',import.meta.url);
const {defaultHoldingPlan,validHoldingPlan,validHoldingAccount,holdingPositionKey,holdingFeeKey,evaluateHoldingPolicy}=await import(existsSync(helper)?helper.href:new URL('../../scripts/holding-policy.mjs',import.meta.url).href);
const calendarHelper=new URL('../lib/market-calendar.mjs',import.meta.url);
const {MARKET_CALENDAR}=await import(existsSync(calendarHelper)?calendarHelper.href:new URL('../../scripts/market-calendar.mjs',import.meta.url).href);
const now=Date.parse('2026-12-16T10:00:00+08:00'),stamp=new Date(now).toISOString();
const zero={buy:()=>0,sell:()=>0,key:'zero'};
const actual={buy:x=>Math.max(5,x*.00025)+x*.00001,sell:x=>Math.max(5,x*.00025)+x*.00051,key:holdingFeeKey({})};
const lots=[{'代码':'600989','买入日期':'2026-12-15','买入价':10,'股数':1000}];
function plan(rows=lots,fees=zero){return {...defaultHoldingPlan(rows[0]['代码']),capital_base:100000,realized_pnl:0,checks:{bad_market_adverse:false,unclear_adverse:false,expectation_failed:false,no_progress:false,reason_changed:false},reviewed_at:stamp,position_key:holdingPositionKey(rows),fees_key:fees.key,reviewed_shares:rows.reduce((s,r)=>s+Number(r['股数']),0)};}
function run(options={}){return evaluateHoldingPolicy({code:'600989',lots,plan:plan(),account:{schema_version:1,nav:20000,cash:10000,recorded_at:stamp},quote:{code:'600989',price:10,quote_ts:'2026-12-16T10:00:00+08:00'},quote_fresh:true,calendar:MARKET_CALENDAR,now,fees:zero,...options});}
assert.ok(validHoldingPlan(defaultHoldingPlan('600989'),now));assert.ok(validHoldingPlan(plan(),now));
assert.ok(validHoldingAccount({schema_version:1,nav:0,cash:0,recorded_at:stamp},now));
assert.equal(validHoldingAccount({schema_version:1,nav:100,cash:101,recorded_at:stamp},now),false);
for(const change of [p=>p.extra=1,p=>p.capital_base=0,p=>p.available_shares=-1,p=>p.realized_pnl='0',p=>p.review_on='2026-02-30',p=>p.checks.extra=false,p=>p.reviewed_at='2026-12-17T10:00:00Z',p=>p.position_key='x'.repeat(32769)]){const p=plan();change(p);assert.equal(validHoldingPlan(p,now),false);}
assert.equal(run().action,'持有');assert.equal(run().proposal.net_pnl,null);
const eq10=run({quote:{code:'600989',price:9,quote_ts:stamp}});
assert.equal(eq10.rules[6].hit,false);assert.equal(eq10.stops.position10,8.99);
const below=run({quote:{code:'600989',price:8.99,quote_ts:stamp}});
assert.equal(below.action,'退出');assert.equal(below.proposal.shares,1000);assert.equal(below.proposal.net_pnl,-1010);
const p5=plan();p5.capital_base=20000;
const eq5=run({plan:p5,quote:{code:'600989',price:9,quote_ts:stamp}});
assert.equal(eq5.rules[0].hit,true);assert.equal(eq5.rules[6].hit,false);assert.equal(eq5.stops.capital5,9);
const feePlan=plan(lots,actual);feePlan.realized_pnl=-4500;
const realized=run({plan:feePlan,fees:actual,quote:{code:'600989',price:9.5,quote_ts:stamp}});
assert.equal(realized.position.cost,10005.1);assert.equal(realized.rules[0].hit,true);assert.equal(realized.rules[6].hit,false);assert.equal(realized.action,'退出');
feePlan.realized_pnl=null;assert.equal(run({plan:feePlan,fees:actual}).rules[0].known,false);
const reduce=plan(lots,actual);reduce.checks.expectation_failed=true;reduce.checks.reason_changed=true;
const a=run({plan:reduce,fees:actual}),b=run({plan:reduce,fees:actual,quote:{code:'600989',price:10.2,quote_ts:stamp}});
assert.equal(a.action,'减仓');assert.equal(a.proposal.shares,500);assert.equal(a.proposal.cost_allocated,5002.55);assert.equal(a.proposal.net_pnl,-10.1);
assert.equal(a.proposal_key,b.proposal_key);assert.equal(b.proposal.shares,500);assert.equal(a.proposal.post_cost+a.proposal.cost_allocated,a.position.cost);
const changed=lots.map(r=>({...r,'股数':500}));assert.equal(run({plan:reduce,fees:actual,lots:changed}).action,'待复核');
const changedRisk=run({plan:reduce,fees:actual,lots:changed,quote:{code:'600989',price:8,quote_ts:stamp}});assert.equal(changedRisk.action,'退出');assert.equal(changedRisk.rules[6].hit,true);
const manual=plan();manual.checks.bad_market_adverse=true;manual.capital_base=null;manual.realized_pnl=null;manual.checks.expectation_failed=true;
assert.equal(run({plan:manual}).action,'退出','立即风险高于逐步风险和未知资金');
assert.equal(run({plan:manual,quote_fresh:false}).action,'退出');assert.equal(run({plan:manual,quote_fresh:false}).proposal.amount,null);
const noProgress=plan();noProgress.checks.no_progress=true;noProgress.review_on='2026-12-17';assert.equal(run({plan:noProgress}).action,'持有');noProgress.review_on='2026-12-16';assert.equal(run({plan:noProgress}).action,'减仓');
const add=plan();add.allow_add=true;add.add_budget=1010;
const addResult=run({plan:{...add,fees_key:actual.key},fees:actual});assert.equal(addResult.action,'加仓');assert.equal(addResult.proposal.shares,100);assert.equal(addResult.proposal.cash_after,8994.99);assert.equal(addResult.proposal.net_pnl,null);assert.ok(addResult.proposal.liquidation_pnl<0);
add.add_budget=1000;const insufficient=run({plan:{...add,fees_key:actual.key},fees:actual});assert.equal(insufficient.action,'持有');assert.equal(insufficient.proposal.shares,0);
const sameDay=[{...lots[0],'股数':500},{...lots[0],'买入日期':'2026-12-16','股数':500}],samedayPlan=plan(sameDay);samedayPlan.checks.unclear_adverse=true;
const t1=run({lots:sameDay,plan:samedayPlan});assert.equal(t1.proposal.desired_shares,1000);assert.equal(t1.proposal.shares,500);assert.equal(t1.proposal.remaining_shares,500);
const star=[{...lots[0],'代码':'688001','股数':300}],starPlan=plan(star);starPlan.checks.expectation_failed=true;
assert.equal(run({code:'688001',lots:star,plan:starPlan,quote:{code:'688001',price:10,quote_ts:stamp}}).proposal.shares,null,'不足200不能假拆半或擅自全卖');
starPlan.checks.unclear_adverse=true;
assert.equal(run({code:'688001',lots:star,plan:starPlan,quote:{code:'688001',price:10,quote_ts:stamp}}).proposal.shares,300);
const odd=[{...lots[0],'股数':150}],oddPlan=plan(odd);oddPlan.checks.unclear_adverse=true;
assert.equal(run({lots:odd,plan:oddPlan}).proposal.shares,150);oddPlan.available_shares=120;
assert.equal(run({lots:odd,plan:oddPlan}).proposal.shares,100,'不是全部余额时不能拆余股');
const missingCost=[...lots,{...lots[0],'买入价':null}];assert.equal(run({lots:missingCost}).position.cost,null);
const unknownCostPlan=plan(missingCost);unknownCostPlan.checks.unclear_adverse=true;
const unknownCostExit=run({lots:missingCost,plan:unknownCostPlan});assert.equal(unknownCostExit.action,'退出');assert.equal(unknownCostExit.proposal.shares,2000);assert.equal(unknownCostExit.proposal.net_pnl,null);assert.equal(unknownCostExit.rules[6].known,false);
const oldBuy=[{...lots[0],'买入日期':'2025-11-13'}];const oldPlan=plan(oldBuy);oldPlan.checks.unclear_adverse=true;
assert.equal(run({lots:oldBuy,plan:oldPlan}).proposal.shares,1000,'明确早于当前已核验年度的旧买入已超过T+1');
const reordered=[lots[0],{...lots[0],'股数':300}];assert.equal(holdingPositionKey(reordered),holdingPositionKey([...reordered].reverse()));
assert.equal(holdingPositionKey([{...lots[0],id:123,'备注':'a'}]),holdingPositionKey(lots));
assert.equal(run({quote:{code:'000001',price:1,quote_ts:stamp}}).price,null);
const unknownNAV=run({account:null});assert.equal(unknownNAV.proposal.weight_after,null);
// 费用阈值须与逐分直接计算相同，不能把严格超过10%误写为达到10%。
for(const price of [9,9.01,10,13.37]){
  const checked=run({plan:plan(lots,actual),fees:actual,quote:{code:'600989',price,quote_ts:stamp}});
  const costCents=1000510;
  const liquidation=p=>{const gross=Math.round(p*100)*1000;return gross-Math.round(actual.sell(gross/100)*100)-costCents;};
  const threshold=checked.stops.position10;
  assert.ok(Number.isFinite(threshold));
  assert.ok(-liquidation(threshold)*100>costCents*10);
  assert.ok(-liquidation(Math.round((threshold+.01)*100)/100)*100<=costCents*10);
}
const changedFeePlan=plan();changedFeePlan.checks.unclear_adverse=true;
const changedFee=run({plan:changedFeePlan,fees:actual});
assert.equal(changedFee.review_matches,false);
assert.equal(changedFee.rules[2].known,false,'费率变化后旧主观确认必须待复核');
assert.equal(changedFee.action,'待复核');
const missingReview=plan();missingReview.checks.no_progress=true;missingReview.allow_add=true;missingReview.add_budget=10000;
assert.equal(run({plan:missingReview}).action,'待复核','长期无行情缺复核日期，不能当作无风险加仓');
const cashLimited=plan(lots,actual);cashLimited.allow_add=true;cashLimited.add_budget=10000;
const cashLimitedResult=run({plan:cashLimited,fees:actual,account:{schema_version:1,nav:20000,cash:1010,recorded_at:stamp}});
assert.equal(cashLimitedResult.action,'加仓');assert.equal(cashLimitedResult.proposal.shares,100);
assert.equal(cashLimitedResult.proposal.cash_after,4.99,'预算较高时仍不能超出可用现金');

console.log('Holding policy: strict5/10 fee-aware boundaries, realized loss, manual precedence, stable half, partial cost conservation, T+1/688/odd lots, budget+cash, stale/missing/owner-input validators passed');


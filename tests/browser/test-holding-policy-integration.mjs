import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {browserTestRuntimes} from './browser-test-runtime.mjs';

// 验证真实主表和提醒入口，避免纯函数通过但页面仍走旧评分规则。
for (const {file,cloud} of browserTestRuntimes(import.meta.url)) {
  const now=Date.parse('2026-12-16T10:00:00+08:00'), stamp=new Date(now).toISOString();
  class Clock extends Date {constructor(...args){super(...(args.length?args:[now]));}static now(){return now;}}
  const main={style:{}};const live={innerHTML:'',closest(){return main;}};
  const context={Date:Clock,AbortSignal,module:{exports:{}},window:{__SITE__:{as_of:'2026-12-11',entries:{'600989':{name:'测试股',total:1,action:'清仓'}}}},
    document:{readyState:'loading',addEventListener(){},getElementById(id){return id==='__live'?live:null;}}};
  let source=readFileSync(file,'utf8');
  source=source.replace(/\}\)\(\);\s*$/,`window.integration={
    set(lots,quotes,plan,account){LEDGER=lots;QUOTES=quotes;HOLDING_POLICY=plan?{evaluate(code,q){return evaluateHoldingPolicy({code,lots:LEDGER,quote:q||QUOTES[code],plan,account,now:Date.now(),calendar:MARKET_CALENDAR,quote_fresh:quoteFresh(q||QUOTES[code],Date.now()),fees:{buy:buyFees,sell:sellFees,key:holdingFeeKey(FEES)}});}}:null;},
    references(value){MARKET_RESEARCH={priceReference(){return value;}};},
    payload:buildPayload,render:renderLive,${cloud?'alerts:reconcilePolicyAlerts,':''}
    plan(lots){return Object.assign(defaultHoldingPlan('600989'),{capital_base:100000,realized_pnl:0,checks:{bad_market_adverse:false,unclear_adverse:false,expectation_failed:false,no_progress:false,reason_changed:false},reviewed_at:new Date().toISOString(),position_key:holdingPositionKey(lots),fees_key:holdingFeeKey(FEES),reviewed_shares:lots.reduce((s,r)=>s+Number(r['股数']),0)});}
  };})();`);
  runInNewContext(source,context);
  const api=context.window.integration;
  const lots=[{'代码':'600989','名称':'测试股','买入日期':'2026-12-15','买入价':10,'股数':600},{'代码':'600989','名称':'测试股','买入日期':'2026-12-14','买入价':10,'股数':400}];
  const quotes={'600989':{code:'600989',price:10,quote_ts:stamp}};
  const account={schema_version:1,nav:20000,cash:10000,recorded_at:stamp},plan=api.plan(lots);
  api.set(lots,quotes,null,null);api.render();
  assert.match(live.innerHTML,/<th>现价<\/th>/);assert.match(live.innerHTML,/报价时间/);assert.match(live.innerHTML,/10\.00/);assert.equal(main.style.maxWidth,'none');
  assert.match(live.innerHTML,/参考操作交易价/);assert.match(live.innerHTML,/止盈参考价与分档动作/);assert.match(live.innerHTML,/尚无已确认交易动作/);
  api.set(lots,quotes,plan,account);
  let p=api.payload();assert.equal(p.rows.length,1);assert.equal(p.rows[0].shares,1000);
  assert.equal(p.rows[0].action,'持有','历史评分清仓不能驱动新的私人主动作');
  plan.checks.expectation_failed=true;plan.checks.reason_changed=true;
  p=api.payload();assert.equal(p.rows[0].action,'减仓');assert.equal(p.rows[0].sellShares,500);
  assert.ok(p.rows[0].net_profit<0,'扣费亏损不得隐藏或改成盈利');
  assert.equal(p.rows[0].afterShares,500);assert.ok(p.rows[0].afterWeight>0);
  const key=p.rows[0].policy.proposal_key;
  quotes['600989'].price=10.2;
  p=api.payload();assert.equal(p.rows[0].sellShares,500);assert.equal(p.rows[0].policy.proposal_key,key);
  api.render();assert.match(live.innerHTML,/操作后仓位/);assert.match(live.innerHTML,/七条止损/);assert.match(live.innerHTML,/600989/);assert.match(live.innerHTML,/卖出测算价 ¥<b[^>]*>10\.20/);assert.equal(p.holdings['600989'].operation_price,10.2);assert.match(live.innerHTML,/10%净亏触发参考/);
  api.references({fresh:true,value:{status:'ok',plan_available:true,as_of:'2026-12-15',scenarios:[{price:12},{price:14}]},plan:{available:true,stages:[{shares:500,remaining:500,net:900},{shares:500,remaining:0,net:1900}]}});
  api.render();assert.match(live.innerHTML,/第一档：到 ¥12.00 约卖一半（500股）/);assert.match(live.innerHTML,/第二档：到 ¥14.00 卖完剩余（500股）/);assert.match(live.innerHTML,/假设卖出后余 0 股/);assert.match(live.innerHTML,/扣费后净盈亏 ¥1,900.00/);
  assert.equal(api.payload().rows[0].action,'减仓','止盈情景不得改变七条主动作');
  api.set(lots,quotes,null,null);api.render();assert.equal(api.payload().rows[0].action,'待复核');
  assert.match(live.innerHTML,/第一档：到 ¥12.00 约卖一半（500股）/);assert.match(live.innerHTML,/第二档：到 ¥14.00 卖完剩余（500股）/);
  api.set(lots,quotes,plan,account);
  api.references({fresh:false,value:{status:'ok'}});api.render();assert.match(live.innerHTML,/历史情景已过期/);assert.doesNotMatch(live.innerHTML,/止盈参考 ¥14/);
  if(cloud){
    const a=api.alerts({},lots,quotes,now);assert.equal(a.changed.length,1);assert.equal(Object.keys(a.alerts).length,1);
    assert.equal(api.alerts(a.alerts,lots,quotes,now+1000).changed.length,0,'行情轮询不重复提醒同次减仓');
  }
  const changed=[{...lots[0],'股数':100},lots[1]];api.set(changed,quotes,plan,account);
  assert.equal(api.payload().rows[0].action,'待复核','实际台账改变后旧主观确认失效');
  quotes['600989'].price=8;api.set(lots,quotes,null,null);
  p=api.payload();assert.equal(p.rows[0].action,'退出');assert.equal(p.rows[0].sellShares,1000);assert.ok(p.rows[0].net_profit<0);
  quotes['600989'].quote_ts='2026-12-11T10:00:00+08:00';
  assert.equal(api.payload().rows[0].action,'待复核','过期报价不能计算当前价格风险');
  api.set(lots,{},null,null);
  assert.equal(api.payload().rows[0].action,'待复核','首个报价未到也应正常显示缺项');
  console.log(file+': real grouped payload, manual policy precedence, stable half, stale review, strict loss exit and policy alerts passed');
}

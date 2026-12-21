import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {browserTestRuntimes} from './browser-test-runtime.mjs';

// 验证真实页面传给自动复核的上下文，不仅验证独立纯函数。
for (const {file} of browserTestRuntimes(import.meta.url)) {
  const now = Date.parse('2026-11-16T18:05:00+08:00');
  class Clock extends Date { constructor(...args) { super(...(args.length ? args : [now])); } static now() { return now; } }
  const sandbox = {Date:Clock,module:{exports:{}},window:{__SITE__:{entries:{}}}};
  const code = '600989';
  const source = readFileSync(file,'utf8').replace(/\}\)\(\);\s*$/, `
    window.reviewTest={context:holdingReviewContext,
      set(entry,current=true,loaded=true,macro=null,macroError='',reference=null){
        ENTRIES={'600989':{...entry,__close_loaded:loaded}};
        CLOSE.state.snapshot={score_date:'2026-11-16'}; CLOSE.isCurrent=()=>current;
        INVESTMENT_VIEW={state:{value:macro,error:macroError}};
        MARKET_RESEARCH={priceReference(){return reference;}};
      }};
  })();`);
  runInNewContext(source,sandbox);
  const api = sandbox.window.reviewTest;
  const entry = {pe:12,pb:1.2,valuation_detail:{pe_percentile_source:'个股5年历史',pb_percentile_source:'个股5年历史'},
    buy_checks:[['pe_percentile',.2,.3],['pb_percentile',.2,.3],['pe_abs',12,20],['graham',14.4,50]]
      .map(([key,value,threshold])=>({key,value,threshold,known:true,label:key,hit:true})),
    capital_analysis:{status:'partial',score:null,as_of:'2026-11-16',missing:['股东身份待核验']}};
  api.set(entry);
  let context = api.context(code);
  assert.equal(context.valuation.known,true); assert.equal(context.valuation.low,true);
  assert.match(context.valuation.detail,/非盘中重算/);
  assert.equal(context.capital.score,null); assert.match(context.capital.detail,/股东身份待核验/);
  assert.equal(context.macro.known,false); assert.equal(context.target,null);
  const expensive = structuredClone(entry); expensive.buy_checks[0].value=.5;
  // 忽略旧hit标志，实际数值不再符合门槛就不把它当低估。
  api.set(expensive); assert.equal(api.context(code).valuation.low,false);
  for (const change of [e=>e.buy_checks.pop(),e=>{e.buy_checks[0].known=false;},e=>{e.pe=-1;},e=>{e.valuation_detail.pb_percentile_source='行业内截面';}]) {
    const missing = structuredClone(entry); change(missing); api.set(missing);
    assert.equal(api.context(code).valuation.known,false);
  }
  api.set(entry,false); assert.equal(api.context(code).valuation.known,false);
  api.set(entry,true,false); assert.equal(api.context(code).valuation.known,false);
  const macro = JSON.parse(readFileSync(new URL('./macro-liquidity-fixture.json',import.meta.url),'utf8'));
  api.set(entry,true,true,macro); context=api.context(code);
  assert.equal(context.macro.known,true); assert.equal(context.macro.score,macro.macro.score);
  assert.match(context.macro.detail,/已含国内资金面/);
  api.set(entry,true,true,macro,'更新失败'); assert.equal(api.context(code).macro.known,false);
  api.set(entry,true,true,{...macro,formula_version:'touzi-macro-v1'}); assert.equal(api.context(code).macro.known,false);
  const target={status:'ok',code};
  api.set(entry,true,true,null,'',{fresh:false,value:target}); assert.equal(api.context(code).target,null);
  api.set(entry,true,true,null,'',{fresh:true,value:target}); assert.equal(api.context(code).target.code,code);
  assert.match(source,/getReviewContext: holdingReviewContext/);
  assert.match(source,/d\.warnings\.join/);
  console.log(file+': verified close valuation, current liquidity macro, partial capital and frozen-target context passed');
}

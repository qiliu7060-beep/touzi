import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {browserTestRuntimes} from './browser-test-runtime.mjs';

// 使用真实应用的调度与适配，替身仅隔离网络与展示模块边界，避免触及用户账户。
for (const target of browserTestRuntimes(import.meta.url)) {
 for (const path of ['/legacy/my','/live/my.html','/legacy/my/','/live/pick.html','/legacy/pick','/report','/macro']) {
  let now=Date.parse('2026-12-17T10:00:00+08:00'),pending,model,marketOptions,holdingOptions;
  const timers=new Map(),listeners={},main={};let counter=0,marketReads=0,priceLoads=0;
  const intro={textContent:'录入之后系统持续跟踪；个股评分在交易日开盘后和收盘后发布，宏观评分每周更新一次'};
  class Clock extends Date {constructor(...args){super(...(args.length?args:[now]));}static now(){return now;}}
  const context={Date:Clock,module:{exports:{}},AbortSignal,window:{__SITE__:{entries:{}},location:{pathname:path}},
   document:{readyState:'loading',hidden:false,addEventListener(k,f){listeners[k]=f;},getElementById(){return null;},querySelector(s){return s==='main'?main:s==='main p.sub'?intro:null;},querySelectorAll(){return [];},createElement(){return {}; }},
   setTimeout(f,delay){timers.set(++counter,{f,delay});return counter;},clearTimeout(id){timers.delete(id);},
   __panel:{render(x){model=x;}},__readQuotes(callback){pending=callback;},__market(opts){marketOptions=opts;return {state:{lastSuccess:null},refresh(){marketReads++;opts.onChange?.();},loadHoldingPrices(){priceLoads++;}};},
   __macro(opts){return {state:{lastSuccess:null},refresh(){opts.onChange?.();},invalidate(){}};},
   __holding(opts){holdingOptions=opts;return {refresh(){},render(){}};}};
  let source=readFileSync(target.file,'utf8');
  source=source.replace(/\}\)\(\);\s*$/,`
   createFreshnessPanel=function(){return __panel;};buildFreshnessStatus=function(x){return x;};
   createMarketResearch=function(doc,opts){return __market(opts);};createMacroEnvironment=function(doc,opts){return __macro(opts);};
   createHoldingPolicy=function(doc,opts){return __holding(opts);};
   fetchQuotes=function(codes,callback){__readQuotes(callback);};wantedCodes=function(){return ['600519','000001'];};
   loadCloseScores=function(){return Promise.resolve(false);};refreshBuildState=function(){};renderPickFinancials=function(){};
   renderMonitor=function(){};apply=function(){};renderLive=function(){};renderLedger=function(){};renderKpi=function(){};
   renderScores=function(){};renderFinancials=function(){};renderStaticFinancialAlerts=function(){};
   renderOverview=function(){};scheduleComparison=function(){};buildPayload=function(){return {rows:[],meta:{count:0}};};
   window.__freshnessTest={render:renderDataFreshness,tick:tick,read:function(){return QUOTE_FRESHNESS;},seed:function(){LEDGER=[{'代码':'600519'}];},market:refreshMarketResearch};
  })();`);
  runInNewContext(source,context);const api=context.window.__freshnessTest;assert.equal(typeof api.render,'function');
  function nextTick(){timers.clear();return api.tick();}
  api.seed();api.render();assert.doesNotMatch(intro.textContent,/每周|开盘后/,'旧HTML也须纠正过时频率说明');
  const run=nextTick();assert.equal(model.quotes.lastAttempt,now);assert.equal(model.quotes.lastSuccess,null);
  assert.equal(marketOptions.checkMarket,true);assert.ok(marketReads>0,'没有详情也要检查公共行情分类');
  if(/\/my(?:\.html)?\/?$/.test(path))assert.ok(priceLoads>0,'canonical持仓路径自动加载两档止盈');
  const quote=(code,at)=>({code,price:10,quote_ts:new Date(at).toISOString()});
  pending({'600519':quote('600519',now),'000001':quote('000001',now-1000)},null);await run;
  assert.equal(model.quotes.valid,2);assert.equal(model.quotes.lastSuccess,now);assert.ok(model.quotes.source_from<model.quotes.source_to);
  const success=now;now+=1000;const failed=nextTick();pending({},'网络失败');await failed;
  assert.equal(model.quotes.lastSuccess,success);assert.equal(model.quotes.error,'网络失败');assert.equal(model.quotes.valid,0);
  now+=1000;const partial=nextTick();pending({'600519':quote('600519',now)},null);await partial;
  assert.equal(model.quotes.valid,1);assert.equal(model.quotes.total,2);assert.equal(model.quotes.lastSuccess,now);
  const valid=now;now+=180000;const stale=nextTick();pending({'600519':quote('600519',valid)},null);await stale;
  assert.equal(model.quotes.valid,0);assert.equal(model.quotes.lastSuccess,valid,'失效源不能刷新成功检查时间');
  now+=1000;const foreign=nextTick();pending({'600989':quote('600989',now)},null);await foreign;
  assert.equal(model.quotes.lastSuccess,valid,'未请求的其他股票不能刷新成功检查时间');
  assert.ok(timers.size<=1,'不新增并行调度器');
  context.document.hidden=true;const before=marketReads;await nextTick();assert.equal(marketReads,before);
  assert.ok(timers.size<=1);context.document.hidden=false;listeners.visibilitychange();assert.ok(timers.size<=1);
  assert.equal(holdingOptions.path,path);
 }
 console.log(target.file+': freshness adapter, canonical paths, automatic market/exit refresh, quote success/failure/partial/stale and single scheduler passed');
}

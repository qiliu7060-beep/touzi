import { validHoldingBaseline, evaluateHoldingReview, validHoldingValuationBaseline, freezeHoldingValuationBaseline, freezeHoldingBaseline } from './holding-review.mjs';
import { supportedPriceCode } from './price-target-code.mjs';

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
export function buildAutomaticHoldingPlan({code,plan,lots,fees_key,target,valuation,now=Date.now()}) {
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
export function validHoldingAccount(x, now=Date.now()) {
  return HPkeys(x,['schema_version','nav','cash','recorded_at']) && x.schema_version===1 && HPmoney(x.nav) && HPmoney(x.cash)
    && (x.nav===null || x.cash===null || x.cash<=x.nav) && (x.recorded_at===null ? x.nav===null&&x.cash===null : HPstamp(x.recorded_at,now));
}
export function validHoldingPlan(x, now=Date.now()) {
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
export function defaultHoldingPlan(code) {
  return {schema_version:1,code,cycle_id:'initial-'+code,capital_base:null,realized_pnl:null,buy_reason:'',expectation:'',review_on:null,
    checks:Object.fromEntries(HP_CHECKS.map(k=>[k,null])),allow_add:false,add_budget:null,available_shares:null,
    reviewed_at:null,position_key:null,fees_key:null,reviewed_shares:null};
}
export function holdingPositionKey(lots) {
  return JSON.stringify(lots.map(r=>[String(r['代码']||''),String(r['买入日期']||''),HPnum(r['买入价']),HPnum(r['股数'])])
    .sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b))));
}
export function holdingFeeKey(raw={}) {
  return JSON.stringify([raw.commission_rate==null?.00025:raw.commission_rate,raw.commission_min==null?5:raw.commission_min,
    raw.stamp_duty_rate==null?.0005:raw.stamp_duty_rate,raw.transfer_fee_rate==null?.00001:raw.transfer_fee_rate]);
}

export function evaluateHoldingPolicy(input) {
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


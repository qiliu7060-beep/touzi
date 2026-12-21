import { MARKET_CALENDAR, validCalendar, marketClock, calendarQuoteFresh } from './market-calendar.mjs';
import { supportedPriceCode } from './price-target-code.mjs';

const HR_DAY = 86400000;
function HRkeys(x, keys) { return !!x && typeof x==='object' && !Array.isArray(x) && Object.keys(x).sort().join(',')===keys.slice().sort().join(','); }
function HRday(x) { return typeof x==='string' && /^\d{4}-\d{2}-\d{2}$/.test(x) && Number.isFinite(Date.parse(x)) && new Date(x).toISOString().slice(0,10)===x; }
function HRstamp(x,now) { return typeof x==='string' && /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.test(x) && HRday(x.slice(0,10)) && Number.isFinite(Date.parse(x)) && Date.parse(x)<=now+60000; }
function HRprice(x) { return typeof x==='number' && Number.isFinite(x) && x>0 && x<1e6; }
function HRvaluation(x,now) {
  return HRkeys(x,['known','low','as_of','source','detail']) && typeof x.known==='boolean'
    && (x.known ? typeof x.low==='boolean' && HRday(x.as_of) : x.low===null && (x.as_of===null||HRday(x.as_of)))
    && (x.as_of===null || x.as_of<=new Date(now+28800000).toISOString().slice(0,10))
    && typeof x.source==='string' && x.source.length<=500 && typeof x.detail==='string' && x.detail.length<=2000;
}
export function validHoldingValuationBaseline(x,now=Date.now()) {
  return HRkeys(x,['code','as_of','recorded_at','origin','position_key','valuation']) && supportedPriceCode(x.code)
    && HRday(x.as_of) && HRstamp(x.recorded_at,now) && x.origin==='review'
    && typeof x.position_key==='string' && x.position_key.length>0 && x.position_key.length<=32768
    && HRvaluation(x.valuation,Date.parse(x.recorded_at)) && x.valuation.known && x.valuation.as_of===x.as_of
    && x.as_of<=new Date(Date.parse(x.recorded_at)+28800000).toISOString().slice(0,10);
}
export function freezeHoldingValuationBaseline({code,valuation,position_key,now=Date.now()}) {
  if(!HRvaluation(valuation,now)||!valuation.known||now-Date.parse(valuation.as_of+'T00:00:00+08:00')>7*HR_DAY)return null;
  const x={code,as_of:valuation.as_of,recorded_at:new Date(now).toISOString(),origin:'review',position_key,valuation:structuredClone(valuation)};
  return validHoldingValuationBaseline(x,now)?x:null;
}
export function validHoldingBaseline(x,now=Date.now()) {
  return HRkeys(x,['code','method','snapshot_id','as_of','recorded_at','anchor_price','target20','target60','origin','position_key','valuation_at_start'])
    && supportedPriceCode(x.code) && x.method==='trend-60-log-20-60-v1' && /^[a-f0-9]{64}$/.test(x.snapshot_id)
    && HRday(x.as_of) && HRstamp(x.recorded_at,now) && x.as_of<=new Date(Date.parse(x.recorded_at)+28800000).toISOString().slice(0,10)
    && [x.anchor_price,x.target20,x.target60].every(HRprice) && x.target20>x.anchor_price && x.target60>x.target20
    && x.origin==='review' && typeof x.position_key==='string' && x.position_key.length>0 && x.position_key.length<=32768
    && HRvaluation(x.valuation_at_start,Date.parse(x.recorded_at));
}
export function freezeHoldingBaseline({code,target,position_key,valuation,now=Date.now()}) {
  if(target?.schema_version!==2||target.kind!=='touzi-price-target-v2'||target.status!=='ok'||target.code!==code||target.method!=='trend-60-log-20-60-v1'||!target.plan_available
    ||target.as_of!==HRlatest(now,MARKET_CALENDAR)||!HRstamp(target.built_at,now)||now-Date.parse(target.built_at)>7*HR_DAY
    ||!calendarQuoteFresh({price:target.reference_price,quote_ts:target.quote_at},now,MARKET_CALENDAR)) return null;
  const model=target.model;
  if(!model||model.sample_days!==60||![model.slope_daily,model.volatility_daily].every(Number.isFinite)||model.slope_daily<=0||model.volatility_daily<0
    ||![model.anchor_price,model.ma20,model.ma60].every(HRprice)||!(model.anchor_price>model.ma20&&model.ma20>model.ma60)
    ||!Array.isArray(target.scenarios)||target.scenarios.length!==2)return null;
  for(const horizon of [20,60]){
    const item=target.scenarios.find(x=>x.horizon===horizon),center=model.anchor_price*Math.exp(model.slope_daily*horizon),width=model.volatility_daily*Math.sqrt(horizon);
    if(!item||![item.price,item.low,item.high].every(HRprice)||Math.abs(item.price-Math.round(center*100)/100)>.00001
      ||Math.abs(item.low-Math.round(center*Math.exp(-width)*100)/100)>.00001||Math.abs(item.high-Math.round(center*Math.exp(width)*100)/100)>.00001)return null;
  }
  const initial=HRvaluation(valuation,now)&&(!valuation.known||now-Date.parse(valuation.as_of+'T00:00:00+08:00')<=7*HR_DAY)?structuredClone(valuation):{known:false,low:null,as_of:null,source:'',detail:'建立基准时估值未核验'};
  const result={code,method:target.method,snapshot_id:target.snapshot_id,as_of:target.as_of,recorded_at:new Date(now).toISOString(),anchor_price:target.model?.anchor_price,
    target20:target.scenarios?.find(x=>x.horizon===20)?.price,target60:target.scenarios?.find(x=>x.horizon===60)?.price,origin:'review',position_key,valuation_at_start:initial};
  return validHoldingBaseline(result,now)?result:null;
}
function HRopen(day,calendar) { return marketClock(Date.parse(day+'T16:00:00+08:00'),calendar)?.open===true; }
function HRlatest(now,calendar) {
  const clock=marketClock(now,calendar);if(!clock)return null;
  let stamp=Date.parse(clock.day+'T12:00:00Z');
  if(clock.open&&new Date(now+28800000).toISOString().slice(11,16)>='15:00')return clock.day;
  for(let i=0;i<25;i++){stamp-=HR_DAY;const day=new Date(stamp).toISOString().slice(0,10);if(day<calendar.start)return null;if(HRopen(day,calendar))return day;}
  return null;
}
export function validateHoldingEvidence(x,code,now,calendar) {
  if(!validCalendar(calendar)||!x||x.schema_version!==1||x.kind!=='touzi-holding-evidence-v1'||x.status!=='ok'||x.code!==code
    ||x.basis!=='qfq-and-raw'||typeof x.source!=='string'||!x.source||x.as_of!==HRlatest(now,calendar)||!HRstamp(x.built_at,now)
    ||now-Date.parse(x.built_at)>20*HR_DAY||x.as_of!==HRlatest(Date.parse(x.built_at),calendar)||!HRstamp(x.quote_at,Date.parse(x.built_at))||!HRstamp(x.quote_at,now)||!Array.isArray(x.bars)||!x.bars.length||x.bars.length>400
    ||!Array.isArray(x.errors)||x.errors.length
    ||x.warnings!==undefined&&(!Array.isArray(x.warnings)||x.warnings.length>20||x.warnings.some(v=>typeof v!=='string'||v.length>1000))
    ||x.source_state!==undefined&&!['fresh','retained'].includes(x.source_state))return false;
  let previous='';
  for(const bar of x.bars){if(!HRkeys(bar,['day','close','qfq_close','volume'])||!HRday(bar.day)||bar.day<=previous||bar.day>x.as_of||!HRopen(bar.day,calendar)
    ||![bar.close,bar.qfq_close].every(HRprice)||!Number.isFinite(bar.volume)||bar.volume<0)return false;previous=bar.day;}
  const last=x.bars.at(-1);
  return last.day===x.as_of&&last.volume>0&&!!calendarQuoteFresh({price:last.close,quote_ts:x.quote_at},Date.parse(x.built_at),calendar);
}
export function evaluateHoldingReview({code,baseline,history,calendar,now=Date.now(),valuation,valuation_baseline,macro,attainment='any-close'}) {
  const result={expectation:{known:false,hit:null,reason:'缺少固定预测基准',elapsed:null,achieved_on:null},reason:{known:false,hit:null,reason:'建立基准时低估值理由未核验'},trend:null,suggestions:[],missing:[]};
  const evidence=validateHoldingEvidence(history,code,now,calendar);
  if(evidence){
    const sample=history.bars.filter(x=>x.volume>0).slice(-60);
    const present=new Set(history.bars.map(x=>x.day));
    let continuous=sample.length===60;
    if(continuous)for(let stamp=Date.parse(sample[0].day+'T12:00:00Z');stamp<=Date.parse(history.as_of+'T12:00:00Z');stamp+=HR_DAY){
      const day=new Date(stamp).toISOString().slice(0,10);if(HRopen(day,calendar)&&!present.has(day)){continuous=false;break;}
    }
    if(continuous){
      const logs=sample.map(x=>Math.log(x.qfq_close)),mean=logs.reduce((a,b)=>a+b,0)/60;
      const slope=logs.reduce((s,v,i)=>s+(i-29.5)*(v-mean),0)/logs.reduce((s,_,i)=>s+(i-29.5)**2,0);
      const factor=sample.at(-1).close/sample.at(-1).qfq_close,close=sample.at(-1).close;
      const ma20=sample.slice(-20).reduce((s,x)=>s+x.qfq_close*factor,0)/20,ma60=sample.reduce((s,x)=>s+x.qfq_close*factor,0)/60;
      result.trend={as_of:history.as_of,close,ma20,ma60,slope_daily:slope,weak:close<ma20&&ma20<ma60&&slope<=0};
      result.suggestions.push('走势证据 '+history.as_of+'：收盘 '+close.toFixed(2)+'，MA20 '+ma20.toFixed(2)+'，MA60 '+ma60.toFixed(2)+'，日趋势 '+(slope*100).toFixed(3)+'%（对数斜率）');
      const macroValid=macro?.known===true&&Number.isFinite(macro.score)&&macro.score>=0&&macro.score<=100&&HRday(macro.as_of)&&macro.as_of<=new Date(now+28800000).toISOString().slice(0,10)&&Date.parse(new Date(now+28800000).toISOString().slice(0,10))-Date.parse(macro.as_of)<=7*HR_DAY;
      result.suggestions.push(macroValid&&macro.score<45&&result.trend.weak?'宏观低于45分且个股走势偏弱，建议优先复核风险和仓位；此项不直接触发退出'
        :macroValid&&macro.score<45?'宏观低于45分，但个股未形成弱势组合；信号有分歧，建议谨慎观察仓位，不因单一宏观分自动退出'
        :result.trend.weak?'个股收盘低于20日、60日均线且趋势偏弱，建议加强风险观察'+(macroValid?'；宏观未低于45分，信号有分歧':'')
        :'个股走势未满足弱势组合，继续观察已有止损条件');
      if(macroValid)result.suggestions.push('宏观证据 '+macro.as_of+'：总分 '+macro.score.toFixed(1)+'/100；'+(macro.detail||'按已核验当前宏观评估'));
      else result.missing.push('当前宏观证据待核验，不能形成宏观与走势联合建议');
    }else result.missing.push(sample.length<60?'个股走势不足60个有效收盘':'个股走势窗口存在缺失交易日日线，不能推断连续趋势');
  }else result.missing.push('个股收盘证据缺失、过期或未通过核验');
  const targetValid=validHoldingBaseline(baseline,now)&&baseline.code===code;
  const independent=validHoldingValuationBaseline(valuation_baseline,now)&&valuation_baseline.code===code;
  const initial=independent?valuation_baseline.valuation:valuation_baseline===undefined&&targetValid?baseline.valuation_at_start:null;
  const initialDay=independent?valuation_baseline.as_of:targetValid?baseline.as_of:null;
  if(initial?.known&&initial.low===false)result.reason={known:true,hit:false,reason:'本次建档时不符合低估值门槛；低估值理由变化规则不适用'};
  else if(initial?.known&&initial.low===true&&HRvaluation(valuation,now)&&valuation.known&&valuation.as_of>=initialDay&&Date.parse(new Date(now+28800000).toISOString().slice(0,10))-Date.parse(valuation.as_of)<=7*HR_DAY)
    result.reason={known:true,hit:!valuation.low,reason:valuation.low?'PE/PB低估值门槛仍成立：'+valuation.detail:'原低估值理由已不满足：'+valuation.detail};
  if(!targetValid)return result;
  if(!evidence){result.expectation.reason='收盘证据未核验，不能判定预期失败';return result;}
  const anchor=history.bars.find(x=>x.day===baseline.as_of);
  if(!anchor||Math.abs(anchor.close-baseline.anchor_price)>.011){result.expectation.reason='固定基准收盘缺失或普通价格发生修订，待核验';return result;}
  const days=[];
  for(let stamp=Date.parse(baseline.as_of+'T12:00:00Z')+HR_DAY;stamp<=Date.parse(history.as_of+'T12:00:00Z');stamp+=HR_DAY){
    const day=new Date(stamp).toISOString().slice(0,10);if(day<calendar.start||day>calendar.end){result.expectation.reason='复核期超出核验日历';return result;}if(HRopen(day,calendar))days.push(day);
  }
  result.expectation.elapsed=days.length;
  const first60=days.slice(0,60),rows=new Map(history.bars.map(x=>[x.day,x]));
  if(first60.some(day=>!rows.has(day))){result.expectation.reason='复核期存在缺失日线，不能认定未达预期';return result;}
  if(attainment!=='any-close'){result.expectation.reason='目标达标口径尚待确定';return result;}
  const achieved=first60.find(day=>{const bar=rows.get(day);return bar.volume>0&&bar.qfq_close/anchor.qfq_close*baseline.anchor_price>=baseline.target60-.0000001;});
  if(achieved)result.expectation={known:true,hit:false,reason:'60交易日期间已收盘达到固定目标（复权映射至基准）',elapsed:days.length,achieved_on:achieved};
  else if(days.length>=60)result.expectation={known:true,hit:true,reason:'60个交易日已满，期间有效收盘未达到固定目标',elapsed:days.length,achieved_on:null};
  else result.expectation={known:true,hit:false,reason:days.length>=20?'已满20交易日，仅提示进度；60日主复核尚未到期':'60交易日主复核尚未到期',elapsed:days.length,achieved_on:null};
  return result;
}

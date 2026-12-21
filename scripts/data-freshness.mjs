// 页面读取状态与数据本身的时间分离；不请求数据、不改变策略门槛。
function freshnessStamp(value) {
  if (value === null || value === undefined || value === '') return null;
  const stamp = typeof value === 'number' ? value : Date.parse(value);
  return Number.isFinite(stamp) && stamp > 0 ? stamp : null;
}
function freshnessDay(stamp) { return new Date(stamp + 28800000).toISOString().slice(0,10); }
function freshnessExpected(now, calendar, calendarCheck) {
  if (!Number.isFinite(now) || !calendar || calendarCheck && !calendarCheck(calendar)
    || !Array.isArray(calendar.closures)) return null;
  let day = freshnessDay(now);
  if (day < calendar.start || day > calendar.end) return null;
  const minute = new Date(now + 28800000).toISOString().slice(11,16);
  if (minute < '15:00') day = new Date(Date.parse(day+'T12:00:00Z')-86400000).toISOString().slice(0,10);
  for (let i=0;i<40;i++) {
    if(day < calendar.start) return null;
    const weekday=new Date(day+'T12:00:00Z').getUTCDay();
    if(weekday!==0&&weekday!==6&&!calendar.closures.some(r=>day>=r[0]&&day<=r[1])) return day;
    day=new Date(Date.parse(day+'T12:00:00Z')-86400000).toISOString().slice(0,10);
  }
  return null;
}
export function buildFreshnessStatus({now,calendar,calendarCheck,close,macro,market,quotes}={}) {
  const expected=freshnessExpected(now,calendar,calendarCheck);
  const today=Number.isFinite(now)?freshnessDay(now):null;
  const previous=today?freshnessExpected(Date.parse(today+'T14:59:00+08:00'),calendar,calendarCheck):null;
  const minute=Number.isFinite(now)?new Date(now+28800000).toISOString().slice(11,16):'';
  const items=[];
  for(const [id,label,state,start] of [['close','收盘评分',close,'17:23'],['macro','宏观环境',macro,'17:35'],['market','行情分类',market,'17:45']]) {
    const value=id==='close'?state?.snapshot:state?.value;
    const date=id==='close'?value?.score_date:value?.as_of;
    const built=value?.built_at||null, stamp=freshnessStamp(built);
    const item={id,label,status:'unavailable',severity:'warning',message:'尚无有效数据，页面将自动检查',data_date:date||null,built_at:built,
      last_attempt_at:freshnessStamp(state?.lastAttempt),last_success_at:freshnessStamp(state?.lastSuccess),expected_date:expected};
    const failed=id==='close'?(state?.sourceFailure||!!state?.error&&state.sourceFailure!==false):!!state?.error;
    if(failed){item.status='error';item.severity='error';item.message='读取或来源核验失败；保留原日期的最近有效结果，自动重试。'+(state.error||'来源读取失败');}
    else if(!expected){item.status='unknown';item.message='交易日历无法核验，数据仅作历史参考';}
    else if(!value){item.status=state?.loading?'loading':'unavailable';item.message=state?.loading?'正在检查数据，尚未成功核验':'尚无有效数据，页面将自动检查';}
    else if(!/^\d{4}-\d{2}-\d{2}$/.test(date||'')||stamp===null||stamp>now+60000||date>today){item.status='invalid';item.severity='error';item.message='数据日期或生成时间无效，不能作为当前结果';}
    else if(date>=expected){item.status='current';item.severity='ok';item.message='最近应有批次已读取核验';
      if(state?.status==='historical'){item.status='stale';item.severity='warning';item.message='输入证据已过期，保留历史参考';}}
    else if(expected===today&&date===previous){item.status=minute<start?'waiting':'pending';item.severity=minute<start?'info':'warning';
      item.message=minute<start?'等待当日更新；首轮计划北京时间'+start+'启动':'当日新批次尚未发布，仍显示'+date+'数据；页面自动检查。首轮计划'+start+'启动，完成以实际发布为准';}
    else {item.status='stale';item.message='数据过期 / 更新延迟；应有数据日 '+expected+'，当前仍为 '+date+'，自动检查恢复';}
    if(id==='macro') {
      item.message+='。月/季及事件观测期与取源、计算时间分别保留，逐项频率见宏观详情';
      item.computed_at=value?.macro?.computed_at||null;
      const fetched=Object.values(value?.macro?.inputs||{}).map(input=>freshnessStamp(input.fetched_at)).filter(stamp=>stamp!==null);
      item.source_fetched_from=fetched.length?Math.min(...fetched):null;
      item.source_fetched_to=fetched.length?Math.max(...fetched):null;
    }
    if(id==='close') item.message+='。正式评分按交易日收盘批次，股东及财务资料按披露周期更新';
    items.push(item);
  }
  const q=quotes||{}, total=Number.isSafeInteger(q.total)&&q.total>=0?q.total:null;
  const valid=Number.isSafeInteger(q.valid)&&q.valid>=0&&total!==null&&q.valid<=total?q.valid:null;
  const quote={id:'quotes',label:'现价与价格止损',status:'unavailable',severity:'warning',message:'报价尚未核验',data_date:null,built_at:null,
    last_attempt_at:freshnessStamp(q.lastAttempt),last_success_at:freshnessStamp(q.lastSuccess),expected_date:null,
    source_from:q.source_from||null,source_to:q.source_to||null};
  if(total===0){Object.assign(quote,{status:'idle',severity:'info',message:'无跟踪标的，无需请求报价'});}
  else if(q.error){Object.assign(quote,{status:'error',severity:'error',message:'报价读取失败或部分缺失：'+q.error+'；有效 '+(valid??'未知')+' / '+(total??'未知')+'，自动重试'});}
  else if(total!==null&&valid===total&&total>0){Object.assign(quote,{status:'current',severity:'ok',message:'有效报价 '+valid+' / '+total+'；逐股源时间及价格止损独立核验'});}
  else if(total!==null){quote.message='报价过期、缺失或待核验；有效 '+(valid??'未知')+' / '+total+'，自动检查';quote.status='stale';}
  items.push(quote);
  const order=['ok','info','warning','error'];
  return {severity:items.reduce((v,x)=>order.indexOf(x.severity)>order.indexOf(v)?x.severity:v,'ok'),items};
}
function freshnessTime(value) {
  const stamp=freshnessStamp(value);
  return stamp===null?'尚无成功记录 / 未提供':new Date(stamp+28800000).toISOString().slice(0,19).replace('T',' ');
}
export function createFreshnessPanel(doc) {
  let host=null,summary=null;const rows=new Map();
  const colors={ok:'#166534',info:'#1e40af',warning:'#92400e',error:'#b91c1c'};
  function node(parent,tag,text){const el=doc.createElement(tag);if(text)el.textContent=text;if(parent)parent.appendChild(el);return el;}
  function render(model){
    const main=doc.querySelector('main');if(!main||!doc.createElement)return;
    if(!host){host=doc.getElementById('__data-freshness');if(!host){host=node(null,'section');host.id='__data-freshness';host.className='card';main.insertBefore(host,main.firstChild);}
      const heading=node(host,'h2','数据自动更新状态');heading.style.margin='0 0 6px';summary=node(host,'p');summary.style.margin='4px 0';summary.setAttribute('role','status');
      const explanation=node(host,'p','以下时间均为北京时间。观测 / 报告期、来源成功获取、评分计算、批次生成与本页读取时间不同。本页读取成功不代表后台今天重新检查了全部来源；缺少今日合格结果时保持待核验，不推断失败原因。页面保留最近有效分数及原日期；获取时间变新不代表新增观测，启动时间不保证完成时间。');explanation.className='small';explanation.style.margin='4px 0';explanation.style.fontSize='14px';}
    // 其他模块可能在前面挂载卡片，保持状态区在页面顶部。
    if(main.firstChild!==host)main.insertBefore(host,main.firstChild);
    host.setAttribute('data-freshness-severity',model.severity);host.style.border='2px solid '+colors[model.severity];
    summary.textContent=model.severity==='error'?'更新检查失败，请留意以下异常':model.severity==='warning'?'部分数据尚未更新或已过期，请留意以下状态':'自动检查已启用';
    summary.style.fontWeight='700';summary.style.color=colors[model.severity];
    for(const item of model.items){let row=rows.get(item.id);if(!row){const box=node(host,'div');box.setAttribute('data-freshness-item',item.id);box.style.padding='6px 0';box.style.fontSize='14px';box.style.borderTop='1px solid #d1d5db';row={box,title:node(box,'strong'),message:node(box,'span'),times:node(box,'p')};rows.set(item.id,row);}
      row.box.setAttribute('data-freshness-status',item.status);row.title.textContent=item.label;row.title.style.color=colors[item.severity];row.message.textContent=' · '+item.message;row.times.style.margin='2px 0 0';row.times.style.fontSize='14px';
      row.times.textContent=(item.id==='quotes'?'行情源时间 '+freshnessTime(item.source_from)+' ～ '+freshnessTime(item.source_to):'数据日 '+(item.data_date||'未提供')+'；最后生成时间 '+freshnessTime(item.built_at))
        +(item.id==='macro'?'；宏观计算 '+freshnessTime(item.computed_at)+'；逐源成功获取范围 '+freshnessTime(item.source_fetched_from)+' ～ '+freshnessTime(item.source_fetched_to):'')
        +'；本页最近读取成功 '+freshnessTime(item.last_success_at)+'；本页最近尝试 '+freshnessTime(item.last_attempt_at);row.times.className='small';
    }
  }
  return {render};
}

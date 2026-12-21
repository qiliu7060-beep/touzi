import { holdingPositionKey, holdingFeeKey, defaultHoldingPlan, evaluateHoldingPolicy, validHoldingAccount, validHoldingPlan, buildAutomaticHoldingPlan } from './holding-policy.mjs';

import { validateHoldingEvidence } from './holding-review.mjs';

function hpBrowserNode(doc,parent,tag,id,text) {
  const node=doc.createElement(tag);if(id)node.id=id;if(text)node.textContent=text;if(parent)parent.appendChild(node);return node;
}
async function hpBrowserRead(response,maximum=4*1024*1024) {
  if(!response.ok)throw Error('请求失败（'+response.status+'）');
  if(Number(response.headers.get('content-length')||0)>maximum)throw Error('响应超限');
  const reader=response.body?.getReader();if(!reader)throw Error('响应不可读取');
  let size=0;const chunks=[];
  try{for(;;){const r=await reader.read();if(r.done)break;size+=r.value.length;if(size>maximum)throw Error('响应超限');chunks.push(r.value);}}
  finally{await reader.cancel().catch(()=>{});}
  const bytes=new Uint8Array(size);let at=0;for(const x of chunks){bytes.set(x,at);at+=x.length;}
  return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
}
export function createHoldingPolicy(doc,options) {
  const now=options.now||Date.now;
  const automaticMode=typeof options.getReviewContext==='function';
  const evidence=new Map();let evidenceGeneration=null;
  const state={owner:null,actor:'',loaded:false,busy:false,error:'',uncertain:false,account:{revision:0,settings:null},plans:{},code:''};
  let automaticGeneration=null,automaticQueued=false,automaticUncertain=false;
  let generation=0,lastAttempt=null,accountDirty=false,planDirty=false,newRound=false,notifying=false,selectorKey='';
  const nodes={},main=doc.querySelector('main');let host=null;
  function lots(code=state.code){return (options.getLedger?.()||[]).filter(r=>String(r['代码'])===code);}
  function codes(){return [...new Set((options.getLedger?.()||[]).map(r=>String(r['代码'])))].sort();}
  function feeKey(){return holdingFeeKey(options.getFees?.()||{});}
  function reset(){
    const raw=options.owner?.();
    // /api/me仅公开displayName；无稳定ID时使用对象身份作本页会话代际，服务端actor绑定才决定读写主体。
    const owner=raw&&typeof raw==='object'?(raw.userId||raw.id||raw.user_id||raw):raw||null;
    if(owner!==state.owner){
      generation++;Object.assign(state,{owner,actor:'',loaded:false,busy:false,error:'',uncertain:false,account:{revision:0,settings:null},plans:{},code:''});
      evidence.clear();evidenceGeneration=null;automaticGeneration=null;automaticUncertain=false;
      lastAttempt=null;accountDirty=false;planDirty=false;newRound=false;selectorKey='';clearFields();
    }
    return generation;
  }
  function notify(){if(notifying)return;notifying=true;try{options.onChange?.();}finally{notifying=false;}}
  function clearFields(){
    for(const key of ['nav','cash','capital_base','realized_pnl','buy_reason','expectation','review_on','add_budget','available_shares'])if(nodes[key])nodes[key].value='';
    for(const key of ['bad_market_adverse','unclear_adverse','expectation_failed','no_progress','reason_changed'])if(nodes[key])nodes[key].value='';
    if(nodes.allow_add)nodes.allow_add.checked=false;
  }
  function input(parent,key,label,type='text'){
    const field=hpBrowserNode(doc,parent,'label','',label+' ');
    const node=hpBrowserNode(doc,field,'input','__holding-'+key);node.type=type;
    if(type==='text'){node.setAttribute('inputmode','decimal');node.maxLength=20;}
    node.addEventListener('input',()=>{if(['nav','cash'].includes(key))accountDirty=true;else planDirty=true;});
    return nodes[key]=node;
  }
  function button(parent,id,text,handler){const node=hpBrowserNode(doc,parent,'button',id,text);node.type='button';node.addEventListener('click',handler);return node;}
  if(main&&/(?:^|\/)my(?:\.html)?\/?$/.test(options.path||'')){
    host=hpBrowserNode(doc,null,'section','__holding-policy');host.className='card';main.insertBefore(host,main.firstChild);
    hpBrowserNode(doc,host,'h2','','持仓操作计划');
    hpBrowserNode(doc,host,'p','','系统自动核验价格风险；预期和低估值理由按数据复核，资金及行情主观判断仍待你确认，“持有观察”仅表示已核验部分未触发退出，不代表七条都安全。建议不会自动交易或修改持仓；实际成交后，请更新台账及本轮已实现净盈亏，再复核计划。');
    const account=hpBrowserNode(doc,host,'fieldset','');account.style.display='grid';account.style.gap='12px';hpBrowserNode(doc,account,'legend','','账户资料（按填写基准估算仓位）');
    input(account,'nav','当前账户总资产（元）');input(account,'cash','可用现金（元）');
    nodes.accountSave=button(account,'__holding-account-save','保存账户资料',()=>saveAccount());
    nodes.accountInfo=hpBrowserNode(doc,account,'p','__holding-account-info');
    const plan=hpBrowserNode(doc,host,'fieldset','');plan.style.display='grid';plan.style.gap='12px';hpBrowserNode(doc,plan,'legend','','每只股票的确认');
    const label=hpBrowserNode(doc,plan,'label','','持仓股票 ');nodes.code=hpBrowserNode(doc,label,'select','__holding-code');nodes.code.setAttribute('aria-label','选择持仓股票');
    nodes.code.addEventListener('change',()=>select(nodes.code.value));
    input(plan,'capital_base','本轮首次建仓时账户总资金（元）');
    input(plan,'realized_pnl','本轮已实现净盈亏（元，无卖出请确认填0）');
    for(const [key,title] of [['buy_reason',automaticMode?'买入理由备注（选填；低估值由系统核验）':'买入理由'],['expectation',automaticMode?'预期备注（选填；目标由系统冻结）':'买入预期']]){
      const label=hpBrowserNode(doc,plan,'label','',title+' ');nodes[key]=hpBrowserNode(doc,label,'textarea','__holding-'+key);nodes[key].maxLength=512;
      nodes[key].addEventListener('input',()=>{planDirty=true;});
    }
    input(plan,'review_on','长期无行情的复核日期','date');
    const flags=[['bad_market_adverse','② 行情不好且走势对我不利'],['unclear_adverse','③ 看不懂走势且走势对我不利'],['expectation_failed','④ 没有实现买入预期'],['no_progress','⑤ 长时间没有行情'],['reason_changed','⑥ 买入理由不存在、变化或被澄清']];
    for(const [key,title] of flags){
      const label=hpBrowserNode(doc,plan,'label','',title+' ');if(automaticMode&&['expectation_failed','reason_changed'].includes(key))label.hidden=true;nodes[key]=hpBrowserNode(doc,label,'select','__holding-'+key);
      for(const [value,text] of [['','待确认'],['false','否'],['true','是']]){const option=hpBrowserNode(doc,nodes[key],'option','',text);option.value=value;option.setAttribute('value',value);}
      nodes[key].addEventListener('change',()=>{planDirty=true;});
    }
    const add=hpBrowserNode(doc,plan,'label','','我确认本次是正常回调，买入理由仍成立，允许按预算加仓 ');
    nodes.allow_add=hpBrowserNode(doc,add,'input','__holding-allow_add');nodes.allow_add.type='checkbox';nodes.allow_add.addEventListener('change',()=>{planDirty=true;});
    input(plan,'add_budget','本次加仓预算（元，选填）');input(plan,'available_shares','券商可卖股数（选填，不填按买入日估算）');
    nodes.planSave=button(plan,'__holding-plan-save','保存并复核本次计划',()=>savePlan());
    nodes.newRound=button(plan,'__holding-new-round','开始新一轮／更正资金基准',()=>{
      const confirm=options.confirm||globalThis.confirm;if(typeof confirm!=='function'||!confirm('重新设置本轮资料会清空主观确认、已实现盈亏和资金基准。请确认确为新一轮或需要更正记录；持仓本身不会改变。'))return;
      newRound=true;planDirty=false;hydratePlan(true);state.error='本轮资料已清空，填写并保存后生效';render();
    });
    nodes.reload=button(host,'__holding-reload','重新读取并核对保存结果',()=>refresh(true));
    nodes.status=hpBrowserNode(doc,host,'p','__holding-status');nodes.status.setAttribute('role','status');
    nodes.action=hpBrowserNode(doc,host,'h3','__holding-action');
    nodes.rules=hpBrowserNode(doc,host,'div','__holding-rules');
    nodes.automatic=hpBrowserNode(doc,host,'p','__holding-automatic');
    nodes.result=hpBrowserNode(doc,host,'p','__holding-result');nodes.details=hpBrowserNode(doc,host,'p','__holding-details');
    hpBrowserNode(doc,host,'p','','第1条按本轮累计净亏达到初始总资金5%；第7条按当前持仓含费净亏严格超过10%。第4—6条本次只建议减半一次，多个条件不叠加。扣费净盈亏可为负；报价、费用和资产基准均是测算，实际可买卖数量与交割以券商为准。');
  }
  function hydrateAccount(force=false){
    if(!host||accountDirty&&!force)return;const a=state.account.settings;
    nodes.nav.value=a?.nav??'';nodes.cash.value=a?.cash??'';accountDirty=false;
  }
  function hydratePlan(force=false){
    if(!host||planDirty&&!force)return;
    if(!state.code)return;
    const plan=!newRound&&state.plans[state.code]?.plan||defaultHoldingPlan(state.code);
    for(const key of ['capital_base','realized_pnl','buy_reason','expectation','review_on','add_budget','available_shares'])nodes[key].value=plan[key]??'';
    for(const key of Object.keys(plan.checks))nodes[key].value=plan.checks[key]===null?'':String(plan.checks[key]);
    nodes.allow_add.checked=plan.allow_add;nodes.capital_base.readOnly=!newRound&&plan.capital_base!==null;
    planDirty=false;
  }
  function reviewContext(code){
    try{return options.getReviewContext?.(code)||{};}catch{return {};}
  }
  // 只读取公开历史，私人基准和持仓不传给来源。每股节流并限制两个请求。
  async function refreshEvidence(force=false){
    const version=reset();if(!automaticMode||!state.owner||doc.hidden||evidenceGeneration===version)return false;
    const pending=codes().slice(0,100).filter(code=>!evidence.has(code)||force||now()-evidence.get(code).attempt_at>=300000);
    if(!pending.length)return false;evidenceGeneration=version;
    async function worker(){
      for(;;){
        if(version!==reset()||doc.hidden)return;
        const code=pending.shift();if(!code)return;
        const prior=evidence.get(code)?.value;
        const retained=()=>validateHoldingEvidence(prior,code,now(),options.calendar)?prior:null;
        evidence.set(code,{value:retained(),error:'正在更新历史收盘证据',attempt_at:now()});
        let invalidatePrevious=false;
        try{
          const base=options.cloud?'':'https://a-share-long-term-dashboard.hybrid-klluq-3476.chatgpt.site';
          const response=await options.fetch(base+'/api/holding-evidence?code='+code,{cache:'no-store',redirect:'manual',signal:AbortSignal.timeout(12000)});
          if(!response.ok){
            invalidatePrevious=true;
            if(response.status===503){
              const failed=await hpBrowserRead(new Response(response.body,{status:200,headers:response.headers}),256*1024);
              invalidatePrevious=failed?.failure?.kind!=='transport'||failed.failure.invalidate_previous!==false;
              throw Error(Array.isArray(failed.errors)?failed.errors.join('；'):'历史来源暂不可用');
            }
            throw Error('历史接口请求失败（'+response.status+'）');
          }
          invalidatePrevious=true;
          const value=await hpBrowserRead(response,256*1024);
          if(!validateHoldingEvidence(value,code,now(),options.calendar)){invalidatePrevious=true;throw Error('历史收盘日期、价格或来源未通过核验');}
          if(version!==reset())return;
          evidence.set(code,{value,error:(value.warnings||[]).join('；'),attempt_at:now()});
        }catch(error){if(version!==reset())return;const value=invalidatePrevious?null:retained();evidence.set(code,{value,error:(value?'历史来源刷新失败，继续使用仍有效的已核验收盘证据：':'自动复核历史待核验：')+error.message,attempt_at:now()});}
      }
    }
    try{await Promise.all([worker(),worker()]);if(version===reset()){render();notify();}return true;}
    finally{if(evidenceGeneration===version)evidenceGeneration=null;}
  }
  function evaluate(code,quote){
    reset();const q=quote||(options.getQuotes?.()||{})[code]||null;
    const readState=state.loaded&&!state.uncertain?'ready':state.error||state.uncertain?'error':'loading';
    return evaluateHoldingPolicy({code,lots:lots(code),plan:state.plans[code]?.plan||null,account:state.account.settings,plan_read_state:readState,
      quote:q,now:now(),calendar:options.calendar,quote_fresh:!!q&&!!options.quoteFresh?.(q,now()),
      fees:{buy:options.buyFees,sell:options.sellFees,key:feeKey()},
      automatic_evidence:automaticMode?{...reviewContext(code),history:evidence.get(code)?.value||null}:undefined});
  }
  function render(){
    reset();scheduleAutomatic();if(!host)return;
    const list=codes(),key=list.join('|');
    if(selectorKey!==key){
      selectorKey=key;nodes.code.textContent='';
      for(const code of list){const option=hpBrowserNode(doc,nodes.code,'option','',code);option.value=code;option.setAttribute('value',code);}
      if(!list.includes(state.code)){state.code=list[0]||'';newRound=false;planDirty=false;hydratePlan(true);}
      nodes.code.value=state.code;
    }
    nodes.status.textContent=state.error||(!state.owner?'登录后可保存个人计划':!state.loaded?'正在读取个人计划…':automaticMode?'人工项随保存复核更新；自动项按数据复核，固定目标不随行情刷新移动':'主观状态仅在你保存复核时更新；行情刷新不会再次减半');
    nodes.accountInfo.textContent=state.account.settings?.recorded_at?'资产基准填写于 '+state.account.settings.recorded_at+'，仓位按此基准估算':'尚未填写资产与现金；仓位百分比待补录';
    const disabled=!state.owner||!state.loaded||state.busy||state.uncertain;
    for(const key of ['code','nav','cash','capital_base','realized_pnl','buy_reason','expectation','review_on','add_budget','available_shares','allow_add','bad_market_adverse','unclear_adverse','expectation_failed','no_progress','reason_changed'])nodes[key].disabled=state.busy;
    nodes.accountSave.disabled=disabled;nodes.planSave.disabled=disabled||!state.code;nodes.newRound.disabled=disabled||!state.code;nodes.reload.disabled=state.busy;
    if(!state.code){nodes.action.textContent='请先录入持仓';nodes.rules.textContent='';nodes.result.textContent='';nodes.details.textContent='';return;}
    const r=evaluate(state.code),p=r.proposal||{},fmt=x=>Number.isFinite(x)?'¥'+x.toFixed(2):'待补录',qty=x=>Number.isSafeInteger(x)?x+' 股':'待核验';
    nodes.action.textContent=state.code+' · '+r.action;
    const stored=state.plans[state.code]?.plan,baseline=stored?.automatic,valuationBaseline=stored?.valuation_baseline, auto=r.automatic_review,capital=reviewContext(state.code).capital;
    const binding=stored?.automatic_binding,bindingMatches=!binding||binding.position_key===holdingPositionKey(lots())&&binding.fees_key===feeKey()&&binding.shares===lots().reduce((n,x)=>n+Number(x['股数']),0);
    const historical=evidence.get(state.code)?.value;
    const historyPeriod=historical?'；收盘证据日 '+historical.as_of+'，实际获取 '+historical.built_at+(validateHoldingEvidence(historical,state.code,now(),options.calendar)?'（仍在有效收盘期）':'（已过期，仅作历史参考）'):'';
    nodes.automatic.textContent=automaticMode?(baseline?'固定参考：'+baseline.as_of+'（从复核日建立，非补填买入时预测）；20日 ¥'+baseline.target20.toFixed(2)+'，60日 ¥'+baseline.target60.toFixed(2)+'。':'固定预测尚待合格上行情景；取得证据后系统自动建档。')+(valuationBaseline?(bindingMatches?'估值理由已独立启用':'估值理由已建档，绑定失配待复核')+'（建档 '+valuationBaseline.recorded_at+'，估值日 '+valuationBaseline.as_of+'）：'+(valuationBaseline.valuation.low?'首次符合低估值门槛。':'首次不符合低估值门槛，本轮理由变化规则不适用。'):'估值理由待合格证据，系统将独立建档。')+(!bindingMatches?'自动建档绑定的持仓或费率已变化，第4/6条待明确新一轮/复核。':'')+'20个交易日只提示进度，60个交易日主复核。'+(auto?[auto.expectation?.reason,auto.reason?.reason,...(auto.suggestions||[])].filter(Boolean).join('；'):'')+'；'+(evidence.get(state.code)?.error||'')+historyPeriod+(capital?'；个股资金参考：'+(capital.detail||capital.status||'待核验')+'（不作为强制卖出条件）':''):'旧版人工复核计划';
    nodes.rules.textContent='';
    if(r.action==='持有观察')hpBrowserNode(doc,nodes.rules,'p','','条件性观察：价格止损已核验未触发；下列未确认项仍未覆盖，不能据此自动加仓。');
    for(const risk of r.historical_risks||[])hpBrowserNode(doc,nodes.rules,'p','','历史人工记录第'+risk.id+'条（'+risk.reviewed_at+'）；'+(stored?.schema_version>=2&&[4,6].includes(risk.id)?'旧版人工风险记录保留，需明确复核/新轮处理。':'持仓或费率变化后待重新确认，不作为当前触发或重复减半依据。'));
    for(const item of auto?.missing||[])hpBrowserNode(doc,nodes.rules,'p','','自动建议缺项：'+item);
    for(const rule of r.rules||[])hpBrowserNode(doc,nodes.rules,'p','',rule.id+' · '+rule.condition+'：'+(!rule.known?'待确认':rule.hit?'已触发':'未触发')+'；'+(rule.reason||''));
    const noPlan=['待复核','历史风险待确认'].includes(r.action);
    nodes.result.textContent='参考操作价 '+fmt(r.price)+'；'+(noPlan?'未生成操作计划；当前持股 '+qty(r.position?.shares):p.side==='none'?'本次无交易（0 股）；持股 '+qty(p.remaining_shares):'计划 '+qty(p.desired_shares)+'；当前可操作 '+qty(p.shares)+'；操作后 '+qty(p.remaining_shares))+'；仓位 '+(Number.isFinite(p.weight_after)?(p.weight_after*100).toFixed(2)+'%（按填写资产估算）':'待填写账户总资产');
    nodes.details.textContent='行情源时间 '+(r.quote_at||'未知')+'；5%累计亏损参考价 '+fmt(r.stops?.capital5)+'；10%净亏参考价 '+fmt(r.stops?.position10)+'；本次金额 '+fmt(p.amount)+'；费用 '+fmt(p.fee)+(p.side==='sell'?'；预计到账 ':'；预计现金变化 ')+fmt(p.cash_delta)+'；本次卖出净盈亏 '+(p.side==='sell'?fmt(p.net_pnl):'不涉及卖出，未实现盈利')+'；操作后现金 '+fmt(p.cash_after)+'；操作后持仓含费成本 '+fmt(p.post_cost)+'；按现价全部退出的情景净盈亏 '+fmt(p.liquidation_pnl)+'。'+[...(r.missing||[]),...(r.warnings||[])].join('；');
  }
  function select(code){
    reset();if(!codes().includes(code))return false;state.code=code;planDirty=false;newRound=false;hydratePlan(true);render();return true;
  }
  function validRevision(x){return Number.isSafeInteger(x)&&x>=0;}
  function checkDocuments(a,p){
    if(!a||!validRevision(a.revision)||a.settings!==null&&!validHoldingAccount(a.settings,now()))throw Error('账户资料格式异常');
    if(!p?.plans||typeof p.plans!=='object'||Array.isArray(p.plans)||Object.keys(p.plans).length>100)throw Error('持仓计划格式异常');
    for(const [code,item] of Object.entries(p.plans))if(!item||!validRevision(item.revision)||item.plan?.code!==code||!validHoldingPlan(item.plan,now()))throw Error('持仓计划格式异常');
  }
  async function refresh(force=false){
    const version=reset();render();
    if(automaticMode)void refreshEvidence(force);
    if(!state.owner||state.busy||state.loaded&&!force||state.uncertain&&!force||!force&&lastAttempt!==null&&now()-lastAttempt<30000)return false;
    const readback=force&&state.uncertain;
    lastAttempt=now();state.busy=true;render();
    try{
      let account,plans,actor='local';
      if(options.cloud){
        const init={cache:'no-store',redirect:'manual',signal:AbortSignal.timeout(12000)};
        const responses=await Promise.all([options.fetch('/api/holding-account',init),options.fetch('/api/holding-plans',init)]);
        actor=responses[0].headers.get('X-Holding-Actor')||'';
        if(!/^[a-f0-9]{64}$/.test(actor)||responses[1].headers.get('X-Holding-Actor')!==actor)throw Error('当前账户绑定缺失或已变化');
        [account,plans]=await Promise.all([hpBrowserRead(responses[0],65536),hpBrowserRead(responses[1])]);
      }else{
        account=JSON.parse(options.storage.getItem('touzi.holding-account.v1')||'{"revision":0,"settings":null}');
        plans=JSON.parse(options.storage.getItem('touzi.holding-plans.v1')||'{"plans":{}}');
      }
      checkDocuments(account,plans);if(version!==reset())return false;
      Object.assign(state,{account,plans:plans.plans,actor,loaded:true,error:'',uncertain:false});
      if(readback)newRound=false;
      // 自动补另一只股票失败后的读回只更新已存资料，不丢弃当前未提交的草稿。
      const forceHydrate=readback&&!automaticUncertain;
      hydrateAccount(forceHydrate);hydratePlan(forceHydrate);automaticUncertain=false;notify();return true;
    }catch(error){if(version===reset()){state.error='个人计划读取失败：'+error.message;state.loaded=false;}return false;}
    finally{if(version===reset()){state.busy=false;render();}}
  }
  function numberValue(node){const s=String(node.value).trim();return s===''?null:Number(s);}
  async function persist(kind,value,{automatic=false,code=state.code}={}){
    const version=reset();if(!state.owner||!state.loaded||state.busy||state.uncertain)return false;
    const prior=kind==='account'?state.account:state.plans[code]||{revision:0,plan:null};
    if(!validRevision(prior.revision)||!state.actor)return false;
    state.busy=true;state.error='';render();
    try{
      const revision=prior.revision+1;
      if(options.cloud){
        const body=JSON.stringify({expected_revision:prior.revision,[kind==='account'?'settings':'plan']:value});
        if(new TextEncoder().encode(body).length>65536)throw Error('资料超过保存上限');
        if(version!==reset())return false;
        const response=await options.fetch(kind==='account'?'/api/holding-account':'/api/holding-plans?code='+code,{method:'PUT',cache:'no-store',redirect:'manual',signal:AbortSignal.timeout(12000),headers:{'Content-Type':'application/json','X-Holding-Actor':state.actor},body});
        const result=await hpBrowserRead(response,65536);if(result.revision!==revision)throw Error('保存版本不一致');
      }else{
        if(kind==='account')options.storage.setItem('touzi.holding-account.v1',JSON.stringify({revision,settings:value}));
        else options.storage.setItem('touzi.holding-plans.v1',JSON.stringify({plans:{...state.plans,[code]:{revision,plan:value}}}));
      }
      if(version!==reset())return false;
      if(kind==='account'){state.account={revision,settings:value};accountDirty=false;hydrateAccount(true);}
      else{state.plans={...state.plans,[code]:{revision,plan:value}};if(!automatic){newRound=false;planDirty=false;}if(state.code===code&&!newRound&&!planDirty)hydratePlan(true);}
      notify();return true;
    }catch(error){if(version===reset()){automaticUncertain=automatic;state.uncertain=true;state.loaded=false;state.error='保存结果未确认，请点击“重新读取并核对保存结果”后再操作。'+error.message;}return false;}
    finally{if(version===reset()){state.busy=false;render();}}
  }
  function scheduleAutomatic(){
    if(!automaticMode||automaticQueued||automaticGeneration!==null||!state.owner||!state.loaded||state.busy||state.uncertain||newRound)return;
    automaticQueued=true;
    Promise.resolve().then(()=>{automaticQueued=false;return ensureAutomatic();}).catch(()=>{});
  }
  async function ensureAutomatic(){
    const version=reset();
    if(!automaticMode||automaticGeneration!==null||!state.owner||!state.loaded||state.busy||state.uncertain||newRound)return false;
    automaticGeneration=version;let changed=false;
    try{
      for(const code of codes().slice(0,100)){
        if(version!==reset()||!state.loaded||state.busy||state.uncertain||newRound)break;
        // 编辑草稿优先；未编辑股票可以独立建档，不切换当前选择。
        if(code===state.code&&planDirty)continue;
        const context=reviewContext(code),plan=buildAutomaticHoldingPlan({code,plan:state.plans[code]?.plan||null,lots:lots(code),fees_key:feeKey(),target:context.target,valuation:context.valuation,now:now()});
        if(plan){if(!await persist('plan',plan,{automatic:true,code}))break;changed=true;}
      }
      return changed;
    }finally{if(automaticGeneration===version)automaticGeneration=null;}
  }
  async function saveAccount(){
    reset();if(!host)return false;
    const value={schema_version:1,nav:numberValue(nodes.nav),cash:numberValue(nodes.cash),recorded_at:new Date(now()).toISOString()};
    if(!validHoldingAccount(value,now())){state.error='请核对账户资产和现金：金额应有效，现金不能超过账户总资产';render();return false;}
    return persist('account',value);
  }
  async function savePlan(){
    reset();if(!host||!state.code)return false;
    const current=state.plans[state.code]?.plan,base=!newRound&&current||defaultHoldingPlan(state.code);
    const plan={...base,code:state.code};
    if(automaticMode){plan.schema_version=3;plan.automatic=base.automatic||null;plan.valuation_baseline=base.valuation_baseline||null;plan.automatic_binding=base.automatic_binding||null;}
    if(newRound||!current)plan.cycle_id='round-'+now().toString(36)+'-'+Math.random().toString(36).slice(2,10);
    for(const key of ['capital_base','realized_pnl','add_budget','available_shares'])plan[key]=numberValue(nodes[key]);
    for(const key of ['buy_reason','expectation'])plan[key]=nodes[key].value.trim();
    plan.review_on=nodes.review_on.value||null;plan.allow_add=!!nodes.allow_add.checked;
    if(Object.keys(base.checks).some(key=>!['','true','false'].includes(nodes[key].value))){state.error='主观状态只能选择是、否或待确认';render();return false;}
    plan.checks=Object.fromEntries(Object.keys(base.checks).map(key=>[key,nodes[key].value===''?null:nodes[key].value==='true']));
    plan.reviewed_at=new Date(now()).toISOString();plan.position_key=holdingPositionKey(lots());plan.fees_key=feeKey();
    const shares=lots().reduce((sum,r)=>sum+Number(r['股数']),0);plan.reviewed_shares=Number.isSafeInteger(shares)&&shares>0?shares:null;
    if(automaticMode){
      // 人工保存不替换任何已冻结目标或独立理由，也不重新签署旧自动绑定。
      plan.checks.expectation_failed=base.checks.expectation_failed;plan.checks.reason_changed=base.checks.reason_changed;
      const context=reviewContext(state.code);
      const established=buildAutomaticHoldingPlan({code:state.code,plan:base,lots:lots(),fees_key:feeKey(),target:context.target,valuation:context.valuation,now:now()});
      if(established){plan.automatic=established.automatic;plan.valuation_baseline=established.valuation_baseline;plan.automatic_binding=established.automatic_binding;}
      else if(!plan.automatic_binding&&base.automatic){plan.automatic_binding={position_key:base.position_key,fees_key:base.fees_key,shares:base.reviewed_shares,recorded_at:base.reviewed_at};}
    }
    if(!validHoldingPlan(plan,now())){state.error='计划资料无效，请核对资金、股数、日期和备注；无卖出请确认已实现净盈亏填0';render();return false;}
    if(!newRound&&current?.capital_base!==null&&current?.capital_base!==undefined&&plan.capital_base!==current.capital_base){state.error='本轮资金基准已固定，请使用“开始新一轮／更正资金基准”';render();return false;}
    return persist('plan',plan);
  }
  reset();render();
  return {state,refresh,refreshEvidence,render,evaluate,select,saveAccount,savePlan,ensureAutomatic};
}


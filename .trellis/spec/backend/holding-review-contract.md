# 自动预期、低估值理由复核与走势建议

最新schema3独立建档合同见下方“独立自动建档B”。前文schema2中初始估值与target耦合及依赖人工reviewed_*的限制仅适用于旧版兼容，不再限制schema3的第4/6条。

## 1. Scope / Trigger

用户批准低位以估值为主，股价位置另作建议；20个交易日仅提示进度，60个交易日主复核。60日期间任一完整交易日收盘达到固定60日目标就算已达，盘中触价不算，第60日以后才达到不倒补。此合同扩展holding-policy-contract.md的新版本第4/6条，不改变第1/7条阈值、费用、数量、T+1、风险优先级或实际台账。

当前目标来自已核验的60根有效日K趋势情景，属于工程规则，未验证收益或命中率。宏观与走势只输出有依据的建议，不以指标替用户判断“看不懂”，不新增自动下单或持仓写入。

## 2. Signatures

- `freezeHoldingBaseline({code,target,position_key,valuation,now})`：从可用上行情景生成固定基准，失败null。
- `validHoldingBaseline(value,now)`、`validateHoldingEvidence(value,code,now,calendar)`：严格验证。
- `evaluateHoldingReview({code,baseline,history,calendar,now,valuation,macro,attainment})`：纯复核；默认`any-close`。生产策略固定此口径，不接受客户端更换。
- `evaluateHoldingPolicy`新增`automatic_evidence={history,valuation,macro}`，返回`automatic_review`；个人主动作仍由同一七条引擎计算。
- `GET /api/holding-evidence?code=600989`：仅一个支持的沪深普通A股代码，公开no-store/CORS *。私人计划不随请求发送。

无新增D1迁移。原holding-plans JSON列、owner/actor及revision CAS继续使用。

## 3. Contracts

旧schema1计划精确字段及行为兼容。新schema2为原字段加`automatic`，值null或精确基准：

`{code,method,snapshot_id,as_of,recorded_at,anchor_price,target20,target60,origin,position_key,valuation_at_start}`。

method=`trend-60-log-20-60-v1`，snapshot_id为64hex，origin仅`review`。没有买入时预测的历史持仓从本次复核建立参考，不称建仓时预测；target20>anchor_price，target60>target20。冻结前核验完整目标模型、两档中心及波动带公式、上行排列、最新完整收盘和报价。`valuation_at_start={known,low,as_of,source,detail}`，未知low=null。

同cycle既有非null基准不可替换、删除或降schema1抹去；普通备注及复核保存保留它。明确新cycle可重建。新保存将4/6人工checks置null，以自动结果为准。首次没有可用预测时保存null并显示基准缺失，不生成预测替代数据。

证据响应：`{schema_version:1,kind:'touzi-holding-evidence-v1',code,status,as_of,built_at,quote_at,source,basis:'qfq-and-raw',bars:[{day,close,qfq_close,volume}],errors}`。固定腾讯fqkline普通及前复权各请求320条，源盘中/盘后均可能多返回一条，最多321输入全部校验，排除形成行后取最近最多320条历史；不得先裁最早行吞掉异常。两边日期和零量状态须相同，保留零量日。source时间及代码、日历和最新收盘必须核验，当前报价与普通收盘基准不符拒绝。兼容新增warnings/source_state/failure；共享缓存、限量重试与同收盘期保留合同见[历史行情共享合同](./history-source-contract.md)。

完整交易日按已核验市场日历计数，不用有效成交K线条数代替。目标比较将qfq_close按基准日qfq_close映射至冻结anchor_price，避免直接比较除权前后普通价格。基准普通收盘被修订、基准不在窗口、前60日缺bar或超出核验日历时预期未知。零量日计入期限但不能作为达标证据；第60日后上涨不补记。20日只进度；满60未达才产生第4条减半建议，已达后回落不判从未达。

第6条仅在建立基准时“低估值理由成立”有证据、当前同口径估值已核验且不再符合门槛时触发。真实页面从最近合格完整收盘读取自身五年PE/PB历史分位、PE绝对及PE×PB门槛，重核数值，不使用行业截面替代。不是对全部买入理由做语义判断。缺项、旧数据、初始未核验均unknown。

第4/6条参与主动作还须私人读取ready、当前持仓/费用复核匹配、基准position_key匹配；持仓改变后不得沿旧基准重复减半。原第2/3/5条保留人工合同，加仓仍需原严格完整核验与明确授权。

宏观建议只使用已核验且fresh的新国内资金公式；旧五模块不冒充已含资金。弱宏观参考既有45分线；弱走势为收盘<MA20<MA60且60日log斜率<=0。说明分数、均线、日期、冲突和缺项；不直接变成新退出条件。个股完整或partial资金状态只作辅助说明，不修改企业分或新增卖出硬门槛。

## 4. Validation & Error Matrix

| 场景 | 行为 |
|---|---|
| 非法/重复/多余code查询 | 400 |
| 取数失败、重定向、日期/代码/基准不符 | 503/unavailable，bars空并附原因 |
| 来源响应过大 | 每次256KiB逐块限制，拒绝 |
| 网络及缓存 | 两route共享同股一对历史，10秒取数总预算、至多一次重试、完整退避；32项60秒缓存，完整收盘证据按D核验，当前报价风险门槛不变 |
| 浏览器刷新 | 仅持仓代码，两只并发、五分钟节流；pending及明确传输失败可保留同D合法证据和原时间，语义错误/新D失效；账户切换清空并丢弃旧代际响应 |
| 计划同周期改基准/删除/降版 | 400；owner/actor/CAS状态仍沿用原合同 |
| 历史滚出320条后无法重建原窗口 | 未知，不重新宣称预期失败；当前未持久化达标回执 |

## 5. Good / Base / Bad Cases

Good：第10个交易日收盘达到固定60日目标，第60日回落仍算期间已达；行情轮询不移动目标。

Base：第20日收盘低于目标，仅提示进度，不提前减仓；缺原预测的历史持仓显示本次复核建立参考。

Bad：第65日才达到不能算期限内达标；停牌零量高价、缺失日线或旧估值都不能凑成确定结论。

## 6. Tests Required

`test-holding-evidence`：真实服务解析、双价格基准、形成日排除、零量、日期匹配、异常/超限、缓存与并发。`test-holding-review`：严格schema、冻结公式、19/20/59/60、期间提前达标、到期后达标、复权映射、缺bar/旧证据、初始低位未知、固定减半、持仓变化、价格退出优先。`test-holding-review-browser`：模块及双运行时DOM、隐藏4/6人工输入、保存冻结、首次不可用、失败与代际隔离。`test-holding-review-context`：真实app接缝的合格收盘估值、当前含资金宏观、partial资金、预测fresh状态。原holding-policy/浏览器/集成、真实workerd+D1 owner/actor/CAS及同轮基准锁均回归。

双发布门禁注册可移植测试，并核对sync_live_runtime/sync_browser_tests；Web App执行lint、tsc及完整build。

## 7. Wrong vs Correct

Wrong：每天用新预测替换基准，今天低于60日目标就提示预期失败；把宏观分低或资金partial直接当全部卖出。

Correct：保持固定基准，到期按前60个已完成市场交易日复核；当前证据不足明确未知，已核验价格止损优先，走势单独说明建议及局限。

## 独立自动建档B（schema3）

### 1. Scope / Trigger

持仓计划可能为空；有低估值证据却没有可用上行情景时，估值理由必须可以独立建立。缺哪项证据只让哪项待核验。首次建档不等于替用户填写第1/2/3/5条，也不是追补买入时预测/理由。

### 2. Signatures

- `validHoldingValuationBaseline(value,now=Date.now()) -> boolean`。
- `freezeHoldingValuationBaseline({code,valuation,position_key,now=Date.now()}) -> object|null`。
- `buildAutomaticHoldingPlan({code,plan,lots,fees_key,target,valuation,now=Date.now()}) -> plan|null`，只补缺失、无变化null。
- `evaluateHoldingReview`新增`valuation_baseline`：undefined兼容旧target.valuation_at_start；null表示独立估值尚未启用。
- 原GET/PUT holding-plans不变，原actor/revision CAS不变，不新增D1表或迁移。

### 3. Contracts

schema3为schema2再增加精确字段：

- `valuation_baseline:null|{code,as_of,recorded_at,origin:'review',position_key,valuation:{known:true,low:boolean,as_of,source,detail}}`。
- `automatic_binding:null|{position_key,fees_key,shares,recorded_at}`。

target仍在automatic，初始估值独立；字段日期、代码、有限数值、持仓key及时间均严格校验。旧schema1/2继续读取计算。旧已知初始估值迁移保留原时点；旧未知只能从本次复核另建估值基准，绝不篡改旧target及其valuation_at_start。

schema3只有第4/6条使用独立binding，须与当前持仓/费用/股数匹配；其他人工复核与加仓继续原reviewed_*门槛。自动减半以匹配binding.shares固定计算，持仓变化后不能沿旧绑定再次减半。初始已知非低估明确不适用，不冒称买入理由消失。

兼容旧schema1/2时，checks中第4/6条已有人工true不得在自动升级后悄悄消失。schema3保留这些原值并列为历史人工风险；新自动风险/价格退出仍优先，否则历史风险待确认，不降为持有观察。明确新轮才清旧人工风险，自动补齐不清。

首次/补齐建档须当前owner读取ready、actor有效、持仓有效、有对应合格证据；原PUT认证及CAS持久化。不能借公开GET写入、不能新增认证旁路、不能写holdings或account。原人工作答/备注/资金/已实现盈亏/reviewed_*逐值保留，未保存草稿不被自动保存覆盖。新轮编辑时不得让后台补档抢先保存。

同cycle任何非null target/valuation/binding不可替换、删除或降版抹除；只补缺项且当前key/fee/shares匹配旧binding。旧target迁移绑定保留旧持仓复核，不对变化后的仓位自动重签。账号代际隔离、失败uncertain先读回、不自动重放写仍适用。

页面分别显示目标/估值已启用、待数据、初始非低估不适用、持仓/费用失配、保存失败；标注各自原始日期及本次复核参考。当前fresh宏观允许当日as_of配合法昨收走势，宏观不得未来且须自身fresh，不将新宏观回写旧收盘评分。

### 4. Validation & Error Matrix

| 情形 | 结果 |
|---|---|
| 没有target，估值完整 | 仅建立估值；60日目标待数据 |
| 有target，估值未知 | 仅建立target；估值待数据 |
| 初始估值已知非低估 | 明确不适用；不触发理由消失 |
| 持仓/费率变更 | 自动绑定失配，不自动重签或重复减半 |
| 已有同轮非null基准被替换、删除、降版 | 400 |
| actor/revision冲突或不明写入结果 | 409或503；uncertain，先读回，不自动重放 |
| 宏观今天、走势昨收 | 双方有效时可联合建议，保留各自日期 |

### 5. Good / Base / Bad Cases

Good：低估值完整而预测不可用，估值单独启用；之后有合格预测才补固定目标，二者日期真实且各自固定。

Base：旧计划有target且初始估值未知，保留target；本次单独建立估值理由，不宣称从买入时已成立。

Bad：将未知R设0、自动重签人工true/false、持仓变更后自动重绑、每tick移动目标或自动重复半仓，均禁止。

### 6. Tests Required

必须覆盖：schema1/2/3兼容与精确字段、估值独立/目标独立/未知/非低估、后到证据补齐与同轮不可变、旧绑定失配不重签、自动写不改人工字段及草稿、新轮与自动写竞争、owner/actor/CAS并发和uncertain不重放、真实cloud DOM及静态镜像、实际workerd/D1、宏观当天配昨收、固定20/60/任意收盘达标及原风险优先。双发布门禁、类型、lint、完整build通过后再发布。

### 7. Wrong vs Correct

Wrong：为了启用估值理由先伪造上行预测，或自动填人工复核和已实现盈亏；每次新报价都重建目标。

Correct：对应证据分别建档，经原本人认证写入，缺项明确待核验；已有基准及原人工判断保持固定，价格风险始终独立优先。

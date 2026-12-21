# 自动预期、低估值理由复核与走势建议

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

证据响应：`{schema_version:1,kind:'touzi-holding-evidence-v1',code,status,as_of,built_at,quote_at,source,basis:'qfq-and-raw',bars:[{day,close,qfq_close,volume}],errors}`。固定腾讯fqkline普通及前复权各请求320条，允许额外一条今日形成行，完成校验及排除形成行后最多320条历史；两边日期和零量状态须相同，保留零量日。source时间及代码、日历和最新收盘必须核验，当前报价与普通收盘基准不符拒绝。兼容新增warnings/source_state/failure；共享缓存、限量重试与同收盘期保留合同见[历史行情共享合同](./history-source-contract.md)。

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

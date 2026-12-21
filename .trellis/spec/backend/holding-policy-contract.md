# 七条止损与个人持仓操作合同

schema3独立自动建档按[自动复核合同“独立自动建档B”](./holding-review-contract.md)：第4/6条只使用各自证据及匹配当前持仓/费用/股数的automatic_binding，不需要把自动建档写成manual reviewed_*。其余规则、人工复核、加仓和第1/7条价格风险仍沿用本合同。schema1/2兼容，不将旧unknown补成过去已知。

## 1. Scope / Trigger

新增schema2自动预期/低估值复核见[自动卖出复核合同](./holding-review-contract.md)，其第4/6条取代本文件下述旧版人工条件；schema1保留兼容。宏观与走势为独立建议，不扩展自动退出阈值。

用户选择A：本人确认主观条件，系统计算价格、数量、仓位、费用及净盈亏。2026-12-17批准自动主动作：已核验价格风险自动优先，人工条件未知时可派生有明确覆盖限制的持有观察。主表、概览和私人提醒共用纯引擎。公共财务评分继续独立；预测默认折叠，仅比较情景，不生成交易。无实际下单或持仓台账自动修改。旧 oneRow/holdingDecision 只保留离线兼容和旧回测合同，不得接回私人主动作。

## 2. Signatures

`evaluateHoldingPolicy({code,lots,plan,plan_read_state,account,quote,quote_fresh,now,calendar,fees:{buy,sell,key}})`；`holdingPositionKey(lots)`按规范化code/date/price/shares排序，忽略行ID；`holdingFeeKey(raw)`包含四项实际费率。`plan_read_state`为loading/ready/error，纯函数缺省兼容ready，其他非法值不当ready；实际controller和无controller fallback必须显式传值。

D1新增`holding_plan_accounts(owner_id PK,revision,settings_json)`及`holding_plans(owner_id,code composite PK,revision,plan_json)`，迁移`0002_young_cardiac.sql`。保留旧holdings及research_confirmations。沿用DB绑定，不改密钥、访问范围或认证。

GET/PUT `/api/holding-account`；GET `/api/holding-plans`读取全部或`?code=CODE`读取单项；PUT只允许单code。PUT分别为`{expected_revision,settings}`、`{expected_revision,plan}`，返回`{revision}`；GET单项不存在返回revision0和null。GET绑定`X-Holding-Actor=SHA256(owner)`，PUT须原样提交该头；owner只来自宿主身份。

## 3. Contracts

账户精确`{schema_version:1,nav,cash,recorded_at}`，金额非负或null，均存在时cash<=nav。计划精确`{schema_version:1,code,cycle_id,capital_base,realized_pnl,buy_reason,expectation,review_on,checks,allow_add,add_budget,available_shares,reviewed_at,position_key,fees_key,reviewed_shares}`。checks精确五个boolean|null：bad_market_adverse/unclear_adverse/expectation_failed/no_progress/reason_changed。金额上限1e10，精确到分；capital_base正数|null，realized_pnl有符号|null；备注各512字符，日期合法，时间须有时区且不超过未来1分钟。股数为非负安全整数，上限1e9；reviewed_shares必须正数。position_key最多32768字符，fees_key最多256。确认时记录实际持仓、费率和股数；同轮资金基准首次填写后锁定，显式新cycle才允许重设。

同股所有批次合并。含费成本C逐笔复用买费；当前清仓净盈亏N=Q*P-sellFees(Q*P)-C；本轮已实现净盈亏R必须本人明确填写，无卖出确认0；固定初始账户资金K。

1. 合计净亏损`-(R+N)>=0.05*K`：退出。
2. 本人确认行情坏且走势不利：退出。
3. 本人确认看不懂且走势不利：退出。
4. 本人确认未达预期：减半。
5. 本人确认长期无行情且复核日已到：减半；缺日期未知。
6. 本人确认理由消失/变化/澄清：减半。
7. 当前持仓净亏损`-N>0.10*C`：退出，等于10%不触发。

退出>减仓>历史风险待确认>完整条件加仓/持有>持有观察>待复核。4–6不叠加；每次确认固定减半股数，报价轮询不再减半、不写库。实际台账或费率变化使主观/加仓授权和第1条失效；第7条独立计算。已知风险优先于其他缺项，不能把unknown当安全。

持有观察仅在私人资料成功读回、全部批次成本/股数及新鲜价有效、第7条已知未触发、无已知退出/减仓及失效历史人工true时生成，status=partial。第1条缺固定资金或已实现盈亏仍unknown，2–6未确认仍unknown，不称七条安全。无交易proposal为side=none、desired_shares/shares=0、remaining_shares=实际Q、post_cost=C、fee/cash_delta=0、net_pnl=null，未知NAV只影响仓位。只有七条完整核验且read-ready才可能进入原严格加仓分支。

合法同股计划存在非空reviewed_at、review不再匹配且2–6中有true时，新增historical_risks [{id,reviewed_at}]，动作历史风险待确认；当前rules仍unknown，不复用旧reviewQ减半。历史第5条true是先前人工记录，不证明已经到期触发。提示须能从计划在重载后重建，不只存在内存提醒。该状态不生成交易计划、不新发交易toast。读中/读失败不可观察，但独立已知第7条退出仍优先。控制器loaded且非uncertain为ready，否则读取error/uncertain为error，其余loading；本地表单校验错误不得否定旧的已接受计划。

加仓须七条已知未触发、有效复核、本人明确许可和预算及现金；不自动逢跌加仓。数量满足gross+buyFees<=min(budget,cash)。普通股100整数手；688最少200后1股增量。退出可卖全部余股；部分卖出须申报合法。T+1用买入日/日历估算，再受手填可卖余额限制；停牌、跌停和实际券商可卖量仍需核对。

返回`action/status/rules/price/quote_at/position/stops/proposal/missing/warnings/review_matches/proposal_key/historical_risks`。proposal区分desired_shares与shares，含remaining_shares/amount/fee/cash_delta/cash_after/nav_after/weight_after/cost_allocated/net_pnl/post_cost/liquidation_pnl；未知为null。卖出净盈亏=金额-卖费-分摊含费成本，允许负值。持有/加仓无卖出净盈亏；加仓清仓情景另列。仓位分母为手填当前NAV扣本次费用，不是K。阈值在分钱网格求解，严格10%边界不能错误向上取整。非连续交易时段报价仅作计划参考，休市私人提醒不发新交易toast。

## 4. Validation & Error Matrix

所有API no-store、无公开CORS；匿名401，非法字段/查询/非规范文档400，actor/CAS冲突409，缺DB/未迁移/损坏存储/结果未知503。PUT流式64KiB限制（500批签名可能超过16KiB），每owner最多100计划，通过同一SQL原子限制；读取全部4MiB上限。失败后先读回，不能自动重放。前端账户代际丢弃旧响应；无稳定ID的/api/me以对象身份隔离本页代际，服务端actor决定写入主体。静态站仅localStorage，不自动同步云端。

## 5. Good / Base / Bad Cases

Good：确认预期落空、1000股，连续报价生成同一500股计划；实际剩500后必须重新确认。

Base：七条均已知未触发，未许可加仓，显示持有；缺NAV只缺仓位，不伪造0%。

Bad：缺成本批次不可剔除；主观未知不可声称完整持有/加仓，可用且读回成功时仅条件性持有观察；报价陈旧不可计算当前价格风险金额；明确第2/3条触发仍保留退出风险，但价格待核验。

## 6. Tests Required

test-holding-policy：5%等于/10%严格超过、实际最低佣金相邻1分钱复算、R抵消、unknown、T+1/688/余股、现金和预算、成本分摊守恒。

test-holding-policy-browser：模块/双应用输入节点保留、固定减半、账户切换与actor/CAS、未知写结果读回、本地损坏/配额无覆盖。

test-holding-policy-integration：真实buildPayload/renderLive/reconcilePolicyAlerts，分批合并、旧低评分不触发私人退出、第7条独立、提醒去重、台账改变复核失效。

自动主动作回归必须覆盖null plan/ready观察、loading/error阻断观察且R7命中仍退出、未知R1、旧true失效历史提示刷新重建、旧false失效仅观察不加仓、历史R5true不冒称当前hit，以及真实overview/KPI/主表/提醒口径一致；不只测试旧oneRow。

test-holding-plan-worker：真实workerd+D1迁移保留原记录、owner/actor/CAS并发、原子100限制、64KiB多字节/非法查询/损坏存储。双发布门禁含新测试，Site另含真实D1测试；生产副本types、scopedlint及build必过。

## 7. Wrong vs Correct

Wrong：每次tick以剩余仓位再减半；跌破预测价自动加仓；总分低自动覆盖主观条件；用K充当当前仓位分母；出售亏损显示为盈利。

Correct：固定本次复核股数，只计算建议；实际成交后本人更新台账与R，再复核；预测和公共评分仅辅助；按当前NAV和实际费率估算，保留负净盈亏。

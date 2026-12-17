# Current macro basis for daily close decisions

## 1. Scope / Trigger
实盘日终买入及宏观卖出检查只使用已公开且验证合格的 current v2 宏观环境，历史回测默认 historical-aligned 不变。修复同日网站40.58而买入检查51.295的输入策略分歧；不改企业评分权重、阈值或个人交易规则。

## 2. Signatures
`current_macro_context(day, now)` 读取固定公开 v2，完整验证并要求as_of目标日。`bind_frozen_macro(folder, day, now=None)` 保留原quote/prepared_at，记录真实macro_bound_at。`prepare(..., freeze_only=False)`；归档workflow显式`prepare --freeze-only --use-archive ...`，只冻结报价不依赖宏观。`export_snapshot(..., macro_context=None)`新增可选依据；生产正式评分必须提供。

## 3. Contracts
manifest可选macro_basis恰含：schema_version=1,input_policy=upstream-observed-live,snapshot_id=64小写hex,as_of=score_date,computed_at=带时区ISO,score=0..100。新生产必须有；旧读取兼容。computed_at为该context原值，BJT日期等于as_of且不晚于实际built_at。完整context保存在`close-macro-contexts/{score_date}-{snapshot_id}.json`，验证原digest/逐源数据/日期/既有新鲜度规则。不得把财务24小时TTL误套为宏观观察期TTL。宏观完整来源按既有最多两个已完成交易日证据规则，另强制目标日as_of。每股buy macro>=原plan门槛、sell_macro_score/sell_macro_reduce_score<=原plan门槛，value/known/hit与basis一致。

## 4. Validation & Error Matrix
- 缺目标日完整current：失败重试，不回退historical-aligned、不改日期。
- 老报价档案：核验原quote/codes/prepared_at后独立绑定当前合格同日宏观，不重写原冻结时间。
- 同日无basis旧格式→合法canonical且built_at严格前进：允许一次更正；两个canonical同日异版、降日期或损坏basis拒绝。
- producer/Node/Worker/browser共享该迁移边界，身份含basis；不清私人输入。
- proof路径在验证digest格式后派生，三个宏观文件均有界读取；完整v2和v1投影一致，公开资产无私有台账。
- 主宏观已更晚或有逐源回退：保留主v1/v2，仍允许同树发布合法close+不可变proof；最多3次CAS冲突重试，不覆盖其他市场资产。

## 5. Good / Base / Bad Cases
Good：17日原quote16:15/冻结20:37，18日02:00正式绑定已公开17日current40.58；quote时间保留，宏观计算时间和真实绑定时间独立记载。Base：当日canonical已发布，后续幂等不重算覆盖。Bad：以现在时间覆盖17日宏观computed_at、用historical-aligned51.295替代缺失current，或仅改JSON门槛状态而不经权威decide重算。

## 6. Tests Required
无网络fixtures完整digest、窗口及逐源金额/权重一致；freeze-only不读取macro、跨午夜绑定保留quote、错日/非法日期/缺来源/路径/超限拒绝；同日一次迁移与新日期保护；CAS冲突保留其他资产；较新主宏观不回退/不阻塞close；真实Python新canonical导出→Node完整校验，篡改macro并重算SHA仍拒绝；报告和选股同分同basis可见。最终必须真实32批生产及网站读回，CI不足以结项。

## 7. Wrong vs Correct
Wrong：把月度观察期等同每日行情过期、让15:13报价归档等17:35宏观导致档案丢失、让17:35宏观更新使整轮close必失败。Correct：报价归档与正式宏观绑定分层，依据来源实际频率验证；日终决策引用可核验冻结批次，同时保留独立更新的当前宏观。页面明确本次评分的宏观分/计算时间/批次ID，不称预测保证。

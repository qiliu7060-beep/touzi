# 收盘时效与持仓动作修复合同

本规范记录2026-12-12批准的数据时效与动作可靠性修复；不改变投资阈值，不证明策略收益有效。

## 收盘生产与恢复

公开站主路径读取固定每日收盘评分，实时价格和个人成本条件独立校验。score_date是实际收盘日，built_at是生成时刻；两者不能互相代替。公开模型不得含私人持仓、成本、数量或身份。

scripts/close_batch.py的prepare_scheduled保留原始run创建时刻推导的名义目标。原目标过窗后，只能选择仍在安全窗口内的最近真实完整收盘，或确认已发布目标；原目标漏更单独写入警告和作业摘要，不用次日行情补造历史分。盘中、未知日历、覆盖不足及错误时间仍拒绝。已发布任务下一开盘后仍幂等。

恢复保留原始源时间、90%覆盖门槛、代码唯一性、不可变分片与摘要、原子晋升、Actions最终门禁及发布后读回核验。页面轮询只查版本，不重新评分；漏更保留有原日期的历史结果，不能冒充当前公共动作。

## 持仓动作与金额

已核验清仓 > 已核验减仓 > 关键卖出项未知时无法评估 > 合格加仓/持有。关键未知不得落入持有或加仓；WARN缺项只提示，已知卖出触发同时保留缺项说明。跟踪CSV、报告、portfolio提醒和浏览器金额必须保留此语义。

成本未知或非正时，不计算成本、浮盈、扣费盈利及收益率；行情有效时市值可独立保留。多笔持仓中任一成本未知，不能将部分已知成本与全部市值相减形成虚假利润。

## 报价与页面恢复

午休11:30至13:00接受当天11:28<=源时间<13:00的合法同股正价报价，继续核验未来时间与经核验日历；13:00恢复两分钟门槛。真实源时间不等于午休发生新成交。

评分加载、失败恢复后立即用已有合法报价重算当前账户持仓，动作旁显示评分日、报价源时间和具体核验失败原因。保留单一轮询链、账户隔离、输入草稿；不新增请求循环。

## 回归门禁

python -m unittest tests.test_close_schedule tests.test_close_batch tests.test_close_snapshot tests.test_holding_decision tests.test_buy_decision tests.test_sell_snapshot；node scripts/check-browser-release.mjs；node tests/test_sell_decision.js；Python标准答案与scripts/static/test_engine.cjs金额对照。覆盖原目标过窗、下一开盘幂等、午休12:05/13:00、前日/未来/错股、缺成本和异步数据到达顺序。上线后必须读回规范源与网站API实际日期和状态，本地测试通过不能代替线上恢复。

## 旧报告动作归档与建仓展示门禁（2026-12-23）

1. **Scope**：报告的`sec-scores`和`sec-track`均属报告生成时历史，进入独立`data-selection-history`折叠区；保留原数字、日期。旧买卖跟踪的标题与说明必须明确“历史参考，不作为当前操作建议”，不能只归档评分表而留旧“需要动手”表在当前区域。
2. **Signature**：`closeSelectionAction(item, entry, snapshot)`供报告、选股页及全选建仓共用；不改生产者action、排序或阈值。
3. **Contract**：索引声称建仓仍须当前已接受明细代码/action一致、buy_checks非空且无重复、全部known/hit严格true，并齐备total/quality/pe_percentile/pb_percentile/dividend_yield/pe_abs/graham/macro/debt_equity/capex_to_profit；启用buy_max_rank_pct还须rank。行业豁免沿用生产者已核验的known/hit。缺明细或条件不完整时显示待核验，不能先闪现建仓。
4. **Failure**：公开来源失败保留原已接受快照及日期并标历史/待核验，不能让旧动作表恢复为当前。重复挂载只留一个当前表，不重复套历史区。仅有sec-track的旧HTML也能归档并挂载当前表。
5. **Cases**：Good全部门槛通过才建仓；Base仅差一项仍接近建仓，不等于通过；Bad空数组、缺项、重复key或unknown不能被every误判为建仓。
6. **Tests**：`test-unified-selection.mjs`逐项false/unknown、缺key、重复key、缺明细、可选rank、两页及批量选择一致、旧动作表/仅track/幂等、失败保持历史；双运行时generated块和测试清单同步。必要持仓及卖出回归应通过，发布后私有三表须与基线全字段一致。
7. **Boundary**：本次修复当前JS数据入口，原始无JS历史HTML不改数或重写；不改个人持仓、固定60日基准、估值理由、费用或卖出规则。错误是把旧表也当当前，正确是当前只有同一CLOSE结果，旧表明确归档。

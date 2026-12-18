# 五类市场行情合同

## 1. 范围与触发

覆盖用户依据《简派交易》“好行情和坏行情”提供的五类定性分类，在现有总览与宏观页新增市场环境候选。规则版本为网站工程实现，个股评分和宏观评分继续使用各自数据合同。用户已选择自动候选、人工确认。

## 2. 入口和所有者

- touzi.market_environment 的 index_evidence、breadth_evidence、classify、build_context、validate_context 负责证据、分类与验证。scripts/build_market_environment.py --output <path> 负责独立新进程取数；scripts/publish_market_environment.py <path> [--validate-only] 负责验证/单文件CAS晋升。
- 公开固定资产 market-environment-v1.json，读取入口 GET /api/market/environment。
- 浏览器共享 market-environment-browser 供两套运行时、总览和宏观页面使用，不新增全市场浏览器轮询。
- 个人确认经 /api/research-confirmations 保存，按稳定owner隔离。具体API实现见单股参考及确认合同。

## 3. 数据与规则

context 必须包含 schema_version=1、kind=touzi-market-environment-v1、rule_version=market-regimes-20-60-v1、snapshot_id、as_of、built_at、trading_calendar、status、classification、evidence、sources、errors。摘要复用既有 macro_context.snapshot_id 的binary64规范。源数据截至最近完整收盘，不能把生成时间替代观测日。

status 为 candidate 或 undetermined。classification 包含 candidate（null或id）、candidates、reasons、missing。id 为 broad、bear、choppy、index、hot_money。候选由明确谓词和实际值解释，数据缺失与没有规则命中分别表达。

evidence.indices.large/small 使用 sh000300/sh000852，各包含symbol/date/close/ma20/ma60/return20/volume_ratio/trend。上行严格 close>ma20>ma60 且return20>0，下行反向。volume_ratio 使用当日量除之前20有效日均量，不能把当日混入分母。

breadth 包含 total/valid/missing/suspended/advancing/declining/unchanged/coverage/advancing_ratio/declining_ratio/quote_at_min/quote_at_max。公开明确全市场定义、停牌处理及有效分母，禁止把评分eligible/scored样本用于全市场比例。total=valid+missing+suspended，valid仅当日有成交的合法报价，suspended仅当日零量样本，不自动证明正式停牌；旧日停牌报价计missing。coverage=(valid+suspended)/total至少90%，涨跌比例分母为valid。source记录source/fetched_at/observation_date/fetch_status，成功当前仅network。源名固定为akshare:stock_info_a_code_name、tencent:quotes、sina:index-sh000300、sina:index-sh000852。失败缓存不能重新标为当日。采集独立新进程不读缓存，腾讯报价每批60只、最多6并发、单次8秒，整个进程300秒上限。新workflow在北京时间17:45和18:45检查，push/PR只运行测试，schedule/manual才采集发布。

初版候选规则为普涨两指数上行且上涨比例>=60%；熊市两指数下行且下跌比例>=60%；指数为large上行且small非上行，并满足上涨比例<50%或large.return20-small.return20>=3个百分点；游资特征为small上行且large非上行、上涨比例>=55%、small.volume_ratio>=1.1；鸡肋为两指数return20绝对值均<=3%、close相对ma20偏离绝对值均<=3%、volume_ratio均<0.8。边界严格遵循这些比较。多个命中或无命中保留待判定，不硬取首个。

游资候选须明确题材和连板没有核验，不能仅凭小盘活跃认定真实资金身份。宏观分数不直接映射行情类别。

## 4. 校验与错误矩阵

- 同日指数、已完成收盘的逐股有效报价、覆盖齐备、摘要及规则一致才成为当前结果。
- 未完成、未来源时间、日历未知、指数日期不齐、样本不足、schema/摘要错误或回退旧缓存：当前候选不可用，历史数据保留原日期及失败原因。
- 尚未发布独立资产：待更新，不从旧HTML或宏观分数猜类别。
- 个人确认绑定context身份，context推进后需复核。人工确认不得重写公共模型候选和来源日期。
- 收盘后和休市按交易日历判断最近应有日；盘中只复核最近收盘环境，不宣称秒级市场识别。

## 5. 正常、边界和错误示例

正常为两处页面显示同一快照、指数与广度证据。边界为满足小盘活跃代理但无题材连板数据，只显示游资特征候选并保留缺项。错误为上涨指数一项就判牛市、只统计评分通过股票、接口失败改成鸡肋，或保留旧个人确认却称本日已确认。

## 6. 必需测试

Python覆盖五类谓词、精确等号、冲突、缺样本、停牌和完整分母、报价与指数日期、未来及缓存回退。跨语言fixture核验摘要、规则值和浏览器显示。真实API入口验证固定URL、query拒绝、大小/超时/重定向失败、no-store与历史回退。双运行时覆盖总览宏观同版本、输入保留、隐藏恢复、确认版本失效和owner切换。

## 7. 错误与正确实现

错误是在已有宏观分数上加五个文字标签。正确是独立收集收盘市场证据、按可解释工程规则输出候选、保留源时间及缺项，再由共享controller一致展示。



## Composite explanation and strategy display
The shared UI assessment adds flexible tendencies and response/period descriptions without changing this strict v1 asset. See [market-assessment-contract.md](./market-assessment-contract.md). Current response is withdrawn on stale/error; original confirmation choices and personal trading gates remain unchanged.

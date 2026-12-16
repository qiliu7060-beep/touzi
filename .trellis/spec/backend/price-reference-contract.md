# 单股止盈参考价及个人确认合同

## 1. 范围与触发

用户批准的精简功能只给选定股票一个历史高点参考价。60有效交易日方法属于网站工程规则。个人确认不新增实际买卖、不更改持仓数量，不实施七条新止损或自动减仓。

## 2. 签名

- GET /api/price-target?code=600989，参数仅一个沪深A股六位code。
- createPriceTargetService(fetcher)、computePriceTarget(code, adjusted, raw, now) 为参考价服务/纯计算入口。
- GET /api/research-confirmations 返回 {revision,items}。
- PUT /api/research-confirmations 只接受 {expected_revision,items}。
- research_confirmations 表为 owner_id 主键、revision 整数、items_json 文本；迁移由 Drizzle 生成，部署前必须应用到现有DB，不能清空或重建既有持仓表。

## 3. 请求、来源与响应合同

参考API固定腾讯 fqkline/get，两次分别请求严格 qfqday 和普通 day，不执行源JavaScript。每个上游响应最多128KiB，10秒超时，最多2个不同代码并发，32缓存条目、60秒缓存且仅同一合格收盘日内命中。拒绝重定向和任意上游URL。公开参考响应 no-store、CORS *，私人确认 no-store 且无跨源开放。

成功参考为 schema_version=1、kind=touzi-price-target-v1、code、status=ok、as_of、built_at、snapshot_id、target_price、reference_price、quote_at、high_date、window_start、window_end、method=prior-60-high-v1、basis=qfq-normalized-to-close、errors=[]。无法计算返回503 unavailable，未知价格/窗口为空，附具体错误。查询格式错误400。

D为最近完整交易日，历史日线按已核验交易日、唯一升序、有限正价OHLC和正成交量核验，有效窗口不计入零量行；周末等非交易日行不能成为有效日K。严格使用D之前60根有效日K的最高点，用D日实际普通收盘与qfq收盘比值显式映射基准。目标须高于合法现价和D日收盘。quote_at保留真实报价源时间，并通过现有交易时段新鲜度校验；同D的报价需15:00后且与D普通close一致，次交易日qt昨收需与D普通close一致，否则价格基准无法核验并拒绝。确认源代码、报价源时间、完整日线日期和复权字段，不能无声回退普通day当作qfq。仍在形成中的D+1日不进入历史窗口。

确认文档最多101项，key为 market 或 price:CODE。market值精确为 {snapshot_id,as_of,confirmed_at,category}，category使用五类id；price值精确为 {snapshot_id,as_of,confirmed_at,code,target_price}。SHA为64小写hex，日期有效，确认时间有时区、不超未来边界，价格有限正数；请求体32KiB上限。禁止客户端指定owner。GET返回X-Research-Actor（当前owner的SHA256），PUT必须回传同值并由服务端核对当前认证owner，不匹配409。该字段只绑定读取与写入的会话主体，不作为授权凭据。浏览器reset时清actor，异步load或write前后核对代际；冲突/结果未确认后先读回，不自动重放。单语句CAS只在匹配owner和revision时写，冲突409，失败或超时结果未确认需先读回，不自动重放。

## 4. 校验与错误矩阵

- 缺qfq字段、未知复权、日期/代码不符、报价未来或陈旧、OHLC无效、历史不足60根、日历未知：不输出价格。
- 历史高点已突破或映射后无有效上方目标：明确无可用参考，不能强加固定涨幅。
- 缺成本或股数：价格可独立展示，净盈利及盈亏比待补齐。金额沿用既有费率和真实批次成本，不能把计划金额当作成交。
- 新候选不静默覆盖个人确认价。公共行情/价格日推进时旧确认保留原日期并提示复核。
- 未登录401、缺DB/未迁移503、非法schema400、revision冲突409。所有存储读写按稳定owner隔离。

## 5. 正常、边界和错误例

正常为用户选择一只股票后看到60日高点价格、发生日期和窗口，并明确确认。边界为突破窗口高点后暂无上方参考。错误为对全市场每次刷新抓历史、把复权价格直接当可交易价、把旧缓存标成今天，以及确认按钮等同实际交易。

## 6. 必需验证

纯算法固定as_of测试未来截断、精确窗口、重复日期、缺价/零价、未知基准、报价源日期、突破高点和四舍五入边界。服务验证固定URL、body/超时/重定向、并发缓存和无价格降级。真实workerd+D1覆盖匿名/owner隔离/损坏存储/首写及后续CAS/冲突/超限/缺迁移。双运行时DOM覆盖按需请求、选择切换、失败恢复、个人确认冻结、账户切换清理和原输入节点保留。

## 7. 错误与正确实现

错误为给每只股票固定加20%并称作书中止盈法。正确为明确历史窗口和可比价格基准，在有证据时给一个参考价，并保留不能计算的情况。


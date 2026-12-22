# 页面自动更新与数据状态合同

## 1. Scope / Trigger
报告、选股、持仓、宏观等主要页面统一展示公开数据及行情状态，沿用现有每日生产任务和唯一浏览器tick，不以页面刷新冒充数据更新。用户2026-12-17批准方案A：现有任务/补偿+有界采集重试+醒目状态卡+canonical入口兼容；无新增health产物、服务或站外通知。

## 2. Signatures
`buildFreshnessStatus({now,calendar,calendarCheck,close,macro,market,quotes})`与`createFreshnessPanel(doc)->{render(model)}`位于canonical `webapp/lib/data-freshness.mjs`。close/macro/market为既有controller.state；quotes为`{total,valid,source_from,source_to,lastAttempt,lastSuccess,error}`。build返回`{severity,items}`，每项有id/label/status/severity/message/data_date/built_at/last_attempt_at/last_success_at/expected_date。无网络、持久化或私人账号输入。

宏观状态项可附 `computed_at/source_fetched_from/source_fetched_to`，仅投影已接受宏观中的计算时间和各源真实 `fetched_at` 最小/最大值；不是新增公开数据schema或后台健康回执。缺字段保持null，不借本页时钟补齐。

## 3. Contracts
`lastAttempt`只表示本页发起请求；`lastSuccess`为原有校验和版本接受成功后的本地毫秒时间，失败保留旧值。close带source_failure不推进成功时间。合法旧数据可被成功读取，但数据状态仍按原score_date/as_of/built_at判断，不能因lastSuccess很新变绿。所有展示明确北京时间，数据日/生成时间/本页读取时间独立；报价逐股源时间及有效数量独立于请求完成时间。

状态卡`#__data-freshness`稳定挂载main顶部，异常文字和颜色并用、不折叠；渲染不得重建表单、台账或details。公开状态所需数据在无详情卡页面也自动按原节流读取，market通过`options.checkMarket=true`启用；仅公共检查不得顺带引入私人确认请求。`options.onChange(state)`及原tick/onPriceChange负责更新卡片，不创建第二定时器。页面hidden沿原逻辑暂停，恢复自动补查。

正常、例行等待、新批次尚未发布/延迟、来源读取失败、过期、未知日历、无有效数据必须区分。收盘17:23/宏观17:35/分类17:45是名义启动；无后台证据不宣称job正在运行或具体失败原因。周末/节假日最近合法收盘不误报；宏观低频观测期与每日批次更新分开，状态卡不改原业务freshness/投入规则。无跟踪标的不声称报价抓取成功，局部缺失显示真实覆盖。

逐项更新频率与日期从既有证据展示：宏观按source.frequency显示月/季/周/日/事件，国内操作利率注明日度操作公告、调整按事件；保留观测期、实际成功获取、官方披露及来源更新时间，未知披露不能用取数日替代。个股资金的量价按交易日收盘、股东户数与十大流通股东按定期或临时披露，分别列观测/报告期、disclosed_at、fetched_at和network/cache/failed；缓存TTL不是来源发布频率。共用选股详情另列评分日、批次生成、报价时间和已有财务报告期/获取时间；未导出的独立计算或正式披露日明确未提供。HTML字段继续转义，展示不改写快照、分数、基准或当前资格。

本页最近读取成功不代表后台当天重查全部源；同一观测再次成功获取也不代表新观测。页面保留最近有效分数和原日期；缺今日合格结果时不能改日期续用。用户2026-12-22已批准相同原始资料时保持原分，包括六个月退出、M1/M2跨月、政策衰减、分红到期及财务评分窗；生产者按[续分合同](../backend/score-continuity-contract.md)持久化原依据。可选score_basis明确原评分时点及held/bootstrap状态，当前来源健康、报告期和买卖资格仍独立检查，不以前端文案替代评分逻辑。

入口需兼容`/my`、`/my.html`及legacy/live前缀、尾斜杠；index/macro/pick同义入口亦兼容。HTTP已确认live/my.html重定向终点legacy/my，无后缀不能遗漏计划挂载或止盈loadHoldingPrices。旧hero不得保留宏观每周/盘中评分的矛盾说明；历史报告原日期不改。

## 4. Validation / Error Matrix
- 读取中且无数据：待核验，不显示成功时间。
- 读取失败、摘要/日期/倒退被拒绝：不晋升、不推进lastSuccess，旧合格结果保留原日期。
- 返回旧日合格结果：允许记录真实读取成功，但每日未发布/过期警示保持。
- source_failure回退：来源核验失败独立警示，不称上游成功。
- 本周末使用本周五：正常；漏掉最近应有交易日：明显延迟/过期。
- 逐股报价部分有效：显示valid/total和有效源时间范围，不能用最新一只时间代表全部；未知不伪造0成功。
- 私人已知价格退出：仍按原引擎优先，不受公共状态卡覆盖。

## 5. Good / Base / Bad Cases
Good：15:30显示昨日日收盘及当日17:23计划，次日批次发布后自动换真实日期。Base：宏观PMI仍是上月观测期，但当日生成/源检查明确，不能仅因观测期旧误报失败。Bad：请求异常却将lastAttempt写为最近成功更新时间，或把历史built_at改成今天。

## 6. Tests Required

close的onChange可能同步调用ensure补明细；不得在ensure尚未登记pending之前从load开始同步notify，否则会重入加载。沿用accept/catch原有通知，开始阶段状态走原tick，不随意在load/finally加全页回调。真实回归须证明缺片只请求一次，不能只用不触发ensure的空回调测试。
`test-data-freshness.mjs`固定时钟/稳定DOM覆盖日历、等待、延迟、失败恢复、旧数据与新检查时间、宏观低频及报价覆盖；controller真实成功/拒绝/源失败的lastSuccess生命周期。`test-data-freshness-integration.mjs`双runtime真实tick/quote适配、canonical路径、公共检查、单scheduler/hidden/resume；实际controller挂载、止盈两档/输入/details保留沿既有回归。两测试及模块进入同步器、manifest和两release gate；types/scopedlint/标准build与生产读回必做。

## 7. Wrong vs Correct
Wrong：加一个只显示Date.now的绿色“刚更新”标签，或为状态卡另开轮询。Correct：复用已接受数据与真实检查状态，独立展示各源时间，按既有调度自动恢复，失败不掩盖。

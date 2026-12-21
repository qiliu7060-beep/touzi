# 历史行情共享与收盘证据连续性

## 1. Scope / Trigger

适用于 `/api/price-target`、`/api/holding-evidence` 及其浏览器消费者。完整收盘证据的有效期与当前报价有效期不同；不得因五分钟轮询间隔而机械套用当前报价两分钟门槛。不得修改私人持仓、固定目标、5%/严格10%风险、费用、T+1、整手、owner/actor或CAS。

## 2. Signatures

- `getSharedPriceHistory(fetcher?) -> (code, now?) => Promise<HistoryBundle>`。
- `HistoryBundle = {adjusted, raw, fetched_at, as_of}`，`fetched_at` 为真实完成时间。
- `latestCompletedHistoryClose(now, calendar?) -> string | null`。
- `HistorySourceError(category, http_status?, retry_after?)` 只暴露安全类别/HTTP状态。
- 两公开GET仍只接受一个支持的沪深普通A股代码，不接收私人持仓。

## 3. Contracts

固定腾讯公共JSON入口 `https://proxy.finance.qq.com/ifzqgtimg/appstock/app/newfqkline/get`，普通及qfq各请求320条，严格分别读day/qfqday，不互相替代。该入口已由项目内AkShare使用；旧web入口在Worker可能返回HTTP501脚本页，不能执行该页脚本或增加单股绕过分支。所有股票统一no-store、原param、manual redirect和既有取数预算；失败正文不解析为行情、不在API或日志回显。真实盘中及盘后均可能多返回一条，故输入有界最多321条；必须先检查所有日期唯一升序/非未来及所有已完成日线数值，剔形成日后最多保留最近320条。只允许在完整校验后去掉最旧的额外一条，不能先slice吞掉异常日线。322条以上拒绝。双价格基准、交易日历、完整D、源报价代码/真实时间、D收盘与当前昨收映射仍严格核验。

两源起点可能仅差最旧一行（真实qfq321/raw320）。去形成日后先要求完整行长度差不超过1；应用最多320限制后，只能在较长方仅最旧一行不同且其余连续后缀日期完全相同时对齐该后缀。不能用任意日期交集吞窗口中间缺日，不能接受不同尾日或更大缺口。对齐前全量行仍必须通过数值/日期检查，对齐后零量状态仍逐日一致。

同fetcher共享provider，同股inflight去重；最多2个代码同时取数、最多2项等待且最多等待1秒。普通/qfq共用10秒取数预算，瞬时失败最多额外一轮；Retry-After不得提前，超过本轮可等待范围则留待后续。失败至少从完成时退避15秒。缓存32股/60秒且重新核验完整收盘期；请求或排队跨收盘边界须拒绝，不把旧期结果标成新期。

证据schema1兼容，新增可选 `source_state: 'fresh'|'retained'`、`warnings: string[]`。不可用包可带 `failure: {kind:'transport'|'data', invalidate_previous:boolean}`。保留同D合法证据时原built_at/quote_at不变，展示来源刷新失败；最长20天且必须仍属当前完整收盘期。新D、未知日历、坏结构/日期/基准立即失效。明确语义错误清旧缓存，不能在后续网络失败时复活。

浏览器pending或明示transport且invalidate_previous=false时可保留合法last-good；未分类失败、坏JSON、错误代码或基准不得保留。账户/代际切换清除。旧情景可作历史参考，但新建/冻结目标及实时价格风险继续走当前严格quoteFresh，不能借保留包冒充当前报价。无新增环境变量、存储或D1迁移。

## 4. Validation & Error Matrix

| 输入/事件 | 结果 |
|---|---|
| 非法code、多余/重复查询 | 400 |
| HTTP、network、timeout、body_read、empty_body、busy | 安全原因；仅已有同D合法证据可保留，否则503/unavailable |
| 重定向 | 不跟随；同上明确来源失败 |
| 声明或实际正文超过256KiB、JSON/结构/基准错误 | 拒绝，旧证据失效，不补零、不换字段 |
| 新完整收盘D、未知日历、跨收盘取数 | 拒绝旧期证据，不更新为新时间 |
| 两route同股并发 | 一对源请求，公开响应no-store，私人接口仍需认证 |

## 5. Good / Base / Bad Cases

Good：09:35核验的D收盘，09:38或09:40仍为同D；网络暂时失败时显示原日期与警告，已成立复核不闪回未知。

Base：首次加载且来源不可用，没有last-good则明确未知；已有当前价格风险命中仍优先输出退出。

Bad：322条以上、额外最早行有坏OHLC/重复日期、缺qfq字段、除权基准不符或新D尚未发布，不能先删异常行、替换字段或改时间凑成功。

## 6. Tests Required

`test-price-history-service`：两API共享请求、错误分类、一次重试、Retry-After长退避、负缓存、跨收盘拒绝、同D保留和新D失效；321形成/盘后完整都先全部校验再取最近320，最早坏行不能被裁剪吞掉，322拒绝。`test-holding-evidence`：日期与双基准严格性。`test-price-reference-worker`：真实workerd两route共用源。`test-holding-review`、`test-holding-review-browser`及`test-market-environment`：2/5分钟边界、pending/传输保留、语义错误失效、当前目标冻结限制。原holding-policy、D1/CAS、双运行时门禁及完整build必须通过。

## 7. Wrong vs Correct

Wrong：把所有quoteFresh放宽到五分钟；HTTP失败就重写built_at；看到321就先裁最旧行再校验；宏观或历史失败阻断已知价格止损。

Correct：保持当前报价门槛，完整收盘按D核验；原始时间与失败原因可见，限量校验并剔形成行，价格风险独立计算。

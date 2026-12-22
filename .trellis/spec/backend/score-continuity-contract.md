# 无新原始资料时保持评分

## 1. Scope / Trigger

用户2026-12-22明确批准：相同原始资料、配置和公式下保持原分，六个月事件退出、政策时间衰减、分红到期及财务五年窗切换不单独改分。真正新观测、同期间修订或配置/公式变化可重算。历史回测默认策略不改，当前来源健康和买卖资格独立核验；不修改私人schema3固定目标、估值基准、自动绑定或卖出规则。

## 2. Signatures

- `touzi.score_continuity`：`input_identity(value)`、`resolve_component(key,raw,config,formula_version,as_of,calculate,previous=None,now=None,source_ok=True,legacy=None)`、`validate_continuity(state,as_of=None,with_results=True)`、`public_basis(state)`、`validate_result_binding(state,value)`，纯计算，无网络/私人输入。
- `build_macro_context(...,previous_continuity=None,legacy=None,continuity_now=None)` 的结果附 `.continuity/.score_basis`；`Screener.score_one(...,previous_continuity=None,legacy=None,continuity_now=None)` 的StockScore同样附这两个字段。
- `scripts/score_continuity_io.py` 负责固定Git提交读取、原始字节摘要、状态分片及发布基准CAS；`read_previous(kind,request=None)`、`macro_asset(...)`、`stock_assets(...)`、`assert_publish_base(...)`。
- `lib/score-continuity.mjs`：`validateScoreBasis(value,scope,day,built)` 与 `scoreBasisText(value)`，纯公开元数据校验/说明；共享给宏观、收盘和财务展示。

## 3. Contracts

内部state为 `{schema_version:1,policy:'unchanged-inputs-v1',components:{key:{raw_id,config_id,formula_version,scoring_as_of,accepted_at,status,result}}}`。公开context/entry可选顶层 `score_basis` 恰为同state去掉各component.result。raw_id/config_id为64位小写hex，formula_version受限ASCII标识，scoring_as_of为真实YYYY-MM-DD，accepted_at带时区，status仅held/recomputed/bootstrap/legacy_reproduced。旧无basis资产兼容，v1宏观精确投影不扩字段。

macro组件仅domestic_policy_rate/domestic_reserve_ratio/domestic_m1/domestic_m2；stock仅policy/dividend_statistics/quality_window。result分项严格验shape和数值：政策score；分红dps_ttm/consecutive_years/dividend_count_detail；财务scoring_as_of/window及debt_equity/capex_to_profit评分指标；国内part必须与幅度公式、观测日一致，PBC另存有界原始记录hash。公开basis日期/数值绑定不得只凭字段存在通过。

原始身份来自预裁窗/预派生的实际资料，含观测/报告/公告/修订/单位/口径。排除fetched/checked/computed/cache时间与派生时效字段。PBC同主键记录hash持久合并，正常退出当前采集窗口的旧行不算新原始资料；覆盖内修订仍识别，缺页或最新覆盖失败不是unchanged。已知未来事件仅因生效日到来不能冒称新增原始行。

M1/M2保留连续六个月原window、两组三月均值、delta和口径；仅月历推进使先前已返回的月份进入计算窗口时，原始资料不变则沿用原part，当前陈旧/来源有效性仍独立拒绝。国内part观测日不得晚于对应scoring_as_of，Python和公开消费者同时校验。

旧版或非live对象没有续分能力时，StockScore/MacroContext的score_basis缺省为None，公开导出省略该字段。不能用空dict冒充合法续分envelope；调用方显式提供无效空dict仍应拒绝。合法的空components必须具备完整版本/policy/envelope，不能混同无能力的旧默认。

本轮来源真实合格且身份/配置/公式均相同，才沿用旧result/scoring_as_of/accepted_at。取源成功时间来自本轮真实响应；旧结果中的健康/时间不能替代本轮。分红统计时钟与当前价格分开，股价新观测仍可改变股息率/估值；财务数值评分窗口与今天报告期/24h来源健康/买卖硬门槛分开。当前financial_analysis继续提供当前资格，quality评分保留独立scoring_as_of/scoring_window/scoring_metrics及原数值贡献。

旧资产无完整raw_id，首次只能以同一旧提交的已接受评分和时点复现迁移。无新可见观测且参考时点评分严格复现时标legacy_reproduced，不宣称证明旧完整原始hash；新观测、复现不一致或材料不足则bootstrap/recomputed，不能盲续旧分。

权威资产在close-data：`score-continuity/macro-v1.json`；`stock-index-v1.json`及`stock-v1-###.json`位于同目录，每股票分片最多100代码。prepare固定一次parent SHA，将状态/legacy证据随原artifact分给全部matrix/子进程；worker仅输出候选，assemble校验代码、parent、结果和公开basis，只成功代码推进状态。失败代码旧状态保留但旧评分不进入本日覆盖。宏观state与v2/v1、个股state与close/proof同树CAS；允许并发无关资产，权威基准变化则拒绝覆盖并重新准备。

发布顺序必须兼容消费者先部署、再启用生产者；旧消费者exact keys会拒绝新basis。不能先让main生产新协议再说等待前端。已冻结canonical同日close保持幂等，不为续分重写历史或补资金缺项。

## 4. Validation & Error Matrix

| 情况 | 行为 |
|---|---|
| 原始资料相同，只有检查/计算时间或窗口变化 | held，保留原数值和依据日，当前取源/资格另查 |
| 新报价日即使同价、报告修订、真实事件/配置变化 | 依赖该资料的分项重算，不能用每日股价解冻独立政策项 |
| 来源失败、空表、未知时间、过期缓存或缺必要表 | 不认unchanged、不晋升current；旧分仅有原日历史参考 |
| 坏result/basis、未来接受时间、错组件/日期、分片hash或覆盖不符 | 拒绝，不吞成无基准初始成功 |
| 无旧完整原始身份 | 明示bootstrap或可复现迁移，不伪造历史证明 |
| CAS权威state已变、分片基准不一致 | 停止晋升，保留其他资产，不盲合覆盖 |

## 5. Good / Base / Bad Cases

Good：同准备金事件表跨六个月边界仍保持原75分；真实今天取源成功且展示原评分依据日。Base：新建无旧基准时明示首次建档；之后跨runner按固定state续分。Bad：将旧财报status复制成今天ok、把失败当“没有新数据”，或为保分移动私人固定60日目标。

## 6. Tests Required

`test_score_continuity`固定时钟覆盖六个月退出、政策衰减、Jan1/12个月分红、May1财务窗口、真实Screener价格依赖与当前资格分离；源失败、同期间修订、配置变化、新观测阻止错误legacy、坏结果和未来时间。`test_score_continuity_io`覆盖固定SHA、原始bytes摘要、大于1MiB资产、分片重排/覆盖、损坏与缺失区分、失败代码保留、并发无关/权威变化CAS。现有macro/financial/close/publish/holdings回归必须通过。

`test-score-continuity.mjs`及macro/close/service/实际生成DOM覆盖strictoptional basis、时间/状态/组件、分项绑定、旧资产兼容、XSS、原依据日/取源日区分；Python真实golden跨语言校验。新纯helper进入运行时同步，专项测试进入双门禁及portable清单；标准build/types/lint必跑。生产验收须读回新当前宏观及state同版本，并确认现有持仓固定基准未变化，不能用部署成功冒充全部真实到期复核。

## 7. Wrong vs Correct

Wrong：仅hash最新value/date；用滚动后表hash判断新数据；临时本地cache冒权威state；旧分配上新窗口delta；把旧财务合格状态抄成今天；producer先发新字段导致旧页面拒绝。

Correct：稳定原始身份和原评分时钟随权威资产原子持久化，全部job读取同固定提交；当前健康独立核验，字段有严格数值/日期绑定；消费者兼容先上线，私人目标与价格风险规则保持原合同。

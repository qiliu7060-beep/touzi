# 国内资金评分与个股资金排序合同

## 1. Scope / Trigger

修改国内资金、M1/M2、个股量价/股东数据、公开资金记录、选股排序及两套前端时遵守。用户批准国内资金并入宏观总分，个股资金独立排序；不改变四项企业总分，不构成预测有效性证明或自动下单。新止损自动评估尚为独立规划，不混入此合同。

## 2. Signatures

- touzi.signals.liquidity.money_momentum(frame,column,as_of)、score_domestic(money,policy,reserve,as_of)：纯宏观资金计算。
- touzi.data.domestic_liquidity 的 fetch_policy_operations、policy_change、fetch_reserve、reserve_change：官方操作及全面准备金证据。
- build_macro_context(...,input_policy="upstream-observed-live")：启用新当前公式；默认historical-aligned保留旧研究能力。
- touzi.data.capital.fetch_capital_inputs(code,cache,proxy=None,as_of=None)：有界获取公开个股证据。
- touzi.data.capital_price.fetch_capital_prices(code,day,proxy=None,now=None)、normalize_capital_prices(code,adjusted,raw,day,now=None)、validate_price_rows(rows,day)：固定腾讯双基准量价，规范为股/元。
- touzi.signals.capital.assess_capital(raw=None,as_of=None,now=None)、capital_sort_key(entry)：纯资金计算及统一Python排序。
- webapp/lib/close-browser.mjs 的sortCloseIndex、validateCapitalAnalysis、closeCapitalEvidenceHTML：共享浏览器/Worker资金合同；investment-browser校验和展示宏观。

## 3. Contracts

新当前宏观仍使用schema_version=2/kind=touzi-investment-v2，formula_version=touzi-macro-v2-liquidity明确区分旧touzi-macro-v1。六模块pmi/ppi/fed/cpi/gdp/domestic权重为.24/.20/.16/.12/.08/.20；domestic四子项policy_rate/reserve_ratio/m1/m2权重为.30/.20/.25/.25。新context输入含money_m1、money_m2、cn_policy_rate、cn_reserve_ratio，并保留来源、观测日、真实抓取时间和已检查状态。

M1/M2各用连续六个已公布月份，delta为最近三月同比均值减此前三月均值（百分点），分数clip(50+25delta,0,100)。M1窗口不得跨入未经核验的旧口径。利率六个月同工具调整净bp得clip(50-delta_bp,0,100)，纯期限切换不视为降息；准备金人民币全面调整净百分点得clip(50-50delta_pp,0,100)。LPR、剪刀差及未接入北向不重复加方向分。

当前生产按[续分合同](./score-continuity-contract.md)保留四个国内子项的原评分时钟：相同原始资料下不因六个月退出或M1/M2跨月筛选改变原分；真正新增/修订/配置变化再使用上述公式。当前月份陈旧、取源失败和口径未知继续拒绝current，不能借旧评分基准晋升来源健康。历史研究默认计算不切换该策略。

StockScore/公开entry使用capital_analysis：schema_version1、rule_version=capital-ranking-v1、status=ok|partial|unavailable、score=有限0–100或null、as_of、parts、evidence、missing。五子项volume_direction/volume_activity/households/holder_change/holder_continuity权重.30/.10/.25/.25/.10。只有全部核验才有完整资金分。

manifest index可含grade、capital_score、capital_status，必须与分片一致；旧无字段记录仍可读但不能声称资金已评估。排序为动作资格→基本面评级→完整资金优先及资金降序→基本面总分→代码；同档未覆盖样本单列保留基本面顺序。Worker先对完整索引排序再分页，不能只重排一页。

股东户数使用连续可比季度，十大流通股东保留披露日、名单及分类。身份未知不可猜，退出前十不推为0股；相同公司行动基准无法核验时不作完整分。日频量价和季度结构分别显示日期。

量价B固定 `https://proxy.finance.qq.com/ifzqgtimg/appstock/app/newfqkline/get` 的普通/qfq各一次320条，不执行脚本/JSONP、不跟随重定向；两路同15秒读取期限，响应最多256KiB。明确支持000/001/002/003/300/301/600/601/603/605/688普通A类，指数/基金/B股等拒绝。688源成交量为原生股（乘1），其余列明类别为手（乘100），成交额万元乘10000为元；这是跨类别公开样本及原价VWAP区间核验后的固定源合同，不能照搬vendor的sz000豁免或运行时挑乘数。逐行raw VWAP按明确显示舍入容差核验，普通/qfq量额必须一致。

全部完整日线先验证日期、OHLC及有限非负量额，包括将裁剪的最旧额外行；最多321，不能先slice吞坏行。只实际未收盘今日形成行可按日期排除，盘后不能排除今日坏完整行。完整序列至多差一条最旧行且连续后缀完全相同；中间缺日、不同尾日及任意交集拒绝。核验日历中完整D必须最后且非零成交、交易日不缺失；真实零成交行先验证零量/零额一致，最后给统计时剔除，至少26有效行。完整D资本统计不套用下单当前quote两分钟限制。

价格缓存key包含 `tx-capital-v2-shares-yuan-star-native`，record的source/unit_version必须匹配，原1小时TTL及真实带时区fetched_at保留；旧Eastmoney价格缓存不能重标腾讯，失败不回退旧D或刷新缓存时间。股东两源及其缓存不变；恢复价格40%两个子分不等于身份未知的完整资金分已核验。

## 4. Validation & Error Matrix

| 场景 | 行为 |
|---|---|
| 国内必要项缺失、旧缓存失败回退、窗口断月、未来来源 | 不产生完整新宏观分及仓位建议，不归一化掉国内模块 |
| 工具换锚 | 仅对当期主要政策工具区间求同期限变化，不跨期限相减 |
| 个股部分源失败或分类/股本未知 | 基本面仍可保留；资金partial/null，列出实际缺项 |
| 资金分与parts加权、status、日期或index不一致 | 浏览器/Worker拒绝新记录，保留旧合格版本 |
| 个股尚未完成本交易日收盘 | 只使用最近完整交易日，不拿形成中日线计算 |
| 腾讯量价单位/普通qfq量额不符、缺成交额、坏完整行或窗口中间缺日 | 价格来源失败、量价待核验，不选择其它乘数/字段凑齐 |
| 旧价格provider或unit版本缓存 | 不接受为新源；实际新取源或明确失败，不续写时间 |
| 旧宏观/旧资金快照 | 显式旧能力，不拼成新公式已覆盖 |

## 5. Good / Base / Bad Cases

Good：同可建仓/A评级，企业76分且资金70的股票排在企业78/资金45之前。Base：身份未核验，显示量价与户数证据但完整资金待评估，候选不删除。Bad：资金95让不符合基本面资格的股票越过可建仓分组；M1接口缺失被填50分；ETF或名义账户仅凭名字算主动增持。

## 6. Tests Required

tests/test_domestic_liquidity.py验证连续月、百分点、口径、工具切换及未知；test_capital.py验证真实响应形状、季度、分类、股本、缺失与子权重；test_capital_integration.py和test_close_macro.py验证本机候选/报告/实时及全池收盘入口。新Python fixture与webapp/scripts资本、宏观fixture跨语言校验。

test-unified-selection覆盖资格/评级/完整资金、跨页首项及DOM；test-macro-context覆盖旧新版本、真实Python摘要与M1/M2卡片；test-close-score-service覆盖完整索引排序后分页。双镜像通过sync_live_runtime.py和sync_browser_tests.py维护；真实lint/type/build/release gate必跑。

`test_capital_prices`覆盖固定688/普通单位、qfq与raw价格不同但真实量额一致、VWAP固定单位拒绝、321先验/322拒、日期/日历/中间缺失/零量/形成行/重定向/大小/缓存及只读smoke失败。独立 `capital-source-check.yml` 在相关源码push时仅contents:read，离线测试和runner真实四代码网络验收分开；`check_capital_source.py`只输出公共来源/时间/行数/两量价子分，任一失败exit1，完整资金分不伪造、不读私人数据、不发布close。首次迁移需实际runner成功，不能只凭本机网络结果结项。

## 7. Wrong vs Correct

Wrong：只添加M1/M2卡片但总分仍为五项；本机实时与收盘调用旧默认路径；只排序已加载的50条；将未知持有人当主动基金；资金缺项赋0再称全市场排序。

Correct：当前入口显式启用版本化新公式，六项同快照校验；所有候选保留，完整资金按统一规则在资格和评级内排序，未核验有明确缺项及分母；原企业分数和私人持仓规则不变。

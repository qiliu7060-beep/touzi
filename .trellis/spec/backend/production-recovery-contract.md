# 受控目标日生产与补发合同

## 1. Scope / Trigger
日更漏触发或失败时恢复真实目标日生产，不以代码发布/CI通过代替数据发布。2026-12-17用户授权补发当天真实评分和分类；目标日合格资产及网站读回全部完成前，任务不能归档。评分仍按每日收盘，不盘中重算。

## 2. Signatures
`scripts/production_request.py:load_request(path,now=None)->dict`；CLI `--request .github/refresh-request.json --github-output PATH`输出经验证score_date。精确JSON字段`{schema_version:1,score_date:'YYYY-MM-DD',requested_at:'带时区ISO'}`，最多2048字节、重复键/额外字段/布尔版本/非法交易日/未知日历/未来目标或审计时间拒绝。

market collector `collect(target_day=None)`及`--score-date ISO`；父进程向worker转发目标。market publisher `--preflight [--score-date ISO] --github-output PATH`输出run/score_date；`--verify --score-date ISO`固定分支提交核验目标；`--outcome`读取MARKET_NEEDS。close沿用prepare的`--score-date/--use-archive`和既有verify/outcome。

## 3. Contracts
两workflow只在main且push message含对应`[run-close]`/`[run-market]`时读请求，request JSON及helper/tests在push paths内。普通push/PR只check；schedule/manual不读取旧request。CLI日期通过已验证output→env→带引号args，不把commit message插入shell。requested_at仅操作审计，不能充当built_at、quote_at、fetched_at。

真实采集只在目标收盘至下一开盘前，或使用原有严格白名单同日冻结档案；market开始/结束都核验真实latest_close与目标一致，不只改as_of。保持全市场、覆盖率、源时间和270/300秒预算。已发布同日或更新合格快照才可幂等，不以旧/损坏/来源读取失败当安全skip。

market规范读回先固定close-data HEAD，再读该commit单资产验证；保留publisher CAS与其他资产。published=False不能代替目标verify。always outcome必须证明check/refresh及最终目标核验真实成功，跳过/失败/取消不绿。actual published_as_of与requested target分开记录，不能把更新日期称作已补旧日。

实际生产须在普通修复提交CI通过后，再以单独受控请求提交触发。root跟踪每个prepare/score/assemble/publish/verify及失败日志；测试不生成真实请求或触发生产。GitHub cron active与check success均不证明当天生产已执行；同平台补偿也不能保证整个平台故障时准点。

## 4. Validation / Error Matrix
- 普通push/PR：仅检查，无生产。
- main+标签+合法请求：实际生产；无请求/损坏/未来目标：失败，不自动改为当天。
- 跨午夜且仍在安全窗：保留显式昨日目标；次日开盘后无合法档案：拒绝补造。
- 原数据缺失或旧日：采集；已验证目标日或更新：合法幂等；网络/摘要失败：明确失败。
- 发布被拒绝或没推进目标：最终verify失败，不能用check绿灯结项。
- 并发close/market：CAS合并保护另一资产；读回具体固定commit及snapshot_id。

## 5. Good / Base / Bad Cases
Good：晚间请求12/17，完整分片评分和全A分类通过后网站score_date/as_of均17。Base：请求重跑，已存在合格17，明确幂等且独立verify17。Bad：跨午夜默认用18替换目标17，或仅测试成功但生产被if跳过仍称修好。

## 6. Tests Required
无网络测试实际loader/CLI/schema/时区/未知日历、普通push与受控入口接线、schedule不读旧文件、collect目标开始/结束和worker转发、合法/坏/旧/新资产preflight、fixedcommit URL、verify缺失及outcome跳过失败拒绝。保留close schedule/batch/snapshot、market/collection及原浏览器消费回归。最终验收另须真实工作流与网站读回，不只fixture。

## 7. Wrong vs Correct
Wrong：空提交加标签但未匹配paths；重跑旧失败job误以为执行了新代码；篡改built_at伪装更新。Correct：明确受控请求命中paths、锁定合法目标，执行新代码并按真实源时间生成，固定commit发布与网站读回共同证明成功。

## 8. Financial evidence at assembly
三表可能来自不同真实缓存批次。新增metric.fetched_at只取该指标全部依赖报告的最早可信实际获取时间；任一依赖未知不跳过，顶层三表最早时间保留。新字段显式null不得回退其他表；旧schema缺字段才沿用全局保守时间。Python与共享Node/Worker门槛一致：built_at时24小时TTL及60秒时钟容差。真正组装过期的整条评分计入失败，不只改status保留原分；全池attempted/failed与90%门槛保持。重新取表必须重新运行权威评分，不手工补造指标时间。

正式收盘worker通过 `Screener.statement_cache_ttl_days = 20 / 24` 使用20小时三表缓存读取有效期，在取表阶段提前刷新临界缓存，给全池评分、排队与组装预留4小时余量；其他调用仍默认1天。该余量是工程预算，不保证任意长度队列可成功。刷新必须走原网络取表和权威评分，沿用真实 `fetched_at`；网络失败回退旧缓存时不能重写时间。最终组装仍按实际 `built_at` 核验24小时，过期整条计失败，90%覆盖门槛不变；超长排队或上游失败仍须拒绝不合格发布并保留上次合格版。

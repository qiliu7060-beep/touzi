# 收盘调度与跨日恢复

| 工作流 | 触发时间（北京时间） | 工作内容 |
| --- | --- | --- |
| `close-freeze.yml` | 15:13、16:43、19:43、次日07:43 | 获取真实收盘输入并归档。独立并发组，只有读取权限 |
| `close-scores.yml` | 17:23、18:23、21:53、次日05:23和07:53 | 优先读取同日已验证存档，依次精算、校验、发布 |

两条工作流的凌晨时段仍归属上一 UTC 工作日，所以周五收盘的凌晨重试发生在周六。行情冻结可与上一轮精算同时执行。精算之间仍串行，已有同日或更新合格快照时提前跳过。GitHub Actions 仍可能延迟或丢弃定时事件。

## 目标日与恢复窗口

定时任务用原始 workflow run 的 `created_at` 和 `github.event.schedule` 选择最近一次名义 cron 日期。runner 排队和重跑保留该目标日期。GitHub 没有提供名义调度时间。延迟超过下一个同类 cron 时，原计划日期可能无法判定。

实时抓取只允许在已核验交易日15:00至下一交易日09:30之前进行。每条报价保留带时区的真实时间，必须属于目标日、位于15:00至18:00且价格有效。报价覆盖率和最终评分覆盖率均须至少90%。窗口结束后，只能使用在窗口内已冻结的同日输入。输入缺失或无效时记录失败。定时任务仍可按既有规则转向下一安全收盘日，并记录原目标漏更。

冻结输入名为 `close-input-YYYY-MM-DD`，在 Actions 保留7天。恢复仅接受本仓库 `main` 上两条收盘工作流产生的存档，并重新校验日期、冻结时间、报价覆盖率和批次清单。存档查询失败时，实时路径仍受原窗口约束。评分记录沿用冻结的 `quote_at`、逐股 `quote_ts` 和 `prepared_at`，发布时记录实际 `built_at`。个股评分阶段仍需既有明细来源可用。

两条工作流均支持手工提供 `score_date`，留空时使用当天。普通代码 push 只运行检查，保留原有显式 `[run-close]` 提交约定。调度启用需要将工作流合并到默认分支，沿用 Actions 的 `GITHUB_TOKEN`、存档配额和现有发布权限。若所有抓取触发都错过窗口，补齐该日需有窗口内由独立运行环境保存的真实行情输入。仅通过独立时钟调用 GitHub dispatch 仍依赖 GitHub runner 及时启动。

## 发布与结果

- 读取 `close-data` 的分支 SHA，再读该不可变提交的清单，避免可变 URL 的缓存。
- 原子发布拒绝回退日期或重复覆盖。发布后读回数据分支，并核验目标日或更新日期的合格清单。
- 最终评分门禁接受已确认发布、已有合格快照或已核验休市。评分、校验或发布失败仍报告失败并保留最近一期合格快照。

## 验证

```sh
python -m unittest tests.test_close_snapshot tests.test_close_batch tests.test_close_schedule tests.test_buy_decision tests.test_sell_snapshot tests.test_holding_decision tests.test_close_diagnostics tests.test_market_calendar
actionlint .github/workflows/close-freeze.yml .github/workflows/close-scores.yml
```

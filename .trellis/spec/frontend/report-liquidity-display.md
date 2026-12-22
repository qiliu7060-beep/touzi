# 完整报告的宏观资金展示

## Scope / Trigger

完整报告在历史宏观区块后、选股内容前展示独立的当前宏观总分与国内资金面。保留历史报告分数与日期。

## Signatures / Contracts

复用 `createMacroEnvironment` 与现有 canonical investment context，不另取源或重算。DOM 为 `[data-report-domestic]`，紧接 `#sec-macro`。政策利率、准备金、M1/M2及权重/贡献、观测期、实际获取、来源更新时间、披露缺失和原评分依据全部来自已验证批次。北向参与证据不推算净流入，不另计分。

## Validation / Error Matrix

无数据待核验；旧v1未覆盖国内资金时明确缺项，不补0。读取失败保留上个已接受批次及原日期，标记历史参考。重复初始化不重复插入DOM。不读取或修改个人持仓与计划。

## Cases

Good：报告与宏观页相同批次、相同资金分和日期。Base：无新增观测沿原分，保留原评分依据与最新取源日期。Bad：给历史报告替换日期，或把未接入的分项显示为0。

## Tests / Wrong vs Correct

`test-macro-context.mjs` 覆盖module/static/cloud、带/不带历史标记HTML、位置、幂等、4分项及权重、失败保持和v1缺项。两侧模块及generated JS同步。错误：复制历史报告旧分冒充当前；正确：独立区块显示已接受当前批次并标明旧报告仍保留原时点。

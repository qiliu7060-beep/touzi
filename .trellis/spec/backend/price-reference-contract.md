# 单股趋势情景、两档止盈及个人确认合同

## 范围与模型

新增自动复核可将已核验可用预测冻结为个人计划基准，见[自动卖出复核合同](./holding-review-contract.md)。日常最新情景仍只作参考；主动作第4条仅使用固定基准的60交易日期限复核，触及目标本身不自动卖出。
未来20／60个交易日的趋势情景保留为默认折叠的辅助参考；两档数量只是比较假设，不授权、触发或改变任何个人持仓动作。主动作见 holding-policy-contract.md。方法为网站工程规则，未经回测验证，不是书中公式，无命中率或达到保证。历史高点不再称为预测。确认不产生实际交易，交易后须更新持仓复核。

GET /api/price-target?code=600989。只接受一个支持的沪深普通A股代码；固定腾讯fqkline/get，严格分别读qfqday/day。与持仓证据共享320条普通/qfq包，每正文256KiB、共享10秒取数预算、拒绝重定向、2只并发、32项60秒缓存；缓存再次检查收盘日/行情时效。公开no-store/CORS *。源盘后仍可能多返回一行，全部校验后有界保留最近320；详见[历史行情共享合同](./history-source-contract.md)的数量、失败退避及浏览器历史参考合同，新冻结目标仍须当前报价有效。

D为最近完整交易日，拟合60根正成交有效日K，包含D、排除形成中的D+1。日期唯一升序、已核验交易日、有限正OHLC；D的普通及前复权日线都须存在且成交量正。qt代码/真实源时间/现价通过既有日历与交易时段校验。同D报价须15:00后且现价与D普通收盘一致；D+1用qt昨收比对D普通close，容差0.011元。除权或基准不一致拒绝。

对60个qfq收盘取log，以0..59为x做OLS得日斜率b。59个相邻log收益的样本标准差为s（除以58）。锚点P为D普通收盘，h为未来20/60交易日：中心价P*exp(b*h)，波动带中心价*exp(±s*sqrt(h))，按分四舍五入。区间是趋势与波动延续的情景，不是统计置信区间、未来最高最低价或途中触价概率。MA20/60通过D普通/qfq收盘比映射至同基准。

向上计划要求b>0、P>MA20>MA60、首档高于现价与P、末档严格高于首档。否则仍展示真实情景并说明无可用向上止盈计划。所有情景价/带须有限且在(0,1000000)，不强加固定上涨幅度。snapshot包含方法、代码、D、样本、复权因子、模型及情景。

## 响应
schema_version=2、kind=touzi-price-target-v2、method=trend-60-log-20-60-v1，保留code/status/as_of/built_at/snapshot_id/target_price/reference_price/window_start/window_end/basis/quote_at/errors。target_price为60日中心价，high_date恒null；窗口包含D。新增scenarios=[{horizon:20,price,low,high},{horizon:60,price,low,high}]，model={sample_days:60,slope_daily,volatility_daily,anchor_price,ma20,ma60,invalidation_price:ma20}，plan_available和plan_errors。
有效数据但条件不满足为200/ok且plan_available=false；来源或数据无法核验503/unavailable，scenarios=[]、model=null、价格未知置null，附原因；非法查询400。浏览器复核公式、模型/区间与可用条件，旧v1不能当新预测。

失效条件：收盘跌破当次MA20、趋势转非正、报价/复权基准失效、持仓/费率变化、期限已过未达价，均须重算。20/60日中心是期末情景，不保证途中过价或按顺序到达；合计利润假设两档均成交，未计滑点。

## 私人数量与费用
buildPriceExitPlan复用buyFees逐笔归集真实同股批次，sellFees逐档计算最低佣金/印花税/过户费。普通A股首档floor(total/2/100)*100，余股全留第二档；688首档floor(total/2)，至少200股，第二档卖完余下。首档不足最小数量时不拆档。此为交易所申报限制适配，不是书中规则。
无持仓、缺成本、缺股数或非正整数、费用无效：展示候选价，数量/盈利待核验，禁保存完整计划。成本为买入金额加逐笔买入费用，按两档股数分摊，末档承接尾差；到账=该档金额-卖出费，净盈利=到账-分摊买入含费成本。按分估算，以实际交割为准。任一档扣费不盈利则明确原因并禁保存止盈计划。
页面列期限/动作、候选价、区间、卖出股数、剩余股数、卖费、到账、分摊成本、净盈利及合计。窄屏横向滚动；旧数据清除当前可执行表。

## 确认存储与兼容
GET /api/research-confirmations返回{revision,items}，PUT仅{expected_revision,items}。research_confirmations按宿主owner隔离，单语句revision CAS；不改持仓，不新增迁移。GET X-Research-Actor为owner SHA256，PUT须匹配当前owner否则409；请求no-store。异步操作前后校验账户代际，失败/超时/冲突先读回，不自动重放。
最多101项/32KiB。market精确{snapshot_id,as_of,confirmed_at,category}；旧price:CODE精确{snapshot_id,as_of,confirmed_at,code,target_price}继续合法。新price可增加exit_plan={method,first_price,total_shares,first_shares,final_shares,cost_basis,fee_key}，严格核验首价<末价、正整数分股合计守恒、板块半仓分股规则、正有限成本及费率指纹长度。未知字段拒绝。保留日期/时区/未来时间/64hex/代码验证。
保存后冻结价格和股数，匹配当前须同时对应snapshot、两档价格/数量、总股数、成本与费率指纹，否则需复核。旧单价明确标旧版历史参考/不是预测。未登录401、缺DB/未迁移503、非法400、CAS409、失败结果未确认。

## 必需验证
算法：解析可验证的指数增长/平盘/下降/波动序列、精确60根含D/排除未来D+1、qfq映射、样本标准差、舍入、现价突破首档、异常来源/日期/代码/基准/缓存。
浏览器：模块和双运行时实际DOM、模型公式不符拒绝、旧数据/失败、未知数量/成本、逐档最低佣金、多买入批次、整手/余股/科创、负盈利、冻结/持仓或费率变化、旧文档、账户切换。
真实workerd+D1：价API/no-store、owner与actor隔离、CAS并发、两档文档读写、非法分股/价格/字段、旧单价兼容、超限/缺迁移。发布运行静态门禁及生产副本完整build、类型和lint。

# Market evidence assessment and response contract

## 1. Scope / Trigger
行情严格五谓词非穷尽分类，旧choppy hint也有3%硬闸。共享解释层在现有已校验市场v1证据上生成可解释倾向/画像，主判断下显示性质、应对方式和适合周期。仅网站工程解释，未回测为统计分类模型；不改变公共candidate、宏观/企业分或个人持仓交易规则。

## 2. Signatures and ownership
`marketAssessment(value)`纯函数位于shared market-environment-browser.mjs，由createMarketResearch在首页/宏观页共用。输出version=market-assessment-engineering-v1、primary/null、leaders、scores、weak、profile、title、quality、response、period、supporting、opposing。本地派生，不新增marketv1schema/公开存储字段；Python及JS严格资产验证保持原contract。原marketChoppyHint仅继续决定原人工确认权限。

## 3. Inputs and evidence contracts
只用已验indices(L/S的close/ma20/ma60/return20/volume_ratio/trend)与全市场advancing_ratio/declining_ratio。方向由三个相关趋势项先平均成单个维度：T=mean(clip((close/ma20-1)/.03,-1,1),clip((ma20/ma60-1)/.03,-1,1),clip(return20/.03,-1,1))。U=max(T,0),D=max(-T,0),N=1-|T|。Wup/down=clip((ratio-.4)/.2,0,1)，B=1-clip(|up-down|/.2,0,1)，V=clip((volume_ratio-.8)/.3,0,1)。broad=mean(U_L,U_S,Wup)，bear=mean(D_L,D_S,Wdown)，index=mean(U_L,clip(T_L-T_S),1-Wup)，hot_money=mean(U_S,clip(T_S-T_L),Wup,V_S)，choppy=mean(N_L,N_S,B,1-mean(V_L,V_S))。clip无参数默认0..1。
唯一严格candidate优先；否则最高分差<0.1的leaders为混合，不用数组顺序假造唯一分类。weak为非严格且多leader或最高支持<.5。3%/0.8/1.1是连续锚点，不是单项否决；scores不是准确率/概率，不展示概率百分比。

## 4. Display and error matrix
当前合格快照：主判断/画像→性质→应对方式→周期→支持/反向事实。bull积极参与并按预算提高仓位/中长线；index关注权重强势方向/中短线；hotmoney仅小盘特征且无题材连板证据需注明/中短线；bear防守休息轻仓/等待；choppy休息轻仓/等待机会。弱或混合先观察。满仓只作用户体系的一般说明，不生成无条件个人满仓指令。
过期或HTTP/来源错误：明确历史日期与需复核，当前应对/周期降为等待最新合格证据；不能保留当前积极仓位或当前中长线适合性。无历史/坏数据不给默认鸡肋。原确认可选，choices/owner/CAS不扩权；空dropdown隐藏，不阻挡系统倾向显示。

## 5. Good / Base / Bad cases
Good：17日mixed/量比0.75、0.78/上涨48.88%/小盘20日+4.45显示缩量震荡、小盘偏强、倾向鸡肋且有反向事实；过期后只称历史。Base：五类典型、唯一严格候选均可解释，微跨3%等锚点不让有效证据变空。Bad：3%直接调5%讨好一个样本、把宏观40.58映射鸡肋、用17日判断指导18日当前满仓、按软标签扩大人工确认权限或修改买卖gate。

## 6. Verification required
五类无strict/有唯一strict、并列near、3%/0.8/1.1/55%/60%微扰、volume零/负/NaN、17样本、宏观分不影响、无突变/不改输入asset；真实module与实际legacy/static双运行时、首页宏观两个路径；牛市积极应对/中长线→offline与时钟过期后立即清理；原个人确认/forecast/owner/持仓输入安全边界保持。新数据实际发布、API日期/来源与页面主判断/应对/周期对应同快照后才结项。

## 7. Production gate and wrong vs correct
真实macro preflight完整6suite必须由Source普通CI同样运行：tests.test_investment/test_publish_investment/test_macro_context/test_macro_inputs/test_macro_display/test_weekly_macro；gate回归动态对比生产命令与全部依赖触发paths。tests/test_macro_display验证报告历史sec-macro、原日期/分项归属/XSS隔离，不再锁死旧文案。相关mainpush会在现有investment workflow自身check通过后生产，是既有宏观workflow行为；不能笼统说所有普通push只check。macro先真实目标日成功、close与market后显式目标请求，保持原真实时间/90%/CAS/完整分片/outcome。GitHub当日未准时创建run的内部原因仍未证实，active与CIgreen不足以保证当天生产；沿用有界补偿，不擅自加外部服务。
Wrong：删掉预检以让调度变绿、只改过期提示、保留旧date称已补新日。Correct：语义回归保留门槛、真实生产后fixedcommit与网站读回同时验收。

# 安牛政策机会数据维护（schema_version 1）
只由研究更新任务维护 `docs/data/policy-opportunities.json`；本文件与原 `policy-funds.json` 分离，不更改原资金证据和其他页面。每次先读取最新 main 及当前 JSON，再更新；不能把历史候选池覆盖为本次新增名单。
- as_of 为最近实质更新日期，checked_at 为实际核验日期（北京时间 YYYY-MM-DD）；无变化可更新 checked_at，不伪造新事件。
- events 稳定 id；date=公开披露日；next_date=已明确的未来节点或 null；status: implemented/published/scheduled/consultation/watch/proposal/expired/cancelled。不得凭推测将日期、资金或政策标记为确定。source 为直接证据 HTTPS URL 或 null（仅预期）。
- themes 每条 id、rank、short、medium、policies（event ids）、logic、verify、risk。优先级为研究判断，不是收益预测。短期5—20交易日，中期1—6月。政策变动需重查传导与失效条件。
- stocks code 为保留前导零的6位字符串，全池一股一行；themes、horizons、drivers 为数组；priority='重点'或'观察'，core_rank 仅重点排序；state='active'或'archived'。保留 added_at、更新 updated_at、review。逐股 company_evidence 为日期、阶段、真实披露 URL；政策受益、贷款承诺、ETF持仓、实际增持互不等同。不得使用资金池标签推断新买入。
- 核查订单/中标、业绩、估值、量价、风险；缺失明确待核；失效候选归档而非删除，保留归档原因。变更写 change_log（date,summary）；如有新增政策/升级/降级/失效，通知用户。
- 更新前校验 events/themes ID 唯一、股票代码唯一、关联ID存在、合法日期/状态、来源可核查。不能写入或部署时，报告具体错误，保留原数据；不得假称已同步。

- 公司专属催化 events 可设置 stock_codes（六位字符串数组），避免把某一公司的回购事件套到同行；其余事件由主题关联。

## 统一清单与增持回购事件（2026-11-24）
默认统一清单按代码合并 active stocks 和原资金证据；重点优先，分类卡片跳转独立信息池。原资金证据表不复制为研究评级。增持回购独立 theme id=buyback；化工 id=chemical。stocks[].buyback_records 按事件 id 保留，字段 status（executed/loan/planned/proposal/complete/unknown/cancelled）、date、subject、loan_cap_100m、plan_min_100m、plan_max_100m、actual_100m（亿元，未知 null）、deadline、purpose、source、additional_sources（可选）、notes、evidence_level。只在同一计划口径已核实际金额时计算距离计划下限/上限；已完成不计未来买盘。候选线索标 unknown，不能冒充902家已核历史发行人。保留 buyback_coverage 基准及范围，逐步补齐并更新实际执行状态，不删除历史事件或把不同期次合并；资金证据旧文件不由本专项覆盖。重点候选不应被固定数量限制。新事件与公司代码、实际日期、原公告对应；原资金池和研究池交集仅表示有已收录证据。

## 2026-11-24 交互修订
统一清单独占整列，不再设独立入口卡片区。分类菜单始终可用；个股行内每个资金来源/主题标签分别跳转到对应信息池并预填该股代码，股票名称进入全部个股研究。未核线索仅标待核。返回保留统一清单筛选及个股位置。数据格式、覆盖范围和日常维护任务不变。

## 政策板块整合（2026-11-24）
现行页面由 policy-workspace.js/css 接管，三视图：股票机会（默认当前动态重点，全部候选与收藏可筛）、政策与日历（当前/严格历史时点）、资金追踪（来源和状态筛选）。个股详情统一为侧栏，按原始计划和披露来源区分政策推论与证据。三份 JSON 数据结构保持不变，原902家对账范围不变，重点股票不因 UI 变更调整。旧 policy-context.js 的时间隔离工具继续使用；旧页面脚本保留供历史单测但不再挂入 index.html。

## 全站视觉规范（2026-11-24 用户确认采用 HTML v4 配色）
全站使用 aniu-visual.css 统一样式：#FA754C 珊瑚橙、#F5F4F0 暖白、#191E24 黑灰。桌面主导航悬浮胶囊；移动端保留侧菜单。政策板块统计条实时由现有数据推导；三个子视图导航与面板上沿保持间距，不再做嵌入切口。桌面点击股票直接切换摘要，完整研究仍打开原详情；窄屏点击打开详情。金额、候选数和日期只来自数据，不写死。保留原行情红涨绿跌，绿色不是装饰色。新增字段和布局仍遵循既有数据与历史规则。除非用户要求重新调整品牌风格，不改变已认可色彩或无故切换主题。

## 视觉小修
延续已确认珊瑚橙、暖白、黑灰色彩与悬浮导航。保留牛头结合上升柱的Logo，调整其几何轮廓，不加品牌副标题。九个主页面取消大标题下方宣传式副标题，必要数据口径和历史限制仍保留。股票机会默认全宽列表，任何屏幕均仅点击个股后显示深色摘要浮层；关闭、Esc、点击遮罩可退出，完整研究沿用同一对话层，恢复筛选与原焦点。不要恢复常驻详情栏。

## 交互状态与标志微修
保留原牛头上升柱的比例和柱形，微调牛角、额头、鼻口及眼部轮廓；不加品牌副标题。普通控件悬停用暖灰，持续选中用低饱和珊瑚橙底与深色字；主导航保持珊瑚橙。板块、题材、异动热力色块悬停仅定位描边，不修改原始数值颜色、色阶透明度或底层行背景；展开板块只突出名称区，保留缺失与涨跌信息。新增真实浏览器计算样式回归检查。

## 2026-12-05 每日全池动态重点筛选与变动表（最新用户要求）
每次日检对所有 active 股票（含原重点和观察）做同一标准的真实竞争筛选；不得用原重点名单代替重选，禁止以结构核查、读取旧数据冒充横向复筛；实际受检数量与数据日期必须核实，数据不足标部分完成/待核。重点股数量及 core_rank 由研究结论决定，不固定26只、不可无证据强制变动。短期5—20交易日与中期1—6个月独立判断；中长线质量评级独立。原五线资金事实与政策受益继续分离。
在现有 schema_version 1 上可选增加顶层 screening_run {date,previous_date,baseline_date,status:'pending'|'partial'|'complete',total_candidates,reviewed_count,unreviewed_count,market_as_of,note}；date 为本次真实全池复筛日期（待执行填 null），market_as_of 为最新有效交易日。每个已复筛 stocks[] 可增 screening {date,review_status:'complete'|'partial'|'unreviewed', previous_priority,previous_core_rank, short:{status,rank}, medium:{status,rank}, change:'new'|'promoted'|'demoted'|'up'|'down'|'unchanged'|'archived'|'unreviewed'|'pending',reason,market_as_of,sources:[URL]}。日期与主表一致；短中期排名可单独为 null（未完成/不适用时不能硬编）；priority='重点'/'观察'和唯一连续 core_rank 为默认混合研究排序；prev_* 必须来自上一份真实快照，首轮仅基准不伪造比较。重大变化增量记录 change_log，并保留具名理由与证据，避免复用旧资金事件或历史期次。已有名单在第一次全量复筛前为历史基准，网站显示“待复筛”与覆盖率，不允许写“今日已重选”。
网站“股票机会”默认动态重点表：一股一行，可查名次、短期、中期、相对上次变化及来源详情；全部候选可切换。仅当真实审核完成且证据足够才更新股票评级或排序；未变的股票可以维持名次但必须真实复筛。每日完成核查但无实质内容变化，仅更新真实 checked_at，不推进 as_of。代码修改不得触及非政策页及交易功能，必须检查移动端与关联链接、GitHub main和线上部署状态。

## 每日全池动态竞争表（2026-12-05）
每日对当前所有 active 候选应用短期5—20交易日、中期1—6个月两套同口径筛选，比较原重点及新候选；重点数量不固定。完成后写 screening_run（date, previous_date, baseline_date, status=pending/partial/complete, total_candidates, reviewed_count, unreviewed_count, market_as_of, note）及每只股票的 screening（date, short/medium 对象含 status 和有证据时的整数 rank, previous_priority, previous_core_rank, change=new/promoted/demoted/up/down/unchanged/archived/unreviewed/pending, reason, sources）。当日未完成全量时必须 status=partial/pending 并标注准确覆盖数量，未评股票不可按旧名次冒充已核新排序。最新市场日期与政策公告日期分开；不以PCF份额、贷款承诺代替成交。每日同时维护旧记录的变化历史和来源URL；确有证据的新晋、升降/归档变更写 change_log。网站股票机会默认是重点股票动态表，支持按综合/短期/中期名次排序、筛选变化/未评估；线上与 GitHub 各自核验。

## 2026-12-06：全政策候选 API 行情专用管线
用户反馈：已有 HITHINK_FINANCE_API_KEY，但228/230只候选中仍提示缺最新行情。根因是政策复筛曾仅读取固定300只 `representatives.json` 和 `sector_focus_stocks` 特选样本；全市场10日行情在主更新中已通过Hithink API下载却只用于宽度统计，未提供给全部政策候选。融资风险列表5,585只也不是全量日K，不能用融资报表的价格波动替代有完整价格/成交额的日K。
新增独立 `scripts/policy_market.py`、`docs/data/policy-market.json` 与工作流 `policy-market.yml`，交易日16:00北京时间用现有GitHub Actions凭据、同一全市场10日Parquet下载按当前 active 候选自动抽取逐股代码、收盘价、1日/5交易日变化和成交额/量比。数据只在源交易日=最近已收盘交易日、原始全市场快照>=3500只、policy当前候选价格覆盖>=85%时写入，失败保持旧数据、标真实缺失，不把停牌/缺数归零；绝不泄漏签名下载地址或凭据。前端严格区分这份即时更新的行情与仍需完整财报、估值和公告核验的综合政策研究：价格覆盖率提升**不等于全池重新评完**，不能因为涨幅强弱自动升降重点；`policy-opportunities.json` 的 `priority`、`core_rank` 与 `screening_run` 须由单独实际研究流程维护。网页行情以 `policy-market.json` 的真实日期为准，缺数展示待核。此变化不改其他板块价格选样口径。

## 2026-12-06：财务及估值补全后独立复筛
使用同花顺已公开批量三表（每批10只，年度/季度明确分开）、估值快照（每批最多100只）、财务指标接口，东财F10按实际披露期补扣非及ROE；三表币种及金额单位不变，不补零，不将数据商摘录称原始财报审阅。政策专用 `policy-financials.json` 保存3个年报、最新期及上年同期、现金流、估值、行业成分日期、减持披露与解禁查询状态。`policy_rescreen.py` 以全部active候选为同一竞争范围，分别输出短期实际执行/政策证据、行业相对强弱和财务风险门槛及中期财务与政策关联初筛；v2 同业估值改用真实行业全体成员，优先细分行业，成员不足时使用真实成员上级行业，至少3个正值 PE/PB；不以候选池稀疏样本替代同业，不把非正估值当缺失，不推断绝对价值。具体门槛与排序见版本化代码。短期已成交同计划剩余下限、有效期限、风险与行情同时满足；中期扣非增长、ROE、三年盈利现金流及实际业务政策关联，订单仍待核验。缺数据不得假称通过；当前正式研究缺原公告、订单或风险全集则保持partial。短期输入≥80%、中期≥70%且有合格候选时可更新默认**初筛研究重点**；否则将本轮初筛独立展示、旧重点标为上轮研究基准，保持历史变更。新工作流仅写政策专用财务和机会数据，不触及资金证据或其他模块。该规则未回测，不作为预测、交易评级。 

2026-12-06 v2 实际运行覆盖230只候选行情、财报及行业比较，同行估值覆盖4,705只。初筛不是完整公告、订单、风险尽调；非金融负经营现金流、估值高于行业正值中位数1.25倍等为保守研究阈值，不是经过回测的交易条件；金融类采用相应可比口径。历史快照与后续变动均保留。
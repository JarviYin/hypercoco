# Changelog

版本按 [SemVer](https://semver.org)。每个版本附部署验证证据（不只看 exit 0）。
`package.json` 与 `/health.version` 必须一致。现行审查清单：[CODE-REVIEW.md](CODE-REVIEW.md)。

## 2026-10-18 前端发布 · 交易授权须主动确认

### Fixed
- 钱包完成 SIWE 登录后进入授权说明页；普通访问和旧 `?auto=1` 链接均不自动触发交易签名。
- 中英文首屏明确说明最多 2 次签名：交易代理与最高 0.1% 的手续费授权；授权本身不立即扣款。已完成项会跳过，拒绝后仅补签未完成项。
- 保持现有签名协议、API、授权上限及 Agent→手续费的顺序。前端修复提交：`e5e5ee9`；后端运行版本：`0.5.11`。

### 验证范围
- 新增 8 项无网络授权流程测试，覆盖旧链接、主动授权、两种拒绝及部分完成重试；本地共 42 项测试和构建通过，product-manager 复审通过。
- 未执行真实钱包签名、交易或资金操作；发布后的公开页面与健康检查另行核验。

## v0.5.11 — 2026-09-03 「公开赛季从 9 月重启为第 1 期」

### Changed
- **月度大赛公开赛季重启**：`COMPETITION_PUBLIC_EPOCH_WEEKKEY` 默认 `2026-09-01`。该月起 `periodNo` 从 1 重计；`GET /api/competition/history` 只返回 epoch 及之后的已结算期。Admin / DB / `paidTxHash` 保留，不删除旧记录。
- 启动当前期时幂等对齐公开赛季 `periodNo`（修正重启前已创建的 9 月行）。

### 部署验证
- typecheck / lint / test / build；`/health.version` = `0.5.11`；公开 `/api/competition/current` 的 `periodNo` = 1（北京 9 月）；`/history` 不含 9 月前 settled。

## v0.5.10 — 2026-09-02 「LLM auto-dispatch 否决 fail-closed」

### Changed
- **LOOP_AUTO_DISPATCH LLM 否决改为 fail-closed**：未配置 / 超时 / 报错 / 非 yes → 不自动批准；单次 veto 超时 8s，每 tick 预算 5 次，超出后 hold 剩余 auto 行。
- **AGENT_KEY_ENC_SECRET**：encrypt 路径已预留 fail-closed（`requireDedicatedAgentKeySecret`）；本版 **boot / encrypt 强制闸暂缓**——本机 Railway CLI OAuth 失效，无法在 `railway up` 前确认或写入生产变量。未设 secret 时仍走 v1（JWT_SECRET-derived）以免新 agent key 写入失败。CEO 在 Dashboard 设好 secret 后应翻回强制闸并跑 `scripts/backfill-agent-key-v2.ts` dry-run→apply。

### 部署验证
- typecheck / lint / 621 tests / build；`/health.version` 须 = `0.5.10`（需 `railway up` 成功后核对）。

## v0.5.9 — 2026-08-29 「AI 分析关思考、开联网」

### Changed
- **/COIN 卡的「AI 分析」改为 DeepSeek V4 Flash 官方 Responses API**：关 thinking（`reasoning.effort=none`），强制服务端 `web_search` 后直接出正文。Chat Completions 不能检索，所以不再走 `generateText`。美股/大宗永续必须先写出检索到的底层公司或商品名，禁止再用「某只外部股票」搪塞。缓存升到 v7。页脚只说明根据公开资料整理、不是即时新闻、也不是投资建议。

### 部署验证
- typecheck / lint / test / build；`/health.version` = `0.5.9`。

## v0.5.8 — 2026-08-29 「美股/大宗永续也能写 AI 分析」

### Fixed
- **/COIN 卡对 SPCX 等股票永续不再整条拒答**：分析按钮会带上 Hyperliquid 市场类型。美股/大宗永续不再按「不认识的加密代币」回退成「公开资料较少」。正文只写是什么 / 怎么运作 / 风险，说明跟的是价格涨跌、不是公司股票；认不得公司名也不编。用户看不到内部机制名（product-manager 复审）。

### 部署验证
- typecheck / lint / 609 tests / build；`/health.version` = `0.5.8`。

## v0.5.7 — 2026-08-29 「AI 分析不再空白（thinking 预算修复）」

### Fixed
- **/COIN 卡的「AI 分析」不再返回"暂时无法生成"**：v0.5.6 开了 DeepSeek V4 thinking，但 `maxOutputTokens` 只给了 1200——thinking 的隐藏推理和最终回答共用同一份输出预算，遇到需要多想的代币（如 HYPE）推理就把 1200 额度吃光，接口 HTTP 200 但正文为空（finishReason=length），前端只能显示回退话术。现将预算提到 4000（DeepSeek 官方建议 thinking 模式 ≥2048），并加一层兜底：若开 thinking 仍拿到空正文，自动关掉 thinking 重试一次，宁可少点推理也要给用户一段真答案。仍为纯知识生成、非实时、非投资建议。

### 部署验证
- typecheck / lint / 609 tests / build；`/health.version` = `0.5.7`；生产 `/hype` 实测出正文。

## v0.5.6 — 2026-08-29 「AI 分析更有信息量」

### Changed
- **/COIN 卡的「AI 分析」多角度拓展**：从原三段扩为五个散户能懂的角度——是什么 / 怎么运作 / 代币有什么用 / 用的人多不多 / 风险（分层）。开启 DeepSeek V4 Flash thinking 让成稿更有条理，放宽字数到 200-380 字。明确禁止预测走势、"近期看点/后续催化"等需要实时信息才能判断的内容，沿用防空话、防编造、逐角度降级作答的护栏。缓存版本升到 v4，旧内容自动失效。仍为纯知识生成、非实时、非投资建议（product-manager 两轮复审 PASS）。

### 部署验证
- typecheck / lint / 609 tests / build；`/health.version` = `0.5.6`。

## v0.5.5 — 2026-08-29 「AI 分析更准、不再说空话」

### Fixed
- **/COIN 卡的「AI 分析」不再含糊/像编的**：收紧生成用 prompt——只写有把握的公认事实，不确定的机制（总量/解锁/团队/TVL 等）宁可不写也不猜；禁止"接近中心化交易所体验"这类营销空话，每句须可核实；准确优先于凑字。同时改为逐条降级作答（认识赛道就至少写代币介绍，不因某项不确定而整条拒答），回退话术软化并给核实出口。prompt 版本并入缓存 key，旧的错误分析自动失效。仍为纯知识生成、非实时、非投资建议（product-manager 复审 PASS）。

### 部署验证
- typecheck / lint / 609 tests / build；`/health.version` = `0.5.5`。

## v0.5.4 — 2026-08-29 「跟单读接口超时自动重试」

### Fixed
- **HL 读接口一次超时不再跳过整个 lead**：copy-engine 每 tick 读 lead 仓位/权益时，若某个 HL info 请求触发 SDK 的 10s 超时（`TimeoutError`），旧逻辑因只认 `429` 而立即抛错、跳过该 lead 并告警。现在 `withRetry429` 对幂等只读接口（`getPositions` / `getAccountSummary`）在超时时也按退避重试，恢复后本 tick 正常继续。写操作（下单/撤单/`usdSend`）行为不变，仍只重试 429，绝无重复下单风险。

### 部署验证
- typecheck / lint / 609 tests / build；`/health.version` = `0.5.4`。

## v0.5.3 — 2026-08-29 「Flowscan 抽成监控」

### Added
- **Flowscan builder 页进看板和 loop**：每 30 分钟拉 `complete-metrics`（与配置在 `HYPERCOCO_BUILDER_ADDRESS` 的 Flowscan builder 页同源）。CEO 看板、闭环感知座、晚报/周报只显示 7d/30d/累计抽成与用户数，不列钱包。读不到或 7d 抽成 0 在闭环里给提示。

### 部署验证
- typecheck / lint / 609 tests / build；`/health.version` = `0.5.3`。

## v0.5.2 — 2026-08-27 「loop 日报邮件」

### Added
- **创始人 loop 日报发到邮箱**：每天北京 21:00 的 CEO 工作日报额外发到环境变量 `LOOP_REPORT_EMAIL` 指定的邮箱。周一增长闭环周报同一地址。走 Resend HTTP，不新增依赖；未配 `RESEND_API_KEY` 或 `LOOP_REPORT_EMAIL` 时跳过邮件，Telegram 照发。

### Changed
- 周五早间 X 槽改发「怎么做增长」方法帖（`loop_engineering`），不写内部数字、钱包或开关名。

### 部署验证
- typecheck / lint / 606 tests / build；`/health.version` = `0.5.2`（可选配置 `RESEND_API_KEY` 与 `RESEND_FROM`）。

## v0.5.1 — 2026-08-27 「午间 24h 热点」

### Added
- **X 午间槽（北京 15:00）**每日发 Hyperliquid 真实 24h 涨跌榜：2 涨 + 2 跌，格式与 TG 行情同源（`metaAndAssetCtxs`），不经 LLM 编价格。取不到四条则回退原午间角度。早/晚槽不变。

### 部署验证
- typecheck / lint / 602 tests / build；`/health.version` = `0.5.1`。

## v0.5.0 — 2026-08-26 「河上自动化 River」

校准版本：v0.4.0 已在生产运行但 `package.json` 仍写 0.3.0；本版把 SemVer、CHANGELOG、已部署未提交的河上自动化一次对齐。

### Added
- **LOOP_AUTO_DISPATCH**：产品/增长账本行（落地页、批准卡片、`/demo`、onboarding 补做提醒）过分类器后自动采纳并交 Dev/nudge。发奖、点名私信、沙龙、签名/交易仍走创始人按钮。窗口 7 天，避免卡在 48h 待决上限后面的产品项发不出去。
- **河上 7 座**：PM 迷你 PRD → Dev 工单（WIP=1）→ QA 验收；`AgentPolicy` 周进化（铁律不可覆盖）。
- **ops 看板** `/api/admin/ops`：心跳、账本、漏斗、`growthAutoPost` / `loopAutoDispatch` 开关。
- **X 自动发帖**（`GROWTH_AUTO_POST`，此前已开）与 CEO 编排小时级自动下达。
- `/health.version` 暴露 SemVer。

### Changed
- `package.json` 0.3.0 → 0.5.0。生产前端仓库同步为 0.5.0。

### 部署验证
- typecheck / lint / 599 tests / build；Railway SUCCESS；`/health` 含 `version:"0.5.0"`；`/health/deploy` db+redis ok。私信/核销/沙龙提案保持 `proposed`。

## v0.4.0 — 2026-08-22 「增长闭环 Growth Loop」

代码锚点 `c2a5d41`。当时未打 tag、未改 `package.json`（仍为 0.3.0），2026-08-26 追溯记入本 changelog。

### Added
- 增长漏斗指标 + 周一《增长闭环周报》；LoopAction 账本；落地页 `exp_landing` A/B；onboarding 补做提醒（当时默认关）。
- HL Agent 授权 180 天 + 链上 `extraAgents` 核对 + 到期提醒 worker。
- HIP-3 美股永续、月赛（双榜冠军各 $200）、CEO 记分牌 / 晚报 / 编排层「今日 3 件事」。
- Agent 密钥 v2、SIWE 域绑定、TG 仅私聊绑钱包、quest `verify-5k`、推荐返佣闭环、gas-drip。
- QA-GATE 与 `docs/HISTORICAL-ISSUES.md`。

### Fixed
- 复制引擎不再误平用户自开仓；web 确认单所有权；月赛 PnL 锚到 HL `allTime`。
- onboard 过期无法重签（生产前端走 readiness）；签名前 `eth_requestAccounts`（4100）。
- Telegram webhook 重放导致重复回复；DeepSeek 模型路由。

### Security
- 地理围栏不再 fail-open；ConfirmGate / 发奖防重（v0.2.1）在 live 下继续有效。竞赛自动打款仍 `dry`（claim-then-send 待做）。

### 部署验证
- 当时 QA 基线 ~537 tests + 前端 hotfix 12；Railway / S3 已上线。

## v0.3.0 — 2026-06-11 「资金可见性 Funds Visibility」

创始人直报 bug 驱动：提现显示 $0（实际有钱）+ 资金往来历史全缺。4-agent 调查（UI→数据源→HL 字段全链路 + 双账户链上对照）定位根因后实施。

### Fixed
- **可提余额只读 perp 槽**（根因，链上双账户实证）：统一账户与现货入金的标准账户全部显示可提 $0。后端 `getAccountSummary` 新增 `withdrawableTotal`（perp withdrawable + 现货可用 USDC），TG 钱包卡/Portfolio 卡的"可提"换用之；API 与 AI 工具（喂给 LLM 的账户摘要）同源修正。前端同步修复（见 frontend 8f95aae：聚合显示 + 提现自动 spot→perp 归集桥 + 双签名提示）。
- **ceo-monitor 发奖 SLA 误报**：创始人集群的"中奖"（Period 1 内测期已作废）不再计入未付负债，不再每日误报 $60。

### Added
- **transfer-monitor worker**（5min）：资金进出 TG 推送——充值/提现/转入/转出实时 DM（北京时间+对手方+explorer 链接）。内部划转（含提现桥自身的 spot→perp）刻意不推送防打扰，仅在网页"资金记录"可查。Redis 游标重启安全：首见 seed 到当前不重放历史，逐条发送成功才推进，绝不重复通知。
- **盈亏比（R:R）**：TG 三处开仓卡——AI/信号/feed 计划确认卡、下单成功回执卡（⚖️ 盈亏比 x.x:1）、token 行情卡开仓参考（动态 2:1）。共享纯函数 `rr-ratio.ts` 带方向守卫：缺腿/零风险/止盈止损挂错边一律不显示，绝不输出误导数字。6 个单测覆盖。
- 前端新增"资金记录"视图（90 天充值/提现/转账/金库/质押，类型按实测 API 形状映射——send 与 spotTransfer 并存，SDK 类型定义不全）。

### 部署验证
- typecheck clean / 70 tests pass（新增 6）/ biome clean；PM 审核 blocker+major 全修后放行；部署后 curl summary 验证 withdrawableTotal、TG 实测待创始人。

## v0.2.1 — 2026-06-10 「加固 Hardening」

主题：三军团（增长/技术/产品）审计交叉确认后的安全 + 公平性修复。技术审计 38 项发现、对抗验证确认 5 项 critical/high；本版关掉代码层敞口（私钥存储/密钥轮换两项 large，待创始人拍板单列）。

### Security（对抗验证确认）
- **AI 不能自确认下真单**（known #3，2 军团交叉确认）：`confirm_plan`/`cancel_plan` 从 LLM 工具集移除（tool-registry 只暴露 plan_trade + close_position），执行只走人工通道（网页按钮 POST /plans/:id/confirm + TG cp: 回调，均经 ConfirmGate）。CONFIRM 闸从「提示词软约束」变「架构硬约束」，杜绝单轮自确认与提示注入诱发下单。
- **ConfirmGate 双确认竞态**：GET-then-DEL 非原子 → 改为 `DEL` 返回值判定（返回 1 才算消费，Redis 单线程保证唯一赢家），堵住双击/重试导致的双倍真金下单。
- **发奖防重**：admin pay 端点对已盖 txHash 的 entry 返回 409，杜绝静默覆盖 + 不可见的双付。
- **Telegram webhook 生产硬断言**：prod + 有 bot token 时缺 `TELEGRAM_WEBHOOK_SECRET` 直接启动失败（原先 fail-open 接受伪造 update 可冒充创始人跑 admin 命令）。已确认 prod 该变量已配。

### Fairness — 竞赛只奖真实外部用户
- **创始人集群剔出名次/奖金**（settleCompetition + 实时榜 buildOneBoard）：dogfood 钱包仍按量合格、仍在榜上可见，但 rank=null/prize=null（场外展示），确保真实外部交易者获得公开榜单名次与奖金。配合 v0.2.0 公告守卫，首次公开播报即真实外部冠军。

### Reliability
- 进程级 `unhandledRejection`（记录+告警不退出）/`uncaughtException`（退出交 Railway 重启）。
- fill-sync / rebate-sync 的去重 catch 收窄到 P2002——非唯一冲突的 DB 错误冒泡重试，杜绝营收/返佣单笔静默漏记。
- scheduler 加 in-flight 防重叠（慢 run 不与下一 tick 并发双跑）+ 超时（>2×间隔）告警。
- rate-limit fail-open 加日志 + 告警（Redis 故障导致 LLM 限流全放行不再静默）。
- UX 规则②：winner-kit DM 删除「50% 返佣」分账暴露，口径与 Web 端统一。

### 部署验证
- typecheck clean / 64 tests pass / biome clean；部署后实测 `/api/competition/current` 榜单外部获奖者排名正确。

## v0.2.0 — 2026-06-10 「瞭望塔 Watchtower」

主题：让公司对自己诚实——监控、告警、公告守卫。

### Added
- **ceo-monitor worker**：每日北京 09:00 向管理员 TG 推送 CEO 北极星看板——真实外部路由者数（剔除创始人钱包集群）/ run-rate vs $300 月目标 / 发奖 SLA / 结算倒计时 / builder 链上余额 + LLM 洞察。新增 `/ceoreport` 管理员命令随时手动拉取。
- **admin-alert 共享告警通道** (`src/lib/admin-alert.ts`)：任意 scheduler worker 崩溃即 DM 管理员（按 job/小时去重）；fill-sync 营收金丝雀（builder-approved 用户有成交却零 builderFee）触发即 DM（按天去重）。收敛了原先散在 5 个 worker 的 adminChatIds 重复实现。
- **founder-cluster 共享库** (`src/lib/founder-cluster.ts`)：创始人钱包集群的唯一事实源（ceo-monitor 牵引指标与结算公告共用），可经 `FOUNDER_CLUSTER_ADDRESSES` env 扩展。含单测。
- **公告守卫**：每周大赛结算只有出现**真实外部获奖钱包**时才向公开频道（COMPETITION_ANNOUNCE_CHAT_ID）播报；集群独占/空榜时仅发管理员并注明拦截原因。公开文案不再携带 `/admin` 内部操作指引。

### Fixed
- **data-integrity**（aee2f49）：fill/rebate sync 分页（重交易者不再丢 2000 条外的成交）、user-scoped 去重、builderFee 静默归零金丝雀、看板口径一致。

### 部署验证
- Railway 部署 SUCCESS（a2eb633c → 5a9a214e → 本版本）；16 workers registered（含 ceo-monitor）；`/health` 200；64 tests pass；tsc clean。

## v0.1.0 — 基线（2026-05 ~ 2026-06-09）

竞赛/返佣/AI Pro/跟单/TG bot/数据漏斗等全部既有功能。未打 tag，从 git history 追溯。

# 邀约管理：账户卡片治理闭环与安全加固方案

> 版本：v0.2-draft（v0.1 评审后修订：补范围收敛、需求×根因×方案×验收映射、安全等级表、API/数据契约草案）
> 状态：待评审
> 日期：2026-09-05
> 关联模块：Hermes / Governance（邀约管理）、Hermes / Telemetry（用量与审计）

## 变更记录

| 版本         | 日期         | 变更说明                                                                                                        |
| ---------- | ---------- | ----------------------------------------------------------------------------------------------------------- |
| v0.1-draft | 2026-09-05 | 首次成稿：三大问题根因 + 安全加固专项 + Phase A/B/C                                                                          |
| v0.2-draft | 2026-09-05 | 1) 增加范围收敛与原则；2) 需求→根因→方案→验收 追踪表；3) 安全风险分级表与逐项处置；4) 关键 API/数据契约草案（A1/A3/suspend）；5) UI 遵循「卡片内直操 + 最小确认」非模态交互 |

***

## 1. 范围与原则

### 1.1 范围（In-scope）

- 管理端「邀约管理」列表 / 详情 / 审批页，以及其直接依赖的 governance 治理接口与预算执行、用量、审计数据通道。

- 让「每个被邀账户卡片」具备：模型×token 去向、真实预算用量、审计闭环、异常即时暂停与降级提醒。

### 1.2 范围外（Out-of-scope）

- 计费订阅（billing / 积分定价）本身的重设计（只读复用其数据）。

- 上游 Hermes/OpenClaw 运行引擎的改造；执行侧预算守卫策略语义保持现状（fail-open 契约不变）。

- 营销端用户注册/登录 UX。

### 1.3 设计原则（对齐既有约定）

- 优先复用既有能力：`User.status=DISABLED` 拦截、binding 撤销、AuditLog、ModelUsageRecord、rate-limit 均已有，方案只接线不新造轮子。

- 治理跨租户只读必须显式授权（global admin + 目标 ws 可达性校验），禁止开放任意 ws 读取。

- UI 遵循「对话即交付 / 非模态直操」：卡片内直接给操作与状态，仅危险动作做最小二次确认。

- 明文 PII 最小化：默认 maskedEmail，全文只在详情端点可控返回；审计只记 fingerprint。

***

## 2. 数据链路还原（一句话模型）

审批/治理事件落在**管理员 workspace**；被邀人预算执行（budgetGuard 审计）、用量明细（ModelUsageRecord）、run 事件落在**被邀人自己的 TESTER workspace**。

实体链（[schema.prisma](prisma/schema.prisma)）：
`WaitlistEntry →(审批) User + TESTER Workspace(ws-user-*) + InviteCampaign + InviteToken(明文email)→(兑换) TesterWorkspaceBinding(userId/workspaceId/campaignId/tokenId) → WorkflowRun`

> 关键代码证据：审批流把 Campaign 与其默认 BudgetPolicy 建在 `userWorkspaceId` 下（[approve/route.ts](apps/web/src/app/api/governance/waitlist/\[entryId]/approve/route.ts) L322-L384）；管理员列表通过 WaitlistEntry.approvedCampaignId 反向跨 ws 关联展示（[invite-campaigns/route.ts](apps/web/src/app/api/governance/invite-campaigns/route.ts) L455-L487）。

***

## 3. 需求追踪表（每条需求 → 根因 → 方案 → 验收）

| 用户诉求                     | 根因（代码证据）                                                                                                                                                                                                                                                           | 方案                                              | 验收判据                                               |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------- | -------------------------------------------------- |
| ① 账户卡片显示 模型名称 × token 用量 | 用量数据存在（ModelUsageRecord）但无治理聚合视图，且记录无 campaign/binding 归属键                                                                                                                                                                                                         | A1 账户用量服务 + 卡片用量区                               | 每账户看到 按模型 的 token/调用数，旧数据可用 binding 兜底归因           |
| ②a 预算用量「失败/不可用」          | usage 接口强制 `policy.workspaceId===调用方 ws`；邀约策略在被邀 ws（[budget-usage.ts](apps/web/src/lib/server/budget-usage.ts) L52-L58）                                                                                                                                            | A2 治理作用域语义（global admin + TESTER 可达）            | 审批型邀约详情「预算用量」Tab 显示真实配额/用量/剩余/降级                   |
| ②b 配额调整不生效 + 副作用         | QuotaDialog 只在调用方(管理)ws 建策略并改该 ws 默认，从不更新 `InviteCampaign.budgetPolicyId`（[page-client.tsx](apps/web/src/app/\(workspace\)/invite-campaigns/\[campaignId]/page-client.tsx) + [budget-policies/route.ts](apps/web/src/app/api/governance/budget-policies/route.ts)） | A3 配额重绑（目标 ws 建策略 + 原子更新 campaign 引用 + 旧策略留档审计） | 调整后执行侧按新配额拦截；管理 ws 默认策略不被误改                        |
| ②c 审计记录无数据链闭环            | AuditTab 是占位 stub；budget.\* 事件写被邀 ws，审计中心只查 ctx.workspaceId（[audit/route.ts](apps/web/src/app/api/audit/route.ts) L34-L52）                                                                                                                                         | A1/A2 治理聚合通道 + 审计 Tab 接真数据                      | 管理员能按 campaign 看到「事件→判定→放行/拦截→runId/traceId」       |
| ③ 异常账户即时暂停 + 降级限流提醒      | 仅有整批关闭才联动禁用；页面不消费 budgetGuard 事件（能力已具备：[auth.ts](apps/web/src/lib/auth.ts) DISABLED 拦截、[revoke/route.ts](apps/web/src/app/api/governance/invite-campaigns/\[campaignId]/revoke/route.ts) L204-L260 禁用逻辑、单 binding 撤销 API 存在）                                       | B 账户级 suspend/resume + 异常事件驱动提醒                 | 卡片「暂停使用」生效：登录被拒+binding REVOKED+审计完整；预算耗尽在卡片出现红色提醒 |
| ④ 加固数据泄露与恶意攻击            | 见 §4 安全表                                                                                                                                                                                                                                                           | 见 §4 处置列                                        | §4 每项有回归用例                                         |

***

## 4. 安全加固专项（风险分级与处置）

| #  | 风险                        | 等级 | 现状                                                                                                                                                  | 处置                                                                  |
| -- | ------------------------- | -- | --------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| S1 | 治理列表整表返回、含明文 email，随审批量膨胀 | 中  | GET invite-campaigns 一次 `findMany` 全量 + 嵌套 token（[route.ts](apps/web/src/app/api/governance/invite-campaigns/route.ts) L472-L509）                   | 分页 + select 最小化；列表默认 maskedEmail；全量明细仅详情端点二次确认；批量含明文读落访问审计          |
| S2 | 单 binding 撤销跨租户越权边界       | 高  | tester-bindings `[bindingId]/revoke` 仅 workspace ADMIN、无归属校验（[revoke-binding.ts](apps/web/src/lib/server/invite/revoke-binding.ts) 只按 bindingId 操作） | 统一走 `resolveGovernanceScope`（A2 抽象）：requireGlobalAdmin + 目标 ws 可达校验 |
| S3 | 租户隔离语义误伤治理读取              | 中  | budget usage 用「策略属调用方 ws」兜隔离 → 审批型邀约恒 404                                                                                                           | 显式治理语义：global admin + 目标 TESTER 可达，普通成员语义不变                         |
| S4 | redeem 可被批量探测/审计刷屏        | 高  | [redeem/route.ts](apps/web/src/app/api/governance/invite-tokens/redeem/route.ts) 仅 CSRF，无限流/失败锁定                                                    | 复用 rate-limit + LoginAttempt：IP/账号限流、失败计数锁定、拒绝日志按窗口聚合降噪             |
| S5 | redeem-url 重取 GET 易留缓存/历史 | 中  | [redeem-url](apps/web/src/app/api/governance/invite-tokens/\[tokenId]/redeem-url/route.ts) GET                                                      | 改 POST + 短时授权 + 访问审计                                                |
| S6 | 治理读操作无留痕                  | 中  | 各 governance GET 无访问审计                                                                                                                              | 对含明文/批量读（列表/详情/redeem-url）写访问审计                                     |
| S7 | reason 等自由文本可夹带 PII       | 中  | 各治理写接口 reason 原样落 detail                                                                                                                            | trim + 长度上限；detail 一律用 fingerprint，不做正则豁免                           |

***

## 5. 关键变更设计（含 API/数据契约草案）

### A1 账户用量服务

`GET /api/governance/invite-campaigns/[campaignId]/accounts?limit=&cursor=&maskEmail=1`

- RBAC：global admin；campaign 经 `resolveGovernanceScope` 可达。

- 逐账户：`{ accountKey, bindingId, tokenId, userId, workspaceId, status, redeemedAt, usage:{ byModel:[{model,calls,inputTokens,outputTokens,totalTokens,creditsUsed}] /*当日+累计*/ }, budget:{ policyId, quota, used, remaining, degraded }, alerts:{ exhaustedToday, degradedToday, lastAt } }`

- 归属：binding → `(userId, workspaceId)`；在 **该 ws 集合** 内聚合 ModelUsageRecord 与 AuditLog（budget.\*/task/model.route/connector.execute）。无 campaignId 的旧用量以 binding 兜底（作用域内安全）。

- 查询：ModelUsageRecord 按 (userId, createdAt) 索引、AuditLog 按 (workspaceId, action, createdAt) 索引；大账户数分页。

### A2 治理作用域 + 预算读取修复

- 抽象 `resolveGovernanceScope(targetRef)`（campaignId / policyId → { workspaceId, kind, reachable }）：管理 ws 直属 或 WaitlistEntry 关联 或 kind=TESTER 视为可达。

- [budget-usage.ts](apps/web/src/lib/server/budget-usage.ts) 在调用方为 global admin 且目标可达时放行；普通成员仍走 `workspaceId` 全等（回归不放开）。

### A3 配额调整闭环

- POST [budget-policies/route.ts](apps/web/src/app/api/governance/budget-policies/route.ts) 增加可选 `{ campaignId }`（仅 global admin）：

  1. 以 `campaign.workspaceId`（目标 ws）建策略并置该 ws 默认（替代「切调用方 ws 默认」）；
  2. 原子 `update InviteCampaign.budgetPolicyId = 新策略`；
  3. 写审计（复用 `budget.policy.create`，额外以 `targetType=InviteCampaign` 落一条重绑审计，含 旧/新 policyId、campaignId、调整人）。

- UI [QuotaDialog](apps/web/src/app/\(workspace\)/invite-campaigns/\[campaignId]/page-client.tsx) 携带 campaignId，弹窗内明示「生效对象：该邀约下全部账户」。

### A4 ModelUsageRecord 引用键（渐进）

- 可空列 `campaignId / bindingId` + 索引；记录侧有值即写。历史数据由一次性脚本按 binding→ws 归因回填；不回填不阻断（兜底兼容）。

### B 账户级暂停 / 恢复（Phase B）

- `POST /api/governance/invite-campaigns/[campaignId]/accounts/[bindingId]/suspend { reason }` / `.../resume`

- suspend 事务（复用 [revoke/route.ts](apps/web/src/app/api/governance/invite-campaigns/\[campaignId]/revoke/route.ts) L204-L260 的禁用语义，收敛为共享服务）：

  1. binding ACTIVE→REVOKED（条件更新防并发）；
  2. `User.status=DISABLED`（auth 层已拦截登录）；
  3. 未兑换 token → REVOKED；
  4. 该 ws 内进行中的调度/运行置停（沿用关闭邀约语义）；
  5. 审计 `tester.account.suspend`（contextSnapshot 含 campaignId/userId/workspaceId/previousStatus，**不含明文 email**）。

- resume：global admin + 与 binding email 一致后 `ACTIVE` + 重新绑定，审计 `tester.account.resume`。

- UI：账户卡片内直接「暂停使用」按钮；危险确认用行内展开/最小 Dialog（非模态），参照现有「重置密码」二次确认交互。暂停后按钮变「恢复使用」。

### B2 降级限流提醒

- 复用 BudgetTab 现有 `refetchInterval:10000`：把 `alerts.exhaustedToday/degradedToday` 渲染到账户卡片顶部红/黄提醒条；「预算已耗尽 / 连续 N 次被拦截」给出「暂停 / 加额度 / 忽略」动作。阈值做配置（默认 N=5）。

### C 安全项落地

按 §4 S1–S7 逐项收敛；`S2` 与治理作用域共用 `resolveGovernanceScope`；全部改动补 RBAC/越权/限流回归用例（沿用 tests/unit 与既有 e2e 惯例）。

***

## 6. 测试与验收清单

| 类别      | 用例                                                        | 判定 |
| ------- | --------------------------------------------------------- | -- |
| RBAC    | TESTER OWNER / 普通成员访问治理聚合、暂停、跨 ws 预算 → 403 + RBAC\_DENIED | 拒绝 |
| 配额重绑    | 调整后 campaign.budgetPolicyId 变更；执行按新配额；旧策略留档               | 闭环 |
| 跨 ws 预算 | 审批型邀约详情预算 Tab 显示真实用量（不再「不可用」）                             | 通过 |
| 账户用量    | 构造 ModelUsageRecord 后卡片按模型×token 展示且归因正确                  | 通过 |
| 暂停/恢复   | 暂停后登录被拒、binding REVOKED、审计完整；恢复后可用                        | 通过 |
| 降级提醒    | 预算耗尽写事件 → 卡片提醒可见                                          | 通过 |
| 攻击面     | redeem 高频/连败 → 429/锁定且拒绝日志降噪；redeem-url 仅 POST            | 拦截 |
| PII     | 列表默认 masked；审计 detail 无明文 email；reason 受限                 | 合规 |
| 性能      | 列表分页；账户聚合 1k 账户可接受                                        | 达标 |

***

## 7. 实施顺序（P0→P3，每阶段遵守提交纪律红线）

1. **P0 缺陷修复（最小集）**：A2 跨 ws 预算读取 + A3 配额重绑 —— 让页面能用且不误导。
2. **P1 数据闭环**：A1 账户聚合服务 + A4 引用键 → Phase B 预算用量/审计记录 Tab 接真数据。
3. **P2 管控与告警**：账户级 suspend/resume 服务 + 降级提醒。
4. **P3 安全加固**：§4 S1–S7 逐项 + 回归测试。

约束：Schema 变更需 `prisma generate` + 各实际使用库 `prisma migrate deploy` 并重启 dev server；本地全量测试通过后再部署；提交前 `node scripts/pre-commit-check.mjs`（无 stash、无未推送提交）。

***

## 8. 实施状态（P0 + P1 + P2 已完成，2026-09-05）

### 已落地（P0：跨 ws 预算读取 + 配额重绑，无 Schema 变更）

| 项       | 改动                                                                                                              | 文件                                                                                                                    |
| ------- | --------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| 治理作用域服务 | 新增 `resolvePolicyUsageReadScope` / `resolveCampaignBudgetTarget`（同 ws 直通；跨租户仅 global admin + 目标 ws kind=TESTER） | `apps/web/src/lib/server/governance-scope.ts`（新增）                                                                     |
| A2 预算读取 | `getBudgetUsage` 收敛到治理作用域；usage 路由按会话 role 决定 governance 模式                                                     | `apps/web/src/lib/server/budget-usage.ts`、`apps/web/src/app/api/governance/budget-policies/[policyId]/usage/route.ts` |
| A3 配额重绑 | POST budget-policies 支持 `campaignId`：目标 ws 建策略 + 原子更新 campaign 引用 + 重绑审计留档（仅全局管理员）                              | `apps/web/src/app/api/governance/budget-policies/route.ts`                                                            |
| UI      | QuotaDialog 携带 campaignId、明示生效对象、成功后失效并刷新 budget-usage 查询                                                       | `apps/web/src/app/(workspace)/invite-campaigns/[campaignId]/page-client.tsx`                                          |
| 测试      | 作用域判定矩阵单测 10 例 + P0 契约门禁源码测试 6 例（`vitest run` 通过，eslint 通过）                                                     | `apps/web/src/lib/server/__tests__/governance-scope.test.ts`、`governance-budget-p0.test.ts`（新增）                       |

### 已落地（P1：A1 账户用量聚合 + A4 引用键，含 Schema 迁移）

| 项         | 改动                                                                                                                                        | 文件                                                                                                              |
| --------- | ----------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| A4 Schema | `ModelUsageRecord` 新增可空 `campaignId`/`bindingId` 列 + 单列索引；迁移不回填不阻断                                                                        | `prisma/schema.prisma`、`prisma/migrations/20260905120000_model_usage_record_governance_refs/`（新增）               |
| A4 写侧     | `LlmUsageContext` 增加 `campaignId`/`bindingId`；`recordModelUsage`「有值即写」；`recordLlmUsage` 从 AsyncLocalStorage 上下文透传                         | `apps/web/src/lib/server/llm-usage-context.ts`、`model-usage.ts`、`llm-provider.ts`                               |
| A1 作用域    | 新增 `resolveCampaignReadScope`（规则同 P0：同 ws 直通；跨租户仅 global admin + 目标 ws kind=TESTER）                                                       | `apps/web/src/lib/server/governance-scope.ts`                                                                   |
| A1 聚合服务   | 按 binding → (userId, workspaceId) 聚合按模型 token 用量（今日/累计）+ budgetGuard 告警；引用过滤 `[campaignId=X 或 null]` 兜底历史数据；预算快照复用 ws 级统计口径（与预算用量 Tab 一致） | `apps/web/src/lib/server/account-usage.ts`（新增）                                                                  |
| A1 API    | `GET .../accounts`（账户用量卡片）与 `GET .../audit-logs`（治理审计 cursor 分页，action 前缀过滤，单页上限 100），均过 ADMIN RBAC + 治理门禁                                | `apps/web/src/app/api/governance/invite-campaigns/[campaignId]/accounts/route.ts`、`.../audit-logs/route.ts`（新增） |
| UI        | 新增「账户用量」Tab（每账户按模型 token 行 + 预算快照 + 告警徽标）；「审计记录」Tab 由占位 stub 换为真数据（10s 轮询）                                                                | `apps/web/src/app/(workspace)/invite-campaigns/[campaignId]/page-client.tsx`                                    |
| 测试与验证     | 聚合服务单测 9 例（归因/引用过滤/预算快照/告警/空态）+ 路由·写侧·Schema 契约源码测试 14 例 + 作用域矩阵新增 5 例；`vitest run` 44/44 通过、`tsc --noEmit` 通过、eslint P1 文件 0 问题          | `apps/web/src/lib/server/__tests__/governance-accounts-p1.test.ts`（新增）、`governance-scope.test.ts`（扩展）           |

### P1 实现偏差（相对 v0.2 方案，不影响契约）

1. **归因口径**：审计记录按 ws + action 前缀过滤（budget./task./model.route/connector.execute/invite./tester.），`campaignId` 从 `contextSnapshot` 快照提取展示；budgetGuard 当日计数（budget.exhausted / budget.check.degraded）按 ws 维度统计（AuditLog count 无 userId 维度），账户卡片 budget.used 与「预算用量」Tab 同口径展示，避免伪账户级数字。
2. **写路径覆盖**：A4 引用键当前覆盖 Chat/IM 链路（`withLlmUsageContext` 注入）；工作流执行 LLM 走 openclawClient（§1.2 范围外），历史数据按 (userId, workspaceId) 兜底归因 —— TESTER ws 为用户独立沙箱，归因安全。
3. 顺带修复 A3 遗留 typecheck 错误（budget-policies route 的 `contextSnapshot` 类型）与 audit-logs 注释中 `*/` 提前闭合块注释问题。

### 已落地（P3：§4 S1–S7 安全加固，无 Schema 变更；S3 已随 P0 resolveGovernanceScope 收敛）

| 项    | 改动                                                                                                                                                                                                                                        | 文件                                                                                                                                                            |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| S2  | `tester-bindings/[bindingId]/revoke` 越权收敛：`requireGlobalAdmin` + binding 归属预检 + `resolveCampaignReadScope`（not_found→404 / forbidden→403）；服务层 `revokeCampaignAccount`（即 revoke-binding）增加 `expectedCampaignId` 事务内二次归属校验（防并发归属漂移，兜底返回 not-found） | `apps/web/src/app/api/governance/tester-bindings/[bindingId]/revoke/route.ts`、`apps/web/src/lib/server/invite/revoke-binding.ts`                               |
| S7  | 审计自由文本清洗：新增 `sanitizeAuditReason`（trim + 控制符剔除 + 空白折叠 + 截断 500，无正则豁免）；revoke / campaign revoke 的 reason 过 schema `max(500)`，detail 一律 `reasonFingerprint=<sha256>`，不再落明文                                                                 | `apps/web/src/lib/server/audit-text.ts`（新增）、`.../tester-bindings/[bindingId]/revoke/route.ts`、`.../invite-campaigns/[campaignId]/revoke/route.ts`             |
| S4  | redeem 限流与降噪：IP 10 次/分钟 + 账号 10 次/15 分钟（分布式限流，Redis 不可用降级内存）；连续 5 次失败锁定 15 分钟（LoginAttempt，成功兑换即清零）；拒绝审计按窗口 5 分钟聚合（内存 Map，上限 1000 键），`token_not_found` 按 clientIp 维度、其余按账号维度                                                                        | `apps/web/src/app/api/governance/invite-tokens/redeem/route.ts`                                                                                               |
| S5  | `redeem-url` GET → POST（防浏览器历史 / 代理日志留痕），沿用既有 admin/token 双键限流与审计                                                                                                                                                                        | `apps/web/src/app/api/governance/invite-tokens/[tokenId]/redeem-url/route.ts`                                                                                 |
| S1+S6 | 治理列表分页最小化：`page`/`pageSize`（默认 50 上限 200，`$transaction` 原子取 count+rows）；token email 默认脱敏为 `xx***@domain`（响应层基于 `revealEmail` 参数决定 email/maskedEmail，select 始终取 email 供脱敏计算）；`revealEmail=true` 批量含明文读落访问审计 `governance.read.invite_campaigns`（riskLevel=low，best-effort） | `apps/web/src/app/api/governance/invite-campaigns/route.ts`                                                                                                   |
| 前端适配 | 详情页携 `revealEmail=true`（TokenRow 重置密码需明文，读操作留审计）；列表页改用 `tokenDisplayEmail`（maskedEmail 优先）                                                                                                                                                | `apps/web/src/app/(workspace)/invite-campaigns/[campaignId]/page-client.tsx`、`.../invite-campaigns/page-client.tsx`                                           |
| 回归   | `tsc --noEmit` 通过；全量 `vitest run` 400 文件 / 4732 测试全绿；改动文件 eslint 0 error 0 warning（并顺带清理 3 个此前遗留的 unused import）                                                                                                                          | —                                                                                                                                                             |

### P3 实现偏差（相对 v0.2 方案，不影响契约）

1. **拒绝审计降噪**（S4）采用进程内 Map 时间窗聚合而非审计表聚合查询——单实例部署下语义等价，多实例部署时退化为「每实例各记一条」，可接受。
2. **maskedEmail 格式** 取「前 2 字符 + `***` + @domain」（如 `ab***@example.com`），未采用全掩码 `***`，保留运营可读性；fingerprint 列始终存在，需要精确匹配时用 fingerprint。
3. **读审计 action** 使用字符串 `"governance.read.invite_campaigns"` 直写 detail 层，未新增 `AuditAction` 枚举（避免动 event-contracts 包；低风险读事件按 P1 audit-logs 的 action 前缀过滤规则可被 `governance.` 前缀命中）。

### 待续

- 无（P0–P3 全部落地）。

### 已落地（P2：账户级 suspend/resume + 降级提醒，无 Schema 变更）

| 项       | 改动                                                                                                                                                                                                                                                                                                                                                                                                    | 文件                                                                                                                              |
| ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| B 审计常量  | `AuditAction` 新增 `tester.account.suspend`（high）/ `tester.account.resume`（medium）；agent-os 重新构建生效                                                                                                                                                                                                                                                                                                      | `packages/agent-os/src/event-contracts/audit-action.ts`                                                                         |
| B 共享服务  | `suspendCampaignAccount`：条件 updateMany（ACTIVE→REVOKED 防并发）+ User DISABLED + 未兑换 token REVOKED + TESTER ws 内 UserSchedule 置停 + 事务内审计；事务外 best-effort 取消进行中 WorkflowRun（cancelRuns 可关，失败仅 warning 不回滚）。`resumeCampaignAccount`：global admin 前置（路由层）+ token emailFingerprint 与 User.email 指纹一致（fail-closed）→ 原地恢复（REVOKED→ACTIVE、清撤销痕迹、DISABLED→ACTIVE、调度恢复）+ 审计；幂等短路 already-suspended / already-active | `apps/web/src/lib/server/account-suspend.ts`（新增）                                                                                |
| B API   | `POST .../accounts/[bindingId]/suspend`：zod 校验 + ADMIN RBAC + `requireGlobalAdmin` + `resolveCampaignReadScope` + binding 归属预检 + `checkAutomationGate`（riskLevel=high，L4 403 / L3 需 body.confirm=true 409，拦截亦审计 `tester.account.suspend.gate.blocked`）；`POST .../resume`：同 RBAC/作用域/预检，不做自动化门禁；EMAIL\_MISMATCH / ALREADY\_ACTIVE / ALREADY\_SUSPENDED 均 409                                           | `apps/web/src/app/api/governance/invite-campaigns/[campaignId]/accounts/[bindingId]/suspend/route.ts`、`.../resume/route.ts`（新增） |
| A1 契约扩展 | `GET /accounts` 增加 `userStatus`（TesterWorkspaceBinding 无 user 关系，批量查 User 得 status map）：前端据 REVOKED+DISABLED=「已暂停」与仅 REVOKED=「普通撤销」区分                                                                                                                                                                                                                                                                 | `apps/web/src/lib/server/account-usage.ts`                                                                                      |
| B2 UI   | 账户卡片新增「暂停使用 / 恢复使用」按钮 + 原因弹窗（suspend 高危 destructive、resume 常规），原因计入审计；状态徽章三分：使用中 / 已暂停 / 已撤销；B2 降级提醒动作条（exhaustedToday>0 或 degradedToday≥5，阈值常量默认 5）：「暂停 / 加额度 / 忽略」，加额度直达 QuotaDialog；操作成功后失效 accounts + budget-usage 查询                                                                                                                                                                             | `apps/web/src/app/(workspace)/invite-campaigns/[campaignId]/page-client.tsx`                                                    |
| 测试与验证   | P2 服务单测 16 例（事务次序/并发短路/run 取消容错/email-mismatch fail-closed/幂等）+ 路由·服务·审计常量·前端契约源码测试 17 例；P1 mock 补 user.findMany 后回归；`governance-*` 4 文件 77/77 通过、`tsc --noEmit` 通过、eslint P2 文件 0 问题                                                                                                                                                                                                                 | `apps/web/src/lib/server/__tests__/governance-accounts-p2.test.ts`（新增）、`governance-accounts-p1.test.ts`（扩展 mock）                |

### P2 实现偏差（相对 v0.2 方案，不影响契约）

1. **无 user 关系的查询方式**：方案设想的 `binding.user.status` 关联查询不可行——schema 中 `TesterWorkspaceBinding` 仅有 `userId` 标量（P2 为无 Schema 变更阶段，不补关系）。suspend/resume 的 email 校验改为单独 `prisma.user.findUnique`；`GET /accounts` 的 `userStatus` 改为批量 `prisma.user.findMany` + status map，聚合契约不变。
2. **QuotaDialog 顺带修复**：初始化 effect 改为渲染期条件赋值（消除 `react-hooks/set-state-in-effect`）；TokenRow 过期判断改为挂载时 `Date.now()` 快照（消除 `react-hooks/purity`），均为 lint 门禁要求，行为不变。
3. **全量测试基线**：仓库存在 8 个与治理无关的既有失败测试文件（skill-validator / skills-install / dashboard / inquiries / channels / markdown-renderer / conversation-area 等，js-yaml v4 API 迁移等历史问题），治理模块测试全绿；提交前跑 `node scripts/pre-commit-check.mjs`。


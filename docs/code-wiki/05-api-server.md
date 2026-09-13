# 05 - API 与通用服务端设施

本文覆盖 HermesClaw 的 HTTP API 面（`apps/web/src/app/api/**/route.ts`）与通用服务端设施（`apps/web/src/lib/server/*` 与 `apps/web/src/lib/*` 的服务端部分）。全部事实以源码为准（本分支实测：`src/app/api` 下共 **476 个 route.ts**，分布在 **76 个顶级目录** + 1 个临时目录 `e2e-ping.tmp`）。引用路径均为从本文件（`docs/code-wiki/`）出发的相对链接。

补充说明：本文只覆盖“控制面 Hermes Web 单体内的 API/服务端设施”；Agent 执行侧边车、外部运行时回调与事件契约（`@orrix/agent-os/event-contracts`）归 06/07/08/10 等分册，本文只在鉴权/边界处提及。

## 1. API 域分组总览

下表按实际存在的顶级目录归域（括号为该段下已核实的代表子路由；每个段通常有 `route.ts` 列表/创建 + `[id]/route.ts` 条目操作 + 若干动作子路由）。顶级目录全量共 76 个，正文只给关键代表，避免逐条罗列。

| 域 | 顶级段（实际目录名） | 代表路由与职责 |
| --- | --- | --- |
| 鉴权与会话 | `auth` | `[...nextauth]`（Auth.js 核心）、`login`/`register`/`onboarding`/`forgot-password`/`reset-password`/`session`、`sms/login`、`sms/send`、`wechat/*`（qr/status/bind/unbind/callback/mock-confirm） |
| 用户聊天与对话 | `chat`、`conversations`、`sessions`、`orchestration`、`hermes` | `chat`：SSE 主对话；`conversations/respond`（Answer 流）、`answers/[requestId]`（快照）、`[id]/messages(/[messageId]/projection)`、`execution-proposals`；`sessions`：会话创建与列表；`orchestration/[sessionId]/tasks`（并行编排）；`hermes`：onboarding/suggestions/task |
| 智能体 | `agents`、`agents-md`、`agent`、`brain`、`capabilities`、`harness` | `agents`（CRUD + `[id]/execute/propose/harness/skill-bindings/governance/canary/decide/connectors/logs`、`wizard` 三步引导）；`agent/browser-tools`（工具调用状态）；`brain/agents`（智慧大脑同名镜像面）；`capabilities/[id]/[version]/deprecate|yank`；`harness`（status/evaluate/proposals/evolution-log/generate-spec/cron） |
| 项目 | `projects` | CRUD + `[id]/context/connections/skill-bindings/memory/tasks/files/events/activity/receipts/workflow-runs`；`archived` |
| 工作流与任务 | `workflows`、`workflow-runs`、`tasks`、`schedules`、`execution-proposals`、`execution-events` | `workflows`（generate/run、`[id]`）；`workflow-runs/[id]`（execute/status/cancel/complete/resume/rollback）；`tasks/dispatch`（意图派发）、`tasks/[id]`；`schedules`（`templates`、`[id]/trigger/executions/[executionId]/heartbeat`）；`execution-proposals/[proposalId]`（dispatch/cancel/rollback/stream）；`execution-events/[taskId]` |
| 记忆与知识 | `memory`、`supermemory`、`brain`（memory 子面）、`knowledge` | `memory`（CRUD/`search`/`gaps`/`stats`/`[id]/freeze|revisions`）；`brain/memory/*`（feedback/policy/search/gaps/stats）；`knowledge`（assets/[id]/index|parse、datasets/query/queries/evidence/brand/connectors/evaluation/index-snapshots/receipts） |
| 搜索与研究 | `search`、`research`、`industry-intelligence`、`foreign-trade`、`inquiries`、`quotations`、`exchange-rates`、`intelligence`、`reasoning-traces` | `search/quick|dispatch|runs/[id]/handoff|status/[id]|reports/[id]|research(plan/clarify/stream/render-html)|deep-research|cost-stats|health|internal`；`research/start|status`；`industry-intelligence/evidence`；`foreign-trade/funnel|follow-up-reminders|health`；`inquiries/[id]/generate-email`；`quotations/[id]`；`intelligence/skill-test`；`reasoning-traces/[traceId]`（推理全过程回放） |
| 审批、灰度与回滚 | `approvals`、`rollbacks`、`circuit-breaker`、`devices` | `approvals/[id]/decide`；`rollbacks/[id]/retry`；`circuit-breaker/reset`；`devices/[runtimeId]/confirm`（设备运行时） |
| 连接器与渠道 | `connectors`、`im`、`notification-channels`、`email-templates` | `connectors/[id]/authorize|oauth|setup|test|execute|health|leases|usage|receipts`、`email/send|sync|logs`；`im/channels/[channel]|bindings/[bindingId]`、`im/channels/oauth-meta`；`notification-channels/[type]/connect|verify|callback|webhook|poll|scan-confirm` |
| 技能、工具与外部技能 | `skills`、`skill-drafts`、`tools`、`plugins`、`intelligence` | `skills`（install/sync/batch-bindings/`[id]/test|file-content|connectors`）；`skill-drafts/[id]/approve|reject`；`tools/grant`、`tools/[id]`；`plugins/clawhub|external|admin（applications/review/curated/installed）` |
| 治理（邀约 TESTER 域） | `governance` | `users/reset-password`、`waitlist/[entryId]/approve|reject`、`invite-campaigns/[campaignId]/*`（accounts/email-dispatch/scenarios/audit-logs/extend/revoke/...）、`invite-tokens/redeem` + `[tokenId]/redeem-url`、`tester-bindings/[bindingId]/revoke|suspend|resume`、`budget-policies/[policyId]/usage` |
| 增长 / 推荐 / 营销 | `growth`、`rewards`、`marketing` | `growth/icp`、`growth/outbound/*`（drafts/prospects/runs/test-send）、`growth/factory/*`（library/scripts/approvals/shots/images/voice/cover/avatar/product/reference/publish/monitor/analytics/feedback/config 等 30+）；`rewards/invite-link|invites|tasks`；`marketing/early-access` |
| 内容与交付物 | `files`、`artifacts`、`receipts`、`action-receipts`、`reports`、`feedback` | `files/upload` + `[id]/download`；`artifacts/[artifactId]/access|download|preview|projection|preview-content`；`receipts`（用量回执）；`action-receipts/[receiptId]/retry`；`reports/generate`；`feedback/analyze` |
| 计费与用量 | `billing`、`usage`、`metrics`、`recent` | `billing/subscription|invoices/[id]/download|payment/confirm|purchase|overview`；`usage`；`metrics`；`recent`（最近记录聚合） |
| 运行时与浏览器 | `runtime`、`browser`、`openclaw`、`internal` | `runtime/instances/[id]/terminate|events`、`runtime/approvals/[id]/decide`、`runtime/incidents|leases`；`browser/profiles/[id]/session|stop`、`browser/sessions/[sessionId]/heartbeat`、`browser/vnc/credentials`、`browser/proxy/preview`；`openclaw/channels/send|webhook|sessions|mcp/health|checkin|events|action-receipts`；`internal/openclaw/execution-events|action-receipts`（内部回调） |
| 设置与工作区 | `settings`、`workspace`、`workspaces` | `settings/profile|preferences|security|api-keys|secrets|automation-level`；`workspace/members|settings`；`workspaces` |
| 计分与治理指标 | `audit`、`dashboard`、`brain`（kpi/stats/overview/quick-actions） | `audit/trace`、`audit/research-report-degraded`；`dashboard/stats|activity-feed|silence-alerts|workflows` |
| 系统与运维 | `health`、`version`、`maintenance`、`cron`、`error-report`、`fetch-meta`、`models` | `cron`（20+：canary-eval、memory-consolidation/distill、expire-approvals/leases、workflow-timeout、invite-*、user-cron-tick、intel-heartbeat、tavily-quota-check、session-dualwrite-check 等）；`error-report`（前端 keepalive 上报）；`fetch-meta`（URL 抓取）；`models`（模型列表） |
| 版本化面（v1/v2） | `v1`、`v2` | `v1/audit|evolution|harness|runtime|sandbox|stream|industry`（industry-intel 大屏流）；`v2/capabilities/[id]/bindings|lifecycle|scorecard|promote|revoke`、`v2/cases/[id]/signal` |
| 行业包 | `industry-packs` | `available`、`[packId]/activate|deactivate|rollback|agents/[agentId]/harness-proposals`、`[packId]/[version]/uninstall` |
| 其它小面 | `agents-md`、`circuit-breaker`、`email-templates`、`artifacts` | `agents-md`（AGENTS 规则，已 DEPRECATED）、`email-templates/[id]` |

## 2. HTTP 处理方法与约定（源码验证）

### 2.1 统一响应结构

仓库并存两代响应助手（都需保留，写新代码时应优先新式）：

- 新式（推荐，`{ success, data }` / `{ success, error }`）：[../../apps/web/src/lib/server/api-response.ts](../../apps/web/src/lib/server/api-response.ts) 的 `ApiResponse.ok(data)`（200 + `{success:true, data}`）、`ApiResponse.error(message, status)`、`ApiResponse.apiError(message, status, code)`（`{success:false, error:{code,message}}`）。
- 旧式：[../../apps/web/src/lib/api-utils.ts](../../apps/web/src/lib/api-utils.ts) 的 `successResponse(data, status)`，以及 [api-handler 的 withErrorHandler](../../apps/web/src/lib/server/api-handler.ts) 直接产出裸 `{ error }`（不带 success 前缀，注释见下）。

错误响应形态随守卫/处理层不同而不同，写路由前需先确认采用哪条链路：

- `withRBAC` 拒绝/异常统一 `{ success:false, error: 错误串, code?: 错误码, details?, message?, redirectTo? }`（见 2.2）。
- `withErrorHandler` 的兜底捕获输出 `{ error: 文案 }`（无 success 字段），并按 Prisma 错误文本映射状态：删除/更新不存在 404、唯一约束冲突 409、外键失败 400、缺环境变量 503、Zod 校验失败 400、生产环境隐藏内部细节（`isProd ? '服务器内部错误' : message`）。
- `AppException` 异常类经 `withRBAC`/`withErrorHandler` 捕获后映射 `httpStatus` 与 `errorCode`。

### 2.2 RBAC 守卫链路（写操作主路径）

[withRBAC](../../apps/web/src/lib/server/api-handler.ts) 是写操作（POST/PUT/PATCH/DELETE）的统一高阶守卫，执行顺序为：

1. `checkOriginForCsrf(request)`：写操作校验 Origin 与 Host 同源（反代场景读 `X-Forwarded-Host` → `AUTH_URL` → request.url 兜底），缺失 Origin 在生产直接拒绝，拒绝码 `CSRF_ORIGIN_MISSING/MISMATCH/INVALID/CSRF_CHECK_FAILED`。
2. `buildWorkspaceContext(request)`：一次性构建租户上下文（session/user/workspaceId/role/mustChangePassword），无会话 → 401 `UNAUTHORIZED`，无成员关系 fail-closed → 403 `FORBIDDEN`（不得 500）。
3. 可选 `options.requireGlobalAdmin`：额外要求 `session.user.role === "admin"`，防个人 workspace OWNER 绕过治理接口。
4. `hasMinRole(ctx.role, requiredRole)`：VIEWER < MEMBER < ADMIN < OWNER；不满足 → 写审计 `RBAC_DENIED` + 403。
5. `checkMustChangePassword`：邀约用户首登未改密时拦截所有写操作（白名单仅 `/api/settings/security` 与 `/api/auth/`），返回 403 + `redirectTo: "/settings/security"` 并写审计 `MUST_CHANGE_PASSWORD_BLOCKED`。
6. 执行业务 handler（第二参注入已解析 ctx）；业务异常若为 `AppException` 则映射 `{success:false, error, code, details}` + `httpStatus`；未知异常 500。

配套导出：`RouteContext`（`params: Promise<P>` 动态段类型）、`RbacHandler`、`checkOriginForCsrf`（独立导出供非 withRBAC 路由如 redeem 复用）、`withErrorHandler`（请求日志 + 统一错误）、`formatApiError`。角色常量与判定（`WORKSPACE_ROLES`、`isWritable`、`canApproveL3`、`canModifyHarness`、`isAdmin`、`hasMinRole`）由 [../../apps/web/src/lib/workspace-roles.ts](../../apps/web/src/lib/workspace-roles.ts) 从 `@orrix/agent-os/kernel/policy` 全量 re-export（客户端纯函数亦可安全导入）。

### 2.3 分页与列表约定

无统一分页中间件，各列表路由自行解析 searchParams（风格三类并存，均已核实）：

- `page` + `pageSize`：如 `/api/skills?page=1&pageSize=20`、`/api/industry-packs`、`/api/reasoning-traces`、`/api/brain/memory`（默认 20）、`/api/workspace/members`（items/total/page/limit）。
- `limit` + `offset`：如 `/api/knowledge/assets`、`/api/feedback`。
- `cursor` 游标：如 `governance/invite-campaigns/[campaignId]/audit-logs`（注释“单页上限，防拖库”）。

### 2.4 审计埋点（audit）

[../../apps/web/src/lib/server/audit.ts](../../apps/web/src/lib/server/audit.ts) 提供 `writeAuditLog`（预记录模式：动作执行前写入 `pending`，执行后更新 `success/failed`；全程 try/catch 静默吞错，写失败不阻断主流程）与 `actorFromSession()`。输入含 `actor/action/targetType/targetId/detail/riskLevel/workspaceId/contextSnapshot/traceId?`；快照经 logger 的 `redactContext` 脱敏。动作常量来自 `@orrix/agent-os/event-contracts` 的 `AuditAction`。典型用法见 `withRBAC`（RBAC_DENIED 记录）、`agent-execute-service`（agent.execute / agent.boundary_violation + traceId）。审计页消费面在 `/settings/audit/receipts`、`/api/audit/trace`。

### 2.5 限流（rate-limit）

[../../apps/web/src/lib/rate-limit.ts](../../apps/web/src/lib/rate-limit.ts)：

- `rateLimit(ip, limit=60, windowMs=60_000)`：同步内存限流（单进程，向后兼容），每分钟清理过期桶。
- `rateLimitDistributed`：异步分布式限流；配置 `UPSTASH_REDIS_REST_URL+TOKEN` 走 Upstash Redis，否则自动降级内存并告警。
- 推荐用法注释：安全关键端点（login/chat/fetch-meta/file-upload）必须用分布式版（生产多实例下内存版可被轮询绕过）；普通读可同步版。
- IP 提取：`TRUSTED_PROXY_HOPS` 可信跳数感知（M-5 修复），默认忽略 `x-forwarded-for` 用 `x-real-ip`，防伪造头绕过限流与污染审计。

### 2.6 traceId 约定

`traceId` 是贯穿审计、任务派发、SSE 帧与答案回放的主键（UUID）：客户端 `useChat` 识别 deliverable 后把 `traceId` 写回消息；搜索任务要求“所有 dispatch 入口必须传 traceId”（见 `hooks/use-search-run` 注释）；`writeAuditLog` 携带 traceId；`/api/reasoning-traces/[traceId]` 提供全量推理回放；`answer-stream-adapter` 支持按 requestId 拉终态快照。没有统一的 `x-trace-id` 请求头约定，traceId 以业务字段在各服务间透传。

## 3. 鉴权与租户边界模型

### 3.1 三层身份模型（源码核实）

- 用户级：Auth.js v5（[../../apps/web/src/lib/auth.ts](../../apps/web/src/lib/auth.ts)）——Credentials（邮箱/密码 + bcrypt）+ 可选 Google OAuth（占位配置不注册），PrismaAdapter + JWT 策略；session.user 扩展 `{ id, role, mustChangePassword }`；生产 `trustHost` 校验 `AUTH_URL` 与请求 Host。
- 工作区级：`WorkspaceContext`（buildWorkspaceContext，[../../apps/web/src/lib/workspace.ts](../../apps/web/src/lib/workspace.ts)）把 session + `WorkspaceMember` 解析为 `{ workspaceId, role, userId, mustChangePassword }`；角色判定复用 workspace-roles。
- 全局管理员级：`session.user.role === "admin"`，仅治理/管理面（邀约、billing、plugin admin、admin 反馈台）使用。

### 3.2 守卫 helper 清单（名字与作用，全部源码核实）

| 守卫/工具 | 文件 | 作用 |
| --- | --- | --- |
| `withRBAC(handler, requiredRole, {requireGlobalAdmin?})` | lib/server/api-handler.ts | 写操作统一 RBAC 高阶守卫（见 2.2） |
| `checkOriginForCsrf(request)` | lib/server/api-handler.ts | 独立 CSRF Origin 校验（供非 withRBAC 路由复用） |
| `checkMustChangePassword` | lib/server/api-handler.ts | mustChangePassword 后端强制拦截（模块内私有） |
| `checkInternalToken(request)` | lib/server/internal-auth.ts | 服务到服务 Bearer token 校验（`INTERNAL_API_TOKEN`；SHA-256 + timingSafeEqual；生产未配置 fail-fast 全拒） |
| `verifyCronSecret(request)` | lib/server/cron-auth.ts | Vercel Cron 请求鉴权（`CRON_SECRET`；仅 Bearer 头，不接受 query；生产未配置 500） |
| `buildWorkspaceContext` | lib/workspace.ts | 解析租户上下文 + 成员角色（含 dev bypass 开关：`DEV_BYPASS_AUTH=true && NODE_ENV=development && VERCEL_ENV≠production`） |
| `hasMinRole / isWritable / isAdmin / canApproveL3 / canModifyHarness` | lib/workspace-roles.ts（re-export kernel/policy） | 角色比较与能力判定 |
| `resolvePolicyUsageReadScope / resolveCampaignReadScope` | lib/server/governance-scope.ts | 跨租户治理可达性：对象属调用方 workspace 直接可达；否则仅全局管理员 + 目标 ws.kind === TESTER 可达（禁止越权读任意组织数据） |
| `ActorFromSession / writeAuditLog` | lib/server/audit.ts | 操作者解析与审计写入 |
| `ApiResponse.* / successResponse` | lib/server/api-response.ts / lib/api-utils.ts | 统一响应包装 |
| `AppException` 家族 | lib/server/exceptions.ts | 应用层异常（见 2.1/4） |

### 3.3 租户隔离要点

- Prisma 查询层强制 `workspaceId` 过滤（lib/workspace.ts 头注：“在 Prisma 查询层强制数据隔离，不依赖应用层过滤”）。
- 前端以 `x-workspace-id` 请求头/上下文贯穿；工作台默认避开共享 `"default"` workspace（多租户隔离修复，显式排序非 default 优先）。
- 沙箱化 fail-closed：无成员关系一律 403 而非 500（2026-09-03 P0）；`governance-scope` 对邀约治理（TESTER workspace）开放受控跨租户读。

## 4. cron / 内部服务认证

- Cron 面（`api/cron/*` 20+ 路由）：统一 `verifyCronSecret` —— 生产必须配置 `CRON_SECRET`，否则请求 500；dev 回退 `dev_secret`；只接受 `Authorization: Bearer <CRON_SECRET>`（L-1 修复：移除 `?secret=`，防访问日志泄露）；时序安全比较。典型：canary-eval、memory-consolidation/distill、expire-approvals/expire-leases、workflow-timeout、invite-email-outbox、user-cron-tick、session-dualwrite-check、tavily-quota-check、intel-heartbeat、hot-reference-refresh。
- 内部服务回调（`api/internal/openclaw/*`，OpenClaw → Hermes）：`checkInternalToken` —— 独立 `INTERNAL_API_TOKEN`，与 CRON_SECRET 解耦；同样仅 Bearer 头；SHA-256 摘要 + `timingSafeEqual` 恒时比较；生产未注入令牌 fail-fast（注释明确“默认值仅本地开发，杜绝 fail-open”）。路由侧还有 Ingest 业务校验 helper（失败原因分 400/500）。

## 5. 服务端常用设施关键函数清单

- 环境与安全：[env.ts](../../apps/web/src/lib/env.ts) —— `verifyRequiredEnv()`（运行时校验 ANTHROPIC/DEEPSEEK/DATABASE_URL，生产另加 AUTH_SECRET/GOOGLE_*/TURNSTILE_SECRET/INVITE_*；`import "server-only"` 硬约束；构建阶段跳过）。
- 日志：[logger.ts](../../apps/web/src/lib/logger.ts) —— 结构化 JSON（dev 彩色）；内置 `redactContext` 敏感脱敏（字段名正则 + 值正则，覆盖 password/secret/api_key/token/authorization/private_key/AWS AKIA/JWT/各类 token 形态）。
- 错误：[exceptions.ts](../../apps/web/src/lib/server/exceptions.ts) —— 基类 `AppException(errorCode, message, httpStatus, details)` + 已核实的子类：`UpstreamApiError`(502)、`TaskInputValidationError`(400)、`WorkflowNotFoundError`(404)、`MaxDepthExceededError`(400)、`ToolGrantMissingException`(403)；文件内还有更多 workflow/审批族异常（以文件为准）。
- 校验：[validators.ts](../../apps/web/src/lib/server/validators.ts) —— Zod schema 族（AgentCreate/Update/WizardCreate 等）；注意 `AgentUpdateSchema` 使用 `.strict()` 移除 bindSkills 后门（技能绑定必须走 skill-bindings → HarnessProposal → ApprovalCheckpoint 审批链路）。
- 序列化：[api-utils.ts](../../apps/web/src/lib/api-utils.ts) —— `parseJsonField/stringifyJsonField`、`successResponse`、`serializeDates`、`serializeWorkflow`（白名单过滤内部字段 workspaceId）、`serializeProject`。
- 账号标识：[account-id.ts](../../apps/web/src/lib/account-id.ts) —— 邮箱/手机号识别与规范化（`normalizeAccountId`、`detectAccountIdKind` 等，供邀约/登录用）。
- 审计/限流/守卫：见 2.4、2.5、3.2。
- 其它服务端服务面（按需查对应分册）：`agent-log`、`agents-md`、`approval`、`audit-text`、`boundary`（AI 安全边界）、`brain`、`canary`、`connectors`、`crypto`、`guardrail`、`otp-ticket`、`payment`、`rollback`、`skills`、`sms`、`turnstile`、`wechat`、`im/outbound`、`adapters/*`（hermes/openclaw 会话与执行事件适配）、`sandbox` 等（`lib/server` 目录）。

## 相关章节

本文是 Code Wiki 的一个分册，全部文件如下：

- README.md（总入口）
- 00-overview（项目全景）
- 01-architecture（架构总览）
- 02-monorepo（Monorepo 与包管理）
- 03-database（数据库 schema 与迁移）
- 04-frontend（前端层）
- 05-api-server（本文：API 与通用服务端设施）
- 06-agents-governance（Agent 与治理）
- 07-chat-search-memory（会话/搜索/记忆）
- 08-connectors-channels（连接器与 IM 渠道）
- 09-growth-packs-plugins（增长/行业包/外部技能）
- 10-sidecars（边车服务）
- 11-run-deploy（运行与部署）

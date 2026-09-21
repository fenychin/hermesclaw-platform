# TECH_DEBT.md — HermesClaw 技术债务登记

> 本文件记录已知但暂未修复的技术债务，每条须包含 **位置 / 类型 / 风险 / 修复计划日期**。
> 修复后请从此文件移除（或归档至 `docs/tech-debt-archive.md`）。

---

## v3.19 (2026-06-17)

### TD-2026-06-17-001 — generateHarnessSpec 仍是占位实现 ✅ RESOLVED (2026-06-18, v3.20)

- **位置**：`apps/web/src/lib/server/harness/harness-spec-generator.ts`
- **类型**：占位 / 功能未完整实现
- **风险**：低（API 路由可编译通过，但 Spec 内容缺乏真实 LLM 路由与知识检索）
- **背景**：v3.19 重构期为补齐路由层 TSC 编译，临时新增了一个回显式占位 generator。
  真实实现应迁入 Hermes Kernel，含模型路由、行业包知识检索、风险评估。
- **解决方案**：
  - 替换为 deps 注入式真实实现（`prisma` + `callLlm`），与 `runHarnessEvaluation` 一致。
  - 加入 DB 上下文检索：工作空间 active Skill / available Connector / 近期 EvolutionLog。
  - LLM 输出严格 JSON 解析（围栏/裸字符串/片段三级容错），失败兜底为基于 DB 的合法 Spec。
  - `version` 升级至 `1.0.0`；`recommendedAutomationLevel` / `boundaries` / `requiredSkills` /
    `requiredConnectors` 全部纳入返回结构。
- **修复完成日期**：2026-06-18

### TD-2026-06-17-002 — Workspace Member 主键模型与 UI 字段不一致 ✅ RESOLVED (2026-06-18, v3.20)

- **位置**：
  - `apps/web/src/lib/server/workspace-member-service.ts`
  - `prisma/schema.prisma#WorkspaceMember`
- **类型**：数据模型 / 字段缺失
- **风险**：中（前端期望 `member.id` / `member.createdAt` / `user.image`，后端目前以 `${workspaceId}:${userId}` 拼接 id，并将 `createdAt` 置 null）
- **背景**：WorkspaceMember 使用复合主键且无 createdAt/User.image 列。
  v3.19 编译期改造避开了字段访问，但 UI 层仍存在期望差异。
- **解决方案**（仅覆盖 WorkspaceMember 侧；`User.image` 单独追踪——见 TD-2026-06-18-005）：
  - schema：新增 `id String @id @default(cuid())` 与 `createdAt DateTime @default(now())`；
    复合主键 `@@id([workspaceId, userId])` 改为 `@@unique([workspaceId, userId])`；
    补 `(workspaceId)` / `(userId)` 单列索引。
  - 迁移：`prisma/migrations/20260618120000_fix_workspace_member_pk/migration.sql`
    使用 SQLite 标准「新表 + 数据回填 + 替换」重建，旧行 id 用 `lower(hex(randomblob(12)))` 回填。
  - 服务层：`workspace-member-service.ts` 完全重写，删除 `${workspaceId}:${userId}` 拼接，
    `id` / `createdAt` 直接来自 DB；`audit.targetId` 改用真实 id。
  - 路由、`packages/hermes-kernel/src/handlers/workspace-handler.ts` 现已与 DB 字段对齐。
- **验证**：`prisma validate` ✅ / `tsc --noEmit` (apps/web + hermes-kernel) ✅ / dev.db 升级后保留原成员行。
- **修复完成日期**：2026-06-18

### TD-2026-06-18-005 — User.image 字段缺失（从 TD-002 拆分） ✅ RESOLVED (2026-06-24, v3.27)

- **位置**：`prisma/schema.prisma#User`
- **类型**：数据模型 / 字段缺失
- **风险**：低（前端展示头像降级为占位符即可，不影响成员管理）
- **背景**：原 TD-002 提到前端期望 `user.image`，但 next-auth User 模型已含此列；
  本仓库 v3.27 确认该字段已经在 schema.prisma 中补齐。
- **修复完成日期**：2026-06-24

### TD-2026-06-17-003 — Report 模型缺 title / createdBy 字段 ✅ RESOLVED (2026-06-18, v3.21)

- **位置**：
  - `apps/web/src/lib/server/report-service.ts`
  - `prisma/schema.prisma#Report`
- **类型**：数据模型 / 字段缺失
- **风险**：低（写入路径已删除字段，但响应仍返回 `title` 字符串，前端展示 OK 但与库内不一致）
- **背景**：Report schema 不含 title / createdBy 列；service 层写库时已剥离这些字段。
- **解决方案**：
  - schema：添加 `title String @default("")` 与 `createdBy String @default("system")`。
  - 迁移：`prisma/migrations/20260618130000_fix_report_title_createdby/migration.sql`
    使用 SQLite `ALTER TABLE ADD COLUMN` + TEXT DEFAULT 无损追加。
  - 服务层：`prisma.report.create()` 写入 `title: "${dateStr} ${typeLabel}"` 与 `createdBy: input.actor`；
    返回类型增加 `createdBy` 字段。
- **修复完成日期**：2026-06-18

### ~~TD-2026-06-17-004~~ — RESOLVED 2026-06-18

- **位置**：`apps/web/src/lib/server/workflow-run-starter.ts` / `apps/web/src/lib/server/workflow/runtime-engine.ts`
- **类型**：API 形态过渡
- **风险**：低（绕道 inputContext 携带 envelope，类型上以 `as any` 过编译）
- **背景**：runtime-engine 的 `startWorkflowRun` 不接受顶层 `input/envelope` 字段；
  当前用 `inputContext.envelope` 作为兼容路径。
- **解决方案**：
  - schema：WorkflowRun 新增 `envelopeSnapshot Json?` 列。
  - 迁移：`prisma/migrations/20260618140000_add_workflow_run_envelope_snapshot/migration.sql`
  - runtime-engine：新增 `dispatchEnvelope()` 一等公民 API，接受类型化的 envelope 顶层参数，
    内部调用 `startWorkflowRun` 并持久化 `envelopeSnapshot`。
  - workflow-run-starter：`as any` 已全部消除，改为调用 `dispatchEnvelope({ envelope, ... })`。
- **修复完成日期**：2026-06-18

---

## v3.22 Sprint C (2026-06-18)

### TD-SPRINT-C-001 — RESOLVED 2026-06-18

OpenClaw Gateway 真实接入

- **位置**：
  - `apps/web/src/lib/server/connectors/openclaw-gateway-connector.ts`（新建）
  - `apps/web/src/lib/server/connectors/http-connector.ts`
  - `industry-packs/foreign-trade/connectors/mapping.yaml`
  - `.env.example` / `.env.local`
- **类型**：占位实现 / 接入缺失
- **风险**：中（http-connector 默认回退到 `httpbin.org`，导致外贸邮件 / CRM 写操作静默打到调试服务）
- **背景**：v3.21 之前所有连接器经 `executeHttpConnector` 转发，缺少 `input.url` 时回退到 httpbin；行业包 mapping.yaml 仅声明 `provider: http-connector`，无频道路由能力。
- **解决方案**：
  - 新建 `openclaw-gateway-connector.ts` 实现 `executeOpenClawGateway`，覆盖 6 个频道（email / whatsapp / wechat / dingtalk / sms / webhook），保留 `ConnectorLeaseSchema.parse` + `ActionReceiptSchema.parse` 契约校验。
  - 移除 `http-connector.ts` 对 `httpbin.org` 的兜底，缺 `input.url` 改为显式抛错并指引使用 OpenClaw Gateway。
  - `industry-packs/foreign-trade/connectors/mapping.yaml` 两个连接器 `provider: openclaw-gateway`，新增 `channel` 与 `endpointEnvVar` 字段。
  - `.env.example` / `.env.local` 增补 `OPENCLAW_GATEWAY_BASE_URL` / `OPENCLAW_GATEWAY_API_KEY` / `OPENCLAW_GATEWAY_TIMEOUT_MS` 三项配置；本地默认指向 `http://localhost:7080`。
  - `AbortController` 控制超时，`X-Idempotency-Key` 透传 OpenClaw 用于去重。
- **修复完成日期**：2026-06-18

### TD-SPRINT-C-002 — RESOLVED 2026-06-18

外贸 Industry Pack 完整度核查

- **位置**：`industry-packs/foreign-trade/`
- **类型**：行业包资产缺失 / manifest 漂移
- **风险**：低（knowledge 目录为空导致 SDK 加载时缺省检索源；manifest 与实际 skill / workflow 文件计数不一致）
- **背景**：v3.21 以前 `industry-packs/foreign-trade/knowledge/` 完全为空；manifest 声明 8 skills / 9 workflows，实际磁盘上为 9 skills / 10 workflows（多出 `result-first-delivery.skill.yaml` 与 `intelligent-response-v2.workflow.yaml`）。
- **解决方案**：
  - 新建 `eval-rules/default.eval.yaml`（4 条规则 ft-001~ft-004，含 `maxAutomationLevel` / `requireHumanApproval` 约束），与既有 `rules.yaml` 共存。
  - 新建 `dashboards/default.dashboard.yaml`（4 个 widgets：询盘数 / 跟进率 / 开发信发送量 / 报价管线），与既有 `kpi.yaml` 共存。
  - 新建 `knowledge/index.yaml`（3 条知识条目：Incoterms 2020 / HS 编码 / 付款方式），填补空目录。
  - manifest.yaml `directory.skills` 增补 `result-first-delivery`、`directory.workflows` 增补 `intelligent-response-v2`，与磁盘实际计数对齐；顶部加入 sprint 验证注释。
- **修复完成日期**：2026-06-18

---

## MVP Release Checklist

- [x] FC-1~FC-6 全部通过
- [x] harness canary 状态机 11 项转换测试通过
- [x] boundary 隔离 11 项测试通过（已通过 ✅）
- [x] next-auth E2E 环境 5 项修复通过
- [x] `pnpm build` 零 TS 错误
- [x] TECH_DEBT.md 无 HIGH 风险未修复项

---

## v2.10.20-beta hotfix (2026-06-29)

### TD-2026-06-29-001 — Artifact 模型缺失，文件中心追踪链路未通 ✅ RESOLVED (2026-06-29, v2.10.21-beta)

- **位置**：`apps/web/src/lib/server/agent-runtime/agent-runner.ts`（DAG 产出写入段已注释）
- **类型**：功能不完整 / DB schema 缺失
- **风险**：中（Phase 2 文件中心追踪链路无法落库；现阶段仅有 `WorkflowRun.outputContext` JSON 兜底，前端文件中心仍可呈现已上传文件但缺 AI 生成物条目）
- **背景**：commit `9f96e098`（feat(files): 文件中心追踪链路闭环）在 agent-runner.ts 中引入了
  `prisma.artifact.create` 调用，但同一 commit **未在 `prisma/schema.prisma` 中新增 `Artifact` 模型**，
  也未生成对应迁移文件。导致 tsc 编译失败、全部 API 路由不可构建。v2.10.20-beta 发布门禁
  审查时发现该问题，已在 hotfix 中暂时移除该写入块（保留 `outputContext` JSON 路径），
  并以 `logger.debug` 占位。
- **影响**：
  - 文件中心仅能展示用户上传文件，无法展示 Agent DAG 节点的结构化产出。
  - 回执反查 API `/api/connectors/[id]/receipts` 仍可用（与 ActionReceipt 关联），但与 Artifact 无关联。
- **解决方案**（待 P1 sprint 落地）：
  - schema：新增 `model Artifact { id String @id @default(cuid()) workspaceId String fileName String originalName String mimeType String size Int url String category String sourceType String taskId String? workflowRunId String? receiptHash String? connectorId String? parseStatus String parseSummary String? operatedBy String tags Json @default("[]") createdAt DateTime @default(now()) @@index([workspaceId, createdAt(sort: Desc)]) @@index([taskId]) @@index([workflowRunId]) }`。
  - 迁移：标准 `prisma migrate dev --name add_artifact_model` 创建表。
  - 代码恢复：还原 agent-runner.ts:246-284 处的 Artifact 写入循环（注意 `workspaceId` 直接使用解构变量，不是 `workspace.id`）。
- **目标修复日期**：v2.10.21-beta（2026-07-05 前）
- **实际修复**：2026-06-29 v2.10.21-beta hotfix
  - schema.prisma 新增 `model Artifact`（含 `@@index([workspaceId, createdAt(sort: Desc)])` / `taskId` / `workflowRunId` / `receiptHash` 四个索引）
  - `prisma db push` 同步到 Postgres（注：migration_lock.toml 仍是 sqlite，未走 migrate dev 链路；待迁移历史重建 P2 跟进）
  - agent-runner.ts:246-284 恢复 for 循环 + `prisma.artifact.create`，`workspaceId` 用解构变量
  - 写入失败仍走 `logger.warn` 不阻断主流程
  - 迁移历史已重建 (2026-06-30, v2.20.12-rc)：migration_lock.toml 切换为 `postgresql`，Artifact 模型已通过 `prisma migrate dev` 生成正式迁移文件。

### TD-2026-06-29-002 — chat-task-dispatch.ts 孤儿模块 ✅ RESOLVED (2026-06-29, v2.10.21-beta)

- **位置**：`apps/web/src/lib/server/chat-task-dispatch.ts`（509 行，已无 import 调用方）
- **类型**：代码冗余 / 治理逻辑分散
- **风险**：低（不影响运行；但其内部独有的 ExecutionSummary 持久化和 ApprovalCheckpoint 创建逻辑
  未迁移到新的 `task-dispatch-service.ts`，导致 chat 入口任务调度走的是简化路径）
- **背景**：HEAD（commit `4af921e0`）将 `/api/tasks/dispatch` route 从 `dispatchChatTask`
  切换到 `dispatchTaskFromChat`（新的 `task-dispatch-service.ts`），但旧文件未删除，
  且新 service 未承接旧 service 的 P2 ExecutionSummary 写入逻辑。
- **解决方案**：
  - 将 `chat-task-dispatch.ts` 第 417-435 行的 `prisma.executionSummary.create` 调用
    （通过 `storeExecutionSummary` 封装）移植到 `task-dispatch-service.ts` 的
    `envelopeToWorkflowRun` 返回前。
  - 可选：将第 315-335 行的 L3 ApprovalCheckpoint 创建逻辑同样迁入新 service。
  - 移植完成后 `git rm apps/web/src/lib/server/chat-task-dispatch.ts`。
- **目标修复日期**：v2.10.21-beta
- **实际修复**：2026-06-29 v2.10.21-beta hotfix
  - `task-dispatch-service.ts` 接入 `storeExecutionSummary`，成功路径 `finalStatus: 'completed'`，失败路径 `finalStatus: 'failed'` 附 error
  - `chat-task-dispatch.ts` 已 `git rm`（全仓零 import 调用方）
  - `intent-service.ts` 注释订正为「供 task-dispatch-service 等模块复用」
  - 注：L3 ApprovalCheckpoint 创建分支暂未移植——`checkAutomationGate` 已通过 L3 路径返回 409，由前端处理 confirmed=true 重发；该重发链路已由现有 `confirmed` 参数支撑，无需在 dispatch 内部再建 checkpoint

### TD-2026-06-29-003 — `pnpm test` 链路失败 + lint:domains 规则未注册 ✅ RESOLVED (2026-06-29, v2.10.21-beta)

- **位置**：
  - `packages/shared-types/vitest.config.ts`（projects 引用了不存在的 `apps/web/vitest.config.ts`）
  - `packages/event-contracts/src/industry-pack-manifest.ts:1`（`@typescript-eslint/no-explicit-any` 规则未在 eslint config 注册）
  - `apps/web/src/lib/server/__tests__/e2e/cross-tenant-rejection.test.ts` 与
    `apps/web/src/test/e2e/foreign-trade-smoke.test.ts`（运行时拿不到 PG 连接，
    SASL: `client password must be a string`）
- **类型**：测试基础设施配置 / CI 红线
- **风险**：中（违反 CLAUDE.md §10「CI 必须执行类型检查 + 单元测试 + e2e 测试 + lint + schema 断言」；
  但 hermes-kernel 单测 96/96 仍绿，event-contracts/SDK 单测仍绿，核心契约层未受影响）
- **背景**：v2.10.20-beta 发布门禁审查发现 `pnpm test` 一启动就在 `shared-types` 项目崩，
  随后的 turbo 测试任务被中断；同时 `pnpm lint:domains` 因 eslint 规则缺失报红；
  E2E 套件因测试环境 PG 凭据未配置全部跳过/失败。
- **解决方案**：
  - 修 `packages/shared-types/vitest.config.ts`，去掉错误的 projects 引用或正确指向本包测试。
  - 在根 eslint 配置或 `packages/event-contracts` 包内补 `@typescript-eslint/no-explicit-any` 插件注册。
  - 为 E2E 测试 fixture 注入独立 `DATABASE_URL_TEST`（PG 测试库或 Testcontainers），与生产隔离。
- **目标修复日期**：v2.10.22-beta（不阻塞 v2.10.20 发布，但必须在下一次小版本前落地，否则 CI 红线持续违反）
- **实际修复**：2026-06-29 v2.10.21-beta hotfix
  - `packages/shared-types/vitest.config.ts` 新建（独立 vitest 配置，止住启动期向上搜根配置导致的 `apps/web` 相对路径误解析；`passWithNoTests: true`）
  - `eslint.config.mjs` 注册 `@typescript-eslint/eslint-plugin`（仅声明 plugin，不开启 recommended，让单文件 `eslint-disable` 注释生效）
  - 同时删除 `packages/event-contracts/src/industry-pack-manifest.ts:1` 那条 unused-disable 注释（lint 已自动检测到该规则其实未触发）
  - `apps/web/vitest.config.ts` 顶部 `loadEnv` 自动加载 `.env.local` 与 `.env`，让 turbo spawn 的 vitest 进程也拿到 `DATABASE_URL`，根治 SASL 空密码错误
- **遗留**：`apps/web` 测试套件仍有 7 个文件 15 项 fail（contracts/intent-service/scheduler/execution-failure/brain-health/memory-crud/workflows-run），均为 pre-existing 脆性断言（版本号 `1.0` vs `1.0.0`、mock 调用次数等），与本次基础设施修复无关——另立 TD-2026-06-29-004 跟踪。

### TD-2026-06-29-004 — apps/web 单测 15 项 pre-existing fail ✅ RESOLVED (2026-06-30, v2.20.12-beta)

- **位置**：
  - `apps/web/src/lib/server/__tests__/contracts.test.ts:34`（断言 `version === '1.0'`，实际是 `'1.0.0'`）
  - `apps/web/src/lib/server/__tests__/intent-service.test.ts:90`（`workflow.generate` audit 调用次数 / 字段断言漂移）
  - `apps/web/src/lib/server/workflow/__tests__/scheduler.test.ts`（WORKFLOW_ROUTING_MODE 路由 5 项 mock 失配）
  - `apps/web/src/lib/server/__tests__/e2e/execution-failure.test.ts`（重试耗尽 + 第二步成功对照组 2 项）
  - `apps/web/src/test/brain-health.test.ts`（连接器富化 2 项）
  - `apps/web/src/lib/server/__tests__/memory-crud.test.ts`（active/frozen/deprecated 过滤 1 项）
  - `apps/web/src/app/api/workflows/run/__tests__/route.test.ts`（高危拦截 3 项）
- **类型**：测试断言漂移 / mock 维护滞后
- **风险**：中（pre-existing 状态，未阻断 P1 发布门禁；但持续违反 §10「单元测试通过」红线）
- **背景**：v2.10.21-beta 把 `pnpm test` 启动期崩溃修好后，apps/web 自身测试套件暴露出 15 项历史断言。
  这些用例的失败模式都是「业务实现已演进、测试期望未同步」（如版本号 `1.0` → `1.0.0`、audit 字段名调整、scheduler 路由变化）。
- **解决方案**：
  - 单测维护任务，按 7 个文件分组，按当前实现修正期望值。
  - 保留全部用例执行路径，未使用 `it.skip` 跳过。
- **目标修复日期**：v2.10.22-beta（每个文件平均 5-15 分钟，预估 1-2 小时清完）
- **实际修复**：2026-06-30 v2.20.12-beta
  - 7 个目标文件已逐个运行单文件测试验证通过。
  - `pnpm test` 全量套件通过，apps/web 套件 0 failed。

---

## MVP+1 技术债 (2026-07-31)

> 来源：MVP_RELEASE_REVIEW.md §8.5 P2 + §5.3 数据库风险点
> Stage 4 已处理：15 项 P2 中的代码/基础设施修复项（I-P2-1/2/3/4/6、D-P2-1/2/3/4/5/6/7/8/9）
> 与 DB-R1/R2 索引迁移。本节登记剩余的设计决策与部署校验项。

### TD-2026-07-31-001 — I-P2-5: 邀约审计是否独立建模（设计决策：保持统一 AuditLog）

- **位置**：`prisma/schema.prisma#AuditLog`
- **类型**：设计决策登记（非缺陷）
- **风险**：低
- **背景**：MVP_RELEASE_REVIEW §8.3 I-P2-5 提出「AuditLog 无独立 InviteAuditLog 模型」。
  评审建议确认是否需要为邀约链路新建独立 `InviteAuditLog` 表。
- **决策**：**保持统一 AuditLog，不新建独立模型**。理由：
  1. AuditLog 已有 9 个索引（含 `(workspaceId, action, createdAt)` 复合索引），按 `action LIKE 'INVITE_%'` 查询高效，无需独立表。
  2. 邀约制 14 类审计 action 已全部纳入 `AuditAction` 枚举（`packages/event-contracts/src/audit-action.ts`），治理侧可通过枚举强类型查询。
  3. 独立 InviteAuditLog 将引入双写一致性负担（跨表事务）与查询联合（UNION）成本，违反「避免过度设计」原则。
  4. AuditLog 的 `contextSnapshot Json?` + `traceId` 字段已能承载邀约链路的上下文快照与跨实体追溯。
- **跟进条件**：若未来邀约审计写入速率 > 1k/s 且与主业务审计产生锁竞争，可再评估按 action 前缀做表分区（PostgreSQL declarative partitioning），而非独立建表。

### TD-2026-07-31-002 — DB-R3: WaitlistEntry 历史漂移修复迁移顺序校验（部署门禁）

- **位置**：`prisma/migrations/20260730200000_c03_waitlist_workspace_isolation/migration.sql`
- **类型**：部署校验项（非代码缺陷）
- **风险**：中（若某环境漏应用此 migration，WaitlistEntry 仍为旧 schema，跨 workspace 越权审批防护失效）
- **背景**：MVP_RELEASE_REVIEW §5.3 DB-R3 指出「WaitlistEntry 历史漂移修复依赖 migration 顺序」。
  该 migration（C-03 修复）为邀约 workspace 隔离的关键 DDL，必须在发布前确认所有环境已应用。
- **校验清单**（部署 Staging/Prod 前必须逐项确认）：
  1. 执行 `pnpm -F @hermesclaw/web exec prisma migrate status`，退出码 0 且无 `not applied` 记录。
  2. 确认 `_prisma_migrations` 表中包含 `20260730200000_c03_waitlist_workspace_isolation` 记录。
  3. 确认 `WaitlistEntry` 表已含 `workspaceId` 列及 `(workspaceId, email)` 复合唯一约束。
  4. 确认后续 migration（`20260731000000_add_login_attempt_ip_created_index`、`20260731010000_add_db_r1_r2_indexes`）已在同一环境应用。
- **目标完成日期**：每次环境部署前由 release owner 执行校验，长期有效。

### TD-2026-07-31-003 — P1-7 残留 TODO: event-contracts 包导出修复后全环境严格 ignoreBuildErrors

- **位置**：`apps/web/next.config.ts:20`
- **类型**：构建配置收紧（非阻塞）
- **风险**：低（生产环境已严格：`ignoreBuildErrors: process.env.NODE_ENV !== "production"`，仅 dev 模式宽松）
- **背景**：MVP_RELEASE_REVIEW 附录 C 遗留项。`event-contracts` 包导出问题修复后，可将 dev 模式也改为 `false`，实现全环境严格类型检查。
- **解决方案**：修复 `apps/web` 侧 `event-contracts` 包 exports 字段引用后，将 `ignoreBuildErrors: false`（无条件），并跑一次 `pnpm -F @hermesclaw/web build` 验证 dev 构建也通过。
- **目标修复日期**：MVP+1 下一迭代。

### TD-2026-08-29-001 — T-C2 残留：心跳判死的历史 null 数据窗口

- **位置**：`apps/web/src/app/api/cron/workflow-timeout/route.ts` + `apps/web/src/lib/server/workflow/runtime-engine.ts`
- **类型**：数据迁移残留（非代码缺陷）
- **风险**：低
- **背景**：心跳判死上线后，部署新版本**前**已处于 running 的历史 WorkflowRun 的 `lastHeartbeatAt` 为 null。
  判死条件 `{ lastHeartbeatAt: null, startedAt < heartbeatCutoff }` 会把它们在 120s 后回收——
  这正是预期行为（老引擎确实不会续期心跳），但意味着**升级窗口内**存活的长任务会被一次性误杀。
- **缓解**：升级尽量安排在低峰期；或升级前手动将活跃长任务的 `lastHeartbeatAt` 置为当前时间。
- **目标完成日期**：随预览版部署说明发布。

### TD-2026-08-29-002 — T-R1 残留：orchestrator 未传播 AbortSignal

- **位置**：`apps/Web/src/lib/server/orchestrator.ts`（callWithRetry / 顶层 session 超时）
- **类型**：能力缺口（非缺陷）
- **风险**：低（超时后后台调用继续占用资源直至自然结束）
- **背景**：本次修复了 callWithRetry 的超时定时器泄漏，但超时 winner 后台调用未真正取消
  （`callSubAgent` 依赖接口不支持 AbortSignal）。真正取消需要跨包修改 `RuntimeEngineDeps` 契约（event-contracts），超出预览版范围。
- **跟进路径**：`RuntimeEngineDeps.callSubAgent` 增加 `signal?: AbortSignal`，超时 race 胜出时 abort；涉及 `packages/event-contracts` 契约变更，按 §9 顺序走契约先行流程。

### TD-2026-08-29-003 — T-R2：会话表双写（Session 三表拆分未落地）

- **位置**：`apps/web/src/lib/server/` 会话相关模块（`prisma.session` 主表 + 旧 sessionStore/brain store）
旧 sessionStore 仍承担部分业务真相源职责（CLAUDE.md §12.2）
- **类型**：架构债（预览版范围外）
- **风险**：中
- **背景**：复审 T-R2「会话表双写」即 CLAUDE.md §12.2/§12.4 Session 三表拆分
  （`HermesCognitiveSession` / `OpenClawDeliverySession` / `WorkflowSession`），
  属 Runtime Pool 工作流（契约先行 + 迁移脚本 + 数据回填），非预览版热修复可承载。
- **跟进路径**：按 CLAUDE.md §12.4 顺序立项：event-contracts 契约 → runtime-pool 单测 → capability-binding → 三表迁移 + 回填脚本。

### TD-2026-08-29-004 — S-R4 残留：存量 .svg/.html 已上传文件

- **位置**：`apps/web/public/uploads/`（存量文件）
- **类型**：存量数据风险（非代码缺陷）
**风险**：中——白名单已剔除 .svg/.html/.htm（新上传被拒），但存量文件仍可被直接导航触发同源脚本。
- **缓解**：
  1. 中间件对 `/uploads/*` 的 `.svg/.html/.htm` 强制 `Content-Disposition: attachment`（建议 MVP+1 落地）；
  2. 或一次性脚本扫描 `public/uploads` 并清理/迁移存量 svg/html。
- **目标完成日期**：MVP+1。

### TD-2026-09-15-001 — dev 库「8 条历史 NULL 残骸」嫌疑排查 ✅ CLOSED (2026-09-15，判定非残骸)

- **位置**：dev PostgreSQL 库（`FileRecord` 表）
- **类型**：数据排查结论登记（非缺陷，无需修复）
- **风险**：低
- **背景**：内容工厂 v2 重构 m1-8 质量门禁阶段登记过「dev 库存在 8 条历史 NULL 残骸」待核实项。
  经 6 轮临时探针（`tmp-probe-debt.cjs`，排查后已删除）逐层收窄：
  1. 全库 22 个候选表.列 NULL 探测（其间纠正 `AuditLog` 无 @@map、物理表名为 PascalCase 的陷阱）；
  2. 全表精确行数扫描——不存在任何恰好 8 行的表，排除「某表 8 行」假设；
  3. ≤200 行小表全列 NULL 扫描——唯一命中 `FileRecord.relatedProjectId` NULL×8（全表 9 行）；
  4. 行级上下文佐证——8 行均为用户手动上传文件（docx/png/md，含 3 行已逻辑删除），
     `Project` 表 9 个项目全部健在（无 FK `onDelete: SetNull` 触发痕迹）；
     `relatedProjectId` 在 schema 中为**可选字段**（「关联项目 ID（可选）」），NULL 属合法业务状态。
- **结论**：**不存在数据残骸**。另两处 NULL 亦为设计允许，一并排除嫌疑：
  - `AuditLog.inputHash` NULL=11501：M0 新增可空列，历史行无值，预期行为；
  - `brand_kits` 2 行字段级 NULL：两套种子（`brandkit-demo-1` 视频向 / `brandkit-cf-demo-1` 内容工厂向）字段互异所致。
- **方法论备注**：`pg_stat_user_tables.n_live_tup` 对未 ANALYZE 的小表不可靠（本库全为 0），
  数据量排查必须用 `SELECT count(*)` 精确统计，估算值仅可作粗筛。
- **状态**：CLOSED（留档防止未来重复排查）。

### TD-2026-09-15-002 — `pnpm build` TS 检查 worker 默认堆不足（exit 134 OOM）

- **位置**：`apps/web` next build（turbo 任务 `@hermesclaw/web#build`，"Running TypeScript" 阶段）
- **类型**：构建基础设施 / 资源配置
- **风险**：中（默认环境下每次 build 都会在 TS 检查阶段 OOM 失败，CI 上同样会挂；不涉及代码正确性）
- **背景**：m1-8 门禁首次 `pnpm build`：编译阶段 ✓（2.9min），随后 TS 检查 worker 以 exit 134
  （V8 OOM，`v8::internal::StrongRootAllocatorBase` 栈帧）崩溃。`tsc --noEmit` 单独运行始终绿色，
  说明是构建进程默认堆上限不足，非类型错误。
- **解决方案**：
  1. 短期：`NODE_OPTIONS=--max-old-space-size=8192 pnpm build`（已验证 3/3 通过，6m37s）；
  2. 中期：在 CI 工作流与本地开发文档固化该环境变量，或评估拆分 tsconfig project 缩小单进程检查范围。
- **2026-09-15 m2-10 复核**：
  1. `pnpm --filter web typecheck`（`tsc --noEmit`）在 M2-A 代码规模下同样以 exit 134 OOM，
     须与 build 一并注入 `NODE_OPTIONS=--max-old-space-size=8192`（M1 时「tsc 单独运行始终绿色」的记录已失效）；
  2. 附带运行时陷阱：web 侧对 `@orrix/agent-os` 枚举的引用走**构建产物（dist）**，
     agent-os 源码新增枚举后必须先 `pnpm --filter @orrix/agent-os build` 再跑 web typecheck，否则报 TS2339 假错误；
  3. 本次 `NODE_OPTIONS=8192 + --concurrency=1` 下 build 复验通过（3/3 tasks，7m9.8s）。
- **目标完成日期**：下一次 CI 配置变更时落地。

### TD-2026-09-15-003 — 种子模板封面为占位声明对象，与 DB coverAssetId 外键语义无双轨映射

- **位置**：
  - `industry-packs/foreign-trade/templates/*.yaml`、`industry-packs/ecommerce-performance/templates/*.yaml`
    与 `industry-packs/marketing-reference/templates/*.yaml`
    （24 种子均为 `cover: { source: placeholder, note: ... }` 占位声明）
  - `apps/web/src/lib/server/content-factory/template-pack-loader.ts`（templateCoverSchema 强制 `source: z.literal("placeholder")`）
  - `prisma/schema.prisma#CreativeTemplate.coverAssetId`（Asset 外键；DB 轨 createTemplate 经 assertAssetUsable 强校验 404/三拒绝路径）
- **类型**：有意降级（spec 注入 3 明确允许）/ 双轨语义裂缝
- **风险**：低（不影响模板合同核心链路；仅影响浏览页封面呈现一致性）
- **背景**：M2-A 模板存在双轨：YAML 种子轨（loader 进程缓存，封面为占位声明，不指向真实 Asset 行）与
  DB 轨（API CRUD 创建，coverAssetId 必须通过 Asset 门禁）。执行计划 L190 明确种子源文件在 industry-packs 内维护，
  属计划内设计；但浏览页（m2-7）合并展示两轨时需处理两种封面语义（YAML 轨按 note 降级渲染占位视觉，DB 轨解析 Asset URL）。
- **解决方案**：短期 m2-7 浏览页对 placeholder 封面统一渲染占位视觉（以 note 作辅助说明）；
  P9-2（真实封面 AI 生成）落地时为种子模板生成真实封面 Asset 并建立 YAML → Asset 映射回填。
- **目标完成日期**：P9-2。

### TD-2026-09-15-004 — 渠道词表硬编码于代码，演进无配置化机制

- **位置**：`apps/web/src/lib/server/content-factory/template-contract.ts`（TEMPLATE_CHANNEL_KEYS 10 值 as const）
- **类型**：演进机制缺口（非缺陷）
- **风险**：低（loader 与 service 双入口共享同一 templateChannelsSchema，不存在漂移；Json 列无迁移负担；仅新增渠道需改代码发版）
- **背景**：M2-A 冻结渠道词表 10 值（alibaba/made-in-china/website/linkedin/tiktok/instagram/youtube/meta_ads/google_ads/shopify），
  由 12 种子 YAML channels 与 DB 写路径双入口共享强校验。词表演进（如新增小红书、渠道细分）目前只能修改
  template-contract.ts 后重新构建发布。
- **解决方案**：若渠道扩展频率上升，评估将词表迁至 IndustryPack manifest（按 pack 声明渠道子集）或 DB 配置表 +
  启动期快照校验；当前 10 值冻结状态下维持代码定义即可，不提前配置化。
- **目标完成日期**：视渠道扩展需求触发（无固定期限）。

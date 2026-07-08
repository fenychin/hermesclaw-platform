# ISSUE-2026-07-08-015: P2 改进项汇总

> **严重度**: P2（改进项）
> **状态**: Fixed (V2.21.16-beta)
> **发现日期**: 2026-07-08
> **修复日期**: 2026-07-08
> **发现阶段**: MVP 上线前总审计
> **报告人**: AI Assistant（总审计工程师）
> **违反契约**: AGENTS.md §3.5、§3.1、§6.2、§6.1、§9.1、§6.3

---

## 1.问题描述

本 Issue 汇总 9 个 P2 级改进项：

### 1.1 P2-1：workflow-runs/[id]/cancel 缺 ExecutionEvent/ActionReceipt

取消工作流仅写 `task.cancel` AuditLog，未发射 `run.cancelled` ExecutionEvent，未生成 ActionReceipt。

**文件**: `apps/web/src/app/api/workflow-runs/[id]/cancel/route.ts`
**修复**: 在 `cancelWorkflowRun` 中追加 `prisma.executionEvent.create`（eventType=`run.cancelled`, status=`cancelled`），并在 cancel 路由的 `task.cancel` 审计日志中补充 `workflowRunId` 顶层字段（AGENTS.md §3.5）。ActionReceipt 不适用（cancel 非连接器写操作，schema 要求 connectorId）。
**引用**: AGENTS.md §3.2 Execution Truth Source / §3.5 四层日志链

### 1.2 P2-2：connectors POST 单阶段审计

`POST /api/connectors` 创建连接器仅单阶段写入 `connector.create`，未采用 pending→success/failed 二阶段审计。

**文件**: `apps/web/src/app/api/connectors/route.ts`
**修复**: 改为 `createAuditEntry(pending)` → `prisma.connector.create` → `updateAuditEntry(success/failed)` 二阶段模式。
**引用**: AGENTS.md §3.5 v3.28 配置与边界变更两阶段审计

### 1.3 P2-3：industry-packs deactivate 与 activate 二阶段审计不对称

`activate` 使用完整二阶段审计，`deactivate` 仅 `checkConfirmValue` 二次确认，无二阶段审计。

**文件**: `apps/web/src/app/api/industry-packs/[packId]/deactivate/route.ts`
**修复**: 补充 `createAuditEntry(pending)` → `deactivatePack` → `updateAuditEntry(success/failed)` 二阶段模式，与 activate 对称。
**引用**: AGENTS.md §3.5 v3.28 配置与边界变更两阶段审计

### 1.4 P2-4：runtime/approvals/[id]/decide 未用 withRBAC

该路由手动检查 `session.user.role`，未走统一 `withRBAC` 包装器；对 MEMBER 直接 403，与 §6.5 可审批自己发起请求的规则不一致。

**文件**: `apps/web/src/app/api/runtime/approvals/[id]/decide/route.ts`
**修复**: 改用 `withRBAC('MEMBER')`；MEMBER 通过 `getRuntimeApprovalRequest` 读取 `requestedBy` 与当前用户比对，仅允许审批本人发起的请求；ADMIN/OWNER 豁免。非本人审批时写 `approval.cross_person_denied` 审计日志。
**引用**: AGENTS.md §6.5 审批防线与跨人防御 / §3.5 四层日志链

### 1.5 P2-5：AuditLog.workspaceId 默认值 "default"

`schema.prisma:624` 中 `AuditLog.workspaceId String @default("default")`，未显式传入时会写入 default workspace，存在多租户归属风险。

**文件**: `prisma/schema.prisma:624` / `apps/web/src/lib/server/audit.ts`
**修复**: 移除 schema `@default("default")`；创建迁移 `20260708120000_p2_auditlog_workspaceid_default`；在 `writeAuditLog` / `createAuditEntry` 中增加运行时 guard 拒绝空 workspaceId。
**引用**: AGENTS.md §6.1 RBAC 与租户边界

### 1.6 P2-6：sandbox server enableMock 依赖 NODE_ENV 隐式推断

`apps/web/src/lib/server/sandbox/server.ts:174` 中 `enableMock = process.env.NODE_ENV !== "production"`，部署遗漏 NODE_ENV 时会静默启用 mock。

**文件**: `apps/web/src/lib/server/sandbox/server.ts:174`
**修复**: 改为 `enableMock = process.env.INTEL_ENABLE_MOCK === "true"`（显式 opt-in，未设置时默认禁用）。
**引用**: AGENTS.md §9.1 Mock 解耦约定

### 1.7 P2-7：health 端点公开暴露 Mock 模式状态

`/api/health` 公开返回 `hermes.mode` / `openclaw.mode` 是否为 mock，为攻击者提供情报。

**文件**: `apps/web/src/app/api/health/route.ts`
**修复**: 未认证请求仅返回 `{ status, version, timestamp }`；ADMIN/OWNER 可查看 `adapters.mode`。
**引用**: AGENTS.md §6.3 主会话与 Sandbox

### 1.8 P2-8：CSP 允许 unsafe-eval / unsafe-inline

`apps/web/next.config.ts:70` 的 script-src 包含 `'unsafe-eval'` 与 `'unsafe-inline'`，削弱 XSS 防护。

**文件**: `apps/web/next.config.ts:70`
**修复**: 生产环境移除 `unsafe-eval`（仅 dev HMR 需要），保留 `unsafe-inline`（Next.js 内联脚本依赖）。通过 `process.env.NODE_ENV === "development"` 条件判断。
**引用**: 安全加固

### 1.9 P2-9：/api/intel/skill-test 废弃路由未清理

旧路由仅做 301 重定向，无 production 403 守卫；AGENTS.md §9.5 文档路径与实际活跃路径不一致。

**文件**: `apps/web/src/app/api/intel/skill-test/[skillId]/route.ts`（已删除）
**修复**: 删除废弃路由文件及空目录。活跃路由位于 `/api/intelligence/skill-test/[skillId]`（已有 production 403 守卫）。
**注意**: AGENTS.md §9.5 文档仍记录旧路径 `/api/intel/skill-test`，因 AGENTS.md §4.2 禁止 AI 自动修改，需 Workspace ADMIN 人工同步为 `/api/intelligence/skill-test`。

---

## 3. 验收标准

- [x] P2-1：cancel 产生 ExecutionEvent（`run.cancelled`）+ workflowRunId 顶层关联
- [x] P2-2：connectors POST 二阶段审计（pending → success/failed）
- [x] P2-3：deactivate 二阶段审计（与 activate 对称）
- [x] P2-4：runtime approvals decide 使用 withRBAC + §6.5 跨人防御
- [x] P2-5：AuditLog.workspaceId 无 DB 默认值 + 运行时 guard
- [x] P2-6：sandbox enableMock 显式参数化（INTEL_ENABLE_MOCK）
- [x] P2-7：health 不公开 mock 状态（仅 ADMIN 可见）
- [x] P2-8：CSP 生产环境移除 unsafe-eval
- [x] P2-9：废弃路由删除（AGENTS.md §9.5 路径漂移待人工同步）

---

## 4. 测试验证

- `runtime-engine.test.ts`：35 tests passed（含 cancel 新增 ExecutionEvent）
- `runtime-approval-binding.test.ts`：21 tests passed
- `m8-process-restart-simulation.test.ts`：9 tests passed
- 总计 65 tests passed，0 failures

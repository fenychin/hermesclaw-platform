# ISSUE-2026-07-08-012: P1 治理闭环与分层越界缺口

> **严重度**: P1（高风险）
> **状态**: Open
> **发现日期**: 2026-07-08
> **发现阶段**: MVP 上线前总审计
> **报告人**: AI Assistant（总审计工程师）
> **归属模块**: 多个 API route 与服务
> **违反契约**: AGENTS.md §3.1、§3.2、§3.4、§3.5、§4.3、§4.5.1、§2.1、§2.3

---

## 1. 问题描述

本 Issue 汇总 8 个 P1 级治理闭环与分层越界问题：

### 1.1 P1-1：wizard-create 假闭环

`agent-wizard-service.ts` 构造完整 TaskEnvelope 但 `workflowRunId` 为占位符 `wizard-${taskId}-pending`，未创建 WorkflowRun/StepRun/ExecutionEvent/ActionReceipt，`executionSummary` 返回 `null`。

**文件**: `apps/web/src/lib/server/agent-wizard-service.ts:129-143,299-311`
**违反**: §3.1、§3.2、§3.4

### 1.2 P1-2：workflow-runs/[id]/complete 缺 ExecutionEvent + 归属校验缺失

路由注释自称 OpenClaw 回调，但由 `withRBAC("MEMBER")` 调用；写入了 `workflow.run.completed` AuditLog 但未发射 `run.completed` ExecutionEvent；任何 MEMBER 可标记任意 run 完成。

**文件**: `apps/web/src/app/api/workflow-runs/[id]/complete/route.ts:1-86`
**违反**: §3.1、§3.2、§6.1

### 1.3 P1-3：rollbacks 缺 ExecutionEvent/ApprovalCheckpoint 实体

`executeRollback` 服务实现了事务恢复与二次确认，但未发射 ExecutionEvent（如 `rollback.triggered`），未创建 ApprovalCheckpoint 实体。回滚属 critical 级高危操作，应走完整审批检查点流程。

**文件**: `apps/web/src/app/api/rollbacks/route.ts:12-21`、`apps/web/src/lib/server/rollback.ts`
**违反**: §3.1、§4.5.1、§3.5

### 1.4 P1-4：connectors/[id]/setup 高风险无 ApprovalCheckpoint 实体

L3/L4 高风险连接器 setup 仅将 `status` 设为 `pending_approval`，未创建 ApprovalCheckpoint 实体。审批流无法在 `/api/approvals` 列表中查询，无 24h 过期机制。

**文件**: `apps/web/src/app/api/connectors/[id]/setup/route.ts:142-184`
**违反**: §3.1、§3.5、§6.2

### 1.5 P1-5：harness/proposals/[id]/rollback 绕过 writeAuditLog

该路由回滚成功后直接调用 `prisma.auditLog.create` 写入 `harness.rollback.executed`，绕过了 `writeAuditLog` 工具，导致无 traceId、无 workflowRunId 顶层字段、无 riskLevel/automationLevel。

**文件**: `apps/web/src/app/api/harness/proposals/[id]/rollback/route.ts:97-114`
**违反**: §3.5 v3.28、§4.5.1

### 1.6 P1-6：workflow-run-starter 硬编码 policySnapshotVersion

`startAgentWorkflowRun` 在 `opts.actionType` 分支中硬编码 `policySnapshotVersion: "1.0.0"`，未查询 DB 中实际 active 快照版本；`createApprovalCheckpoint` 调用被 `try {} catch {}` 完全吞错。

**文件**: `apps/web/src/lib/server/workflow-run-starter.ts:59,74,13`
**违反**: §3.3、§3.5 v3.11、§4.3.1

### 1.7 P1-7：compilePackManifest 在 Hermes 域承担 Industry Pack 资产编译

`POST /api/industry-packs` 路由直接读取文件系统、解析 YAML、构造 IndustryPackManifest，本质上是 Industry Pack SDK 的资产编译职责，侵入 Hermes 核心代码。

**文件**: `apps/web/src/app/api/industry-packs/route.ts:49-204`
**违反**: §2.3、§1.2、§2.1

### 1.8 P1-8：runtime-engine callAgent 自愈逻辑绕过治理闭环

`runtime-engine.ts` 的 `callAgent` 在 agentId 缺失时自动匹配第一个 active agent，agent 不存在时自动从行业包加载并 upsert 创建，技能不存在时自动 upsert 创建。这些自愈逻辑绕过 Proposal → Approval → Canary 流程，且硬编码 `'foreign-trade'` 作为兜底 industryId。

**文件**: `apps/web/src/lib/server/workflow/runtime-engine.ts:119-186,206,230`
**违反**: §2.1、§2.3、§4.3、§4.2、§1.2

---

## 2. 修复方案（建议）

1. **P1-1**: wizard-create 要么创建真实 WorkflowRun，要么不构造 TaskEnvelope；若保留 TaskEnvelope，必须补齐下游闭环或明确标注为"草稿意图"而非执行契约。
2. **P1-2**: 补 `run.completed` ExecutionEvent；增加调用方与 run 的 workspaceId 归属校验。
3. **P1-3**: 回滚服务发射 `rollback.triggered` ExecutionEvent；手动触发时创建 ApprovalCheckpoint。
4. **P1-4**: connectors setup 对 L3/L4 创建 ApprovalCheckpoint，写 `approval.requested` 审计。
5. **P1-5**: 改用 `writeAuditLog` / `createAuditEntry` 工具，透传 traceId 与 workflowRunId。
6. **P1-6**: 通过 `getWorkspaceActivePolicySnapshotVersion` 获取真实 policySnapshotVersion；移除空的 catch 块。
7. **P1-7**: 将 `compilePackManifest` 迁移至 `@hermesclaw/industry-pack-sdk`，路由层仅调用 SDK。
8. **P1-8**: 移除运行时自动创建 agent/skill 的自愈逻辑，改为报错；industryId 从上下文派生。

---

## 3. 验收标准

- [ ] P1-1：wizard-create 要么补齐闭环，要么移除 TaskEnvelope 构造
- [ ] P1-2：complete 路由发射 `run.completed` ExecutionEvent 并校验归属
- [ ] P1-3：rollback 产生 ExecutionEvent 与 ApprovalCheckpoint
- [ ] P1-4：connector setup 高风险路径创建 ApprovalCheckpoint
- [ ] P1-5：harness proposals rollback 使用标准审计工具并透传 traceId/workflowRunId
- [ ] P1-6：policySnapshotVersion 来自真实 active snapshot
- [ ] P1-7：industry-packs 路由不再直接读取文件系统构造 manifest
- [ ] P1-8：runtime-engine 不再自动创建 agent/skill，industryId 不硬编码

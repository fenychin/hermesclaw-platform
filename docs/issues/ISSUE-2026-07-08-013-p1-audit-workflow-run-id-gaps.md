# ISSUE-2026-07-08-013: P1 审计日志 workflowRunId 顶层字段缺失

> **严重度**: P1（高风险）
> **状态**: Open
> **发现日期**: 2026-07-08
> **发现阶段**: MVP 上线前总审计（治理与契约一致性扫描）
> **报告人**: AI Assistant（总审计工程师）
> **归属模块**: `apps/web/src/lib/server/canary.ts`、`apps/web/src/lib/server/harness-snapshot.ts`、`apps/web/src/lib/server/rollback.ts`
> **违反契约**: AGENTS.md §3.5 v3.28 四层日志链顶层关联约定

---

## 1. 问题描述

### 1.1 现象

canary.ts、snapshot.ts、rollback.ts 三处核心治理服务的 `writeAuditLog` 调用均未透传 `workflowRunId` 顶层字段，导致 AuditLog 表 `workflowRunId` 列为 NULL，多租户证据关联断链。

### 1.2 证据

```ts
// canary.ts:208-217 / 327-335 / 390-398 / 472-481
// 4 处 writeAuditLog 均未传 workflowRunId

// harness-snapshot.ts:296-304 / 445-453
// 2 处 writeAuditLog 均未传 workflowRunId

// rollback.ts:173-182 / 578-588 / 632-642
// 3 处 writeAuditLog 均未传 workflowRunId
```

### 1.3 影响

- 无法通过 `workflowRunId` 查询 Canary/Snapshot/Rollback 的完整审计链。
- `@@index([workflowRunId])` 索引失效。
- 违反 AGENTS.md §3.5 v3.28 四层日志链顶层关联约定。

---

## 2. 根因分析

### 2.1 代码位置

- `apps/web/src/lib/server/canary.ts`
- `apps/web/src/lib/server/harness-snapshot.ts`
- `apps/web/src/lib/server/rollback.ts`

### 2.2 缺失点

这些服务的函数入参未接收/透传 `workflowRunId`，或 caller 未从上下文提取 `workflowRunId`。

---

## 3. 违反的契约条款

### AGENTS.md §3.5 v3.28

> `workflowRunId` 必须作为 `writeAuditLog` 及 `createAuditEntry` 的**顶层字段**直接进行参数传递和库字段映射，严禁仅将其隐藏在 `contextSnapshot` JSON 字典中，从而防范多租户证据关联断链。

---

## 4. 修复方案（建议）

### 4.1 方案 A：函数签名透传 workflowRunId（推荐）

1. `startCanary` / `captureSnapshot` / `markSnapshotAsRestoredTo` / `executeRollback` 入参新增 `workflowRunId`。
2. 所有内部 `writeAuditLog` 调用透传该字段。
3. Caller 从 `ApprovalCheckpoint.workflowRunId`、WorkflowRun 记录或 TaskEnvelope 中提取并传入。

### 4.2 修复范围估计

- `apps/web/src/lib/server/canary.ts`
- `apps/web/src/lib/server/harness-snapshot.ts`
- `apps/web/src/lib/server/rollback.ts`
- 所有 caller（route handlers / schedulers）
- 相关测试

---

## 5. 验收标准

- [ ] canary.ts 4 处审计写入均包含顶层 `workflowRunId`
- [ ] harness-snapshot.ts 2 处审计写入均包含顶层 `workflowRunId`
- [ ] rollback.ts 3 处审计写入均包含顶层 `workflowRunId`
- [ ] 相关测试断言 `workflowRunId` 非空

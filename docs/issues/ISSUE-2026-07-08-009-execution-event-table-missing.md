# ISSUE-2026-07-08-009: ExecutionEvent 物理表缺失

> **严重度**: P0（阻断上线）
> **状态**: Open
> **发现日期**: 2026-07-08
> **发现阶段**: MVP 上线前总审计（治理与契约一致性扫描）
> **报告人**: AI Assistant（总审计工程师）
> **归属模块**: `prisma/schema.prisma`、`apps/web/src/lib/server/workflow-run-starter.ts`
> **违反契约**: AGENTS.md §3.2 任务真相与执行真相、§3.3 必备字段最小集

---

## 1. 问题描述

### 1.1 现象

`prisma/schema.prisma` 中全文搜索 `ExecutionEvent` / `executionEvent` 均 No matches found，Prisma 数据库 schema 中根本没有 ExecutionEvent 模型。但运行时代码使用防御性可选链调用 `(prisma as any).executionEvent?.create?.({...})` 写入 ExecutionEvent 记录，由于表不存在，该调用静默失败并被 try/catch 吞掉（仅 `console.warn`）。

### 1.2 证据

```ts
// apps/web/src/lib/server/workflow-run-starter.ts:234-254
try {
  await (prisma as any).executionEvent?.create?.({
    data: { ... }
  });
} catch (e) {
  console.warn("...", e);
}
```

### 1.3 影响

- OpenClaw 是 Execution Truth Source 的契约在数据库层面无法物理兑现。
- 执行事件未落库，仅存在于运行时内存。
- 多租户场景下无法通过 `workflowRunId` 索引执行事件链。

---

## 2. 根因分析

### 2.1 代码位置

- `prisma/schema.prisma`（缺失 model）
- `apps/web/src/lib/server/workflow-run-starter.ts:234-254`

### 2.2 缺失点

1. Prisma schema 未定义 ExecutionEvent 模型。
2. 运行时代码用 `(prisma as any).executionEvent?.create?.()` 防御性写入，静默失败。

---

## 3. 违反的契约条款

### AGENTS.md §3.2

> OpenClaw 是 Execution Truth Source：动作是否执行、执行到哪一步、设备 / 连接器在线状态。

### AGENTS.md §3.3

> 所有 `ExecutionEvent` 至少必须包含：eventId、taskId、workflowRunId、runtimeId、eventType、status、timestamp、payload、version。

---

## 4. 修复方案（建议）

### 4.1 方案 A：补齐 ExecutionEvent 模型（推荐）

1. 在 `prisma/schema.prisma` 新增 `model ExecutionEvent`，包含 §3.3 必备字段：
   - `id` / `eventId` / `taskId` / `workflowRunId` / `runtimeId`
   - `eventType` / `status` / `timestamp` / `payload` / `version`
   - `workspaceId`（多租户隔离）
   - `connectorId?` / `deviceId?` / `receiptHash?`
2. 添加索引：`@@index([workflowRunId])`、`@@index([workspaceId, workflowRunId])`、`@@index([eventType, status])`
3. 执行 `prisma db push` 同步 schema。
4. 将 `(prisma as any).executionEvent?.create?.()` 改为强类型 `prisma.executionEvent.create()`。
5. 写入失败时抛错并记录 AuditLog，而非静默吞掉。

### 4.2 修复范围估计

- `prisma/schema.prisma`
- `apps/web/src/lib/server/workflow-run-starter.ts`
- `packages/event-contracts/src/execution-event.ts`（确认字段对齐）
- 所有写入 ExecutionEvent 的调用点
- 相关测试

---

## 5. 严重度评估

| 维度 | 评估 |
|---|---|
| 功能影响 | 高（执行事件物理持久化缺失） |
| 审计风险 | 极高（执行真相无法追溯） |
| 合规风险 | 极高（§3.2、§3.3） |
| 紧急度 | 极高（P0 阻断上线） |

---

## 6. 关联

- **发现来源**: MVP 上线前总审计 §C.11
- **相关契约**: AGENTS.md §3.2、§3.3
- **相关代码**: `prisma/schema.prisma`、`apps/web/src/lib/server/workflow-run-starter.ts:234-254`

---

## 7. 验收标准

- [ ] `prisma/schema.prisma` 存在 `model ExecutionEvent`
- [ ] DB 中存在 `ExecutionEvent` 表
- [ ] 写入代码使用强类型 `prisma.executionEvent.create()`
- [ ] 写入失败抛错并记录 AuditLog
- [ ] 可通过 `workflowRunId` 查询到完整 ExecutionEvent 链

# ISSUE-2026-07-08-007: workflow-runs/[id]/execute 无审计/审批校验/归属校验

> **严重度**: P0（阻断上线）
> **状态**: Open
> **发现日期**: 2026-07-08
> **发现阶段**: MVP 上线前总审计（系统闭环清单扫描）
> **报告人**: AI Assistant（总审计工程师）
> **归属模块**: `apps/web/src/app/api/workflow-runs/[id]/execute/route.ts`
> **违反契约**: AGENTS.md §6.2 审计必备、§3.5 审批引擎补充约定、§6.1 RBAC 与租户边界、§3.5 v3.11 Fast-fail 契约

---

## 1. 问题描述

### 1.1 现象

`POST /api/workflow-runs/[id]/execute` 整个 handler 仅 9 行：
```ts
export const POST = withRBAC("MEMBER", async (req, ctx) => {
  const { id } = await req.json();
  executeWorkflowRun(id, ctx.workspaceId).catch(() => {});
  return NextResponse.json({ ok: true });
});
```

- 未写 `task.dispatch` AuditLog
- 未校验该 workflowRun 是否属于当前 workspaceId
- 未校验该 run 是否存在待审批的 ApprovalCheckpoint
- `.catch(() => {})` 静默吞掉所有错误

### 1.2 证据

```ts
// apps/web/src/app/api/workflow-runs/[id]/execute/route.ts:5-14
export const POST = withRBAC("MEMBER", async (req, ctx) => {
  const { id } = await req.json();
  executeWorkflowRun(id, ctx.workspaceId).catch(() => {});
  return NextResponse.json({ ok: true });
});
```

### 1.3 影响

- 审批门禁可被绕过，pending_approval 的 run 可被直接执行。
- 潜在跨租户执行风险。
- 审计完全缺失，无法追踪任务分发。

---

## 2. 根因分析

### 2.1 代码位置

- `apps/web/src/app/api/workflow-runs/[id]/execute/route.ts:5-14`

### 2.2 缺失点

该路由被设计为"触发执行"的轻量入口，但未接入审批、审计、归属校验。

---

## 3. 违反的契约条款

### AGENTS.md §6.2

> `task.dispatch` 必须记录在 AuditLog 中。

### AGENTS.md §3.5

> 高危动作必须经审批检查点放行。

### AGENTS.md §6.1

> 不允许通过行业包或连接器绕过 Workspace 边界修改他人数据。

### AGENTS.md §3.5 v3.11

> 执行 Runtime 在接收到权限阻断或人工拒绝等硬错误时，必须立刻跳过常规容错重试机制（Fast-fail），立即终止执行并抛出错误。

---

## 4. 修复方案（建议）

### 4.1 方案 A：补齐治理门禁（推荐）

1. 校验 `workflowRun.workspaceId === ctx.workspaceId`，否则 403。
2. 查询该 run 是否存在 `pending` 状态的 ApprovalCheckpoint，存在则拒绝执行并返回 403。
3. 写入 `task.dispatch` AuditLog，包含 workflowRunId、taskId、actor、workspaceId。
4. 移除 `.catch(() => {})`，错误必须显式返回或记录后返回 500。

### 4.2 修复范围估计

- `apps/web/src/app/api/workflow-runs/[id]/execute/route.ts`
- 相关测试

---

## 5. 严重度评估

| 维度 | 评估 |
|---|---|
| 功能影响 | 高（工作流执行触发） |
| 安全风险 | 极高（绕过审批 + 跨租户风险） |
| 合规风险 | 极高（§6.2、§3.5、§6.1、§3.5 v3.11） |
| 紧急度 | 极高（P0 阻断上线） |

---

## 6. 关联

- **发现来源**: MVP 上线前总审计 §C.11
- **相关契约**: AGENTS.md §6.2、§3.5、§6.1、§3.5 v3.11
- **相关代码**: `apps/web/src/app/api/workflow-runs/[id]/execute/route.ts`

---

## 7. 验收标准

- [ ] 缺失 `task.dispatch` AuditLog 被补上
- [ ] 非本 workspace 的 run 执行返回 403
- [ ] 存在 pending ApprovalCheckpoint 的 run 执行返回 403
- [ ] 执行错误不再被静默吞掉

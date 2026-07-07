# ISSUE-2026-07-07-001: selectModel() 审计日志 workflowRunId 顶层字段缺失

> **严重度**: Medium
> **状态**: Open
> **发现日期**: 2026-07-07
> **发现阶段**: 子任务3 全链路 HTTP 验证（Session/Memory/Skills 契约修复）
> **报告人**: AI Assistant（子任务3 E2E 验证）
> **归属模块**: `apps/web/src/lib/server/llm-provider.ts` → `selectModel()`
> **违反契约**: AGENTS.md §3.5 四层日志链顶层关联约定

---

## 1. 问题描述

### 1.1 现象

在子任务3 全链路 HTTP 验证中，执行 `executeSkillNode` 后查询 AuditLog，发现 `selectModel()` 路由审计日志的 `workflowRunId` 顶层字段为 `null`，导致无法通过 `workflowRunId` 将模型路由决策与所属 WorkflowRun 关联起来。

### 1.2 证据

E2E 验证脚本 `apps/web/scripts/e2e-audit-trace.ts` 查询结果（最近 5 条 AuditLog）：

```
1. [model.route]
   id: cmr20z8ia0000jov0t3g421nf
   workspaceId: default
   workflowRunId: (null)          ← ❌ 缺失
   targetType: model
   targetId: deepseek-chat
   detail: 模型路由：deepseek-chat
   createdAt: 2026-07-07T15:39:xx

2. [skill.draft.trigger]
   workflowRunId: e2e-draft-run-xxxx  ← ✅ 存在（子任务3 修复）
   ...

3. [approval.requested]
   workflowRunId: e2e-draft-run-xxxx  ← ✅ 存在（子任务3 修复）
   ...
```

### 1.3 影响

- **审计追溯断裂**：无法通过 `workflowRunId` 查询某次 WorkflowRun 的模型路由决策链路，违反 §3.5"四层日志链顶层关联约定"
- **Canary 评估盲区**：Canary 灰度评估如需关联模型路由决策与执行结果，无法通过 `workflowRunId` 串联
- **合规审计风险**：模型路由属于 §6.2 必备审计动作（`model.route`），顶层字段缺失影响合规追责

---

## 2. 根因分析

### 2.1 代码位置

`selectModel()` 函数位于 `apps/web/src/lib/server/llm-provider.ts`，内部调用 `writeAuditLog` 写入 `model.route` 审计日志。

### 2.2 缺失点

`selectModel()` 的函数签名未接收 `workflowRunId` 参数，因此 `writeAuditLog` 调用时无法传递该字段。

### 2.3 调用链

```
executeSkillNode (skill-executor.ts)
  └─ selectModel() (llm-provider.ts)
       └─ writeAuditLog({ action: 'model.route', ... })  ← 缺少 workflowRunId
```

`skill-executor.ts` 持有 `ctx.runId`（即 workflowRunId），但未传递给 `selectModel()`。

---

## 3. 违反的契约条款

### AGENTS.md §3.5 四层日志链顶层关联约定（2026-06-25 v3.28.00-dev）

> `workflowRunId` 必须作为 `writeAuditLog` 及 `createAuditEntry` 的**顶层字段**直接进行参数传递和库字段映射，严禁仅将其隐藏在 `contextSnapshot` JSON 字典中，从而防范多租户证据关联断链。

### AGENTS.md §6.2 审计必备

> 以下行为必须记录在 AuditLog 中：`model.route` / 高危模型变更

---

## 4. 修复方案（建议）

### 4.1 方案A：扩展 selectModel() 签名（推荐）

1. `selectModel()` 函数签名新增可选参数 `opts?: { workflowRunId?: string }`
2. 内部 `writeAuditLog` 调用传递 `workflowRunId: opts?.workflowRunId`
3. 所有调用点（`skill-executor.ts`、`dag-runner.ts` 等）传递 `ctx.runId`

### 4.2 方案B：通过 AsyncLocalStorage 隐式传递（不推荐）

使用 Node.js `AsyncLocalStorage` 在 WorkflowRun 执行上下文中隐式注入 `workflowRunId`，`writeAuditLog` 自动读取。

**不推荐原因**：隐式传递增加调试难度，且与 AGENTS.md"显式顶层字段"的契约精神不符。

### 4.3 修复范围估计

- `llm-provider.ts`：修改 `selectModel()` 签名 + `writeAuditLog` 调用
- `skill-executor.ts`：调用 `selectModel()` 时传递 `ctx.runId`
- `dag-runner.ts`：如有调用 `selectModel()` 需同步修改
- 单元测试：补充 `workflowRunId` 顶层字段断言

---

## 5. 严重度评估

**Medium** — 不阻断主链路，但影响审计完整性与合规追责能力。

| 维度 | 评估 |
|---|---|
| 功能影响 | 无（模型路由功能正常） |
| 审计完整性 | 中（model.route 无法关联 WorkflowRun） |
| 合规风险 | 中（§3.5 / §6.2 契约违反） |
| 紧急度 | 中（不阻断当前功能，但应在下次合规审计前修复） |

---

## 6. 关联

- **发现来源**: 子任务3 全链路 HTTP 验证（`apps/web/scripts/e2e-audit-trace.ts`）
- **相关契约**: AGENTS.md §3.5、§6.2
- **相关代码**: `apps/web/src/lib/server/llm-provider.ts`、`apps/web/src/lib/server/workflow/skill-executor.ts`
- **相关测试**: `apps/web/src/lib/server/__tests__/skill-chain.e2e.test.ts`（已记录此问题为已知缺口）

---

## 7. 验收标准

- [ ] `selectModel()` 签名支持接收 `workflowRunId`
- [ ] 所有调用点传递 `ctx.runId`
- [ ] `writeAuditLog` 调用时 `workflowRunId` 作为顶层字段
- [ ] 单元测试覆盖：`model.route` 审计日志的 `workflowRunId` 非空
- [ ] E2E 验证：通过 `workflowRunId` 可查询到完整链路审计（session.opened → memory.recall → model.route → skill.execute → skill.draft.trigger）

# ISSUE-2026-07-08-006: chat/route.ts 直接调用连接器绕过 ConnectorLease 治理

> **严重度**: P0（阻断上线）
> **状态**: Open
> **发现日期**: 2026-07-08
> **发现阶段**: MVP 上线前总审计（分层违规扫描）
> **报告人**: AI Assistant（总审计工程师）
> **归属模块**: `apps/web/src/app/api/chat/route.ts`
> **违反契约**: AGENTS.md §3.1 ConnectorLease、§3.4 幂等与补偿、§3.5 v3.28 连接器预执行审计约定、§6.2 审计必备

---

## 1. 问题描述

### 1.1 现象

`POST /api/chat` 路由直接 import 并调用 `fetchGitHubRepoContents`、`fetchGitHubRawFallback`、`fetchExternalUrl`、`searchDuckDuckGo` 等连接器函数，完全绕过 ConnectorLease 治理机制：
- 未创建 ConnectorLease
- 未校验 `checkAutomationGate`
- 未生成 `connector.execute` 预审计事件
- 未生成 ActionReceipt
- 未关联 workflowRunId

### 1.2 证据

```ts
// apps/web/src/app/api/chat/route.ts:16
import { fetchGitHubRepoContents, fetchGitHubRawFallback, fetchExternalUrl, searchDuckDuckGo } from "@/lib/server/connectors/github-connector";

// apps/web/src/app/api/chat/route.ts:199-261
// 直接调用 fetchGitHubRepoContents / fetchGitHubRawFallback / fetchExternalUrl

// apps/web/src/app/api/chat/route.ts:279-300,316
// 直接调用 fetchExternalUrl / searchDuckDuckGo
```

### 1.3 影响

- 前端聊天路由直接穿透到执行层，Hermes 控制层被绕过。
- 外部 IO 操作无任何治理约束，无审计、无租约、无回执。
- 是三域分层最严重的违规。

---

## 2. 根因分析

### 2.1 代码位置

- `apps/web/src/app/api/chat/route.ts:16`
- `apps/web/src/app/api/chat/route.ts:199-261`
- `apps/web/src/app/api/chat/route.ts:279-300`
- `apps/web/src/app/api/chat/route.ts:316`

### 2.2 缺失点

chat 路由为实现 RAG / 联网搜索能力，直接调用连接器函数，未接入 ConnectorLease 与 ActionReceipt 体系。

---

## 3. 违反的契约条款

### AGENTS.md §3.1

> 核心契约对象包括 `ConnectorLease`（连接器使用租约）。

### AGENTS.md §3.4

> 所有动作必须具备幂等键（`idempotencyKey`）。所有对外写操作的连接器必须返回清晰的 `receipt` 或错误码。

### AGENTS.md §3.5 v3.28

> 所有物理写操作连接器在实际发起 IO 发送前，必须预先向系统注册 `connector.execute` 预审计事件。

### AGENTS.md §6.2

> `connector.execute`（高危写操作）必须记录在 AuditLog 中。

---

## 4. 修复方案（建议）

### 4.1 方案 A：接入 ConnectorLease 流程（推荐）

将外部 IO 调用改为通过标准 ConnectorLease 流程：
1. 创建 lease（含 idempotencyKey、policySnapshotVersion）
2. 注册 `connector.execute` 预审计
3. 调用连接器函数
4. `storeReceipt` 持久化 ActionReceipt
5. 更新审计为 success/failed

### 4.2 方案 B：临时关闭外部 IO（保底）

在方案 A 实施前，先移除 chat 路由中的 `fetchGitHubRepoContents`、`fetchExternalUrl`、`searchDuckDuckGo` 调用，仅保留纯 LLM 对话能力。

### 4.3 修复范围估计

- `apps/web/src/app/api/chat/route.ts`
- `apps/web/src/lib/server/connectors/github-connector.ts`
- `apps/web/src/lib/server/connectors.ts`（lease 工具）
- 新增/更新测试覆盖

---

## 5. 严重度评估

| 维度 | 评估 |
|---|---|
| 功能影响 | 中（外部搜索/RAG 能力） |
| 安全风险 | 极高（绕过所有治理门禁） |
| 合规风险 | 极高（§3.1、§3.4、§3.5、§6.2） |
| 紧急度 | 极高（P0 阻断上线） |

---

## 6. 关联

- **发现来源**: MVP 上线前总审计 §C.11
- **相关契约**: AGENTS.md §3.1、§3.4、§3.5 v3.28、§6.2
- **相关代码**: `apps/web/src/app/api/chat/route.ts`

---

## 7. 验收标准

- [ ] chat 路由不再直接调用连接器函数
- [ ] 所有外部 IO 通过 ConnectorLease 流程
- [ ] 每次外部 IO 生成 `connector.execute` 预审计
- [ ] 每次外部 IO 生成 ActionReceipt
- [ ] 关联 workflowRunId / taskId

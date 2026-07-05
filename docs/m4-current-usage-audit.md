# M4 Current Usage Audit — Session 现状盘点报告

> 阶段：M4 前置任务（任务1）  
> 生成日期：2026-07-05  
> 状态：已完成（只读盘点，未修改代码）  
> 用途：作为任务 2–6 的字段设计、回填、校验的唯一事实依据

---

## 1. 摘要

本报告对 HermesClaw 仓库中所有与 "Session" 相关的代码实体进行了完整盘点，覆盖：

- **4 个 Prisma 持久化模型**（OrchestrationSession、LiveBrowserSession、WorkflowRun.sessionId、RuntimeLease）
- **3 个前端 Zustand Store**（useSessionStore、useAgentConfigStore、useSessionContextStore）
- **2 个 packages 接口层**（hermes-runtime-pool ports、openclaw-adapter types/browser）
- **12 个后端读/写代码位置**（orchestrator.ts、execute-search-task.ts、5 个 API Route 等）

按照 **认知类字段 / 投递类字段 / 纯 UI 展示字段 / 边界模糊字段** 四类完成分类，标注了 **3 个边界模糊字段** 需要拆分处理。

---

## 2. 现有 Prisma 持久化实体盘点

### 2.1 OrchestrationSession（Hermes 认知层）

**文件位置**：[prisma/schema.prisma:939-964](prisma/schema.prisma#L939-L964)

| 字段名 | Prisma 类型 | 业务含义 | 归属分类 |
|--------|------------|----------|---------|
| `id` | String @id @default(cuid()) | 物理主键 | — |
| `sessionId` | String @unique | 业务会话 ID | 认知 |
| `workspaceId` | String | 租户隔离 | 认知 |
| `workflowRunId` | String | 关联 WorkflowRun | ⚠️ 边界模糊（见 §3） |
| `orchestratorAgentId` | String | 编排主导 Agent | 认知 |
| `subAgentIds` | String @default("[]") | JSON：参与协同的 Sub-Agent 列表 | 认知 |
| `mode` | String @default("sequential") | sequential/parallel/conditional/human-in-loop | 认知 |
| `status` | String @default("initializing") | initializing/running/waiting-human/completed/failed/cancelled | 认知 |
| `goal` | String | 会话总目标 | 认知 |
| `inputContext` | Json @default("{}") | 输入上下文快照 | 认知 |
| `mergedOutput` | Json? | 合并后的输出结果 | 认知 |
| `startedAt` | DateTime @default(now()) | 开始时间 | 认知 |
| `completedAt` | DateTime? | 完成时间 | 认知 |
| `failedAt` | DateTime? | 失败时间 | 认知 |
| `failureReason` | String? | 失败原因 | 认知 |
| `humanInterventionReason` | String? | 人工介入原因 | 认知 |
| `createdBy` | String @default("system") | 创建者 | 认知 |
| `createdAt` | DateTime @default(now()) | 创建时间 | 认知 |
| `updatedAt` | DateTime @updatedAt | 更新时间 | 认知 |

**写入方（生产代码）**：
- [orchestrator.ts:200](apps/web/src/lib/server/orchestrator.ts#L200)：`prisma.orchestrationSession.create` — 创建编排会话
- [orchestrator.ts:458](apps/web/src/lib/server/orchestrator.ts#L458)：`prisma.orchestrationSession.update` — 更新 status = 'running'
- [orchestrator.ts:571](apps/web/src/lib/server/orchestrator.ts#L571)：`prisma.orchestrationSession.update` — 更新 status = 'waiting-human'
- [orchestrator.ts:598](apps/web/src/lib/server/orchestrator.ts#L598)：`prisma.orchestrationSession.update` — 终态更新（completed/failed）
- [orchestrator.ts:658](apps/web/src/lib/server/orchestrator.ts#L658)：`prisma.orchestrationSession.update` — 超时写 failed
- [orchestrator.ts:703](apps/web/src/lib/server/orchestrator.ts#L703)：`prisma.orchestrationSession.update` — 人工拒绝→cancelled
- [orchestrator.ts:725](apps/web/src/lib/server/orchestrator.ts#L725)：`prisma.orchestrationSession.update` — 人工批准→running
- [orchestrator.ts:774](apps/web/src/lib/server/orchestrator.ts#L774)：`prisma.orchestrationSession.update` — 恢复后完成

**读取方**：
- [orchestrator.ts:261](apps/web/src/lib/server/orchestrator.ts#L261)：`findUnique` — dispatchSubAgentTask 前校验
- [orchestrator.ts:579](apps/web/src/lib/server/orchestrator.ts#L579)：`findUnique` — human-in-loop 查询状态
- [orchestrator.ts:690](apps/web/src/lib/server/orchestrator.ts#L690)：`findUnique` — resume 查询
- [orchestrator.ts:802](apps/web/src/lib/server/orchestrator.ts#L802)：`findFirst` — getOrchestrationSession API
- [api/orchestration/[sessionId]/route.ts](apps/web/src/app/api/orchestration/%5BsessionId%5D/route.ts)：API GET

**关联表（受迁移影响）**：
- `SubAgentTask`：`sessionId` 外键关联 `OrchestrationSession.sessionId`
- `AgentMessage`：`sessionId` 引用 `OrchestrationSession.sessionId`
- `WorkflowRun`：`sessionId` 字段指向 `OrchestrationSession.sessionId`

---

### 2.2 LiveBrowserSession（OpenClaw 投递层）

**文件位置**：[prisma/schema.prisma:1938-1971](prisma/schema.prisma#L1938-L1971)

| 字段名 | Prisma 类型 | 业务含义 | 归属分类 |
|--------|------------|----------|---------|
| `id` | String @id @default(cuid()) | 物理主键 | — |
| `sessionId` | String @unique | 业务会话 ID | 投递 |
| `profileId` | String | 关联 BrowserProfile | 投递 |
| `workspaceId` | String | 租户隔离 | 投递 |
| `userId` | String | 发起用户 | 投递 |
| `workflowRunId` | String? | 关联 WorkflowRun | ⚠️ 边界模糊（见 §3） |
| `taskId` | String? | 关联任务 | ⚠️ 边界模糊（见 §3） |
| `status` | String @default("starting") | starting/running/idle/stopping/stopped/expired/failed | 投递 |
| `engineStack` | String @default("playwright-stealth+patchright") | 浏览器引擎栈 | 投递（纯浏览器） |
| `proxyUrl` | String? | 代理 URL | 投递（纯浏览器） |
| `startedAt` | DateTime @default(now()) | 开始时间 | 投递 |
| `lastHeartbeatAt` | DateTime @default(now()) | 最后心跳 | 投递 |
| `expiresAt` | DateTime | 过期时间 | 投递 |
| `stoppedAt` | DateTime? | 停止时间 | 投递 |
| `stopReason` | String? | 停止原因 | 投递 |
| `lastUrl` | String? | 最近 URL | 投递 |
| `lastError` | String? | 最近错误 | 投递 |
| `createdAt` | DateTime @default(now()) | 创建时间 | 投递 |
| `updatedAt` | DateTime @updatedAt | 更新时间 | 投递 |

**写入方**：
- [api/browser/profiles/[id]/session/route.ts:84](apps/web/src/app/api/browser/profiles/%5Bid%5D/session/route.ts#L84)：`prisma.liveBrowserSession.create` — 创建浏览器会话
- [api/browser/profiles/[id]/stop/route.ts:75](apps/web/src/app/api/browser/profiles/%5Bid%5D/stop/route.ts#L75)：`prisma.liveBrowserSession.update` — 停止会话

**读取方**：
- [execute-search-task.ts:359](apps/web/src/lib/server/search/execute-search-task.ts#L359)：`findMany` — 收集活跃 Proxy URL 池
- [stop/route.ts:40](apps/web/src/app/api/browser/profiles/%5Bid%5D/stop/route.ts#L40)：`findFirst` — 查询待停止会话

**关联表（受迁移影响）**：
- `BrowserProfile`：反向关系 `sessions LiveBrowserSession[]`

---

### 2.3 WorkflowRun.sessionId（现有桥接字段）

**文件位置**：[prisma/schema.prisma:845](prisma/schema.prisma#L845)

```
sessionId String? // 关联 OrchestrationSession（可选）
```

**写入方**：
- [orchestrator.ts:218-223](apps/web/src/lib/server/orchestrator.ts#L218-L223)：创建 OrchestrationSession 后同步更新 `WorkflowRun.sessionId`
- [runtime-engine.ts:498](apps/web/src/lib/server/workflow/runtime-engine.ts#L498)：`sessionId: input.sessionId || null`

**读取方**（按 `WorkflowRun.sessionId` 查询的场景）：
- 通过 `sessionId` 反向查找关联的 WorkflowRun（目前无显式调用，但可通过 Prisma API 隐式查询）

---

### 2.4 RuntimeLease（M2/M3 产出，关联新表）

**文件位置**：[prisma/schema.prisma:1633-1653](prisma/schema.prisma#L1633-L1653)

关键字段：`leaseId`, `runtimeId`, `workspaceId`, `taskId`, `workflowRunId`, `leaseMode`, `status`, `grantedAt`, `expiresAt`

> **注意**：RuntimeLease 当前不持有 `sessionId`。M0 方案设想 HermesCognitiveSession 通过 `runtimeLeaseId` 关联 RuntimeLease，但需要确认：一个认知会话是否可能持有多个租约？如果是，一对多关系需要调整设计。

---

## 3. 字段四类划分

### 3.1 认知类字段

这些字段属于 Hermes Control Kernel 的职责范围，应迁移到 `HermesCognitiveSession`：

| 来源表 | 字段 | 说明 |
|--------|------|------|
| OrchestrationSession | `sessionId` → `cognitiveSessionId` | 业务主键（建议重命名以区分域） |
| OrchestrationSession | `workspaceId` | 租户隔离（必须） |
| OrchestrationSession | `orchestratorAgentId` | 主导 Agent（认知层持有） |
| OrchestrationSession | `subAgentIds` | 参与协同的 Agent 列表 |
| OrchestrationSession | `mode` | 编排模式 |
| OrchestrationSession | `status` | 会话状态（需对齐 HermesCognitiveSession 状态枚举） |
| OrchestrationSession | `goal` | 会话目标 |
| OrchestrationSession | `inputContext` | 输入上下文快照 |
| OrchestrationSession | `mergedOutput` | 合并输出 |
| OrchestrationSession | `startedAt` | 开始时间 |
| OrchestrationSession | `completedAt` | 完成时间 |
| OrchestrationSession | `failedAt` → `endedAt` | 结束时间（统一为一个字段） |
| OrchestrationSession | `failureReason` | 失败原因 |
| OrchestrationSession | `humanInterventionReason` | 人工介入原因 |
| OrchestrationSession | `createdBy` | 创建者 |
| — | `runtimeLeaseId` | **新增**：关联 RuntimeLease（M0 方案指定） |
| — | `memoryRefs` | **新增**：引用的 Memory ID 列表（M0 方案指定） |
| — | `policySnapshotVersion` | **新增**：策略快照版本（M0 方案指定） |

**不迁移到 HermesCognitiveSession 的 OrchestrationSession 字段**：
- `workflowRunId`：归 WorkflowSession 管理（见 §3.4）

### 3.2 投递类字段

这些字段属于 OpenClaw Execution Runtime 的职责范围，应迁移到 `OpenClawDeliverySession`：

| 来源表 | 字段 | 说明 |
|--------|------|------|
| LiveBrowserSession | `sessionId` → `deliverySessionId` | 业务主键（建议重命名） |
| LiveBrowserSession | `workspaceId` | 租户隔离 |
| LiveBrowserSession | `userId` | 发起用户（投递层需知道谁发起的） |
| LiveBrowserSession | `profileId` | 关联 BrowserProfile（浏览器特有） |
| LiveBrowserSession | `status` | 投递状态 |
| LiveBrowserSession | `engineStack` | 浏览器特有：引擎栈 |
| LiveBrowserSession | `proxyUrl` | 浏览器特有：代理 URL |
| LiveBrowserSession | `startedAt` | 开始时间 |
| LiveBrowserSession | `lastHeartbeatAt` | 最后心跳 |
| LiveBrowserSession | `expiresAt` | 过期时间 |
| LiveBrowserSession | `stoppedAt` → `closedAt` | 关闭时间 |
| LiveBrowserSession | `stopReason` | 关闭原因 |
| LiveBrowserSession | `lastUrl` | 浏览器特有：最近页面 |
| LiveBrowserSession | `lastError` | 最近错误 |
| — | `runtimeId` | **新增**：持有该会话的 RuntimeInstance（M0 方案指定） |
| — | `leaseId` | **新增**：关联 RuntimeLease（M0 方案指定） |
| — | `channelType` | **新增**：渠道类型枚举（M0 方案指定，目前只有 browser，未来扩展 whatsapp/email 等） |
| — | `connectorIds` | **新增**：已授权连接器 ID 列表（M0 方案指定） |

**⚠️ LiveBrowserSession 与通用 OpenClawDeliverySession 的关系**：

当前仓库只有浏览器一个投递渠道，`LiveBrowserSession` 的浏览器特有字段（engineStack、proxyUrl、profileId、lastUrl）占了一半。迁移策略建议：

- **方案 A（推荐）**：`OpenClawDeliverySession` 作为基础表（通用通道字段），`LiveBrowserSession` 保留为浏览器专属扩展表，通过 `deliverySessionId` 外键 1:1 关联。
- **方案 B**：将浏览器特有字段以 JSON 列（`channelMetadata`）存入 `OpenClawDeliverySession`，避免多表 JOIN。
- **当前选择**：M0 方案偏向方案 B（单表 + JSON），但需在 schema 设计阶段最终决定。

### 3.3 纯 UI 展示字段

这些字段存在于前端 Zustand Store 中，不参与持久化迁移：

| Store | 字段 | 说明 |
|-------|------|------|
| `useSessionStore` | `sessionId` | 当前 UI 激活的会话 ID（不持久化） |
| `useSessionStore` | `messages` | 对话消息列表（从 API 拉取，不持久化） |
| `useSessionStore` | `executionEvents` | WebSocket 实时事件流（不持久化） |
| `useSessionStore` | `isStreaming` | 流式状态标志（不持久化） |
| `useAgentConfigStore` | `availableAgents` | 可选 Agent 列表（从 /api/agents 拉取） |
| `useAgentConfigStore` | `selectedAgentId` | 当前选中的 Agent ID |
| `useAgentConfigStore` | `loading` / `error` | 加载状态 |
| `useSessionContextStore` | `context` | SessionContext 契约对象（从 /api/sessions 拉取） |
| `useSessionContextStore` | `loading` / `error` | 加载状态 |

> **结论**：前端 3 个 Store 均为纯 UI 状态容器，不参与本次持久化迁移。但需确认 `useSessionStore.sessionId` 迁移后对应的是 `cognitiveSessionId` 还是 `workflowSessionId`（M0 §3 阶段 5 提到 "前端路由增加 kind 参数"）。

### 3.4 ⚠️ 边界模糊字段（需拆分处理）

以下字段在认知层和投递层之间被交叉读取，属于 AGENTS.md 禁止的"认知/投递边界模糊"：

| # | 字段 | 当前存储位置 | 谁在读 | 谁在写 | 问题 | 拆分建议 |
|---|------|------------|--------|--------|------|---------|
| 1 | `OrchestrationSession.workflowRunId` | 认知层 | orchestrator.ts、SubAgentTask 查询、AgentMessage 查询 | orchestrator.ts create 时写入 | 认知会话持有 workflowRunId 是合理的（WorkflowSession 作为桥接），但反过来 `WorkflowRun.sessionId` 指向 `OrchestrationSession.sessionId` 也合理——这是双向引用，迁三表后应统一为 WorkflowSession 单向管理 | `WorkflowSession.workflowRunId` 作为唯一外键持有方，HermesCognitiveSession 通过 `orchestrationSessionId` 被引用，不反向持 workflowRunId（或保留为冗余只读副本） |
| 2 | `LiveBrowserSession.workflowRunId` | 投递层 | execute-search-task.ts 收集活跃会话代理池 | session/route.ts POST 创建时由 UI 传入 | 投递会话不应该持有 workflowRunId——修改应通过 WorkflowSession 桥接 | 从 OpenClawDeliverySession 中移除 `workflowRunId`，改为 `WorkflowSession.deliverySessionIds` 数组持有关联 |
| 3 | `LiveBrowserSession.taskId` | 投递层 | execute-search-task.ts、session route | session/route.ts 创建时传入 | 与 #2 同理，投递层不应直接持有业务任务 ID | 从 OpenClawDeliverySession 中移除 `taskId`，业务关联归 WorkflowSession 管理 |

**处理策略**：
- 边界模糊字段 #1：现有数据保留在旧表（OrchestrationSession）不变，新表 `WorkflowSession` 持有 `workflowRunId` 唯一索引，`HermesCognitiveSession` 通过 `WorkflowSession` 间接关联，不直接持有 `workflowRunId`（但回填脚本需要从旧 OrchestrationSession.workflowRunId 读取以建立关联）
- 边界模糊字段 #2/#3：`LiveBrowserSession` 的 `workflowRunId` 和 `taskId` 在回填时复制到 `WorkflowSession` 的关联逻辑中，不再在新投递表中保留

---

## 4. 现有代码读写路径汇总

### 4.1 后端写入路径（7 处）

| # | 文件 | 行号 | 操作 | 影响模型 |
|---|------|------|------|---------|
| 1 | orchestrator.ts | 200 | `orchestrationSession.create` | OrchestrationSession |
| 2 | orchestrator.ts | 218 | `workflowRun.update({ sessionId })` | WorkflowRun |
| 3 | orchestrator.ts | 458,571,598,658,703,725,774 | `orchestrationSession.update` (×7) | OrchestrationSession |
| 4 | browser/profiles/[id]/session/route.ts | 84 | `liveBrowserSession.create` | LiveBrowserSession |
| 5 | browser/profiles/[id]/stop/route.ts | 75 | `liveBrowserSession.update` | LiveBrowserSession |
| 6 | runtime-engine.ts | 498 | `workflowRun.update({ sessionId })` | WorkflowRun |
| 7 | search/execute-search-task.ts | 63-72 | `searchTask.update` | SearchTask（不直接写 session） |

### 4.2 后端读取路径（6 处）

| # | 文件 | 行号 | 操作 | 涉及模型 |
|---|------|------|------|---------|
| 1 | orchestrator.ts | 179-196 | `agent.findUnique` → 校验 Agent 存在 | Agent（间接） |
| 2 | orchestrator.ts | 261,579,690,802 | `orchestrationSession.findUnique/findFirst` (×4) | OrchestrationSession |
| 3 | api/orchestration/[sessionId]/route.ts | 10 | `getOrchestrationSession` | OrchestrationSession |
| 4 | api/orchestration/[sessionId]/resume/route.ts | (by import) | `resumeOrchestrationSession` | OrchestrationSession |
| 5 | search/execute-search-task.ts | 359 | `liveBrowserSession.findMany` | LiveBrowserSession |
| 6 | browser/profiles/[id]/stop/route.ts | 40 | `liveBrowserSession.findFirst` | LiveBrowserSession |

### 4.3 前端读取路径（5 处）

| # | 文件 | 行号 | 操作 |
|---|------|------|------|
| 1 | hooks/useExecutionEvents.ts | 8,19 | `useSessionStore` 读 actions，写 event |
| 2 | components/workspace/WorkspaceSidebar.tsx | 14-16 | 同时使用 3 个 Store |
| 3 | components/workspace/AgentConfigDrawer.tsx | 24-27 | 使用 agentConfigStore |
| 4 | \_\_tests\_\_/store-boundaries.test.ts | 26 | `useAgentConfigStore.getState()` |
| 5 | hooks/useChat.ts / use-workflow-chat-bridge.ts | (间接) | 通过 API 拉取消息，不直接读 store |

---

## 5. M0 方案与现状的偏差分析

以下是对照 M0 方案发现的需要在继续之前解决的差异：

### 5.1 命名不一致

| M0 方案 | 现有代码 | 建议 |
|---------|---------|------|
| `cognitiveSessionId` | `OrchestrationSession.sessionId` | 新表统一用 `cognitiveSessionId`，回填时从 `sessionId` 映射 |
| `deliverySessionId` | `LiveBrowserSession.sessionId` | 新表统一用 `deliverySessionId`，回填时从 `sessionId` 映射 |
| `workflowSessionId` | 无对应 | 新表独立生成，不与现有 `WorkflowRun.id` 混用 |

### 5.2 RuntimeLease → Session 链路断裂

M0 方案在 `HermesCognitiveSession` 中包含 `runtimeLeaseId` 字段，但当前的 `RuntimeLease` 模型（M2/M3 产出）**不持有 `sessionId`**，只有 `taskId` + `workflowRunId`。

**建议**：
- 在 `RuntimeLease` 中新增 `sessionId` 可空字段（Migration 5 补）
- `HermesCognitiveSession.runtimeLeaseId` 先定义为可空，回填时为空，后续运行中由 Runtime Pool 的 invoke 流程写入

### 5.3 LiveBrowserSession 的独特性

`LiveBrowserSession` 有 7 个浏览器特有字段（engineStack、proxyUrl、profileId、lastUrl、lastError、stopReason、expiresAt），而 M0 的 `OpenClawDeliverySession` 是一个通用投递会话模型，不包含这些。

**建议**：采用"基础表 + channelMetadata JSON"模式（方案 B）：
- `OpenClawDeliverySession.channelMetadata`: Json — 存储渠道特有元数据（浏览器：engineStack、proxyUrl、profileId 等）
- `LiveBrowserSession` 保留为表，但将其生命周期管理委托给 `OpenClawDeliverySession`
- 短期（M4 阶段）：仅新建 `OpenClawDeliverySession`，`LiveBrowserSession` 不变，通过回填脚本建立关联

### 5.4 WorkflowSession.deliverySessionIds 关系建模

M0 方案说 "可以是一对多关系表或数组"。基于项目现有惯例（`subAgentIds` 用 JSON 数组，`RuntimeLease` 用独立表），建议：

- `WorkflowSession.deliverySessionIds`：使用 JSON 数组（与 `subAgentIds` 风格一致）
- 同时建立 `WorkflowSession → OpenClawDeliverySession` 的反向引用（在 OpenClawDeliverySession 中加 `workflowSessionId` 可空字段）

---

## 6. 关联模型迁移影响分析

以下模型在迁移后需要更新引用（不在本阶段执行，先记录供后续阶段参考）：

| 模型 | 关联字段 | 当前指向 | 迁移后指向 | 风险等级 |
|------|---------|---------|-----------|---------|
| `SubAgentTask` | `sessionId` | `OrchestrationSession.sessionId` | `HermesCognitiveSession.cognitiveSessionId` | 中等：需要改 FK（migration 需 drop + recreate 约束） |
| `AgentMessage` | `sessionId` | `OrchestrationSession.sessionId` | `HermesCognitiveSession.cognitiveSessionId` | 中等：同上 |
| `WorkflowRun` | `sessionId` | `OrchestrationSession.sessionId` | `WorkflowSession.workflowSessionId` | 低：可变更为 WorkflowSession 关联 |
| `BrowserProfile` | `sessions LiveBrowserSession[]` | Prisma 反向关系 | 不变（LiveBrowserSession 保留） | 无 |

---

## 7. 验收检查清单

在进入任务 2（Prisma schema 设计）前，确认以下各项：

- [x] 四个 Prisma 持久化实体完整列出，字段逐项核对
- [x] 所有读/写代码位置已定位（文件路径 + 行号），无遗漏
- [x] 字段四类划分完成：认知 15 个、投递 14 个（含新增 4 个）、UI 9 个、边界模糊 3 个
- [x] 边界模糊字段给出拆分建议，标注风险
- [x] M0 方案与现状偏差已标注（命名、RuntimeLease 链路、LiveBrowserSession 特殊性、关系建模）
- [x] 前端 3 个 Store 确认为纯 UI 状态，不参与持久化迁移

---

## 8. 下一步行动

1. **任务 2**：基于本报告 §3 的分类结果设计 Prisma schema 三表
2. **任务 3**：基于本报告 §4 的读/写路径实现双写适配层
3. **任务 4**：基于本报告 §2 的字段映射编写回填脚本
4. **任务 5**：基于本报告 §3.4 的边界模糊字段拆分方案编写校验脚本
5. **任务 6**：基于本报告识别的风险点编写回滚方案

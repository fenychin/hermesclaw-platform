# M0 Session 三表拆分迁移计划

> 阶段：M0 契约冻结与迁移设计  
> 范围：Session 数据层重构（仅设计文档，不修改代码）  
> 依据：AGENTS.md §3.6 / §8.1、CLAUDE.md §12.2

---

## 1. 现有 sessionStore（brain store）职责分析

当前仓库中存在两类 `sessionStore` 概念，本章节分别说明。

### 1.1 前端 `useSessionStore`（apps/web/src/stores/session-store.ts）

| 字段名 | 类型 | 默认值 | 职责 |
|---|---|---|---|
| `sessionId` | `string \| null` | `null` | 当前激活的 UI 会话 ID |
| `messages` | `ChatMessage[]` | `[]` | 当前会话的对话消息列表（当前无写入方） |
| `executionEvents` | `ExecutionEvent[]` | `[]` | WebSocket 接收到的执行事件流 |
| `isStreaming` | `boolean` | `false` | 是否处于流式接收/执行中（当前无写入方） |

Actions：

- `setSession(sessionId)`：写入当前会话 ID。
- `appendEvent(event)`：追加一条 `ExecutionEvent`。
- `reset()`：清空会话 ID、消息、事件、流式标志。

调用位置：

- `apps/web/src/stores/index.ts:13` —— 集中导出。
- `apps/web/src/hooks/useExecutionEvents.ts:4` —— import store。
- `apps/web/src/hooks/useExecutionEvents.ts:8` —— 读取 `appendEvent` action。
- `apps/web/src/hooks/useExecutionEvents.ts:19` —— 将 WebSocket 收到的 `ExecutionEvent` 写入 store。

职责摘要：该 store 是前端 Brain 视图的纯 UI 状态容器，只持有当前会话 ID、会话级消息列表、通过 WebSocket 接收的 `ExecutionEvent` 流，以及一个流式状态标志。它没有持久化职责，禁止混入 `AgentPolicy` 等后端策略对象。

### 1.2 后端 / 测试中的 `sessionStore` 命名

- `apps/web/src/lib/server/__tests__/orchestrator.test.ts:19` —— Mock Prisma `orchestrationSession` 的内存存储，变量名为 `sessionStore`，仅测试 fixture，不进入生产。
- `apps/web/src/__tests__/store-boundaries.test.ts:95` —— `forbiddenStores = ["sessionStore", "agentConfigStore", "sessionContextStore"]`，用于校验 `/brain` 页面不引入前端会话 store。

> 说明：后端测试中的 `sessionStore` 与前端 UI store 同名但本质不同，迁移设计中不将其作为数据真相源处理。

### 1.3 当前后端与 Session 相关的持久化实体

| 模型 | 作用域 | 当前职责 |
|---|---|---|
| `OrchestrationSession` | Hermes 控制内核 | 多智能体编排会话，持有 `workflowRunId`、`subAgentIds`、`goal`、`inputContext` 等 |
| `SubAgentTask` | Hermes 控制内核 | 编排会话内的子任务 |
| `AgentMessage` | Hermes 控制内核 | 子 Agent 之间消息 |
| `Conversation` / `ConversationMessage` | 前端聊天 | 普通聊天历史 |
| `LiveBrowserSession` | OpenClaw | 浏览器实时会话 |

当前问题：UI 会话、Hermes 认知会话、OpenClaw 投递会话、Workflow 业务会话混在同一命名空间，职责边界不清晰。

---

## 2. 目标三表设计

按 AGENTS.md §3.6 与 CLAUDE.md §12.2，将 Session 拆分为四张表（含 UI Session 不持久化）：

### 2.1 表关系总览

```
UI Session（前端内存，不持久化）
  ↓ 通过 leaseId / sessionId 关联
HermesCognitiveSession（Hermes Runtime 专属）
  ↓ 通过 workflowRunId 关联
WorkflowSession（业务级封装）
  ↓ 通过 deliverySessionId 关联
OpenClawDeliverySession（OpenClaw Runtime 专属）
```

### 2.2 HermesCognitiveSession

| 字段 | 类型 | 说明 |
|---|---|---|
| `id` | String @id @default(cuid()) | 物理主键 |
| `cognitiveSessionId` | String @unique | 业务会话 ID |
| `workspaceId` | String | 租户隔离 |
| `workflowRunId` | String? | 关联 WorkflowRun（可选） |
| `orchestrationSessionId` | String? | 关联 OrchestrationSession（可选） |
| `agentId` | String? | 主导 Agent |
| `userId` | String? | 发起用户 |
| `goal` | String? | 会话目标 |
| `contextSnapshot` | Json | 认知上下文快照（策略、记忆引用、意图） |
| `memoryRefs` | Json | 引用的 Memory ID 列表 |
| `policySnapshotVersion` | String | 策略快照版本 |
| `status` | String | initializing \| active \| paused \| completed \| failed |
| `startedAt` | DateTime | 开始时间 |
| `endedAt` | DateTime? | 结束时间 |
| `createdAt` | DateTime | 创建时间 |
| `updatedAt` | DateTime | 更新时间 |

设计原则：

- 只保存认知上下文（意图、目标、记忆引用、策略快照）。
- 不保存渠道信息、设备 ID、连接器配置等执行通道细节。
- `contextSnapshot` 中禁止出现明文凭据。

### 2.3 OpenClawDeliverySession

| 字段 | 类型 | 说明 |
|---|---|---|
| `id` | String @id @default(cuid()) | 物理主键 |
| `deliverySessionId` | String @unique | 投递会话 ID |
| `workspaceId` | String | 租户隔离 |
| `runtimeId` | String | 持有该会话的 RuntimeInstance |
| `leaseId` | String | 关联 RuntimeLease |
| `channelType` | String? | 渠道类型（web / whatsapp / email / ...） |
| `channelId` | String? | 渠道标识 |
| `deviceId` | String? | 设备标识（本地/移动端节点） |
| `connectorIds` | Json | 已授权连接器 ID 列表 |
| `presenceStatus` | String | online \| offline \| away |
| `lastHeartbeatAt` | DateTime | 最后心跳 |
| `status` | String | opening \| active \| closing \| closed |
| `openedAt` | DateTime | 开启时间 |
| `closedAt` | DateTime? | 关闭时间 |
| `createdAt` | DateTime | 创建时间 |
| `updatedAt` | DateTime | 更新时间 |

设计原则：

- 只保存执行通道与设备上下文。
- 不保存认知目标、策略快照、记忆内容等 Hermes 内部上下文。
- 通过 `leaseId` 与 Runtime Pool 关联，确保执行在授权窗口内进行。

### 2.4 WorkflowSession

| 字段 | 类型 | 说明 |
|---|---|---|
| `id` | String @id @default(cuid()) | 物理主键 |
| `workflowSessionId` | String @unique | 业务会话 ID |
| `workspaceId` | String | 租户隔离 |
| `workflowRunId` | String @unique | 关联 WorkflowRun |
| `cognitiveSessionId` | String? | 关联 HermesCognitiveSession |
| `deliverySessionId` | String? | 关联 OpenClawDeliverySession |
| `taskId` | String? | 触发该 Workflow 的任务 ID |
| `industryId` | String? | 行业包 ID |
| `status` | String | pending \| running \| waiting \| completed \| failed \| cancelled |
| `startedAt` | DateTime | 开始时间 |
| `completedAt` | DateTime? | 完成时间 |
| `createdAt` | DateTime | 创建时间 |
| `updatedAt` | DateTime | 更新时间 |

设计原则：

- 作为业务级封装，串联认知会话与投递会话。
- 不直接持有认知上下文或渠道细节，仅持有 ID 引用。
- 与 `WorkflowRun` 1:1，但职责不同：`WorkflowRun` 记录执行轨迹，`WorkflowSession` 记录会话边界。

---

## 3. 迁移步骤

### 阶段 0：M0（当前阶段）

- 仅产出设计文档与 schema 草案。
- 不创建表、不修改现有 store、不跑 migration。
- 冻结三表字段与关系，等待架构评审签署。

### 阶段 1：新表创建（M1 开头）

1. 在 `prisma/schema.prisma` 中新增 `HermesCognitiveSession`、`OpenClawDeliverySession`、`WorkflowSession` 三个 model。
2. 建立外键与索引：
   - `@@index([workspaceId])`
   - `@@index([workspaceId, status])`
   - `@@index([workspaceId, workflowRunId])`
   - `@@index([workspaceId, cognitiveSessionId])`（WorkflowSession）
   - `@@index([workspaceId, deliverySessionId])`（WorkflowSession）
3. 运行 `prisma migrate dev --name add_session_triad`。
4. 生成 Prisma Client 并重启 dev server。

### 阶段 2：双写过渡期

1. 新建 `session-bridge.ts` 适配层，所有创建/更新会话的逻辑统一走该层。
2. 写路径：
   - 创建 `WorkflowRun` 时同步创建 `WorkflowSession`。
   - 创建 `OrchestrationSession` 时同步创建 `HermesCognitiveSession`。
   - OpenClaw Runtime 接受 `sessionAction: open` 时同步创建 `OpenClawDeliverySession`。
3. 读路径：
   - 新页面/Hook 优先读三表。
   - 旧页面继续读 `OrchestrationSession` / `Conversation`。

过渡期至少保留 2 个 sprint，期间每日跑数据一致性校验 job。

### 阶段 3：存量数据回填

1. 编写回填脚本 `scripts/backfill-sessions.ts`：
   - 遍历所有 `WorkflowRun`，为每条创建 `WorkflowSession`。
   - 遍历所有 `OrchestrationSession`，为每条创建 `HermesCognitiveSession`。
   - 遍历所有 `LiveBrowserSession`，为每条创建 `OpenClawDeliverySession`（channelType = browser）。
2. 回填脚本必须：
   - 按 workspaceId 分批执行。
   - 记录失败行到 `SessionMigrationLog`。
   - 写 AuditLog `session.migration.backfill`。
3. 在 staging 环境全量跑通后，再到 production 灰度执行。

### 阶段 4：旧字段废弃

| 时间 | 动作 |
|---|---|
| M1 + 0w | 新表上线，双写开始 |
| M1 + 2w | 回填完成，一致性校验通过 |
| M1 + 4w | 旧读路径切换为新表，旧表字段标记 `@deprecated` |
| M1 + 8w | 删除旧表冗余字段（需再次 migration） |

> 前端 `useSessionStore` 不持久化，本次迁移不涉及；但需确认其 `sessionId` 与新 `cognitiveSessionId` / `workflowSessionId` 的映射关系在前端初始化时明确。

---

## 4. 风险清单

| # | 风险场景 | 影响 | 应对方案 |
|---|---|---|---|
| 1 | 双写期间新表写入成功、旧表写入失败，导致查询结果不一致 | 会话状态展示错误 | 所有写操作使用同一 Prisma 事务；失败时回滚并告警；次日跑一致性校验 job 修复 |
| 2 | 回填脚本将历史 `OrchestrationSession.status` 映射到 `HermesCognitiveSession.status` 时语义偏差 | 历史会话状态错误 | 回填前在 staging 按状态抽样 100 条人工核对；状态映射规则写入代码注释与文档 |
| 3 | `WorkflowSession.workflowRunId` 与现有 `WorkflowRun` 1:1 关系，但历史上存在同一 WorkflowRun 被多次创建会话的情况 | 唯一约束冲突 | 回填脚本先按 `workflowRunId` 去重，冲突行写入 `SessionMigrationLog` 人工处理 |
| 4 | OpenClaw Runtime 在旧 lease 逻辑中未生成 `deliverySessionId`，导致投递会话无法关联 | OpenClaw 执行轨迹断链 | 对无 `deliverySessionId` 的历史记录生成占位 ID；新 lease 流程强制要求 `deliverySessionId` |
| 5 | 前端 `useSessionStore.sessionId` 同时被当作 cognitive / delivery / workflow session ID 使用，拆分后路由/链接失效 | 页面 404 或数据错配 | 前端路由增加 `kind` 参数（如 `?kind=cognitive`）；初始化 API 返回明确的 `cognitiveSessionId`、`deliverySessionId`、`workflowSessionId` |
| 6 | 多租户隔离遗漏：新表查询未带 `workspaceId` | 数据越权 | 所有查询强制带 `workspaceId`；CRON/后台任务使用 `workspaceId` 分批；新增集成测试校验 |
| 7 | 迁移期间 Capability-Runtime 绑定查询依赖旧会话表 | Runtime Pool 调度异常 | M1 开头同时上线 `RuntimeBinding` 表与查询适配层，确保 Capability Registry 不依赖旧表 |

---

## 5. 验收标准

- [ ] 三表 schema 通过 Prisma validate。
- [ ] 三表字段与 AGENTS.md §3.6 边界原则一致（认知/投递/业务分离）。
- [ ] 回填脚本在 staging 全量通过，一致性校验 100% 通过。
- [ ] 双写期间无 P0/P1 级会话相关 bug。
- [ ] 旧字段废弃前完成所有前端/后端读路径切换。

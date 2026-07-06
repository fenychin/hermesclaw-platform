# HermesClaw《Capability/Session/Runtime 边界表》与《Hermes Runtime Pool 运行时契约》

版本：v0.2（v0.1-draft → v0.2 路径示例已根据实际实现回填校准；本次修订不改变代码）  
状态：供架构评审  
适用范围：HermesClaw 基于 Hermes Control Kernel、OpenClaw Execution Runtime、Industry Pack Layer 的生产化集成设计。[file:33][file:32][file:31]

## 1. 文档目的

本文档用于冻结 HermesClaw 在接入 Hermes Agent、OpenClaw 与 LLM Provider 时的三个关键边界：

1. Capability 边界：谁拥有能力、谁负责执行、谁负责治理。  
2. Session 边界：哪些 session 属于认知层、投递层、编排层、UI 投影层。  
3. Runtime 边界：多租户生产环境中，Hermes Runtime Pool 如何提供隔离、调度、回收、审计与降级能力。  

该划分直接继承现有三域原则：Hermes 负责意图解析、任务定义、工作流编排、策略、评估与审批治理；OpenClaw 负责连接器调用、动作执行、ExecutionEvent 与 ActionReceipt；Industry Pack 负责行业模板、知识、技能与 KPI schema，禁止反向侵入内核或执行层。[file:33][file:32][file:31]

## 2. 设计原则

- 单一真相源：Task 定义、Policy Snapshot、Approval 状态、Proposal 生命周期必须以 Hermes 为真相源。[file:32][file:33]
- 执行可追溯：所有外部动作必须通过 OpenClaw 或其兼容执行适配层产出 ExecutionEvent 与 ActionReceipt，不允许无回执假执行。[file:33][file:31]
- 前端只消费平台语义：前端页面不直接面向 Hermes/OpenClaw 原生 API，而是消费 HermesClaw 领域 API 与 UI Projection。[file:33][file:32]
- 多租户隔离优先：Hermes MCP/stdIO 形态不适合作为共享进程直接服务多租户，必须增加 Runtime Pool 做实例隔离、资源管控与租约治理。[web:13][web:27]
- 能力版本化：所有外部能力必须进入 Capability Registry，以 semver、健康状态、租约、灰度和回滚信息纳入治理。[file:33][file:32]

## 3. Capability 边界表

### 3.1 一级能力边界

| Capability 域 | 所属层 | 真相源 | 主要职责 | 禁止越界 | 前端可见投影 | 审计事件 |
| --- | --- | --- | --- |---|---|---|
| Intent Parsing | Hermes Control Kernel | Hermes | 将用户/系统输入转换为 TaskEnvelope | OpenClaw 直接定义 Task | Task 草稿、风险级别、automationLevel | `workflow.generate`, `task.dispatch`[file:33] |
| Workflow Orchestration | Hermes Control Kernel | Hermes | 生成/执行 WorkflowRun、StepRun、SubAgentTask | 前端手写执行 DAG 绕开 Hermes | workflow 图、当前步骤、失败节点 | `workflow.run.started/completed/failed`[file:33] |
| Policy & Approval | Hermes Control Kernel | Hermes | L1-L4 自动化边界、审批点、proposal/canary/rollback | OpenClaw 自行跳过审批执行高风险动作 | approval 状态、riskLevel、rollback 状态 | `approval.requested/granted/rejected`, `automation.level.change`[file:33] |
| Model Routing | Hermes Control Kernel | Hermes | 选择 LLM provider/model、策略与成本边界 | 前端直接指定底层模型绕开策略 | 当前模型、route 原因、成本摘要 | `model.route`[file:32][file:31] |
| Memory Orchestration | Hermes Control Kernel | Hermes | 长短期记忆、revision、检索编排 | OpenClaw 直接写核心记忆 | memory 命中、miss、revision | `memory.*`（建议新增）[file:31][file:33] |
| Channel / Connector Execution | OpenClaw Execution Runtime | OpenClaw | 渠道发送、工具执行、设备动作、connector 调用 | Hermes 直接执行外部动作 | 执行状态、connector 状态、receipt 完整度 | `connector.execute`, `artifact.created`, `email.sent`[file:33] |
| Session Delivery Routing | OpenClaw Execution Runtime | OpenClaw | 将消息/动作投递到目标 channel/device/thread | Hermes 直接维护平台投递线程 | channel 会话、presence、delivery status | `run.started`, `tool.call.*`, `session.*`[file:32] |
| Industry Templates | Industry Pack Layer | Industry Pack | 行业 agent 模板、workflow、skill、knowledge、KPI | 行业逻辑硬编码进 Hermes/OpenClaw | agent 模板、行业面板、KPI 指标 | `pack.install.*`, `industry.pack.activate/rollback`[file:33][file:31] |
| Capability Registry | Governance / Shared Runtime | HermesClaw | 外部能力注册、版本、健康度、兼容矩阵 | 直接在代码里硬编码 provider 能力 | capability 列表、健康状态、兼容版本 | `capability.registered/yanked/health.degraded`[file:33] |

### 3.2 二级能力归属明细

| 能力 | 推荐实现载体 | 所属域 | 写权限 | 读权限 | 审批点 | 回滚路径 |
| --- | --- | --- | --- |---|---|---|
| `TaskEnvelope` | `packages/event-contracts` | Hermes | Hermes only | 全域只读 | 创建高风险 task 前 | 取消 task / 重新生成 snapshot |
| `WorkflowRun` / `StepRun` | `workflowruntime-engine.ts` | Hermes | Hermes only | 前端、OpenClaw 只读 | L3/L4 step | run cancel / resume / rollback[ file:33 ] |
| `ExecutionEvent` | OpenClaw Runtime / Adapter | OpenClaw | OpenClaw only | Hermes/前端只读 | 无；但高风险动作前必须先有审批状态 | 事件标记 failed + compensation |
| `ActionReceipt` | Connector / OpenClaw | OpenClaw | OpenClaw only | Hermes/前端只读 | receipt 缺失时禁止闭环完成 | 补回执或标记 failure reason[ file:33 ] |
| `ExecutionSummary` | Runtime 汇总器 | OpenClaw 生成，Hermes 消费 | OpenClaw 汇总 | Hermes/前端只读 | 汇总前校验 receipt completeness | 重新汇总 |
| `CapabilityRegistration` | `capability-registry.ts` | HermesClaw Governance | 平台管理员 | 全域只读 | capability 激活/降级 | yank / deprecate / rollback[ file:33 ] |
| `ConnectorLease` | Runtime Pool / OpenClaw | OpenClaw + Governance | Runtime Manager | Hermes/前端只读 | 续租失败触发降级 | lease release / rebind |
| `MemoryRevision` | `memory-service.ts` | Hermes | Hermes only | 前端投影只读 | 敏感写入可审批 | revision rollback[ file:31 ] |
| `HarnessBundle` | Harness Runtime | Hermes | Hermes only | 前端、Industry Pack 只读 | proposal/canary | snapshot restore[ file:33 ] |
| `IndustryManifest` | Industry Pack Loader | Industry Pack | Pack Maintainer | Hermes/OpenClaw 只读 | pack activate | deactivate / previous version[ file:33 ][file:32] |

> **v0.2 补章说明**（基于 M11.1 复查发现）：§3.2 中 `ConnectorLease`（连接器层）与 §6.3.1 / §6.4.1 中 `RuntimeLeaseRequest` / `RuntimeLease`（Hermes Runtime Pool 层）属于**两个不同的对象**，分属 §3.2 二级能力表第 8 行与第 7 行。本文档此前未明确划清边界，造成文档字段与 `/api/connectors/[id]/leases` 实装字段对照时的混淆。§3.3 给出 ConnectorLease 路由契约（权威来源为 `apps/web/src/app/api/connectors/[id]/leases/route.ts`）；§6.3.1 / §6.4.1 仍为 RuntimeLeaseRequest 的契约权威。

### 3.3 ConnectorLease 路由契约（连接器层 / M11.1 v0.2）

#### 3.3.1 路径

| Method | 路径 | 用途 | RBAC |
| --- | --- | --- | --- |
| GET    | `/api/connectors/[id]/leases`           | 获取当前活跃租约（默认）；`?history=true` 拉历史列表 | VIEWER |
| POST   | `/api/connectors/[id]/leases`           | 申请新租约（高风险场景联动 ApprovalCheckpoint） | ADMIN |
| DELETE | `/api/connectors/[id]/leases`           | 吊销租约（`?confirm=true` 二次确认；可选 `?leaseId=xxx` 单租约） | ADMIN |

#### 3.3.2 POST 请求体（route.ts 实际接收）

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `taskId` | string | 否 | 关联任务 ID（路由层不强制） |
| `runtimeId` | string | 否 | 默认 `openclaw-runtime` |
| `scope` | string[] | 否 | 默认 `["read"]`；含 `write/send/create/modify/delete` 时需 `confirm=true` |
| `maxRiskLevel` | enum | 否 | 默认 `medium`；`high`/`critical` 触发审批联动 |
| `ttlMinutes` | number | 否 | 默认 60 |
| `confirm` | boolean | 否 | 默认 false；含写作用域时必须 true |
| `traceId` | string | 否 | 客户端透传；缺省时路由层生成 `trace_<uuid>` |
| `approvalSnapshotId` | string | 否 | 高风险场景由审批流写入；客户端可预填 |
| `policySnapshotVersion` | string | 否 | 默认 `"1.0.0"` |

**注**：§6.3.1 RuntimeLeaseRequest 中的 `capabilityKey` / `requiredVersion` / `leaseMode` / `resourceProfile` **不在本路由请求体**——它们属于 Hermes Runtime Pool 层（见 §6.3.1），与本路由分属不同对象。`leaseMode` 延后至 M12（见 §7.1 v0.2 校准附注）。

#### 3.3.3 POST 响应体（route.ts 实际返回）

```json
{
  "success": true,
  "data": {
    "lease": {
      "leaseId": "lease_<uuid>",
      "connectorId": "<id>",
      "workspaceId": "<workspaceId>",
      "taskId": "<taskId | undefined>",
      "runtimeId": "openclaw-runtime",
      "grantedAt": "<ISO datetime>",
      "expiresAt": "<ISO datetime>",
      "scope": ["read"],
      "maxRiskLevel": "medium",
      "status": "active | pending_approval",
      "version": "1.0.0",
      "traceId": "trace_<uuid>",
      "approvalSnapshotId": "<checkpointId | undefined>",
      "policySnapshotVersion": "1.0.0"
    },
    "auditTraceId": "trace_<uuid>"
  }
}
```

#### 3.3.4 状态机

| status | 进入条件 | 转移路径 |
|---|---|---|
| `active` | `maxRiskLevel ∈ {low, medium}` 直接颁发 | → `revoked`（DELETE）或 `expired`（TTL 到期） |
| `pending_approval` | `maxRiskLevel ∈ {high, critical}` 创建 ApprovalCheckpoint 后写入 | → `active`（审批 granted，approval.ts 联动） / → `expired`（审批过期） |

`reason` 字段（§6.4.1 RuntimeLease 响应中提到）**不在 ConnectorLease 响应**——ConnectorLease 失败原因通过 HTTP 4xx/5xx 错误体返回，不进 lease 自身字段。

## 4. Session 边界表

### 4.1 Session 分层定义

| Session 类型 | 定义 | 真相源 | 生命周期 | 持久化位置 | 是否多租户隔离 | 前端是否直接可编辑 |
| --- | --- | --- | --- |---|---|---|
| UI Session | 前端当前页面/面板/流式状态的投影缓存 | HermesClaw Web Store | 页面打开到页面销毁 | 浏览器内存 / Web store | 否，属用户会话态 | 是，但仅影响 UI |
| Hermes Cognitive Session | Hermes Agent 的认知会话，承载 prompt、memory、tool context、summary/compression | Hermes Runtime | 从 task/session 创建到显式关闭或超时回收 | 租户专属 Hermes runtime 存储 | 是 | 否 |
| OpenClaw Delivery Session | 面向 channel/device/thread 的投递与执行会话 | OpenClaw Runtime | 从 run 创建到执行结束/重试完成 | OpenClaw runtime state / connector state | 是 | 否 |
| Workflow Session | HermesClaw 对 WorkflowRun 的业务级封装 | Hermes | 与 WorkflowRun 同步 | 应用数据库 | 是 | 仅可取消/重试，不可任意改写 |
| Orchestration Session | 多 Agent 协同 session，承载 sub-agent、merge 策略与 session state | Hermes Orchestrator | 从 orchestration start 到 completed/failed/resumed | 应用数据库 | 是 | 否 |
| Approval Session / Checkpoint | 某一高风险动作的审批会话 | Governance | 从 requested 到 granted/rejected/expired | 应用数据库 | 是 | 仅审批，不可改业务内容 |
| Device Pairing Session | OpenClaw 节点/设备配对会话 | OpenClaw | 从 pairing 发起到确认或过期 | OpenClaw runtime / pairing store | 是 | 否 |

### 4.2 Session 映射关系

| 上游对象 | 下游对象 | 映射关系 | 说明 |
| --- | --- | --- | --- |
| UI Session | Workflow Session | 1:N | 一个页面会触发多个 workflow run |
| Workflow Session | Hermes Cognitive Session | 1:1 或 1:N | 复杂 workflow 可拆成多个 Hermes 会话 |
| Workflow Session | OpenClaw Delivery Session | 1:N | 一个 workflow 可能投递到多个 channel / connector |
| Orchestration Session | Hermes Cognitive Session | 1:N | 多个 sub-agent 各自拥有独立认知会话 |
| Approval Session | Workflow Session / OpenClaw Delivery Session | 1:1 | 审批点绑定到具体 step 或动作 |
| Device Pairing Session | OpenClaw Delivery Session | 1:N | 已配对设备可被多个 delivery session 使用 |

### 4.3 Session 边界规则

- UI Session 绝不是真相源，只是 projection；页面刷新、断流或 store reset 不应影响真实 WorkflowRun、Hermes Session 或 OpenClaw Runtime state。[file:33][file:32]
- Hermes Cognitive Session 不直接承载外部渠道投递状态；它负责认知与工具上下文，不负责 Telegram/Slack/Email 的 delivery 线程。[file:32][web:13]
- OpenClaw Delivery Session 不持有业务级 workflow 决策权；它只执行来自 Hermes 的任务与 step intent，并返回 ExecutionEvent/ActionReceipt。[file:33][file:31]
- 审批会话必须绑定 `taskId + workflowRunId + stepId/actionId`，禁止“口头审批”或无 trace 的 UI 快捷批准。[file:33]
- 多 Agent Orchestration Session 只能由 Hermes 创建和恢复，前端只能触发 start/resume/cancel，不可直改内部 sub-agent state。[file:33][file:31]

## 5. Runtime 边界表

| Runtime 组件 | 所属层 | 核心职责 | 输入 | 输出 | 禁止行为 |
| --- | --- | --- | --- |---|---|
| Hermes Runtime Instance | 外部 Provider Runtime | 单租户认知执行：prompt、memory、skills、MCP/stdIO | Session open, tool request, memory query | Cognitive result, interim state, session summary | 直接写 HermesClaw 主库业务对象 |
| Hermes Runtime Pool Manager | HermesClaw Runtime Governance | 创建/回收/隔离 Hermes 实例，分配资源与租约 | RuntimeLeaseRequest | RuntimeLease, health, reclaim event | 直接决策业务工作流 |
| OpenClaw Runtime Instance | 外部 Execution Runtime | 渠道、连接器、设备动作执行 | Delivery request | ExecutionEvent, ActionReceipt, ExecutionSummary | 定义 task/policy |
| Capability Provider Manager | HermesClaw Shared Runtime | 按 capability 选择 provider、版本、fallback | CapabilityRequest | Provider binding | 绕开 Capability Registry |
| Workflow Runtime Engine | Hermes | 解释和执行 WorkflowRun | TaskEnvelope, policy snapshot | Step transitions, orchestration intents | 直接发外部消息而不经执行层 |
| Audit / Receipt Store | Governance | 审计、回执、追踪与验证 | Events, receipts, approvals | audit records, trace | 修改原始 runtime 事实 |

## 6. Hermes Runtime Pool 运行时契约

### 6.1 目标

Hermes Runtime Pool 的目标不是替代 Hermes Agent，而是把 Hermes Agent 的单实例能力包装成**可多租户、可租约、可回收、可审计**的生产运行时，专门解决 MCP/stdIO 模式在企业场景下的实例隔离与资源控制问题。[web:13][file:33]

### 6.2 运行时对象模型

| 对象 | 说明 | 主键 | 关键字段 |
| --- | --- | --- | --- |
| `RuntimePool` | 某类 Hermes runtime 的资源池定义 | `poolId` | `providerType`, `version`, `maxInstances`, `cpuLimit`, `memoryLimit` |
| `RuntimeInstance` | 一个真实运行中的 Hermes 进程/容器实例 | `runtimeId` | `poolId`, `workspaceId`, `status`, `pid/containerId`, `startedAt`, `lastHeartbeatAt` |
| `RuntimeLease` | 某个 workflow/task 对 runtime 的独占或共享租约 | `leaseId` | `runtimeId`, `workspaceId`, `taskId`, `workflowRunId`, `expiresAt`, `leaseMode` |
| `RuntimeBinding` | Capability 到 runtime/provider 的解析结果 | `bindingId` | `capabilityKey`, `providerVersion`, `workspaceId`, `routingPolicy` |
| `RuntimeHeartbeat` | runtime 健康与资源上报 | `heartbeatId` | `runtimeId`, `cpuPct`, `memoryMb`, `fdCount`, `queueDepth`, `status` |
| `RuntimeIncident` | 熔断、超时、崩溃、隔离失败等事件 | `incidentId` | `runtimeId`, `severity`, `reason`, `openedAt`, `resolvedAt` |

### 6.3 输入契约

#### 6.3.1 RuntimeLeaseRequest

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `workspaceId` | string | 是 | 租户/工作区隔离主键 |
| `taskId` | string | 是 | 触发该 runtime 的任务 |
| `workflowRunId` | string | 是 | 所属工作流运行 |
| `capabilityKey` | string | 是 | 例如 `hermes.session`, `hermes.memory`, `hermes.skill` |
| `requiredVersion` | string | 否 | semver 范围 |
| `leaseMode` | enum | 是 | `exclusive` / `sticky` / `ephemeral` |
| `resourceProfile` | object | 是 | `cpu`, `memoryMb`, `timeoutSec`, `maxSessions` |
| `approvalSnapshotId` | string | 否 | 高风险运行时需要绑定审批快照 |
| `policySnapshotVersion` | string | 是 | 当前策略版本 |
| `traceId` | string | 是 | 全链路追踪 ID |

#### 6.3.2 RuntimeInvokeRequest

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `leaseId` | string | 是 | 先租后调 |
| `sessionAction` | enum | 是 | `open`, `resume`, `invoke`, `flush`, `close` |
| `sessionId` | string | 否 | 已有 Hermes Cognitive Session ID |
| `payload` | json | 是 | Prompt、memory query、skill invoke 等实际载荷 |
| `idempotencyKey` | string | 是 | 幂等控制 |
| `callbackTarget` | string | 否 | 事件/流式回调 |
| `deadlineMs` | number | 是 | 调用超时 |

### 6.4 输出契约

#### 6.4.1 RuntimeLease

| 字段 | 类型 | 说明 |
|---|---|---|
| `leaseId` | string | 租约 ID |
| `runtimeId` | string | 分配到的 runtime 实例 |
| `workspaceId` | string | 所属租户 |
| `leaseMode` | enum | 独占/粘性/短租 |
| `grantedAt` | datetime | 授权时间 |
| `expiresAt` | datetime | 到期时间 |
| `providerVersion` | string | Hermes provider 版本 |
| `status` | enum | `granted`, `queued`, `rejected`, `expired` |
| `reason` | string | 若非 granted，给出原因 |

#### 6.4.2 RuntimeInvokeResult

| 字段 | 类型 | 说明 |
|---|---|---|
| `runtimeId` | string | 实例 ID |
| `sessionId` | string | Hermes session ID |
| `status` | enum | `accepted`, `streaming`, `completed`, `failed` |
| `summaryRef` | string | 完成后汇总引用 |
| `eventStreamRef` | string | 流式事件引用 |
| `errorCode` | string | 失败码 |
| `errorMessage` | string | 失败说明 |

#### 6.4.3 RuntimeHeartbeatEvent

| 字段 | 类型 | 说明 |
|---|---|---|
| `runtimeId` | string | 实例 ID |
| `workspaceId` | string | 租户 |
| `status` | enum | `healthy`, `degraded`, `blocked`, `draining`, `dead` |
| `cpuPct` | number | CPU 使用率 |
| `memoryMb` | number | 内存使用 |
| `queueDepth` | number | 队列深度 |
| `activeSessionCount` | number | 当前活跃 session 数 |
| `lastProgressAt` | datetime | 最近一次进展时间 |
| `incidentOpen` | boolean | 是否存在未关闭故障 |

### 6.5 生命周期契约

| 阶段 | 触发条件 | Runtime Pool 行为 | 审计点 | 失败处理 |
| --- | --- | --- | --- |---|
| Provisioning | 收到 `RuntimeLeaseRequest` | 选择可用 pool，拉起或复用实例 | `runtime.lease.requested`（建议新增） | queue / reject |
| Binding | capability 与版本解析完成 | 生成 binding 与 lease | `capability.bound`（建议新增） | fallback / reject |
| Session Open | `sessionAction=open` | 创建 Hermes Cognitive Session | `runtime.session.opened`（建议新增） | 重试或回收实例 |
| Invoke | `sessionAction=invoke` | 执行 prompt/skill/memory request | `runtime.invoke.started/completed/failed`（建议新增） | 幂等重试 / circuit break |
| Drain | 超时、降级、扩容、灰度切换 | 实例进入 `draining`，拒绝新租约 | `runtime.draining`（建议新增） | 强制 close 残留 session |
| Reclaim | 租约到期或空闲超时 | 回收实例，清理临时卷/pipe/socket | `runtime.reclaimed`（建议新增） | 标记 incident |
| Incident | 崩溃/心跳丢失/隔离失败 | 打开 incident，触发报警与 fallback | `runtime.incident.opened`（建议新增） | 切换 fallback provider |

### 6.6 隔离与资源管控契约

| 维度 | 约束 |
|---|---|
| 租户隔离 | Hermes Runtime Instance 默认按 `workspaceId` 独占；禁止不同 workspace 共用同一持久认知实例。 |
| 进程隔离 | 生产环境必须使用容器或等价沙箱边界，不允许在主 Web 进程内直接 spawn 长驻 Hermes 子进程。 |
| 文件隔离 | 每实例独立工作目录、socket、临时卷、日志目录、session DB。 |
| 密钥隔离 | 凭据通过 secret mount / env injection 注入实例，实例结束后销毁；禁止落盘到共享目录。 |
| 资源配额 | 每实例设定 CPU、memory、fd、并发 session 上限；超限进入 `degraded` 或 `blocked`。 |
| 网络策略 | 默认最小权限；仅允许访问明确登记的 provider、MCP endpoint、内部控制面。 |
| 续租策略 | `sticky` lease 可续租；`ephemeral` 到期必须回收；`exclusive` 仅一个 workflow 可持有。 |
| 灰度策略 | 新版本 Hermes runtime 先进入 canary pool，再提升为 active pool。[file:33] |

### 6.7 审批与治理契约

| 场景 | 是否需要审批 | 审批主体 | 规则 |
| --- | --- | --- | --- |
| 仅查询型 memory/session 调用 | 否 | — | 低风险，走 L1/L2 |
| 调用高权限本地 skill / MCP 写操作 | 是 | Workspace Approver | 绑定 `approvalSnapshotId` |
| 变更 runtime pool 配额/镜像版本 | 是 | Platform Admin | 需形成 proposal + canary |
| 跨租户共享 runtime 的例外场景 | 是，默认禁止 | Security + Platform | 需单独豁免且可追溯 |
| 关闭 incident 中的强制回收 | 否，但需审计 | Runtime Manager | 自动执行，保留失败原因 |

### 6.8 回滚与降级契约

| 触发条件 | 降级动作 | 回滚目标 |
|---|---|---|
| 新 runtime 版本 error rate 超阈值 | 关闭新 lease，切回上一个 stable pool | 上一稳定镜像 + provider binding |
| Hermes provider 不健康 | fallback 到替代 provider 或人工审批模式 | `CapabilityRegistration.previousStableVersion` |
| 租户配额耗尽 | queue / backpressure / 降级为异步执行 | 当前 pool 配额策略 |
| MCP/stdIO 无法恢复 | 关闭相关 capability，对前端显示 degraded | capability 状态 `degraded`/`yanked`[file:33] |
| session DB 损坏/卷异常 | 回收实例并重新 provision | 新实例 + 最近 snapshot |

### 6.9 可观测性与前端投影要求

前端必须始终能看到以下关键状态，才能满足 HermesClaw 的“结果如何产生”可解释要求。[file:33]

| 前端字段 | 数据来源 | 说明 |
|---|---|---|
| `automationLevel` | Hermes Policy Snapshot | 当前自动化等级 |
| `riskLevel` | Hermes TaskEnvelope / Step Policy | 当前任务风险 |
| `approvalStatus` | ApprovalCheckpoint | 待批/已批/已拒/过期 |
| `eventStreamStatus` | OpenClaw ExecutionEvent / Runtime Stream | 实时执行状态 |
| `receiptCompleteness` | ActionReceipt / ExecutionSummary | 回执完整度 |
| `auditTraceId` | AuditLog / Trace | 全链路追踪号 |
| `runtimeHealth` | RuntimeHeartbeat | runtime 健康度 |
| `leaseStatus` | RuntimeLease | 当前实例租约状态 |
| `providerVersion` | CapabilityBinding | 正在使用的 Hermes/OpenClaw/provider 版本 |

## 7. API 边界建议

### 7.1 对前端暴露的平台 API（推荐）

> **v0.2 校准说明**：以下路径已替换为 `apps/web/src/app/api/` 下的实际实现路径，仅作示例回填；本次修订不改变任何代码或路由。文档中"用途"列与实际行为一致；流式事件（§7.1 第 3 行）当前由 `/api/chat` 承担而非独立 GET 端点，详见下方说明。

| API | 用途 | 是否直接暴露 Hermes/OpenClaw 细节 |
|---|---|---|
| `POST /api/sessions` | 创建业务级 session（实际实现位于 `apps/web/src/app/api/sessions/route.ts`，以 `agentId + workspaceId` 创建） | 否 |
| `POST /api/sessions/{sessionId}/intents` | 提交意图/触发 workflow run（实际实现位于 `apps/web/src/app/api/sessions/[sessionId]/intents/route.ts`，调用 `startAgentWorkflowRun`） | 否 |
| `POST /api/chat`（流式） | 发送消息并接收流式执行事件（SSE；实际实现位于 `apps/web/src/app/api/chat/route.ts`，含 reasoning trace / agent log / audit） | 否 |
| `GET /api/capabilities` | 查看 capability 与版本状态（实际实现位于 `apps/web/src/app/api/capabilities/route.ts`） | 否 |
| `POST /api/capabilities/{id}/{version}/yank`、`/deprecate` | 下线/弃用 capability 版本（实际实现位于 `apps/web/src/app/api/capabilities/[id]/[version]/{yank,deprecate}/route.ts`） | 否 |
| `GET /api/runtime/instances` | 查看 workspace 活跃 Runtime 实例与租约（实际实现位于 `apps/web/src/app/api/runtime/instances/route.ts`；当前为按 workspace 列表，未提供按 id 单查端点） | 否 |
| `POST /api/approvals/{id}/decide` | 审批高风险动作（实际实现位于 `apps/web/src/app/api/approvals/[id]/decide/route.ts`，路径名为 `decide` 而非 `grant`） | 否 |

**v0.2 校准附注**：

- §6.3.1 `RuntimeLeaseRequest` 中 `leaseMode` 枚举（`exclusive` / `sticky` / `ephemeral`）当前尚未在 `connectors/[id]/leases` 路由透传，属 M12 延期项；本表 §7.1 不为该字段做契约承诺。
- §6.3.1 新增治理字段 `traceId` / `approvalSnapshotId` / `policySnapshotVersion` 已在 `connectors/[id]/leases` 路由实装（见 m11 报告 C.6 节），本表 §7.1 不重复列出字段，字段契约见 `packages/event-contracts`。
- §7.1 第 3 行原"GET 拉取流式事件"在当前实现中改为 `POST /api/chat` 的 SSE 流；保留 `events` 语义由该端点承担，不独立暴露 GET 路由。

### 7.2 内部 Adapter Port（仅后端）

| Port | 指向 | 用途 |
|---|---|---|
| `HermesProviderPort` | Hermes Runtime Pool | session、memory、skill、model 相关调用 |
| `OpenClawExecutionPort` | OpenClaw Runtime | channel、connector、device、receipt 相关调用 |
| `CapabilityRegistryPort` | Capability Registry | 版本解析、健康检查、fallback |
| `AuditPort` | Audit/Receipt Store | 写审计、写回执、追踪验证 |

## 8. 实施顺序建议

1. 先冻结本文件中的 Capability / Session / Runtime 边界。  
2. 再补 `packages/event-contracts`：新增 RuntimeLease、RuntimeHeartbeat、CapabilityBinding、RuntimeIncident schema。  
3. 建立 `Hermes Runtime Pool Manager`，先支持 `exclusive` + `sticky` 两种 lease。  
4. 将现有 Mock SSE / mock runtime 替换为真实 RuntimeHeartbeat 与 ExecutionEvent 流。[file:33]  
5. 最后再扩展前端入口页：Capabilities、Runtime、Approvals、Receipts，而不是先扩 UI。  

## 9. 架构结论

HermesClaw 若要真正站在 Hermes Agent、OpenClaw 与 LLM Provider 三方能力之上，其关键不是“把所有 API 接进来”，而是先建立**边界清晰、租约明确、能力可治理、事件可追溯**的统一运行时抽象。[file:33][file:32][file:31]

最重要的冻结结论有三条：

- Hermes 是认知与治理内核，不能承担执行通道细节。  
- OpenClaw 是执行与回执层，不能反向主导任务定义与策略。  
- Hermes Runtime Pool 是多租户生产化的关键中间层，它必须成为 Hermes Agent 进入企业环境的标准壳层，而不是一个临时脚本启动器。[web:13][web:27][file:33]

## 10. M11 数据模型收敛附录（M12 预留 / 当前状态冻结）

> **附录定位**：本节不是产品愿景，也不是架构冻结结论。M11 三方比对审计
> （schema.prisma ↔ event-contracts ↔ DB）发现历史 M9 阶段对 RuntimeIncident
> 治理字段未完整迁移到生产 DB，本附录如实记录"哪些字段当前已激活 / 哪些
> 字段当前为零实现 / M12 议题"。

### 10.1 第一级治理字段（已激活 + 已端到端验证）

| 字段 | 所属对象 | 状态 | 证据 |
| --- | --- | --- | --- |
| `RuntimeIncident.type` | RuntimeIncident | ✅ 已激活 | 20260706140000_m11_incident_field_recovery migration；SQL INSERT + Prisma create + findMany where.status 三层验证通过 |
| `RuntimeIncident.status` | RuntimeIncident | ✅ 已激活 | 同上，复合索引 `RuntimeIncident_workspaceId_severity_status_idx` EXPLAIN 命中 |
| `RuntimeIncident.alarmChannel` / `alarmSentAt` / `alarmPayload` | RuntimeIncident | ✅ 已激活 | SQL 真实 INSERT 成功 |
| `RuntimeIncident.fallbackStrategy` / `fallbackProviderId` / `switchResult` | RuntimeIncident | ✅ 已激活 | SQL 真实 INSERT 成功（含 JSONB 字段） |
| `RuntimeIncident.relatedLeaseId` / `relatedCheckpointId` | RuntimeIncident | ✅ 已激活 | schema 与 DB 对齐 |
| `RuntimeIncident.resolvedBy` / `resolution` | RuntimeIncident | ✅ 已激活 | 完整闭环 INSERT + UPDATE status: open → auto_resolved 验证通过 |
| `RuntimeBinding.routingPolicy` | RuntimeBinding | ✅ 已激活 | schema 已是 `Json @default(dbgenerated("'{}'"))`；prisma generate 1.72s；端到端 create + findUnique + update 验证通过 |
| `ActionReceipt.response` | ActionReceipt | ✅ 已激活 | 三个真实 callsite（execution-event-adapter / email-connector / http-connector）已传 `response: evt.payload` / `receipt.response`；含嵌套 JSON 端到端验证通过 |
| `ExecutionSummary.eventCount` | ExecutionSummary | ✅ 已激活 | 新增 `computeExecutionSummaryAggregates(workspaceId, workflowRunId)` 工具函数，从 `StepRun.runId = X` 真实计数；4 步骤 fixture 验证 eventCount=4 |
| `ExecutionSummary.receiptHashes` | ExecutionSummary | ✅ 已激活 | 同一工具函数从 `ActionReceipt.workflowRunId = X` 去重 + 过滤 null；4 receipt（1 null + 1 重复 + 2 unique）验证 receiptHashes 正确为 2 |

### 10.2 第二级治理字段（当前 0% 实现 / M12 议题 / 本阶段不激活）

| 字段 | 所属对象 | 状态 | 备注 |
| --- | --- | --- | --- |
| `HermesCognitiveSession.runtimeLeaseId` | HermesCognitiveSession | 🟡 字段已声明，**0% 写入路径** | 仅在 M4 Session Triad migration 阶段预留；当前所有 callsite 创建 `HermesCognitiveSession` 时未传 `runtimeLeaseId`；M12 议题 |
| `HermesCognitiveSession.contextSnapshot` | HermesCognitiveSession | 🟡 字段已声明，**0% 写入路径** | 全部用例下写入时为 `undefined`；M12 议题 |
| `HermesCognitiveSession.memoryRefs` | HermesCognitiveSession | 🟡 字段已声明，**0% 写入路径** | 全部用例下写入时为 `undefined`；M12 议题 |
| `HermesCognitiveSession.policySnapshotVersion` | HermesCognitiveSession | 🟡 字段已声明，**0% 写入路径** | 同上 |
| `WorkflowSession.cognitiveSessionId`（关联）| WorkflowSession | 🟡 字段已声明，**0% 写入路径** | WorkflowSession 创建时未传该字段；M12 议题 |
| `WorkflowSession.deliverySessionIds`（关联）| WorkflowSession | 🟡 字段已声明，**0% 写入路径** | 同上；当前为 `"[]"` 默认值 |

### 10.3 第三级治理字段（Supermemory session-level ingest / 当前 0% 实现）

| 字段 | 所属对象 | 状态 | 备注 |
| --- | --- | --- | --- |
| `MemoryAccessLog.query` | MemoryAccessLog | 🟡 Schema 已声明，**0% 写入路径** | 全表未使用，无任何 `prisma.memoryAccessLog.create` 调用；这是产品状态的真实描述，不是"部分实现" |
| `MemoryAccessLog.hit` | MemoryAccessLog | 🟡 同上 | 召回命中 / 未命中的统计功能当前完全未启用 |
| `MemoryAccessLog.recalledCount` | MemoryAccessLog | 🟡 同上 | 召回条数统计未启用 |
| `MemoryAccessLog.sourceTaskId` / `sourceStep` | MemoryAccessLog | 🟡 同上 | 召回溯源链路未启用 |
| `Supermemory` (session-level ingest) | (未建模) | ⚫ 当前 **0% 实现** | 第三方 Supermemory 集成未在任何 `packages/` / `apps/web/src/lib/server/memory/` 路径下落地 |

### 10.4 Session 能力权威实现声明

**MVP 阶段（截至 2026-07-06）**：

- ✅ **OrchestrationSession + SubAgentTask** 是 Hermes 控制面 Session 能力的**唯一权威实现**。
  - 已有真实业务路径（`task-dispatch-service.ts:dispatchTask` → `envelopeToWorkflowRun`）写入 OrchestrationSession + SubAgentTask。
  - 字段真实使用：mode、status、goal、inputContext、mergedOutput、subAgentTasks[].output。
- ⚠️ `HermesCognitiveSession` / `OpenClawDeliverySession` / `WorkflowSession` 三表为 **M4 Session Triad 阶段预留**，**当前 MVP 阶段为 M12 议题，本阶段不做任何表结构变更**。
- ⚠️ 三表的字段在第二级 / 第三级 ZERO 字段表（10.2 / 10.3）已分别标注当前真实状态。
- ⚠️ M12 议题：HermesCognitiveSession 架构去留问题（保留 / 移除 / 改造为只读缓存），届时需做：
  1. 三表真实数据量审计（每张表 0 行 / 有 X 行的占比）
  2. 业务路径依赖审计（哪些代码 import 这三表）
  3. 决定保留并接通 / 移除并清理 migration

### 10.5 严禁事项（M11 阶段冻结）

- ❌ 严禁在 M11 / M11.1 阶段给 HermesCognitiveSession / OpenClawDeliverySession / WorkflowSession 三表加任何新的真实写入路径（包括但不限于：runtimeLeaseId、contextSnapshot、memoryRefs、policySnapshotVersion 字段填充）。
- ❌ 严禁把第二级 / 第三级 ZERO 字段的实现"顺手"补在本阶段任何 PR 中。
- ❌ 严禁删除 `HermesCognitiveSession` / `OpenClawDeliverySession` / `WorkflowSession` / `MemoryAccessLog` 任一表，本阶段只做新增和文档登记，不做破坏性变更。
- ❌ 严禁在 OrchestrationSession / SubAgentTask 之外声称"我们有 Session 能力"。

### 10.6 M11.1 修复证据索引

| 任务 | 证据文件 | 关键指标 |
|---|---|---|
| 1 诊断 | `apps/web/scripts/diagnose-runtime-incident.cjs` | DB 仅 8 列 / 缺 12 字段 / `PG 42703` |
| 1 Prisma 层验证 | `apps/web/scripts/verify-runtime-incident-prisma.ts` | `P2022 The column does not exist` |
| 1 migration | `prisma/migrations/20260706140000_m11_incident_field_recovery/migration.sql` | 12 列 + 3 索引 |
| 1 migration 应用 | `apps/web/scripts/apply-m11-incident-migration.cjs` | DB 列数 8 → 20 |
| 1 migration 后验证 | `apps/web/scripts/verify-incident-after-migration.cjs` | INSERT + SELECT + UPDATE + EXPLAIN 全部通过 |
| 2 routingPolicy | `apps/web/scripts/verify-runtime-binding-routing-policy.ts` | create + findUnique + update JSONB 闭环 |
| 3.1 response | `apps/web/scripts/verify-action-receipt-response.ts` | 含嵌套 JSON 的 response 真实落库 |
| 3.2 eventCount | `apps/web/scripts/verify-execution-summary-aggregates.ts` | eventCount=4, receiptHashes 去重=2, 降级 0/[] |

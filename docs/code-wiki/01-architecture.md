# 01 - 架构：三域原理和数据流

HermesClaw-v3 在源代码、运行时合约和治理层面强制执行严格的三域分离。该文件解释了边界、边界存在的原因以及四个主要数据流如何穿过系统。

## 三域快照

```
                +---------------------------------------------+
                |           Industry Pack Layer              |
                | (foreign-trade v1.2.0, intelligence-v2)    |
                +--------------------+------------------------+
                                     |
              injects only via public runtime schemas
                                     v
+---------------------+    contract objects    +--------------------------+
|  Hermes Control     |  <----- Zod ---->      |  OpenClaw Execution      |
|  Kernel (Domain 1)  |                        |  Runtime (Domain 2)      |
|  - Intent           |  TaskEnvelope          |  - Channel sessions      |
|  - Workflow plan    |  ExecutionEvent        |  - Connector actions     |
|  - Memory           |  ActionReceipt         |  - Device proxies        |
|  - Policy           |  HumanApproval         |  - Event bus             |
|  - Harness          |  ConnectorLease        |  - Receipt store         |
|  - Orchestrator     |  CapabilityReg         |                          |
+---------------------+                        +--------------------------+
        ^                                            ^
        |  AuditLog (governance)                     |  ExecutionEvent (fact)
        |  workspaceId / workflowRunId / traceId     |  same identifiers
        +----+---------------------------------------+
             |
        Hermes Runtime Pool  (sandbox-isolated workers)
        + LLM provider  (Anthropic / DeepSeek / MiniMax)
        + Industry Pack manifest loader
```

来源：[AGENTS.md 秒 1.1-1.3](../../AGENTS.md)。

## 所有权表

|关注|业主|
|--------|--------|
|意图解读|仅限爱马仕|
|工作流生成/编排|仅限爱马仕|
|记忆 CRUD（会话/项目/组织）|仅限爱马仕|
|模型路由器/推理参数 |仅限爱马仕|
|利用评估/建议/审批/回滚|仅限爱马仕|
|Agent政策最终解释、冲突裁决|仅限爱马仕|
|审计真相来源（治理、政策变化）|仅限爱马仕|
|通道/设备/Connector在线状态和路由|仅限 OpenClaw |
|现场执行上下文（设备、网络、通道）|仅限 OpenClaw |
|任务进程状态（队列/运行/重试/退避）|仅限 OpenClaw |
|操作接收和ExecutionEvent事实发射 |仅限 OpenClaw |
|本地/移动Agent 操作和事件缓冲区|仅限 OpenClaw |
|Agent模板/工作流模板/技能包/知识包/Connector映射/仪表板架构/评估规则/领域KPI模型|Industry Pack（仅通过清单安装）|

## 严格禁止

- Hermes 不直接主持外部频道会议； OpenClaw 确实如此。
- Hermes 不维护设备Agent的存在； OpenClaw 确实如此。
- Hermes不会盲目反对未注册的执行能力。
- OpenClaw 不会修改 AgentPolicy 或任何 Harness 治理对象。
- OpenClaw 不会独立更改风险级别或自动化级别。
- OpenClaw 不会发布高风险行为（财务、破坏性、外部承诺）。
- OpenClaw 不会绕过 Hermes 执行未经授权的操作。
- Industry Pack 不会修改 Hermes 核心治理/执行顺序、OpenClaw 核心事件协议/网关配置结构、RBAC 机制、审批门规则或高风险许可名单。

来源：[AGENTS.md 秒 2.1-2.3](../../AGENTS.md)。

## 端到端数据流

### 流程 A - 聊天意图执行1. 用户将聊天发送至 `/api/chat`。
   条目：[apps/web/src/app/api/chat/route.ts](../../apps/web/src/app/api/chat/route.ts)。
2. 路由通过 [`validateBody`](../../apps/web/src/lib/server/validators.ts) 验证 body，通过 [`selectModel`](../../apps/web/src/lib/server/model-router.ts) 选择模型，并委托流式传输到 `createSseResponse(executeChatStream(...))`。
3.爱马仕`[kernel/handlers/chat-handler.ts](../../packages/agent-os/src/kernel/handlers/chat-handler.ts)`组成：
   - 机密警卫指示（强制）
   - ContextCapsule 内容（仅当 `isContextInjectionBlocked` 返回 false 时，请参阅 [context-security.ts](../../apps/web/src/lib/server/context-security)）
   - 治理条款（可通过 [`getGovernanceClause`](../../apps/web/src/lib/server/agents-md.ts) 加载）
   - 行业提示（来自`@orrix/agent-os/sdk#loadIndustryPrompt`）
4. Stream完成；如果需要任务调度，则调用[`dispatchTaskFromChat`](../../apps/web/src/lib/server/task-dispatch-service.ts)。
5. 高风险任务通过审批门 ([`openclaw-approval-gate`](../../apps/web/src/lib/server/openclaw-approval-gate.ts)) 创建 `ApprovalCheckpoint`。
6. 审批的任务将 `TaskEnvelope` 发送到 OpenClaw 适配器，该适配器通过 [`dispatchTask`](../../packages/agent-os/src/adapter/event-stream) 进行调度并流回 `ExecutionEvent` / `ActionReceipt`。
7. 所有事件均以 `workspaceId` 和 `workflowRunId` 作为顶级字段登录 AuditLog（AGENTS §3.5 v3.28）。

### 流程 B - Harness评估和提案生命周期

1. Cron `/api/cron/canary-eval/route.ts` 每 5 分钟运行一次。
2. 调用 [`runHarnessEvaluation`](../../packages/agent-os/src/kernel/handlers/harness-handler.ts)，收集信号：AgentLog 成功率、AuditEvent 计数、ConnectorResult 成功率、HumanCorrection 率、记忆缺失事件、IndustryKPI 快照。
3. 引擎发出 `EvaluationResult[]` 且 `generateHarnessProposals` 写入 `HarnessProposal` 行。
4. Workspace所有者调用 `POST /api/harness/proposals/[id]/approve` -> 记录决策、拍摄快照 ([`HarnessSnapshot`](../../apps/web/src/lib/server/harness-snapshot.ts))，如果 `riskLevel >= high`，则启动Canary（灰度）。
5. Cron `/api/cron/canary-eval` 继续评估Canary（灰度），并升级到 `active` 或回滚（请参阅 [12-approval-canary-rollback.md](./12-approval-canary-rollback.md)）。
6. 所有决策都将`proposal.approve | proposal.reject | proposal.rollback | proposal.promote`写入AuditLog。

### 流程 C - Industry Pack安装/卸载

1. Industry Pack清单由 [`loadIndustryManifest`](../../packages/agent-os/src/sdk/loader.ts)（缓存层）挂载。
2. 服务器端 [`installIndustryPack`](../../apps/web/src/lib/server/industry-pack-loader.ts) 验证清单、解析依赖关系（深度 <= 5）、清理 `env:PLACEHOLDER` 的秘密配置密钥、将所有资产注册到 `CapabilityRegistry`（对于已注册的功能 ID 具有幂等性）。
3、每个注册的能力返回一个`CapabilityVersion`行；运行状况指标显示在 `/api/cron/capability-health` 中。
4. 卸载是正常`deprecated`：每项能力均转为 `deprecated`，没有物理删除（请参阅AGENTS §3.5 节）。

### Flow D - 项目上下文 L4 绑定审批

1. UI 使用 `automatable: true` 和 Skill 的 `requiredAutomationLevel = "L4"` 调用 `POST /api/projects/[id]/skills`。
2. 服务器 `apps/web/src/lib/server/project-context-service.ts` 检查 `L4_AUTOMATION_LEVEL`，使用 `approvalStatus = "pending"` 创建 `ProjectSkillBinding` 并发出 `skill.binding.requested` 审计（通过内部帮助程序记录）。
3. 创建审批检查点；根据所有者决定，状态翻转为 `approved`，审计 `skill.binding.approved` 写入。
4. 在获得审批之前，项目范围的工作流无法执行绑定的技能（治理门）。

有关更多信息，请参阅 [11-workflow-engine.md](./11-workflow-engine.md) 和 [16-industry-packs.md](./16-industry-packs.md)。

## 会话架构（v3.43）

根据 AGENTS §3.6，各类会话必须物理分表，禁止使用“单表 + type 判别字段”的设计：

|层|业主|坚持 |目的|
|--------|--------|------------|---------|
|UI会话 |前端 |不持久化|纯投影|
| Hermes认知会议| Hermes 运行时 | `HermesCognitiveSession` 表 |认知课程|
| OpenClawDeliverySession | OpenClawDeliverySession | OpenClaw 运行时 | `OpenClawDeliverySession` 表 |交付/执行会话|
|工作流会话 |赫尔墨斯（编曲）| `WorkflowSession` 表 |业务级包装器 |

## 冻结的原则

1. Hermes是认知和治理内核；它不处理执行通道详细信息。
2、OpenClaw是执行和接收层；它不主导任务定义或政策。
3、Hermes Runtime Pool是多租户生产的标准shell；禁止启动 Hermes 进程的临时脚本。

# 18 - 术语表

HermesClaw-v3 中使用的最重要术语的快速参考。每个术语都链接到其定义或实现的位置。

> 归档说明：本文将实现路径中的包引用统一到 @orrix/agent-os 伞包新架构——`packages/event-contracts/` → `packages/agent-os/src/event-contracts/`、`packages/hermes-kernel/` → `packages/agent-os/src/kernel/`、`packages/hermes-runtime-pool/` → `packages/agent-os/src/runtime-pool/`。`@hermesclaw/shared-types` 仍为独立包。

## A

AutomationLevel（L1 / L2 / L3 / L4）：每个Workspace授权。确定系统无需人工确认即可执行的操作。请参阅 [01-architecture.md](./01-architecture.md) 和packages/agent-os/src/kernel/src/policy。

ApprovalCheckpoint：单个审批决策的持久治理记录。存在于 ApprovalCheckpoint 表中。当检测到高风险时由路由或 cron 创建。通过 apps/web/src/lib/server/approval.ts 决定。

AuditLog：治理决策的记录系统。存在于 AuditLog 表中。请参阅[15-audit.md](./15-audit.md)。

## B

捆绑包（Harness）：一组版本化的治理对象（策略+工作流模板+Skill Binding）。受草案/Canary（灰度）/`active`/`deprecated`生命周期的约束。

## C

能力：具有能力 ID 和版本的已注册技能、Connector或工作流。请参阅 [13-capability-registry.md](./13-capability-registry.md)。

CapabilityType：技能/Connector/工作流之一。在packages/agent-os/src/event-contracts/src/capability-registration.ts中定义。

Canary：HarnessProposal 的版本分阶段推出。请参阅 [12-approval-canary-rollback.md](./12-approval-canary-rollback.md)。

Capsule (ContextCapsule)：传递到聊天提示中的短暂的、受控的上下文单元。一次消耗加上 5 分钟 TTL。在 apps/web/src/lib/server/context-security/capsule-store.ts 中实现。

CircuitBreaker：决定是否丢弃请求的每个资源断路器。请参阅 Prisma 中的 CircuitBreakerState。

CodeExecutor：代码执行Connector；由沙箱服务器支持。请参阅 [14-connectors.md](./14-connectors.md)。

Connector：执行外部副作用（SMTP、HTTP、GitHub 等）的可配置功能。请参阅 [14-connectors.md](./14-connectors.md)。

ConnectorLease：记录Connector授权的每次执行租约令牌。在执行前通过 verifyApprovalLeaseToken 进行验证。

ContextBroker：决定是否可以生成和使用上下文胶囊的中介者。请参阅 apps/web/src/lib/server/context-security/broker/context-broker.ts。

ContextSecurity：保护聊天提示免遭无意上下文泄露的模块。实现胶囊+DLP门+紧急断路器。

##D

DAG：有向无环图。工作流运行结构。

DLPGate：输出侧数据丢失防护门，可防止模型发出凭证/系统内部信息。

## E

EmergencyCircuitBreaker：每个功能标志，可在可疑事件期间阻止上下文注入。请参阅 apps/web/src/lib/server/context-security/emergency- Circuit-breaker.ts。

信封（TaskEnvelope）：标准合约对象，在将任务交给 OpenClaw 之前对其进行包装。请参阅packages/agent-os/src/event-contracts/src/task-envelope.ts。

EvalReport / EvaluationResult：Harness 评估引擎的输出。请参阅 [10-harness-eval.md](./10-harness-eval.md)。

ExecutionEvent：OpenClaw 发出的标准事实记录，是执行事实的真相源。请参阅 packages/agent-os/src/event-contracts/src/execution-event.ts。

ExecutionProposal：Hermes 控制的计划，可能会产生 ExecutionRun。步骤描述了预期的节点调用。请参阅 apps/web/src/lib/server/execution-proposal-service.ts。

ExecutionSummary：运行后聚合。存在于 ExecutionSummary 表中。

独家租约：一种Workspace、一种能力、一种租约政策。请参阅 [07-runtime-pool.md](./07-runtime-pool.md)。

## F

后备提供商路由器：LLM 提供商后备。决定当主模型不可用时使用哪个替代模型。请参阅packages/agent-os/src/runtime-pool/src/fallback-provider-router.ts。

快速失败：强制不重试错误类别。包括拒绝许可和拒绝审批。请参阅AGENTS §3.5 v3.11 节。

## G

治理：定义系统如何发展的一组策略、提案、审批、Canary（灰度）和回滚。请参阅 [12-approval-canary-rollback.md](./12-approval-canary-rollback.md)。

## H

Harness：观察 HermesClaw 行为并提出治理变更建议的运行时和引擎。请参阅 [10-harness-eval.md](./10-harness-eval.md) 和 [12-approval-canary-rollback.md](./12-approval-canary-rollback.md)。

HarnessSnapshot：治理状态的冻结副本，用于回滚。存在于 HarnessSnapshot 表中。

Hermes认知会话：Hermes拥有的会话记录。存在于 HermesCognitiveSession 表 (v3.43) 中。

##我

幂等性密钥：每个写入操作都需要。Connector必须多次接受相同的密钥，而不会产生重复的副作用。

Industry Pack：通过清单安装的插件包。不得修改 Hermes 核心。请参阅 [16-industry-packs.md](./16-industry-packs.md)。

IndustryPackInstallation：Workspace包状态的持久记录。

检测：此处使用 Next.js 检测挂钩进行开发模式身份验证预热。

## L

0-3 级 (L0-L3)：系统成熟度阶段，与自动化级别不同。请参阅“Agent”第 5.2 节。

L1-L4：自动化授权级别。请参阅[01-architecture.md](./01-architecture.md)。

租约模式：独占/粘性/短暂。请参阅 [07-runtime-pool.md](./07-runtime-pool.md)。

## M

记忆类型：短/中/长。每个都有自己的保留/修订规则。

多Agent协调器：协调会话内的Sub-Agent。请参阅 apps/web/src/lib/server/orchestrator.ts 和 [11-workflow-engine.md](./11-workflow-engine.md)。

## O

OpenClaw 交付会话：OpenClaw 拥有的会话记录。存在于 OpenClawDeliverySession 表 (v3.43) 中。

OrchestrationSession：多Agent运行的顶级会话。请参阅 [11-workflow-engine.md](./11-workflow-engine.md)。

## P

预记录审计：在运行之前将操作记录为待处理的审计模式。请参阅[15-audit.md](./15-audit.md)。

项目空间：每个项目的治理包。包括ProjectInstruction、FileRecord、ProjectSkillBinding、ProjectPriorityLink。请参阅“Agent”第 6.2.1 节。

提案（HarnessProposal）：由Harness提出的变更，一旦获得审批，就会修改治理状态。

## R

Rationale-Aware Care：SOUL.md 中的术语，要求 Agent 在采取高风险行动前向用户解释依据并暂停确认。

回执（ActionReceipt）：副作用的标准证明。存储在receipt-store.ts中并通过API显示。

研究工作流：具有 L3 / L4 审批门的 8 节点深度研究工作流。请参阅packages/agent-os/src/kernel/src/handlers。

风险级别：低/中/高/严重。推动政策门。

回滚：恢复之前的治理状态。原子、幂等、双重审计。请参阅 [12-approval-canary-rollback.md](./12-approval-canary-rollback.md)。

RuntimeInstance：一个配置的 Hermes 运行时。存在于 RuntimeInstance 表中。

RuntimeLease：用于使用 RuntimeInstance 的租户隔离租约令牌。存在于 RuntimeLease 表中。

RuntimePool：每个Workspace的运行时实例池。存在于 RuntimePool 表中。

## S

沙盒服务器：代码执行器Connector使用的独立节点进程。与 Next.js 应用程序分开运行。

Session（UI）：纯前端投影。不持久化。

技能：具有输入/输出模式和运行时接线的可重用指令集。存在于`Skill` 表中。

Skill Binding：从Agent链接到具有 L4 审批状态的技能。存在于 SkillBinding 表中。

快照：治理状态的冻结副本。经审批或按计划创建。

堆栈跟踪模式（ReasoningTrace）：可观察性工件；属于 Hermes，而不是 AuditLog。

粘性租约：重复使用粘性租约以进行重复调用。请参阅 [07-runtime-pool.md](./07-runtime-pool.md)。

## T

TaskEnvelope：跨域任务合约。请参阅packages/agent-os/src/event-contracts/src/task-envelope.ts。

TaskDispatchService：聊天端调度程序，从聊天输入生成TaskEnvelope。请参阅 apps/web/src/lib/server/task-dispatch-service.ts。

ToolRegistry / ToolGrant：精细的工具访问控制。存在于 ToolRegistry / ToolGrant 表中。

文件顶部常量：根据 AGENTS §3.5，某些阈值必须作为导出的顶级常量（而不是内联）存在。

##你

UI Session：纯前端投影。

## V

Vercel Cron：用于调用 /api/cron/* 端点的托管调度程序。请参阅[17-runtime.md](./17-runtime.md)。

# 03 - 数据库：Prisma 架构概述

Prisma 模式是治理、审计和运行时状态的记录系统。它定义了跨多个业务领域的 100 多个模型。该文件按组对它们进行索引，以便您可以快速导航。

架构来源：[prisma/schema.prisma](../../prisma/schema.prisma)。生成器输出：`apps/web/src/generated/prisma-v3/`。

> 归档说明：本文档对通信合约的引用符合 @orrix/agent-os 伞包新架构——`packages/event-contracts/` 已并入 `packages/agent-os/src/event-contracts/`，import 说明符 `@hermesclaw/event-contracts` → `@orrix/agent-os/event-contracts`（`@hermesclaw/shared-types` 仍为独立包，保持不变）。

## 配置

- 提供商：`postgresql`。
- 客户端生成器：`provider = "prisma-client"`，输出到 `../apps/web/src/generated/prisma-v3`。
- SQLite 通过 `@prisma/adapter-better-sqlite3` 适配器用于开发（请参阅 `apps/web/src/lib/prisma.ts` 了解适配器开关）。

## 模型组索引|集团|型号|目的|
|--------|--------|---------|
|租户|Workspace、Workspace设置、Workspace成员、用户、帐户、会话、邀请 |多租户隔离+身份验证 |
|Agent和绑定|Agent、AgentLog、ReasoningTrace、技能、SkillBinding、ToolRegistry、ToolGrant |特工目录和Skill Binding|
|项目 |项目、项目指令、项目Skill Binding、项目优先级链接、文件记录 |每个项目的治理对象 |
|记忆|记忆、记忆修订、记忆访问日志、KnowledgeGap |三层记忆（短/中/长）|
|Connector |Connector、ConnectorLease、CapabilityVersion、CapabilityUsageLog、EmailTemplate、EmailSendLog |功能和Connector注册表 |
|对话 |对话、对话消息 |聊天记录 |
|审计和快照|AuditLog、AnswerSnapshot、HarnessSnapshot、HarnessCanary、HarnessRollback、ApprovalCheckpoint |治理审计与回滚|
|提案| HarnessProposal、ExecutionProposal、ExecutionProposalEvent、ExecutionProposalEvidenceLink、EvolutionLog |利用自我进化和执行建议|
|任务和工作流 |任务、TaskEnvelope、工作流、WorkflowRun、WorkflowNodeRun、StepRun、OrchestrationSession、SubAgentTask、AgentMessage |任务和工作流运行时 |
|执行回执 | ExecutionEvent、ActionReceipt、ExecutionSummary、Artifact、ArtifactRecord、ArtifactAccessGrant、ArtifactIntegrityCheck、评估报告 |执行真相来源 |
|报告|报告、查询、市场情报、汇率、报价、SearchTask、SearchActionReceipt、SearchEvidenceRecord、SearchCacheEntry、SearchReport |外贸情报|
|运行时池 | RuntimePool、RuntimeInstance、RuntimeLease、RuntimeBinding、RuntimeHeartbeat、RuntimeIncident | Hermes Runtime 台球桌 |
|浏览器 |浏览器配置文件、LiveBrowserSession |浏览器自动化 |
|会议（分次）| HermesCognitiveSession、OpenClawDeliverySession、WorkflowSession |依据 AGENTS §3.6 分割 |
|Industry Pack|Industry Pack装安装 |包生命周期 |
|Agent记忆| AgentMemoryEntry、AgentTaskEvaluation |每个Agent记忆快照 |
|Connector设置 |Connector设置 |Connector设置向导 |
|用户日程 |用户日程 |用户的 Cron |
|交货|交货计划、交货记录、验收标准 |交付评估体系|
|断路器|断路器状态 |每资源断路器 |
|计费|订阅、发票、付款方式、CreditLedger、RewardLedger |计费|
|授权附加 |秘密、ApiKey、用户首选项、PasswordResetToken |证书和偏好 |

## 要记住的关键列

### Workspace（多租户根）

- `id` PK、`name`、`plan`、`kind (STANDARD | TESTER)`。
- `automationLevel`（L1/L2/L3/L4，默认 L2）- 驱动 `checkPolicy`。
- `memoryPolicy Json` - 每个WorkspaceMemory Policy快照。
- 与许多子表（项目、Agent、Connector、技能、对话、AuditLog、工作流运行等）的反向关系。来源：[prisma/schema.prisma 第 21-110 行](../../prisma/schema.prisma)。

### Agent

- `id`、`workspaceId`、`name`、`role`、`description`、`status`、`source`、`category`、 `automationLevel`、`harnessVersion`。
- `harnessStatus`（草案/待定/审批/canary/active/deprecated/rolled_back/none） - 在 v3.5 中添加（提交 B16）以将治理派生保留在数据库中。
- `bindSkills`、`bindConnectors`、`canDo`、`cannotDo`、`statsJson` 是 JSON 字符串列。
- 有 `runLogs AgentLog[]`、`skillBindings SkillBinding[]`。

### 项目（项目空间）

- `id`、`workspaceId`、`name`、`description`、`tags`、`type`、`status`。
- `deletedAt DateTime?` - 软删除标记（AGENTS §3.5 禁止物理删除）。
- 关系：`instruction ProjectInstruction?`、`files FileRecord[]`、`bindings ProjectSkillBinding[]`、`priorityLinks ProjectPriorityLink[]`、`workflowRuns WorkflowRun[]`（由 R-02 添加以避免 JSON 路径弱链接）。

### ProjectSkillBinding（L4 感知）

- `id`、`projectId`、`skillId`、`workspaceId`、`approvalStatus (approved | pending | rejected)`。
- `approvalCheckpointId` - 链接到 `ApprovalCheckpoint`。
- `deletedAt` - 软删除标记（P2.3）；原来的 `@@unique([projectId, skillId])` 在迁移中被部分唯一索引替换，以允许复活。
- `projectId`、`skillId`、`workspaceId`、`approvalStatus`、`deletedAt` 上的索引。

### SkillBinding（特工级）

- 与 ProjectSkillBinding 相同的 L4 审批字段。
- B17修复添加`version`、`orderId`、`automationLevel`列，以支持多版本技能共存和DAG排序。

### Harness提案

- 所有治理领域：`proposalId`独特、`severity`、`proposalType`、`signalSnapshot`、`triggeredBy`、`problemStatement`、`evidence`、`proposedChange`、 `targetSkillId`、`requiresHumanApproval`、`estimatedImpact`、`affectedAgents`、`rollbackPlan`、`status (HarnessProposalStatus)`。
- Canary（灰度）字段：`canaryStartedAt`、`canaryWindowHours`、`canaryMetrics`、`canaryCompletedAt`、`canaryRollbackReason`。
- 决策字段：`approvedBy/At`、`rejectedBy/At`、`rolledBackBy/At`。
- Industry Pack演化元数据（可选，用于向后兼容）：`agentId`、`triggerData`、`currentHarnessVersion`、`proposedChanges`、`reasoning`、`riskAssessment`、`approvalStatus`、 `rejectionReason`、`newHarnessVersion`。

### 审计日志

- `action` 枚举字符串（例如 `proposal.approve`、`connector.execute`、`industry.pack.install`）。
- `riskLevel`、`targetType`、`targetId`、`detail`。
- 根据 AGENTS §3.5 v3.28 所需的顶级字段：`workspaceId`、`workflowRunId`、`traceId`。
- 状态：`pending | success | failed` - 支持两阶段预记录（参见 [15-audit.md](./15-audit.md)）。

### WorkflowRun / StepRun / OrchestrationSession

- `WorkflowRun` 使用 `projectId`（由 R-02 添加）扩展基本记录并引用其 `StepRun` 行。
- `StepRun` 使用 `capabilityId` 记录每个节点的执行情况、成功/失败、延迟。
- `OrchestrationSession` 参考 `SubAgentTask`（最多 8 个）和 `AgentMessage`。

### 运行时表（v3.43）

- `RuntimePool`：租户级池配置。
- `RuntimeInstance`：实际实例记录。
- `RuntimeLease`：租约状态（独占/粘性/短暂）。
- `RuntimeBinding`：运行时绑定的能力。
- `RuntimeHeartbeat`：状态信标。
- `RuntimeIncident`：事件记录。

### 会话表（v3.43 拆分）

- `HermesCognitiveSession`：赫尔墨斯认知课程。
- `OpenClawDeliverySession`：OpenClaw 拥有的交付会话。
- `WorkflowSession`：业务工作流会话包装上述两者。

### 审批表

- `ApprovalCheckpoint`：持久检查点行（治理审计门）。
- `RuntimeApprovalExecution`：桥接运行时审批端口和结果。

### Connector相关

- `Connector`：已注册的Connector 记录。
- `ConnectorLease`：租约记录（每次执行）。
- `CapabilityVersion`：具有 semver 和运行状况计数器的功能版本。
- `CapabilityUsageLog`：每个功能调用的使用日志。
- `EmailTemplate`、`EmailSendLog`：电子邮件Connector详细信息。

### Industry Pack

- `IndustryPackInstallation`：跟踪已安装包的状态（已安装/失败/已卸载）、上限快照、审计句柄。

## 枚举

|枚举 |价值观 |使用者 |
|------|--------|---------|
| `WorkspaceKind` |STANDARD、TESTER|Workspace |
| `SkillSource` |定制、市场、内置 |技能|
| `HarnessProposalStatus` |`draft`、待定、已审批、Canary（灰度）、有效、已`deprecated`、已拒绝、已回滚 |Harness提案 |

大多数与策略相关的“枚举”都存储为纯文本列（SQLite 兼容性） - 规范枚举字符串作为 Zod 模式存在于 `@orrix/agent-os/event-contracts` 中。

## 迁移

- 位置：[棱镜/迁移](../../prisma/migrations/)。备份快照保存在 [prisma/migrations.bak](../../prisma/migrations.bak/) 中。
- 回填脚本：[`prisma/backfill-*.ts`](../../prisma/)、[`seed-*.ts`](../../prisma/)。
- 所有回填/种子脚本都使用 [apps/web/package.json](../../apps/web/package.json) 中的 `pnpm seed:*` 快捷方式。

## 索引注释

主要索引（综合）内联记录在 `schema.prisma` 中。重要的：

- `AuditLog @@index([workspaceId, action, createdAt])` - 治理审计仪表板。
- `AuditLog @@index([workspaceId, traceId])` - 跨实体跟踪。
- `WorkflowRun @@index([workspaceId, status])` - 工作负载仪表板。
- `ConversationMessage @@index([taskId])`、`[workflowRunId]`、`[traceId]` - 交联性。
- `ProjectSkillBinding @@index([workspaceId])`、`[approvalStatus]`、`[deletedAt]` - L4 审批门。

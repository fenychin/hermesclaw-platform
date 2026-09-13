# 03 数据模型总览（Code Wiki）

> 信息核对时间 2026-09-07。真相源：[prisma/schema.prisma](../../prisma/schema.prisma)
> （约 4900 行，162 个 `model` + 8 个 `enum`，Grep `^model `/`^enum ` 实测）。
> 本节只写 schema 中真实存在的内容；分业务聚类按模型名归类（分组边界有少量重叠，以名字与
> 注释为准）。

## 1. Schema 全局设定

- generator：`prisma-client`（Prisma 7 新客户端），output 指向 `../apps/web/src/generated/prisma-v3`
  （生成物不入库，改 schema 后需 `pnpm db:generate` 并重启 dev server，见根 README 提示）。
- datasource：`postgresql`；URL 不在 schema 内，由 `prisma.config.ts`
  （[apps/web/prisma.config.ts](../../apps/web/prisma.config.ts)）经 `DATABASE_URL` 提供，
  shadow 库默认 `hermesclaw_shadow`；migrations.seed = `npx tsx ../../prisma/seed.ts`。
- 迁移：`prisma/migrations/` 自 `20260613115916_init` 起增量演进，共 70+ 条，最新至
  `20260905120000_model_usage_record_governance_refs`（2026-09-05）。
  `README-baseline.md` 记录曾用全量快照 baseline 导致重复建表的历史与增量修复方案（见 11 篇红线）。
- 常用约定：几乎所有业务表带 `workspaceId`（多租户隔离键）与 id/createdAt；多对多常以
  `String // JSON 数组` 简化存储；治理对象带 status/version/approval 字段。

### 8 个 enum

`WorkspaceKind`（STANDARD/TESTER）、`SkillSource`（BUILTIN/CUSTOM/EXTERNAL）、
`HarnessProposalStatus`、`RuntimeExecutionStatus`、`RuntimeCompensationStatus`、
`LearnedSkillDraftStatus`、`LearnedSkillDraftProposedBy`、`PluginPromotionStatus`。

## 2. 业务聚类总览

> 分组名称后的数字为该组模型数（合计 162）。「代表模型与用途」列简述真实模型职责。

### 2.1 租户/用户/认证（13）

| 模型 | 用途要点 |
| --- | --- |
| Workspace | 租户/工作空间根实体：plan（free/pro）、automationLevel（L1-L4）、L3/L4 确认短语哈希、status、kind（STANDARD/TESTER）、memoryPolicy JSON；向下挂 members/agents/agentLogs/projects/inviteCampaigns/budgetPolicies/memories 等（代表模型，详读见 §3） |
| WorkspaceSettings / WorkspaceMember | 空间设置；成员与角色（成员表主键修复历史见迁移 `fix_workspace_member_pk`） |
| User / Account / Session | 用户；OAuth/账号（Auth.js prisma adapter 兼容）；登录会话 |
| Secret / ApiKey | 加密凭据存储；API Key（settings/api-keys 页面对应） |
| UserPreference / PasswordResetToken | 用户偏好；密码重置令牌 |
| LoginAttempt / VerificationCode / WechatLoginState | 登录安全（IP/created 索引）、验证码（短信/邮件）、微信登录状态机（sms-wechat-login 迁移） |

### 2.2 会话/消息与答案（3）

| 模型 | 用途要点 |
| --- | --- |
| Conversation | 对话（工作台会话列表）：title、projectId 可选、userId（用户级隔离，索引 [workspaceId,userId,updatedAt]）（代表模型） |
| ConversationMessage | 消息：role(user/assistant)、content，及任务/工作流/trace 关联（taskId/workflowRunId/traceId 均可空，Phase 1 关联） |
| AnswerSnapshot | 答案快照（问答结果的持久化版本，供结果页/报告恢复） |

### 2.3 会话运行三元组（6）

Hermes 认知会话 / OpenClaw 交付会话 / Workflow 会话三者分离（AGENTS 运行时契约 §3.6 落地）：

| 模型 | 用途要点 |
| --- | --- |
| HermesCognitiveSession | Hermes 侧认知/编排会话（cognitiveSessionId，RuntimeLease 回关联） |
| OpenClawDeliverySession | 交付/执行侧会话 |
| WorkflowSession / OrchestrationSession | 工作流运行时会话；多智能体编排会话 |
| SubAgentTask / AgentMessage | 子代理任务拆分；代理间/执行消息 |

### 2.4 Agent 与 Harness 治理（14）

| 模型 | 用途要点 |
| --- | --- |
| Agent | 智能体定义：role/category/bindSkills/bindConnectors/automationLevel(默认 L2)/memoryPermission + 治理派生字段（harnessStatus/riskLevel/activeCanaryId/latestProposalId/leaseStatus/runtimeHealth/externalPluginHooks/harnessConfigJson 等）（代表模型） |
| AgentLog | 智能体运行日志（agentId 可空：hermes-chat/quick-task 也留痕） |
| ReasoningTrace | 推理轨迹（reasoning-traces API 对应） |
| HarnessProposal | 自演化提案（评估->提案->审批->canary/active，canaryConfig JSON：durationHours/successThreshold） |
| HarnessSnapshot / HarnessCanary / HarnessRollback | 提案版本快照 / Canary 观察记录 / 回滚记录（灰度生命周期） |
| EvolutionLog | 演化日志 |
| ApprovalCheckpoint | 人工审批检查点（human-approval-checkpoint 契约落库） |
| RuntimeApprovalExecution | 运行时审批执行绑定 |
| RollbackRecord | 回滚档案（rollbacks API） |
| ExecutionProposal / ExecutionProposalEvent / ExecutionProposalEvidenceLink | 执行级提案 + 事件 + 证据链接（m10/n 系列） |

### 2.5 项目/文件/任务/工作流/交付与制品（23）

| 模型 | 用途要点 |
| --- | --- |
| Project | 项目空间（软删除，projects 路由）；FileRecord（文件记录+下载）；ProjectInstruction / ProjectSkillBinding / ProjectPriorityLink（上下文/绑定/优先级链） |
| Task | 任务（Task API/checkPolicy 门禁对象）；Workflow/WorkflowRun/WorkflowNodeRun/StepRun（DAG 工作流引擎）；TaskEnvelope（契约封装）；ExecutionSummary/ExecutionEvent/ActionReceipt（执行事实回传三件套）；EvaluationReport（评估报告） |
| Report | 报告记录（reports 生成/列表） |
| DeliveryPlan / DeliveryRecord / AcceptanceCriterion | 交付计划/交付记录/验收标准（delivery 系列服务与 phase1-4 迁移） |
| Artifact / ArtifactRecord / ArtifactAccessGrant / ArtifactIntegrityCheck | 制品与制品记录/访问授权/完整性校验（preview-content 安全链） |

### 2.6 技能/工具/连接器/能力注册表与 Case（21）

| 模型 | 用途要点 |
| --- | --- |
| Skill | 技能：source(BUILTIN/CUSTOM/EXTERNAL)、input/outputSchema、skillMdContent、automationLevel 默认 L2，[workspaceId,name] 唯一（代表模型） |
| SkillBinding | 技能-智能体绑定 + L4 审批状态机（approvalStatus 默认 approved）+ version/orderId/automationLevel 治理字段 |
| ToolRegistry / ToolGrant | 工具注册表；工具授权 |
| LearnedSkillDraft | 技能自学习草稿（learned-skill-draft 状态机，status/proposedBy 枚举） |
| CapabilityVersion / CapabilityUsageLog | 能力注册表版本（semver 解析）与调用日志（capabilities API） |
| IndustryPackInstallation | 行业包安装记录（pack.installed 等审计 + 软卸载策略） |
| Connector / ConnectorLease / ConnectorSetup | 连接器定义（permissions/rateLimit/requiredAutomationLevel/health）；使用租约（回校验）；连接器设置（OAuth/一键授权状态） |
| McpHealthCheck | MCP 健康检查 |
| OrrixCapabilityContract / Implementation / PolicyBinding / RuntimeStatus / AuditEvent | 能力契约族（n0_capability_registry 迁移族） |
| OrrixCase / Epoch / Checkpoint / Signal | 案例/周期/检查点/信号（orrix case runtime） |

### 2.7 记忆/知识（12）

| 模型 | 用途要点 |
| --- | --- |
| Memory | 工作台记忆（short/mid/long 三级）：content+summary、source、confidence、frozen、version、status、关联 project/task/workflowRun（代表模型） |
| MemoryRevision / MemoryAccessLog | 记忆修订历史（KCL 载体）；访问日志 |
| KnowledgeGap | 知识缺口（brain/memory/gaps） |
| AgentMemoryEntry / AgentTaskEvaluation | 代理记忆条目；代理任务评估 |
| KnowledgeAsset / KnowledgeAssetVersion / KnowledgeDerivative / KnowledgeIndexSnapshot / KnowledgeQuery / KnowledgeEvidence | 知识资产平面（kind/sensitivity/aclVersion/approvalStatus + 版本/派生/索引快照/查询/证据，@@map 表名 knowledge_assets 等，2026-08-15 迁移族） |

### 2.8 搜索/研究/浏览器（8）

| 模型 | 用途要点 |
| --- | --- |
| SearchTask / SearchActionReceipt / SearchEvidenceRecord / SearchCacheEntry | 搜索任务、动作回执、证据记录、缓存条目（search 域） |
| SearchReport / ResearchRenderCache | 搜索/研究报告（报告渲染 HTML 缓存，含 TTL 迁移） |
| BrowserProfile / LiveBrowserSession | 浏览器画像与实时浏览器会话（browser profiles/sessions API） |

### 2.9 IM 渠道与邮件（6）

| 模型 | 用途要点 |
| --- | --- |
| ImChannelAccount | IM 渠道账号：channel(feishu/wecom/telegram/whatsapp/discord)、ingressMode(webhook/gateway_ws/gateway_cli)、AES 加密凭据、[workspaceId,channel] 唯一（代表模型，2026-09-02 im_channels_p0） |
| ImUserBinding | 平台用户绑定（Web 生成绑定码 -> IM /bind 消费 -> active） |
| ImChatMapping / ImInboundMessage | 渠道会话映射；入站消息 |
| EmailTemplate / EmailSendLog | 邮件模板与发送日志 |

### 2.10 订阅/计费/预算/增长（17）

| 模型 | 用途要点 |
| --- | --- |
| Subscription / Invoice / PaymentMethod / PaymentOrder | 订阅/发票/支付方式/支付订单（payment_order 2026-08-28 迁移） |
| CreditLedger / RewardLedger / ModelUsageRecord | 积分账本 / 奖励账本 / 模型用量记录（含治理引用迁移 2026-09-05） |
| BudgetPolicy | 预算策略（budget-policies） |
| Invite / InviteCampaign / WaitlistEntry / InviteToken / TesterWorkspaceBinding / InviteOnboardingOutbox / InviteEmailOutbox / InviteRecipientBatch | 邀约增长族（activate-campaign 到 outbox 消费到 redeem；recipient 加密 AES-GCM；TESTER 工作空间隔离） |
| FeedbackRecord | 用户反馈 |

### 2.11 内容工厂/媒体增长（23）

| 模型 | 用途要点 |
| --- | --- |
| IcpProfile / ComplianceProfile / SequenceTemplate / Prospect / ProspectAssessment / OutreachDraft | ICP 画像/合规/序列模板/线索/评估/外联草稿（growth/icp、outbound 路由） |
| PersonaProfile / VoiceProfile / BrandKit / RenderProfile | 人设/音色/品牌套件/渲染配置 |
| HotReferenceVideo / ReferenceAnalysis / ProductSnapshot | 爆款参考视频/参考分析/产品快照 |
| GeneratedImage / VideoScript / ShotCandidate / ShotSelection / VoiceTrack / MasterVideo / CoverImage / PerformanceSnapshot | 生成图/视频脚本/镜头候选与选择/音轨/成片/封面/绩效快照（growth/factory 内容管线） |
| CuratedPlugin / PluginPromotionApplication | 外部技能市场策展与推广申请（PluginPromotionStatus 枚举） |

### 2.12 外贸行业首包垂直数据（4）

| 模型 | 用途要点 |
| --- | --- |
| Inquiry / MarketIntelligence / ExchangeRate / Quotation | 询盘、市场情报、汇率、报价（trade 首行业业务数据，seed-trade 等脚本） |

### 2.13 运行时池/调度/审计（12）

| 模型 | 用途要点 |
| --- | --- |
| RuntimePool / RuntimeInstance / RuntimeLease / RuntimeBinding / RuntimeHeartbeat / RuntimeIncident / CircuitBreakerState | Hermes Runtime Pool 族：池/实例/租约(含 capabilityKey 与 sessionId 回链)/绑定/心跳/事件/熔断状态（m9 迁移族 + lease 治理字段 m11_1） |
| UserSchedule / ScheduleExecution | 用户定时/日程与执行记录（schedules API；templates 由独立表外配置） |
| CronContinuitySnapshot / CronHandoffRecord | cron 连续性快照与交接记录（2026-08-29 t_c2_run_heartbeat 迁移） |
| AuditLog | 审计日志：action/detail(JSON)/actor/riskLevel + targetId/targetType/workspaceId 索引族（一切治理动作落这里） |

## 3. 代表模型细节（取自 schema 原文）

### Workspace（line 28 起，租户根）

- 关键标量：`plan` 默认 free、`automationLevel` 默认 L2、`automationL3ConfirmTokenHash`/
  `automationL4ConfirmTokenHash`（sha256 确认短语）、`status`(active/suspended/archived)、
  `kind`(WorkspaceKind，TESTER 用于邀约测试隔离)、`memoryPolicy Json`。
- 关系（出）：members、agents、agentLogs、projects、inviteCampaigns、budgetPolicies、
  testerBindings、onboardingOutboxes、emailOutboxes、recipientBatches、memories、
  memoryRevisions（第 28-60 行可见部分，向下还有大量反向关系）。

### Agent（line 208）

- 关键标量：name/role/description/status/source/category、`bindSkills`/`bindConnectors`/
  `canDo`/`cannotDo`（JSON 数组字符串）、`memoryPermission`(默认 read)、`harnessVersion`、
  `automationLevel`(默认 L2)、industryId/templateId 可选。
- 治理派生字段（B16 修复落库）：harnessStatus、riskLevel、activeCanaryId、latestProposalId/
  latestProposalStatus、policySnapshotVersion、auditTraceId、leaseStatus、runtimeHealth、
  externalPluginHooks（外部技能能力声明）、harnessConfigJson。
- 关系：runLogs(AgentLog[])、skillBindings(SkillBinding[])；索引 [workspaceId]、[industryId]。

### Memory（line 485）

- type(short/mid/long)、content+summary、source、relatedProject/relatedAgent、confidence(0.8)、
  frozen、tags、version、status(active/archived)、可关联 Project/WorkflowRun，
  并有 revisions(MemoryRevision[]，onDelete Cascade)、accessLogs。

### Conversation（line 781）

- workspaceId + userId（数据主权，迁移期可空）+ title + projectId 可选；
  索引含 [workspaceId,userId,updatedAt] 复合索引（L2 列表查询优化）。

### Connector（line 586）

- 定义 + `config Json`（SMTP/IMAP 等）、permissions/usedByAgents（JSON 数组）、
  rateLimit 系列、requiredAutomationLevel(默认 L1)、health/lastHeartbeatAt、packId 可选。

### Skill（line 626）

- inputSchema/outputSchema（JSON Schema 字符串）、skillMdContent、zipPath、isValid、
  automationLevel(默认 L2)、`@@unique([workspaceId, name])`。

## 4. 给代码阅读者的提示

- JSON 数组字符串 vs Json 列：老模型多用 `String` + 序列化，新模型（Harness 治理、知识资产、
  运行时会话）更多用原生 `Json` 与结构化表。
- 关系指针主键形态不统一：多数 `@id` 业务字符串；运行时会话族用 `xxxId @unique` 作为被关联键
  （如 RuntimeLease.runtimeId 指向 RuntimeInstance.runtimeId、Memory.workflowRunId 指向
  WorkflowRun.runId），改代码关联时注意。
- 治理字段多为 additive 落库（历史曾由前端类型声明但被序列化剥离，B16/B17 修复），
  读代码时应以 schema 列存在为准。
- 具体读写入口（服务层）见 05/06/07 篇；迁移与 schema 变更红线见 [11-run-deploy](./11-run-deploy.md) §5。

## 5. 相关章节（Code Wiki 导航）

- [README.md](./README.md) - Code Wiki 入口与总索引
- [00-overview](./00-overview.md) - 产品定位与总体概览
- [01-architecture](./01-architecture.md) - 整体架构与三域
- [02-monorepo](./02-monorepo.md) - 代码组织与依赖
- [03-database](./03-database.md) - 数据模型总览（本篇）
- [04-frontend](./04-frontend.md) - 前端与渲染
- [05-api-server](./05-api-server.md) - API 服务层
- [06-agents-governance](./06-agents-governance.md) - Agent 与治理
- [07-chat-search-memory](./07-chat-search-memory.md) - 对话/搜索/记忆
- [08-connectors-channels](./08-connectors-channels.md) - 连接器与渠道
- [09-growth-packs-plugins](./09-growth-packs-plugins.md) - 增长/行业包/外部技能
- [10-sidecars](./10-sidecars.md) - 运行时池与边车
- [11-run-deploy](./11-run-deploy.md) - 运行与部署

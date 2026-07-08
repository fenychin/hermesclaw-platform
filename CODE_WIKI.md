# HermesClaw-v3 — Code Wiki

> 版本: 3.43.00-dev | 生成日期: 2026-07-08 | 治理文档: [AGENTS.md](AGENTS.md)

---

## 目录

1. [项目概述](#1-项目概述)
2. [系统架构](#2-系统架构)
3. [Monorepo 包组织](#3-monorepo-包组织)
4. [数据库模型](#4-数据库模型)
5. [后端服务层](#5-后端服务层)
6. [API 路由](#6-api-路由)
7. [前端架构](#7-前端架构)
8. [关键类与函数](#8-关键类与函数)
9. [依赖关系图](#9-依赖关系图)
10. [项目运行方式](#10-项目运行方式)

---

## 1. 项目概述

### 1.1 一句话定义

HermesClaw-v3 是面向中小企业的 **AI 数字员工操作系统**，由三大运行域组成：

| 域 | 名称 | 职责 |
|---|------|------|
| 控制内核 | **Hermes Control Kernel** | 意图理解、规划、记忆、编排、策略、治理与进化 |
| 执行运行时 | **OpenClaw Execution Runtime** | 多通道会话、连接器动作、设备协作、现场数据采集与事件回传 |
| 行业插件层 | **Industry Pack Layer** | 行业模板、岗位技能、知识包、工作流模板、指标模型与连接器映射 |

### 1.2 技术栈

| 层级 | 技术 |
|------|------|
| 框架 | Next.js 16 (App Router + Turbopack) |
| 前端 | React 19, Tailwind CSS 4, Zustand, shadcn/ui, Framer Motion |
| 后端 | Next.js API Routes, Prisma ORM, PostgreSQL |
| 认证 | NextAuth.js v5 (JWT + OAuth) |
| AI/LLM | Anthropic Claude, DeepSeek, AI SDK |
| 可视化 | Three.js (3D), Recharts (图表), D3.js (2D 降级) |
| 包管理 | pnpm 11 + Turborepo |
| 测试 | Vitest, Testing Library, Supertest |
| 部署 | Docker, Vercel, 阿里云 ECS |

### 1.3 治理文档索引

| 文档 | 路径 | 说明 |
|------|------|------|
| AGENTS.md | [AGENTS.md](AGENTS.md) | 最高规则文档，定义系统边界、三域原则、治理安全 |
| SOUL.md | [SOUL.md](SOUL.md) | Hermes Agent 人格与用户交互规范 |
| CLAUDE.md | [CLAUDE.md](CLAUDE.md) | 开发约定、版本演进、模块实现细节 |
| PRD | [prd.md](prd.md) | 产品需求文档 |
| API2.0.md | [API2.0.md](API2.0.md) | API 版本化规范 |

---

## 2. 系统架构

### 2.1 三域架构图

```
┌─────────────────────────────────────────────────────────────────┐
│                    HermesClaw-v3 System                          │
├─────────────────────────────────────────────────────────────────┤
│  ┌─────────────────────┐    ┌──────────────────────────────┐    │
│  │ Hermes Control      │    │ OpenClaw Execution Runtime   │    │
│  │ Kernel              │◄──►│                              │    │
│  │ • Intent 解析       │    │ • Channel/Device 路由        │    │
│  │ • Workflow 编排     │    │ • 连接器执行 (Email/GitHub/)  │    │
│  │ • Memory 管理       │    │ • ActionReceipt 回传         │    │
│  │ • Model Router      │    │ • 浏览器/移动端代理          │    │
│  │ • Harness 治理      │    │ • SSE 事件发射               │    │
│  │ • Audit 审计        │    │                              │    │
│  └─────────┬───────────┘    └──────────────┬───────────────┘    │
│            │                               │                     │
│            └───────────┬───────────────────┘                     │
│                        │                                         │
│  ┌─────────────────────┴─────────────────────────────────────┐  │
│  │ Industry Pack Layer                                       │  │
│  │ • 外贸行业包 (trade)  • 更多行业模板...                    │  │
│  │ • Skill Packs  • Workflow Templates  • Connector Mapping  │  │
│  └───────────────────────────────────────────────────────────┘  │
└─────────────────────────────────────────────────────────────────┘
```

### 2.2 运行时契约

三域通过标准化契约对象通信（定义于 `packages/event-contracts/`）：

- **TaskEnvelope** — 任务封装（Hermes → OpenClaw）
- **ExecutionEvent** — 执行事件（OpenClaw → Hermes）
- **ActionReceipt** — 动作回执（执行结果证明）
- **ExecutionSummary** — 执行摘要
- **CapabilityRegistration** — 能力注册
- **ConnectorLease** — 连接器租约
- **HumanApprovalCheckpoint** — 人工审批检查点

### 2.3 进化闭环

```
执行 → 反馈 → 评估 → 提案 → 审批 → 灰度 → 生效 → 复盘
```

---

## 3. Monorepo 包组织

### 3.1 包结构总览

```
HermesClaw-v3/
├── apps/
│   └── web/                    # Next.js 主应用 (@hermesclaw/web)
├── packages/
│   ├── event-contracts/        # 跨域契约层
│   ├── hermes-kernel/          # Hermes 控制内核
│   ├── hermes-runtime-pool/    # Runtime 池管理
│   ├── industry-pack-sdk/      # 行业包 SDK
│   ├── openclaw-adapter/       # OpenClaw 适配器
│   └── shared-types/           # 共享类型
├── prisma/                     # 数据库 Schema + 种子数据
├── docker/                     # Docker 部署配置
├── docs/                       # 项目文档
├── scripts/                    # 运维脚本
└── tests/                      # 端到端测试
```

### 3.2 各包详细说明

#### 3.2.1 `packages/event-contracts` — 跨域契约层（v1.0）

**职责**: 使用 Zod 单源定义所有跨域契约对象，是三域通信的共享底层。

**核心导出**:

| 模块 | 主要类型/Schema |
|------|----------------|
| `shared.ts` | `AutomationLevel`, `RiskLevel`, `EventType`, `ExecutionStatus`, `TypedExecutionEvent` |
| `task-envelope.ts` | `TaskEnvelope`, `createTaskEnvelope()` |
| `execution-event.ts` | `ExecutionEvent` |
| `action-receipt.ts` | `ActionReceipt`, `generateReceiptHash()` |
| `execution-summary.ts` | `ExecutionSummary` |
| `capability-registration.ts` | `CapabilityRegistration`, `CapabilityDescriptor` |
| `connector-lease.ts` | `ConnectorLease`, `ConnectorExecuteInput` |
| `human-approval-checkpoint.ts` | `HumanApprovalCheckpoint`, `isCheckpointExpired()` |
| `harness-proposal.ts` | `HarnessProposal` |
| `harness-bundle.ts` | `HarnessBundle`, `AgentPolicy`, `WorkflowTemplate` |
| `industry-manifest.ts` | `IndustryManifest` |
| `agent-message.ts` | `AgentMessage` (多 Agent 通信协议) |
| `orchestration-session.ts` | `OrchestrationSession` |
| `search.ts` | `SearchTaskEnvelope`, `SearchEvidencePack` |
| `runtime-pool.ts` | `RuntimeLease`, `RuntimeInvokeRequest`, `RuntimeIncident` |
| `audit-action.ts` | `AuditAction` 枚举 |
| `channel-metadata.ts` | `ChannelMetadata` (discriminated union by channelType) |
| `skill-draft.ts` | `SkillDraft` (Skill 自学习产出) |

**零依赖原则**: 此包不导入任何 `src/lib/server/*` 或 `@/` 别名，是所有域的共享底层。

#### 3.2.2 `packages/hermes-kernel` — Hermes 控制内核

**职责**: 提供意图理解、规划、策略检查、记忆管理、工作流编排等核心能力。

**核心导出**:

| 模块 | 关键函数 | 说明 |
|------|---------|------|
| `orchestration.ts` | `createTaskEnvelope()`, `orchestrate()`, `parseIntent()` | 任务编排与意图解析 |
| `memory.ts` | `memoryRead()`, `memoryWrite()` | 记忆读写 |
| `policy.ts` | `checkPolicy()`, `enforceBoundary()`, `enforceAutomationGate()` | 策略检查与边界执行 |
| `handlers/chat-handler.ts` | `executeChatStream()`, `createSseResponse()` | 聊天 SSE 流 |
| `handlers/task-handler.ts` | `handleQuickTask()` | 快捷任务处理 |
| `handlers/harness-handler.ts` | `runHarnessEvaluation()`, `approveHarnessProposal()`, `startCanary()` | Harness 治理 |
| `handlers/agent-handler.ts` | `listAgents()`, `createAgent()`, `executeAgent()` | Agent CRUD |
| `handlers/connector-handler.ts` | `listConnectors()`, `authorizeConnector()` | 连接器管理 |
| `handlers/orchestrator-handler.ts` | `createOrchestratorEnvelope()`, `dispatchOrchestration()` | 多 Agent 编排 |
| `handlers/report-handler.ts` | `generateReport()` | 报告生成 |
| `handlers/dashboard-handler.ts` | `getDashboardStats()` | 仪表盘统计 |
| `handlers/brain-handler.ts` | `getBrainStats()` | 大脑中枢统计 |
| `handlers/workflow-handler.ts` | `listWorkflows()`, `cancelWorkflowRun()` | 工作流管理 |
| `handlers/workspace-handler.ts` | `listWorkspaceMembers()`, `updateWorkspaceSettings()` | 工作空间管理 |
| `harness/lifecycle.ts` | `canTransition()`, `shouldPromoteCanary()`, `DEFAULT_CANARY_THRESHOLDS` | Canary 生命周期 |
| `search/` | `createSearchIntentRouter()`, `createSearchPolicy()` | 联网搜索策略 |

**三域约束**: 禁止导入 React 组件，禁止直接导入 openclaw-adapter 内部实现，与 OpenClaw 通信必须通过 event-contracts 类型。

#### 3.2.3 `packages/hermes-runtime-pool` — Runtime 池管理

**职责**: 管理 Hermes Agent 的多租户生产化 Runtime 生命周期，包括实例池化、租约管理、心跳监控与事件处理。

**核心模型**: `RuntimePool`, `RuntimeInstance`, `RuntimeLease`, `RuntimeBinding`, `RuntimeHeartbeat`, `RuntimeIncident`

**租约模式**: `exclusive` (独占), `sticky` (粘性长驻), `ephemeral` (短租)

#### 3.2.4 `packages/industry-pack-sdk` — 行业包 SDK

**职责**: 提供行业包开发所需的工具类和接口，处理行业相关的数据结构和技能注册逻辑。

#### 3.2.5 `packages/openclaw-adapter` — OpenClaw 适配器

**职责**: 封装浏览器运行时、执行器功能，负责与外部系统交互。包含 SSE Mock 事件生成器 (`intel-mock-generator.ts`) 和 Tavily Web Search 适配器 (`web-search.ts`)。

**三域归属**: 仅做外部 HTTP 封装与错误归一化，不做策略决策与 LLM 推理。

#### 3.2.6 `packages/shared-types` — 共享类型

**职责**: 跨模块使用的通用类型定义，如 Session 相关类型。

---

## 4. 数据库模型

### 4.1 数据库概览

- **数据库**: PostgreSQL (生产) / SQLite (开发/测试)
- **ORM**: Prisma 7.x
- **Schema 位置**: `prisma/schema.prisma`
- **Client 输出**: `apps/web/src/generated/prisma-v2/`

### 4.2 核心模型分类

#### 多租户与用户

| 模型 | 说明 |
|------|------|
| `Workspace` | 工作空间，多租户隔离根 |
| `WorkspaceMember` | 成员角色 (OWNER/ADMIN/MEMBER/VIEWER) |
| `WorkspaceSettings` | 模型路由、工作流引擎配置 |
| `User` | 用户认证 (next-auth) |
| `Account` / `Session` | OAuth 账户 / 会话 |

#### 智能体生态

| 模型 | 说明 |
|------|------|
| `Agent` | 智能体定义 (name, role, skills, connectors, automationLevel) |
| `Skill` | 技能定义 (input/output schema, automationLevel, source) |
| `SkillBinding` | Agent ↔ Skill 多对多绑定 |
| `Connector` | 连接器 (email, GitHub, Slack 等) |
| `ConnectorSetup` | 连接器加密凭证 |
| `ToolRegistry` | 工具注册表 (受控工具接入) |
| `ToolGrant` | 工具授权 Token (≤1h 有效期) |
| `LearnedSkillDraft` | Skill 自学习产出草稿 |

#### 记忆与知识

| 模型 | 说明 |
|------|------|
| `Memory` | 三级记忆 (short/mid/long) |
| `MemoryRevision` | 记忆修订历史 (KCL 知识变更日志) |
| `MemoryAccessLog` | 记忆访问日志 (hit/miss 统计) |
| `KnowledgeGap` | 知识缺口追踪 |
| `AgentMemoryEntry` | Agent 级记忆补丁 |

#### 工作流与编排

| 模型 | 说明 |
|------|------|
| `Workflow` | 工作流定义 (DAG nodes/edges) |
| `WorkflowRun` | 工作流运行实例 |
| `WorkflowNodeRun` | 旧版节点运行记录 |
| `StepRun` | 新版步骤运行记录 (stepId, capabilityId) |
| `OrchestrationSession` | 多 Agent 编排会话 |
| `SubAgentTask` | 子 Agent 任务 |
| `AgentMessage` | Agent 间通信消息 |

#### 治理与审计

| 模型 | 说明 |
|------|------|
| `AuditLog` | 审计日志 (所有高危操作) |
| `ApprovalCheckpoint` | 审批检查点 |
| `RuntimeApprovalExecution` | Runtime 审批执行状态 |
| `HarnessProposal` | Harness 升级提案 |
| `HarnessSnapshot` | 策略快照 |
| `HarnessCanary` | Canary 灰度 |
| `HarnessRollback` | 回滚记录 |
| `EvolutionLog` | 进化调度器日志 |
| `ReasoningTrace` | 推理轨迹 (透明化展示) |

#### 执行与交付

| 模型 | 说明 |
|------|------|
| `ActionReceipt` | 动作回执 (SHA-256 证据哈希) |
| `ExecutionSummary` | 执行摘要 |
| `ConnectorLease` | 连接器租约 |
| `Artifact` | AI 生成物 / 文件追踪 |

#### 会话模型 (M4 Session Triad)

| 模型 | 说明 |
|------|------|
| `HermesCognitiveSession` | 认知会话 (认知上下文) |
| `OpenClawDeliverySession` | 投递会话 (通道/设备上下文) |
| `WorkflowSession` | 业务级会话 (串联认知与投递) |

#### 搜索与浏览器

| 模型 | 说明 |
|------|------|
| `SearchTask` | 搜索任务 |
| `SearchActionReceipt` | 搜索动作回执 |
| `SearchEvidenceRecord` | 证据包索引 |
| `SearchReport` | 深度研究报告 |
| `BrowserProfile` | 浏览器会话画像 |
| `LiveBrowserSession` | 活跃浏览器会话 |

#### 业务域 (外贸)

| 模型 | 说明 |
|------|------|
| `Project` | 项目空间 |
| `Inquiry` | 询盘 |
| `MarketIntelligence` | 市场情报 |
| `ExchangeRate` | 汇率监测 |
| `Quotation` | 报价 |
| `Task` | 任务 |
| `Report` | AI 报告 (晨报/晚报/周报) |

#### 能力版本与行业包

| 模型 | 说明 |
|------|------|
| `CapabilityVersion` | 能力版本管理 (semver) |
| `CapabilityUsageLog` | 能力调用遥测 |
| `IndustryPackInstallation` | 行业包安装记录 |

#### 邮件与计费

| 模型 | 说明 |
|------|------|
| `EmailTemplate` | 邮件模板 |
| `EmailSendLog` | 邮件发送日志 |
| `Subscription` / `Invoice` / `PaymentMethod` | 账单与订阅 |
| `CreditLedger` / `RewardLedger` / `Invite` | 积分与奖励 |

#### Runtime Pool

| 模型 | 说明 |
|------|------|
| `RuntimePool` | 运行时池 |
| `RuntimeInstance` | 运行时实例 |
| `RuntimeLease` | 运行时租约 |
| `RuntimeBinding` | 能力绑定 |
| `RuntimeHeartbeat` | 心跳 |
| `RuntimeIncident` | 事件 (故障/降级) |

#### 其他

| 模型 | 说明 |
|------|------|
| `FileRecord` | 文件资料库 |
| `UserSchedule` | 用户定时任务 |
| `Secret` / `ApiKey` | 密钥管理 |
| `UserPreference` | 用户偏好 |
| `AgentTaskEvaluation` | Agent 任务评估 |
| `Conversation` / `ConversationMessage` | 对话历史 |

### 4.3 关键设计原则

1. **多租户隔离**: 所有业务模型均包含 `workspaceId` + `@@index([workspaceId])`
2. **审计不可篡改**: AuditLog 禁止物理删除，仅软标记归档
3. **凭证安全**: 密码/密钥使用 `env:PLACEHOLDER` 前缀或 AES-256-GCM 加密存储
4. **幂等性**: 写操作使用 `idempotencyKey` 防重放
5. **四层日志链**: AuditLog → ActionReceipt → ExecutionSummary → AgentLog 通过 `workflowRunId` 顶层关联

---

## 5. 后端服务层

### 5.1 服务层目录结构

```
apps/web/src/lib/server/
├── api-handler.ts           # API 请求统一处理
├── api-response.ts          # 标准响应格式
├── approval.ts              # 审批流程引擎
├── audit.ts                 # 审计日志服务
├── agent-log.ts             # Agent 运行日志
├── agents-md.ts             # AGENTS.md 解析
├── boundary.ts              # 三域边界检查
├── brain.ts                 # 大脑中枢服务
├── canary.ts                # Canary 灰度
├── connectors.ts            # 连接器管理
├── crypto.ts                # 加密工具
├── exceptions.ts            # 统一异常类型
├── guardrail.ts             # 安全护栏
├── harness-eval.ts          # Harness 评估引擎
├── harness-llm.ts           # LLM 评估工具
├── llm-provider.ts          # LLM 提供商 (Anthropic, DeepSeek)
├── mail-service.ts          # 邮件服务
├── mock-store.ts            # Mock 数据存储
├── model-router.ts          # 模型路由
├── orchestrator.ts          # 多 Agent 编排器
├── output-guard.ts          # 输出安全护栏
├── rollback.ts              # 回滚服务
├── skills.ts                # 技能管理
├── validators.ts            # 输入校验
├── connectors/              # 连接器实现
│   └── email-connector.ts   # Email 连接器 (SMTP/IMAP)
├── workflow/                # 工作流引擎
│   ├── runtime-engine.ts    # 运行时引擎
│   ├── dag-engine.ts        # DAG 引擎 (旧版)
│   ├── dag-runner.ts        # DAG 运行器 (旧版)
│   ├── dag-types.ts         # DAG 类型
│   ├── skill-executor.ts    # Skill 节点执行器
│   ├── data-write-executor.ts # Data-Write 节点执行器
│   ├── subworkflow-executor.ts # 子工作流执行器
│   ├── scheduler.ts         # 任务调度器
│   └── utils/
│       └── topo-sort.ts     # 拓扑排序
├── agent-runtime/           # Agent 运行时
│   └── heartbeat-scheduler.ts # 心跳调度器
├── industry-pack-loader.ts  # 行业包加载器
├── capability-registry.ts   # 能力注册中心
├── harness-snapshot.ts      # Harness 快照
├── agent-wizard-service.ts  # Agent 创建向导服务
└── intent-service.ts        # 意图解析服务
```

### 5.2 核心服务详解

#### 5.2.1 `audit.ts` — 审计日志服务

**职责**: 记录所有高危/治理操作，支持预记录模式 (pending → success/failed)。

**关键函数**:
- `writeAuditLog(input)` — 写入审计日志 (向后兼容)
- `createAuditEntry(input)` — 预记录审计条目 (pending 状态)
- `updateAuditEntry(id, status)` — 更新审计条目状态
- `actorFromSession()` — 从登录会话解析操作者

**审计动作**: 使用 `AuditAction` 枚举，包括 `AGENT_DELETE`, `CONNECTOR_EXECUTE`, `PROPOSAL_APPROVE`, `PACK_INSTALL` 等。

#### 5.2.2 `approval.ts` — 审批流程引擎

**职责**: 管理 HumanApprovalCheckpoint 生命周期，支持提案审批 (72h) 和高危动作审批 (24h)。

**关键常量**:
- `PROPOSAL_APPROVAL_EXPIRY_MS` = 72h
- `HIGH_RISK_ACTION_APPROVAL_EXPIRY_MS` = 24h

**关键函数**:
- `createApprovalCheckpoint()` — 创建审批检查点
- `approveCheckpoint()` — 审批通过
- `rejectCheckpoint()` — 审批拒绝
- `checkAutomationGate()` — 自动化门禁检查

**审批防线**: 普通成员只能操作本人发起的审批工单 (AGENTS.md §6.5)。

#### 5.2.3 `orchestrator.ts` — 多 Agent 编排器

**职责**: 管理多 Agent 编排会话，支持四种执行模式。

**关键常量**:
- `DEFAULT_SESSION_TIMEOUT_MS` = 15min
- `MAX_SUB_AGENTS` = 8
- `SUB_AGENT_TASK_TIMEOUT_MS` = 5min

**执行模式**: `sequential` | `parallel` | `conditional` | `human-in-loop`

**结果合并策略**: `union` | `append` | `first-wins` | `majority`

**错误类型**: `OrchestrationSessionNotFoundError`, `SubAgentLimitExceededError`, `SessionTimeoutError` 等 6 个。

#### 5.2.4 `canary.ts` — Canary 灰度

**职责**: 管理 Harness 提案的灰度发布、指标观察与自动晋级/回滚。

**关键阈值** (来自 `DEFAULT_CANARY_THRESHOLDS`):
- 晋级: `errorRate < 5%`, `successRate > 90%`
- 紧急回滚: `errorRate > 20%`

**观察窗口**: 默认 24h，可自定义。

#### 5.2.5 `rollback.ts` — 回滚服务

**职责**: 原子事务性回滚 Agent 状态，双向清退灰度期间新增的绑定关系。

**触发方式**: 自动 (Cron 巡检) 或手动 (API)。

#### 5.2.6 `llm-provider.ts` — LLM 提供商

**职责**: 统一 LLM 调用接口，支持 Anthropic 和 DeepSeek。

**关键函数**:
- `callDeepSeekJson()` — DeepSeek JSON 模式调用
- `callLlmText()` — 通用文本调用
- `selectModel()` — 根据 WorkspaceSettings 路由模型

#### 5.2.7 `model-router.ts` — 模型路由

**职责**: 根据 taskType (chat/workflow/analysis/generation) 和 WorkspaceSettings 选择 LLM 提供商和模型。

#### 5.2.8 `guardrail.ts` — 安全护栏

**职责**: 输出安全护栏，防止敏感信息泄露和违规内容生成。

#### 5.2.9 `workflow/runtime-engine.ts` — 工作流运行时引擎

**职责**: 新版工作流执行引擎，支持串行/并行/条件分支/人工介入四种模式。

**关键常量**:
- WorkflowRun 整体超时: 30min
- 单 Step 超时: 60s

**状态机**: `pending → running → waiting → completed | failed | cancelled`

#### 5.2.10 `connectors/email-connector.ts` — Email 连接器

**职责**: SMTP 邮件发送，支持模板渲染 (Mustache)、退订链接、速率限制、租约校验。

**高危门禁**: 单次收件人 > 10 需 `leaseToken` 授权。

**隐私防护**: AuditLog 和 EmailSendLog 中不记录 bodyHtml/bodyText。

---

## 6. API 路由

### 6.1 路由结构

```
/app/api/
├── agents/                    # 智能体 CRUD
│   ├── route.ts               # GET (列表) / POST (创建)
│   ├── [id]/route.ts          # GET/PUT/DELETE
│   └── wizard-create/route.ts # POST (向导创建)
├── agents-md/route.ts         # AGENTS.md 内容
├── approvals/route.ts         # 审批管理
├── audit/route.ts             # 审计日志查询
├── brain/kpi/route.ts         # 大脑 KPI
├── chat/route.ts              # 聊天 SSE 流
├── connectors/                # 连接器管理
├── dashboard/route.ts         # 仪表盘数据
├── files/route.ts             # 文件管理
├── health/route.ts            # 健康检查
├── inquiries/route.ts         # 询盘管理
├── memory/route.ts            # 记忆管理
├── metrics/route.ts           # 指标数据
├── models/route.ts            # 模型配置
├── projects/route.ts          # 项目管理
├── recent/route.ts            # 最近活动
├── reports/route.ts           # 报告生成
├── rollbacks/route.ts         # 回滚操作
├── schedules/route.ts         # 定时任务
├── sessions/route.ts          # 会话管理
├── skills/route.ts            # 技能管理
├── tasks/route.ts             # 任务管理
├── tools/route.ts             # 工具管理
├── workflows/                 # 工作流
│   ├── route.ts               # 列表
│   └── run/route.ts           # 运行
├── workspace/route.ts         # 工作空间
├── industry-packs/            # 行业包管理
├── intel/                     # 行业情报
│   └── skill-test/[skillId]/  # 技能测试 (dev-only)
├── cron/                      # 定时任务
│   ├── canary-eval/           # Canary 评估
│   ├── capability-health/     # 能力健康检查
│   └── workflow-timeout/      # 工作流超时巡检
└── auth/                      # 认证 (next-auth)
```

### 6.2 路由约定

- **API 路由文件** ≤ 40 行，业务逻辑在 `lib/server/*` 服务中
- **RBAC 校验**: 所有路由必须包含 `workspaceId` 归属校验
- **写操作**: 必须经过 middleware 的 session 认证
- **DEV_BYPASS_ROUTES**: 开发环境免认证路由白名单

### 6.3 Middleware 认证流程

1. 静态资源 / 认证回调 / 健康检查 → 直接放行
2. API 路由:
   - 系统级 cron/webhook → 放行
   - 开发环境免认证路由 → 放行
   - 写操作 (POST/PUT/PATCH/DELETE) → 检查 session token
3. 页面路由:
   - 公开页面 → 放行
   - 其他 → 未登录重定向 `/login`

---

## 7. 前端架构

### 7.1 路由结构 (App Router)

```
/app/
├── (auth)/                    # 认证路由组
│   └── login/page.tsx
├── (marketing)/               # 营销落地页
│   └── page.tsx               # 首页
├── (workspace)/               # 工作空间路由组 (需登录)
│   ├── workspace/
│   │   ├── chat/              # 对话页
│   │   ├── agents/            # 智能体列表 + 详情
│   │   └── page.tsx           # 仪表盘
│   ├── projects/              # 项目空间
│   ├── foreign-trade/         # 外贸工作台
│   ├── industry-intelligence/ # 行业舆情大屏
│   ├── brain/                 # 智慧大脑
│   │   ├── memory/            # 记忆体
│   │   ├── skills/            # 技能
│   │   ├── agents/            # 大脑 Agent
│   │   └── kpi/               # 大脑 KPI
│   ├── approvals/             # 审批中心
│   ├── files/                 # 文件中心
│   ├── settings/              # 设置
│   │   ├── team/              # 团队与权限
│   │   ├── harness/           # Harness 审批
│   │   ├── capabilities/      # Capability × Runtime
│   │   ├── runtime/           # Runtime 实例
│   │   └── runtime-approvals/ # Runtime 审批
│   └── rewards/               # 推荐奖励
├── billing/                   # 账单与订阅
├── invite/[code]/             # 邀请注册
├── mobile/tasks/              # 移动端任务
└── knowledge/media/           # 媒体库 (语音/图像/视频)
```

### 7.2 状态管理 (Zustand)

遵循 AGENTS.md §8.1 三域 Store 隔离原则:

| Store | 文件 | 职责 |
|-------|------|------|
| `sessionStore` | `session-store.ts` | 会话态: 流式聊天、历史列表、WebSocket 推送 |
| `agentConfigStore` | `agent-config-store.ts` | 配置态: 智能体列表、技能 patches，禁止混入会话状态 |
| `sessionContextStore` | `session-context-store.ts` | 桥接: 仅传递 `agentId`/`workspaceId` 等 ID 字符串 |

**隔离防线**: `/brain` 页面绝对禁止 import 任何工作空间 Store。

### 7.3 组件库

- **UI 组件**: `components/ui/` — 基于 shadcn/ui (Button, Card, Dialog, Tabs, Sheet 等)
- **业务组件**: `components/agents/`, `components/chat/`, `components/dashboard/` 等
- **Markdown 渲染**: `normalize-markdown.ts` + `repairMarkdownTables` 管道

### 7.4 可视化

| 技术 | 用途 |
|------|------|
| Three.js | 3D 知识图谱 (Nebula) |
| D3.js | 2D 降级渲染 (移动端/低性能) |
| Recharts | 数据图表 |
| Framer Motion | 动画 |

### 7.5 行业情报中心 (SSE)

- **心跳调度器**: `agent-runtime/heartbeat-scheduler.ts` — 每 10s 检查 Agent 心跳
- **SSE 事件**: `intel-sse-events.ts` — `flowTick`, `signal`, `heartbeat`, `alert`, `topology.updated`
- **图谱渲染**: Three.js 3D (桌面) + D3.js 2D (降级)，Worker 布局计算

---

## 8. 关键类与函数

### 8.1 契约层 (event-contracts)

| 函数/类型 | 说明 |
|----------|------|
| `createTaskEnvelope(input)` | 创建标准 TaskEnvelope |
| `generateReceiptHash(receipt)` | 生成 SHA-256 ActionReceipt 证据哈希 |
| `isCheckpointExpired(checkpoint)` | 判断审批检查点是否过期 |
| `isHighRiskWithoutReceipt(action)` | 判断无回执写操作是否高风险 |
| `validateChannelMetadata(metadata)` | 校验渠道元数据 |

### 8.2 内核层 (hermes-kernel)

| 函数 | 说明 |
|------|------|
| `parseIntent(input)` | 解析用户意图 |
| `orchestrate(plan)` | 编排任务执行 |
| `checkPolicy(input)` | 策略检查 |
| `enforceAutomationGate(params)` | 自动化门禁执行 |
| `executeChatStream(deps, input)` | 聊天 SSE 流执行 |
| `handleQuickTask(deps, input)` | 快捷任务处理 |
| `runHarnessEvaluation(deps, input)` | 触发 Harness 评估 |
| `shouldPromoteCanary(metrics, thresholds)` | Canary 晋级判断 |

### 8.3 服务层 (apps/web)

| 函数 | 文件 | 说明 |
|------|------|------|
| `writeAuditLog(input)` | `audit.ts` | 写入审计日志 |
| `createAuditEntry(input)` | `audit.ts` | 预记录审计条目 |
| `createApprovalCheckpoint()` | `approval.ts` | 创建审批检查点 |
| `checkAutomationGate()` | `approval.ts` | 自动化门禁检查 |
| `selectModel(taskType, workspaceId)` | `model-router.ts` | 模型路由选择 |
| `callDeepSeekJson(prompt)` | `llm-provider.ts` | DeepSeek JSON 调用 |
| `parseWizardIntent(input)` | `intent-service.ts` | 向导意图解析 |
| `createAgentWizard(input)` | `agent-wizard-service.ts` | Agent 向导创建 |
| `installIndustryPack()` | `industry-pack-loader.ts` | 行业包安装 |
| `sendEmail(connector, options)` | `email-connector.ts` | 邮件发送 |

### 8.4 工作流引擎 (workflow/)

| 函数 | 文件 | 说明 |
|------|------|------|
| `runWorkflow(runId)` | `runtime-engine.ts` | 启动工作流执行 |
| `executeStep(step)` | `runtime-engine.ts` | 执行单个步骤 |
| `executeSkillNode(node)` | `skill-executor.ts` | 执行 Skill 节点 |
| `executeDataWrite(node)` | `data-write-executor.ts` | 执行数据写入节点 |
| `executeSubworkflow(node)` | `subworkflow-executor.ts` | 执行子工作流 |
| `topoSortFlat(nodes, edges)` | `topo-sort.ts` | 拓扑排序 (平铺) |
| `topoSortLayers(nodes, edges)` | `topo-sort.ts` | 拓扑排序 (分层) |

### 8.5 前端 Hooks

| Hook | 文件 | 说明 |
|------|------|------|
| `useChat()` | `useChat.ts` | 聊天核心逻辑 |
| `useSessionStore()` | `session-store.ts` | 会话状态 |
| `useAgentConfigStore()` | `agent-config-store.ts` | Agent 配置状态 |
| `useIntelStream()` | `use-intel-stream.ts` | 行业情报 SSE 流 |
| `useNebulaRender()` | `use-nebula-render.ts` | 3D 图谱渲染 |
| `useModelRouting()` | `use-model-routing.ts` | 模型路由 |
| `useBrainFetch()` | `use-brain-fetch.ts` | 大脑中枢数据 |
| `useSearchRun()` | `use-search-run.ts` | 搜索执行 |

---

## 9. 依赖关系图

### 9.1 包间依赖

```
┌────────────────────────────────────────────────────────────────┐
│                        apps/web                                │
│  (Next.js 主应用，消费所有 packages)                            │
└───────┬────────┬────────┬────────┬────────┬───────────────────┘
        │        │        │        │        │
        ▼        ▼        ▼        ▼        ▼
┌──────────┐ ┌────────┐ ┌──────┐ ┌──────┐ ┌──────────────┐
│ hermes-  │ │ event-  │ │shared-│ │open- │ │ industry-    │
│ kernel   │ │contracts│ │types │ │claw- │ │ pack-sdk     │
│          │ │         │ │      │ │adapter│ │              │
└────┬─────┘ └────────┘ └──────┘ └──┬───┘ └──────┬───────┘
     │                              │             │
     │         ┌────────────────────┘             │
     │         │                                  │
     ▼         ▼                                  │
┌────────────────────┐                            │
│  event-contracts   │◄───────────────────────────┘
│  (零依赖底层)       │
└────────────────────┘

┌────────────────────┐
│ hermes-runtime-pool│ ──► event-contracts
└────────────────────┘
```

### 9.2 apps/web 核心依赖

```
apps/web
├── @hermesclaw/event-contracts    (契约定义)
├── @hermesclaw/hermes-kernel      (控制内核)
├── @hermesclaw/hermes-runtime-pool (Runtime 池)
├── @hermesclaw/industry-pack-sdk   (行业包 SDK)
├── @hermesclaw/openclaw-adapter    (OpenClaw 适配器)
├── @hermesclaw/shared-types        (共享类型)
├── @prisma/client                  (数据库 ORM)
├── next-auth                       (认证)
├── @anthropic-ai/sdk               (Claude API)
├── ai                              (Vercel AI SDK)
├── zustand                         (状态管理)
├── three                           (3D 渲染)
├── react-markdown + remark-gfm     (Markdown 渲染)
└── tailwindcss + shadcn/ui         (UI 框架)
```

### 9.3 数据流

```
用户输入 → React Component → API Route (/api/*)
    → lib/server/* Service → Prisma → PostgreSQL
    → LLM Provider (Anthropic/DeepSeek)
    → 响应返回 → Zustand Store → UI 更新

治理流:
AgentLog/StepRun → harness-eval.ts → HarnessProposal
    → approval.ts → ApprovalCheckpoint
    → canary.ts → HarnessCanary → 指标观察 → 晋级/回滚
```

---

## 10. 项目运行方式

### 10.1 环境要求

- **Node.js**: ≥ 20.x
- **pnpm**: ≥ 11.5.2
- **PostgreSQL**: 生产环境 (开发可用 SQLite)
- **openclaw CLI**: 可选 (渠道管理功能需要)

### 10.2 环境变量

创建 `.env` 文件在项目根目录或 `apps/web/`:

```bash
# 数据库
DATABASE_URL="postgresql://user:password@localhost:5432/hermesclaw"

# 认证
AUTH_SECRET="your-auth-secret"
AUTH_URL="http://localhost:3000"

# LLM
ANTHROPIC_API_KEY="sk-ant-..."
DEEPSEEK_API_KEY="sk-..."

# 可选
TAVILY_API_KEY="tvly-..."        # 联网搜索
SMTP_HOST="smtp.example.com"     # 邮件服务
SMTP_PORT="587"
SMTP_USER="user@example.com"
SMTP_PASS="env:SMTP_PASSWORD"    # 使用 env: 前缀引用环境变量
```

### 10.3 安装与启动

```bash
# 1. 安装依赖
pnpm install

# 2. 生成 Prisma Client
pnpm -F @hermesclaw/web db:generate

# 3. 同步数据库 Schema (开发环境)
cd prisma && npx prisma db push

# 4. 种子数据
pnpm -F @hermesclaw/web seed:trade

# 5. 启动开发服务器
pnpm dev

# 6. 浏览器访问
# http://localhost:3000
```

### 10.4 常用命令

| 命令 | 说明 |
|------|------|
| `pnpm dev` | 启动全栈开发服务器 (Turborepo) |
| `pnpm build` | 构建所有包和应用 |
| `pnpm test` | 运行所有测试 |
| `pnpm test:e2e` | 运行 E2E 测试 |
| `pnpm lint` | 运行 ESLint |
| `pnpm check:boundaries` | 三域边界检查 |
| `pnpm -F @hermesclaw/web test` | 运行 web 测试 |
| `pnpm -F @hermesclaw/<pkg> build` | 构建指定包 |
| `pnpm review:export` | 导出审查包 |

### 10.5 Docker 部署

```bash
# 开发环境
docker-compose -f docker/docker-compose.yml up -d

# 生产环境
docker-compose -f docker/docker-compose.prod.yml up -d

# Canary 环境
docker-compose -f docker/docker-compose.canary.yml up -d
```

### 10.6 包构建与重启

修改 `packages/` 下的代码后:

```bash
# 1. 构建变更的包
pnpm -F @hermesclaw/event-contracts build

# 2. 重启 dev server (Turbopack 缓存问题)
# Ctrl+C 停止 → pnpm dev
```

### 10.7 数据库操作

```bash
# 查看数据库
npx prisma studio

# 同步 Schema (开发)
npx prisma db push --schema=prisma/schema.prisma

# 生成迁移
npx prisma migrate dev --schema=prisma/schema.prisma

# 种子数据
pnpm -F @hermesclaw/web seed:trade
```

---

## 附录

### A. 自动化等级 (AutomationLevel)

| 等级 | 含义 |
|------|------|
| L1 | 仅建议级，AI 生成方案，人类手工执行 |
| L2 | 半自动，AI 生成，人工点按触发执行 |
| L3 | 自动执行低风险动作，高风险动作需审批 |
| L4 | 全部自动执行，异常时告警 (默认禁止) |

### B. 风险等级 (RiskLevel)

| 等级 | 含义 |
|------|------|
| low | 低风险 (只读操作) |
| medium | 中风险 (一般写操作) |
| high | 高风险 (需审批) |
| critical | 极高风险 (资金/删除/对外承诺) |

### C. Harness Bundle 生命周期

```
draft → pending → approved → canary → active
                                    ↘ rolled-back
```

### D. 项目版本历史

| 版本 | 日期 | 主要变更 |
|------|------|---------|
| v3.00.00 | 2026-06 | 三域架构重构，Monorepo 化 |
| v3.02.00 | 2026-06-15 | 契约层实现，快照/Canary/回滚 |
| v3.07.00 | 2026-06-15 | Multi-Agent Orchestration + Workflow Runtime |
| v3.12.00 | 2026-06-20 | 推理透明化，节点执行器 (Skill/DataWrite/Subworkflow) |
| v3.28.00 | 2026-06-25 | 四层日志链顶层关联，净化审批防线 |
| v3.42.00 | 2026-06-23 | 行业情报中心，Tavily + DeepSeek 接入 |
| v3.43.00 | 2026-07-05 | Hermes Runtime Pool，M4 Session Triad，Skill 自学习 |
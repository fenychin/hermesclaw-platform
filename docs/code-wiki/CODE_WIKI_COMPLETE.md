# HermesClaw-v3 完整 Code Wiki

> **版本**: v3.00.00  
> **生成日期**: 2026-07-24  
> **项目定位**: 面向中小企业外贸行业的 AI 数字员工基础平台

---

## 目录

1. [项目概述](#1-项目概述)
2. [整体架构](#2-整体架构)
3. [Monorepo 结构与包职责](#3-monorepo-结构与包职责)
4. [数据模型 (Prisma Schema)](#4-数据模型-prisma-schema)
5. [前后端交互架构](#5-前后端交互架构)
6. [API 路由体系](#6-api-路由体系)
7. [核心业务模块](#7-核心业务模块)
8. [前端组件与页面](#8-前端组件与页面)
9. [状态管理](#9-状态管理)
10. [浏览器自动化子系统](#10-浏览器自动化子系统)
11. [安全与治理](#11-安全与治理)
12. [部署与运行](#12-部署与运行)
13. [术语表](#13-术语表)

---

## 1. 项目概述

### 1.1 项目定位

HermesClaw-v3 是一个**面向中小企业外贸行业的 AI 数字员工基础平台**。核心架构遵循 **"Hermes 规划记忆 + OpenClaw 执行"** 的双脑模型，通过**动态 Harness 自演化架构**实现智能体的持续演进。

### 1.2 技术栈

| 层级 | 技术选型 |
|------|----------|
| 运行时 | Node.js 22, TypeScript 5 |
| 前端框架 | Next.js 16 (App Router) + React 19 |
| 样式方案 | Tailwind CSS 4 + shadcn/ui |
| 状态管理 | Zustand + TanStack React Query |
| 数据库 | PostgreSQL 15 + Prisma 7 |
| AI/LLM | Anthropic Claude + DeepSeek (via Vercel AI SDK) |
| 浏览器自动化 | Playwright + CDP (Chrome DevTools Protocol) |
| 包管理 | pnpm 11 + Turborepo |
| 测试 | Vitest + Playwright |
| 容器化 | Docker + docker-compose |
| 子服务 | Python FastAPI (research-service) |

### 1.3 三域原则

项目严格遵循 **三域分离** 架构原则：

```
┌─────────────────────────────────────────────────────────────────┐
│                      三域原则 (Three-Domain Principle)              │
├─────────────────┬───────────────────┬────────────────────────────┤
│  Hermes 控制域   │  OpenClaw 执行域   │  Industry Pack 行业域       │
│  (hermes-kernel) │ (openclaw-adapter)│ (industry-pack-sdk)        │
├─────────────────┼───────────────────┼────────────────────────────┤
│ 记忆管理         │ 任务执行           │ 行业模板/工作流              │
│ 工作流编排        │ 连接器调度         │ 系统提示词                   │
│ 策略评估         │ 浏览器自动化        │ KPI 定义                    │
│ 审批门控         │ 文件生成/预览       │ 行业 Dashboard              │
│ 预算治理         │ 搜索引擎           │ 领域 Schema                 │
│ 意图分类         │ 事件流/SSE         │ 行业 Agent 模板             │
└─────────────────┴───────────────────┴────────────────────────────┘
```

---

## 2. 整体架构

### 2.1 系统拓扑图

```
┌──────────────────────────────────────────────────────────────────────┐
│                        用户浏览器 (Browser)                            │
│          https://hermesclaw.com  /  http://localhost:3000             │
└──────────────────────────────┬───────────────────────────────────────┘
                               │
                               ▼
┌──────────────────────────────────────────────────────────────────────┐
│                    Next.js 16 App Router (apps/web)                   │
│  ┌─────────────┐  ┌──────────────┐  ┌──────────────────────────────┐ │
│  │  React 页面   │  │  API Routes  │  │  Screencast WS Server       │ │
│  │  (app/*)     │  │  (app/api/*)  │  │  (port 7001)                │ │
│  └─────────────┘  └──────┬───────┘  └──────────────────────────────┘ │
│                           │                                           │
│  ┌────────────────────────┼────────────────────────────────────────┐ │
│  │              lib/server (服务层)                                  │ │
│  │  orchestration | audit | guardrail | llm-provider | chat-*      │ │
│  │  browser-screencast | connectors | context-security | workflow  │ │
│  └────────────────────────┼────────────────────────────────────────┘ │
└───────────────────────────┼──────────────────────────────────────────┘
                            │
            ┌───────────────┼───────────────┐
            ▼               ▼               ▼
┌───────────────────┐ ┌───────────┐ ┌──────────────────────┐
│  hermes-kernel    │ │ openclaw  │ │  industry-pack-sdk   │
│  (策略/编排/记忆)   │ │ -adapter  │ │  (行业模板/装载器)     │
│                   │ │ (执行/浏览器│ │                      │
│                   │ │  /文件)    │ │                      │
└────────┬──────────┘ └─────┬─────┘ └──────────┬───────────┘
         │                  │                   │
         └──────────────────┼───────────────────┘
                            │
               ┌────────────┼────────────┐
               ▼            ▼            ▼
        ┌──────────┐ ┌──────────┐ ┌──────────────┐
        │PostgreSQL│ │ OpenClaw │ │Research Svc   │
        │   (DB)   │ │ Gateway  │ │(Python:8100)  │
        └──────────┘ └──────────┘ └──────────────┘
```

### 2.2 请求生命周期

```
用户输入 → API Route (薄门卫)
  → 鉴权 (withRBAC / buildWorkspaceContext)
  → 参数校验 (zod schema)
  → 意图分类 (classifyChatIntent)
  → 策略门控 (checkAutomationGate)
  → 业务处理 (hermes-kernel handler 或 lib/server service)
  → 审计日志 (writeAuditLog, traceId 贯穿全链路)
  → SSE 响应 / JSON 响应
```

### 2.3 审计链路

```
AuditLog → ActionReceipt → ExecutionSummary → AgentLog
  └─ traceId (贯穿所有层级)
  └─ workflowRunId (关联工作流)
```

---

## 3. Monorepo 结构与包职责

### 3.1 目录总览

```
HermesClaw-v3/
├── apps/
│   ├── web/                    # 主 Web 应用 (Next.js 16)
│   └── research-service/       # Python 深度研究子服务 (FastAPI)
├── packages/
│   ├── event-contracts/        # 跨域契约层 (zod schemas)
│   ├── hermes-kernel/          # Hermes 控制内核 (第一域)
│   ├── openclaw-adapter/       # OpenClaw 执行适配器 (第二域)
│   ├── industry-pack-sdk/      # 行业包 SDK (第三域)
│   └── shared-types/           # 共享类型定义
├── prisma/                     # 数据库 Schema + 迁移 + Seed
├── docker/                     # Docker 构建与部署配置
├── scripts/                    # 运维/诊断/种子脚本
├── tests/                      # 全局测试 fixtures/helpers
├── docs/                       # 设计文档与 Code Wiki
└── tools/                      # 审查导出工具
```

### 3.2 packages/event-contracts — 共享契约层

**职责**: 所有跨域契约对象的唯一定义源，使用 zod 强校验。

**核心导出**:
| 契约对象 | 文件 | 用途 |
|----------|------|------|
| `TaskEnvelope` | task-envelope.ts | 任务封装信封 |
| `ExecutionEvent` | execution-event.ts | 执行事件 |
| `ActionReceipt` | action-receipt.ts | 动作回执 |
| `ExecutionSummary` | execution-summary.ts | 执行摘要 |
| `ConnectorLease` | connector-lease.ts | 连接器租约 |
| `HarnessProposal` | harness-proposal.ts | Harness 治理提案 |
| `ConversationProjection` | conversation-projection.ts | 对话投影 |
| `SearchTaskEnvelope` | search.ts | 搜索任务信封 |
| `ResearchBudget` | search.ts | 研究预算 |
| `RuntimeLease` | runtime-pool.ts | 运行时租约 |
| `ContextCapsule` | context-security.ts | 上下文安全胶囊 |
| `ArtifactBlock` | artifact.ts | 文件产物投影 |

### 3.3 packages/agent-os/src/kernel — Hermes 控制内核

**职责**: 策略评估、记忆管理、工作流编排、意图分类、审批门控。**禁止导入 React/UI 依赖**。

**核心模块**:
| 模块路径 | 核心函数 | 职责 |
|----------|---------|------|
| `orchestration/` | `createTaskEnvelope`, `orchestrate`, `parseIntent` | 任务编排 |
| `memory/` | `memoryRead`, `memoryWrite`, `createMemory`, `searchMemory` | 记忆管理 |
| `policy/` | `checkPolicy`, `enforceBoundary`, `enforceAutomationGate` | 策略校验 |
| `handlers/chat-handler.ts` | `executeChatStream`, `createSseResponse` | 对话流处理 |
| `handlers/task-handler.ts` | `handleQuickTask` | 快捷任务 |
| `handlers/browser-handler.ts` | `browserNavigate`, `browserScreenshot`, `browserClick` 等 | AI 浏览器工具 |
| `handlers/harness-handler.ts` | `runHarnessEvaluation`, `approveHarnessProposal`, `promoteCanaryToActive` | Harness 治理 |
| `handlers/agent-handler.ts` | `listAgents`, `createAgent`, `executeAgent` | 智能体管理 |
| `handlers/connector-handler.ts` | `listConnectors`, `createConnector`, `authorizeConnector` | 连接器管理 |
| `handlers/workflow-handler.ts` | `listWorkflows`, `getWorkflow`, `listWorkflowRuns` | 工作流查询 |
| `handlers/workspace-handler.ts` | `listWorkspaceMembers`, `updateWorkspaceSettings` | 工作空间管理 |
| `handlers/dashboard-handler.ts` | `getDashboardStats`, `getDashboardOverview` | 大盘统计 |
| `handlers/brain-handler.ts` | `getBrainStats`, `getBrainOverview` | 大脑统计 |
| `handlers/report-handler.ts` | `generateReport` | 报告生成 |
| `handlers/orchestrator-handler.ts` | `createOrchestratorEnvelope`, `dispatchOrchestration` | 编排调度 |
| `search/` | `createSearchIntentRouter`, `createSearchPolicy`, `createSearchWorkflowPlanner` | 搜索编排 |
| `research/` | `startResearchWorkflow`, `validateResearchReport`, `evaluateResearchReport` | 研究报告工作流 |
| `budget/` | `checkBudget`, `emptyBudgetUsage` | 预算判定 |

### 3.4 packages/agent-os/src/adapter — OpenClaw 执行适配器

**职责**: OpenClaw 上游服务的唯一适配层，包含任务执行、浏览器自动化、文件生成、搜索引擎、事件流。**禁止含 React/UI 依赖**。

**核心模块**:
| 模块路径 | 核心导出 | 职责 |
|----------|---------|------|
| `executor/` | `createOpenClawAdapter`, `ExecutionAdapter` | 执行适配器工厂 |
| `executor/skill-executor.ts` | `validateSkillConfig`, `executeSkillTest` | 技能配置校验 |
| `executor/event-factory.ts` | `createExecutionEvent` | 执行事件统一构造工厂 |
| `browser/` | `createBrowserRuntime`, `createSessionManager`, `createPlaywrightStealthEngine` 等 | 浏览器自动化引擎 |
| `browser/screencast-session.ts` | ScreencastSession 类 | CDP 屏幕录制会话 |
| `browser/playwright-session.ts` | PlaywrightSession 类 | Playwright 浏览器会话 |
| `browser/engines/` | `installBrowserEngines`, `hasFullBrowserStack` | 三引擎安装 (Playwright/Stealth/Patchright) |
| `channel/` | `FeishuChannelAdapter`, `WecomChannelAdapter` | 多渠道消息适配器 |
| `gateway/` | `OpenClawHttpClient`, `createGatewayClient` | Gateway HTTP 客户端 |
| `event-stream/` | `emitEvent`, `subscribeEvents`, `subscribeIntelStream` | 事件发射器与 SSE 流 |
| `web-search/` | `searchWeb`, `searchWebBatch`, `isTavilyAvailable` | Tavily Web 搜索 |
| `artifacts/` | `writeArtifact`, `renderPreview`, `createLocalFilesystemAdapter` | 文件生成与预览 |
| `execute-approved-proposal.ts` | `executeApprovedProposal`, `validateLease` | 执行已审批提案 |
| `action-receipt-publisher.ts` | `publishActionReceipt` | ActionReceipt 发布 |
| `execution-event-publisher.ts` | `publishExecutionEvent` | ExecutionEvent 发布 |

### 3.5 packages/agent-os/src/sdk — 行业包 SDK

**职责**: 行业包的装载、校验、Schema 定义。**禁止写具体行业业务实现，禁止引用 hermes-kernel 或 openclaw-adapter 内部**。

**核心导出**:
- `loadIndustryManifest` — 加载行业包 manifest
- `loadIndustryWorkflows` / `loadIndustryWorkflowDag` — 加载工作流
- `loadIndustryAgents` / `loadIndustrySkills` / `loadIndustryPrompt` — 加载行业资产
- `validateIndustryPackCompatibility` — 兼容性校验
- `compilePackManifest` — Manifest 编译器
- `resolveScenarioPack` — ScenarioPack 解析器

---

## 4. 数据模型 (Prisma Schema)

### 4.1 核心业务模型

数据库使用 PostgreSQL，Schema 定义在 `prisma/schema.prisma`，共 110+ 个模型。

#### 多租户与用户

| 模型 | 关键字段 | 说明 |
|------|---------|------|
| `Workspace` | id, name, plan, automationLevel, kind, memoryPolicy | 工作空间 (多租户隔离单元) |
| `WorkspaceMember` | workspaceId, userId, role (OWNER/ADMIN/MEMBER/VIEWER) | 工作空间成员 |
| `WorkspaceSettings` | defaultModel, taskProviderMap, workflowEngine | 工作空间设置 (模型路由) |
| `User` | email, password, role, status (ACTIVE/DISABLED) | 用户账户 |
| `Account` | provider, providerAccountId | OAuth 账户关联 |
| `Session` | sessionToken, userId, expires | Auth.js 会话 |

#### 智能体与治理

| 模型 | 关键字段 | 说明 |
|------|---------|------|
| `Agent` | name, role, bindSkills, bindConnectors, harnessStatus, automationLevel | 智能体定义 |
| `AgentLog` | agentId, taskName, status, duration, traceId, workflowRunId | 智能体运行日志 |
| `Skill` | name, category, type, executor, config | 技能定义 |
| `SkillBinding` | agentId, skillId, approvalStatus | 技能绑定关系 |
| `Connector` | name, provider, category, credentials, status | 连接器定义 |
| `HarnessProposal` | agentId, type, status, riskLevel, spec | Harness 治理提案 |
| `HarnessCanary` | proposalId, config, metrics, status | 金丝雀发布 |
| `HarnessSnapshot` | proposalId, snapshotData | 治理快照 |
| `HarnessRollback` | proposalId, rollbackSpec, status | 回滚记录 |

#### 工作流与任务

| 模型 | 关键字段 | 说明 |
|------|---------|------|
| `Workflow` | name, type, dag, steps, trigger, enabled | 工作流定义 |
| `WorkflowRun` | runId, workflowId, status, inputContext, stepLogs | 工作流运行实例 |
| `WorkflowNodeRun` | workflowRunId, nodeId, status, outputs | 节点运行记录 |
| `StepRun` | workflowRunId, stepId, status, action, result | 步骤运行记录 |
| `Task` | title, status, priority, assignee, projectId | 任务 |
| `TaskEnvelope` | taskId, intent, plan, status | 任务信封 |
| `DeliveryPlan` | taskId, steps, status, approvalCheckpointId | 交付计划 |
| `DeliveryRecord` | planId, stepIndex, status, outputs | 交付记录 |
| `AcceptanceCriterion` | planId, criterion, passed | 验收标准 |

#### 对话与记忆

| 模型 | 关键字段 | 说明 |
|------|---------|------|
| `Conversation` | title, workspaceId, projectId | 对话 |
| `ConversationMessage` | conversationId, role, content, blocks | 对话消息 |
| `Memory` | title, content, scope, tags, source | 记忆条目 |
| `MemoryRevision` | memoryId, content, editedBy, version | 记忆版本 |
| `MemoryAccessLog` | memoryId, accessType, actor | 记忆访问日志 |
| `KnowledgeGap` | question, context, status | 知识缺口 |
| `HermesCognitiveSession` | workspaceId, taskId, summary, memoryRefs | 认知会话 |
| `OpenClawDeliverySession` | workspaceId, channel, status, metadata | 投递会话 |
| `WorkflowSession` | workspaceId, cognitiveSessionId, deliverySessionId | 工作流会话 |

#### 搜索与报告

| 模型 | 关键字段 | 说明 |
|------|---------|------|
| `SearchTask` | query, intent, plan, status, budget | 搜索任务 |
| `SearchReport` | searchTaskId, body, summary, quality | 搜索报告 |
| `SearchActionReceipt` | searchTaskId, engine, action, result | 搜索动作回执 |
| `SearchEvidenceRecord` | searchTaskId, url, content, quality | 搜索证据 |
| `SearchCacheEntry` | query, content, source, expiresAt | 搜索缓存 |
| `Report` | title, type, content, status | 报告 |

#### 浏览器与运行时

| 模型 | 关键字段 | 说明 |
|------|---------|------|
| `BrowserProfile` | name, workspaceId, userDataDir, proxyConfig | 浏览器配置文件 |
| `LiveBrowserSession` | profileId, sessionId, status, wsEndpoint | 实时浏览器会话 |
| `RuntimePool` | name, workspaceId, engineType, maxInstances | 运行时池 |
| `RuntimeInstance` | poolId, status, health, endpoint | 运行时实例 |
| `RuntimeLease` | instanceId, taskId, status, expiresAt | 运行时租约 |
| `RuntimeBinding` | workspaceId, poolId, mode | 运行时绑定 |
| `RuntimeHeartbeat` | instanceId, status, metrics | 运行时心跳 |
| `RuntimeIncident` | instanceId, severity, type, status | 运行时事件 |

#### 安全与治理

| 模型 | 关键字段 | 说明 |
|------|---------|------|
| `AuditLog` | actor, action, targetType, targetId, traceId, workflowRunId | 审计日志 |
| `ApprovalCheckpoint` | taskId, status, automationLevel, approver | 审批检查点 |
| `RollbackRecord` | proposalId, snapshotId, status, revertedAt | 回滚记录 |
| `CircuitBreakerState` | breakerKey, status, failureCount, trippedAt | 熔断器状态 |
| `ExecutionEvent` | eventId, taskId, runtimeId, eventType, status | 执行事件 |
| `ExecutionSummary` | taskId, status, durationMs, receiptCount | 执行摘要 |
| `ActionReceipt` | taskId, action, outcome, traceId | 动作回执 |
| `ExecutionProposal` | taskId, steps, approvalStatus, dispatchResult | 执行提案 |
| `Artifact` | taskId, storageRef, status, sha256, previewKind | 文件产物 |
| `ArtifactRecord` | artifactId, fileName, mimeType, size | 文件记录 |
| `ArtifactAccessGrant` | artifactId, sessionId, token, expiresAt | 访问授权 |
| `ArtifactIntegrityCheck` | artifactId, sha256, verified, checkedAt | 完整性校验 |

#### 外贸业务

| 模型 | 关键字段 | 说明 |
|------|---------|------|
| `Inquiry` | sender, subject, product, quantity, priority | 询盘 |
| `MarketIntelligence` | title, source, category, signals | 市场情报 |
| `Quotation` | inquiryId, terms, pricing, currency, status | 报价单 |
| `ExchangeRate` | base, target, rate, source | 汇率 |
| `Project` | name, type, status, owner, country, productLine | 项目空间 |
| `ProjectInstruction` | projectId, content, version | 项目指令 |
| `ProjectSkillBinding` | projectId, skillId, approvalStatus | 项目技能绑定 |
| `ProjectPriorityLink` | projectId, title, url, connectorId | 项目优先链接 |
| `FileRecord` | name, type, mimeType, parseStatus, parseContent | 文件资料库 |

#### 邀约与计费

| 模型 | 关键字段 | 说明 |
|------|---------|------|
| `InviteCampaign` | name, status, tokenPolicy, budgetPolicyId | 邀约活动 |
| `InviteToken` | campaignId, code, status, email, expiresAt | 邀约令牌 |
| `TesterWorkspaceBinding` | tokenId, workspaceId, status | 测试者绑定 |
| `BudgetPolicy` | workspaceId, kind, limits, resetCron | 预算策略 |
| `Subscription` | workspaceId, plan, status, currentPeriodEnd | 订阅 |
| `Invoice` | subscriptionId, amount, currency, status | 发票 |
| `CreditLedger` | workspaceId, amount, type, description | 额度流水 |
| `RewardLedger` | userId, amount, type, description | 奖励流水 |

### 4.2 关键枚举

| 枚举 | 值 | 说明 |
|------|-----|------|
| `WorkspaceKind` | STANDARD, TESTER | 工作空间类型 |
| 自动化等级 | L1, L2, L3, L4 | 从低到高的自动化授权等级 |
| 风险等级 | low, medium, high, critical | 操作风险等级 |
| 工作流状态 | pending, running, completed, failed, cancelled | 工作流运行状态 |
| Proposal 状态 | draft, pending, approved, rejected, canary, active, deprecated | Harness 提案生命周期 |

---

## 5. 前后端交互架构

### 5.1 路由分层

```
app/
├── layout.tsx                    # 根布局 (深色主题, Geist 字体)
├── providers.tsx                 # 全局 Providers (Session + QueryClient + Tooltip)
├── (auth)/                       # 认证路由组
│   └── login/page.tsx
├── (marketing)/                  # 营销落地页
├── (workspace)/                  # 工作空间路由组 (需登录)
│   ├── layout.tsx                # 工作空间布局 (侧边栏 + TopBar)
│   ├── chat/page.tsx             # 主对话页面
│   └── runs/page.tsx             # 运行记录
├── brain/                        # 大脑 (记忆/技能/Agent/KPI)
├── admin/                        # 管理后台
├── mobile/                       # 移动端
├── billing/                      # 计费
├── invite/                       # 邀约
└── api/                          # API 路由 (薄门卫模式)
```

### 5.2 API 路由规范 (薄门卫原则)

每个 `route.ts` 只做 4 件事:
1. **鉴权**: `getServerSession` / `withRBAC` / `buildWorkspaceContext`
2. **参数解析**: zod schema 校验
3. **调用 service**: 委托给 `hermes-kernel` 或 `lib/server` 服务
4. **返回响应**: `Response.json()` / `successResponse()`

**硬性约束**:
- 文件行数 ≤ 40 行
- 禁止 LLM prompt 拼装
- 禁止数据库直接操作
- 业务分支 ≤ 2 层

### 5.3 主要 API 端点

| 端点 | 方法 | 职责 | 服务层 |
|------|------|------|--------|
| `/api/chat` | POST | 对话 (SSE 流) | hermes-kernel chat-handler |
| `/api/agents` | GET/POST | 智能体 CRUD | hermes-kernel agent-handler |
| `/api/connectors` | GET/POST | 连接器管理 | hermes-kernel connector-handler |
| `/api/workflows` | GET | 工作流列表 | hermes-kernel workflow-handler |
| `/api/tasks` | GET/POST | 任务管理 | lib/server task-mutations |
| `/api/projects` | GET/POST | 项目管理 | lib/server project-service |
| `/api/memory` | GET/POST | 记忆管理 | hermes-kernel memory |
| `/api/brain/*` | GET | 大脑统计 | hermes-kernel brain-handler |
| `/api/dashboard` | GET | 大盘数据 | hermes-kernel dashboard-handler |
| `/api/inquiries` | GET/POST | 询盘管理 | hermes-kernel |
| `/api/quotations` | GET/POST | 报价管理 | lib/server quotation-service |
| `/api/approvals` | GET/PATCH | 审批管理 | lib/server approval |
| `/api/reports` | GET | 报告查询 | lib/server report-service |
| `/api/schedules` | GET/POST | 定时任务 | lib/server |
| `/api/sessions` | GET | 会话查询 | lib/server |
| `/api/workspace` | GET/PATCH | 工作空间设置 | hermes-kernel workspace-handler |
| `/api/files` | GET/POST | 文件上传/管理 | lib/server file-upload-service |
| `/api/browser/*` | GET/POST/DELETE | 浏览器会话管理 | lib/server browser-screencast-server |
| `/api/health` | GET | 健康检查 | 直接返回 |

### 5.4 缓存策略

| 档位 | 路由 | 策略 |
|------|------|------|
| 档位一 | auth, chat, messages, connectors/execute, SSE | `no-store, no-cache, must-revalidate` |
| 档位二 | dashboard, agents, projects, quotations, inquiries | `public, s-maxage=30, stale-while-revalidate=60` |
| 档位三 | 其余 API | `no-store` |

---

## 6. API 路由体系

### 6.1 核心路由详解

#### `/api/chat` — 对话接口

POST 请求处理流程:
1. 频率限制 (20 req/min per IP)
2. zod 校验请求体 (`ChatMessageSchema`)
3. 构建工作空间上下文 (`buildWorkspaceContext`)
4. 创建推理追踪 (`createTrace`)
5. 意图分类 (`classifyChatIntent`) — 判断是否为 research.deliverable
6. 任务派发 (`dispatchTaskFromChat`) — 对 deliverable 请求走 Hermes 调度闭环
7. 构建 ContextCapsule (受控上下文检索)
8. 创建 SSE 响应流 (`createSseResponse`)
9. 流式输出中: 实时机密检测 (`StreamingContentGuard`)
10. 流完成后: 格式校验 + DLP 裁决 + 记忆写入 + 追踪持久化

#### `/api/agents/wizard-create` — 智能体向导创建

- 创建 Agent 时不设置 `harnessStatus` 为 'active'，保持 'draft'
- 通过 Harness 提案流程完成治理审批后才能激活

#### `/api/browser/*` — 浏览器会话管理

- `GET /api/browser/profiles` — 列出浏览器配置文件
- `POST /api/browser/profiles` — 创建配置文件
- `POST /api/browser/profiles/[id]/session` — 创建实时浏览器会话
- `DELETE /api/browser/sessions/[sessionId]` — 终止会话并清理 Chrome 进程

### 6.2 中间件体系

| 中间件 | 位置 | 职责 |
|--------|------|------|
| `withRBAC` | lib/server/api-handler.ts | RBAC 鉴权封装 |
| `buildWorkspaceContext` | lib/workspace.ts | 解析工作空间上下文 |
| `validateBody` | lib/server/validators.ts | zod 请求体校验 |
| `rateLimit` | lib/rate-limit.ts | 内存频率限制 |
| `StreamingContentGuard` | lib/server/confidential-output-filter.ts | 流式输出机密检测 |
| `guardOutput` | lib/server/output-guard.ts | 内容安全校验 |
| `validateLlmMarkdownOutput` | lib/server/llm-output-guard.ts | LLM 输出格式校验 |
| `checkConfidentialLeak` | lib/server/confidential-output-filter.ts | 输出机密泄露检测 |

---

## 7. 核心业务模块

### 7.1 对话系统 (Chat System)

**核心文件**: `apps/web/src/app/api/chat/route.ts` (约 1153 行，最复杂的路由)

**关键流程**:
```
用户消息 → 意图分类 → 策略门控 → 任务派发 → SSE 流式响应
  ├── research.deliverable → fire-and-forget 异步研究编排
  ├── task.deliverable → 创建 DeliveryPlan + ApprovalCheckpoint
  └── answer → 直接 SSE 流式回答
```

**依赖链**:
- `classifyChatIntent` (lib/server/intent-service.ts) — 意图分类
- `dispatchTaskFromChat` (lib/server/task-dispatch-service.ts) — 任务派发
- `executeChatStream` (hermes-kernel handlers/chat-handler.ts) — SSE 流处理
- `openChatStream` (lib/server/llm-provider.ts) — LLM 调用
- `selectModel` (lib/server/model-router.ts) — 模型路由

### 7.2 工作流引擎 (Workflow Engine)

**核心文件**: `packages/agent-os/src/kernel/handlers/workflow-handler.ts`

**工作流生命周期**:
```
Workflow (定义) → WorkflowRun (实例) → WorkflowNodeRun (节点) → StepRun (步骤)
  ├── trigger: manual | cron | event | api
  ├── status: pending → running → completed / failed / cancelled
  └── approval → ApprovalCheckpoint → HumanApprovalCheckpoint
```

### 7.3 Harness 自演化治理

**核心概念**: Agent 通过 Harness 提案机制实现自我演化，不需人工修改代码。

**治理流程**:
```
HarnessProposal (提案)
  ├── draft → pending → approved → canary → active
  ├── 金丝雀发布 (HarnessCanary): 部分流量验证
  ├── 快照 (HarnessSnapshot): 变更前状态保存
  └── 回滚 (HarnessRollback): 变更失败时恢复
```

**核心文件**:
- `packages/agent-os/src/kernel/handlers/harness-handler.ts`
- `packages/agent-os/src/kernel/harness/lifecycle.ts`
- `apps/web/src/lib/server/harness-eval.ts`

### 7.4 记忆系统 (Memory System)

**核心文件**: `packages/agent-os/src/kernel/memory/`

**三层记忆架构**:
- `session` — 会话级 (短期)
- `project` — 项目级 (中期)
- `org` — 组织级 (长期)

**版本控制**: `MemoryRevision` 支持记忆的版本化管理与回滚

### 7.5 研究报告工作流 (Research Workflow)

**核心文件**: `packages/agent-os/src/kernel/research/workflow.ts`

**8 节点工作流**:
1. Plan (规划) → 2. Search (搜索) → 3. Extract (提取) → 4. Compose (撰写)
→ 5. Evaluate (评估) → 6. Rewrite (重写) → 7. Validate (校验) → 8. Deliver (交付)

**子服务**: `apps/research-service/` (Python FastAPI) — GPT Researcher 风格深度研究

### 7.6 上下文安全边界 (Context Security)

**核心目录**: `apps/web/src/lib/server/context-security/`

**组件**:
- `ContextBroker` — 上下文请求 → 策略评估 → 检索 → 脱敏 → ContextCapsule
- `CapsuleStore` — 一次性消费、5 分钟 TTL
- `OutputDlpGate` — LLM 输出 DLP 裁决 (ALLOW/REDACT/BLOCK/REQUIRE_APPROVAL)
- `CircuitBreaker` — 熔断器 (DB 后端 + 内存退化)
- `DataSanitizer` — 数据脱敏引擎

**数据分级**: PUBLIC → INTERNAL → CONFIDENTIAL → RESTRICTED

---

## 8. 前端组件与页面

### 8.1 布局组件

| 组件 | 路径 | 职责 |
|------|------|------|
| `AppShell` | components/layout/app-shell.tsx | 主应用壳 (侧边栏 + 顶部栏 + 内容区) |
| `Sidebar` | components/layout/sidebar.tsx | 左侧导航栏 |
| `WorkspaceSidebar` | components/layout/workspace-sidebar.tsx | 工作空间侧边栏 |
| `TopBar` | components/layout/TopBar.tsx | 顶部导航栏 |

### 8.2 对话组件

| 组件 | 路径 | 职责 |
|------|------|------|
| `ConversationArea` | components/pages/new/conversation-area.tsx | 对话区域 |
| `AnswerMessageCard` | components/conversation/answer/answer-message-card.tsx | AI 回答卡片 |
| `ExecutionProposalPanel` | components/conversation/execution/execution-proposal-panel.tsx | 执行提案面板 |
| `ResearchReportCardV2` | components/pages/new/research-report-card-v2/index.tsx | 研究报告卡片 |

### 8.3 UI 组件库 (shadcn/ui)

| 组件 | 说明 |
|------|------|
| `button`, `input`, `textarea`, `select` | 基础表单 |
| `card`, `badge`, `separator`, `skeleton` | 布局装饰 |
| `dialog`, `sheet`, `popover`, `tooltip` | 浮层 |
| `table`, `tabs`, `progress` | 数据展示 |
| `resizable` | 可调整面板 |
| `sonner` | Toast 通知 |

### 8.4 自定义 Hooks

| Hook | 路径 | 职责 |
|------|------|------|
| `useChat` | hooks/useChat.ts | 对话管理 |
| `useUser` | hooks/use-user.ts | 用户信息 |
| `useWorkspace` | hooks/use-workspace.ts | 工作空间上下文 |
| `useTasks` | hooks/use-tasks.ts | 任务管理 |
| `useExecutionEvents` | hooks/useExecutionEvents.ts | 执行事件订阅 |
| `useSearchStatus` | hooks/useSearchStatus.ts | 搜索状态 |
| `useIntelStream` | hooks/use-intel-stream.ts | 情报 SSE 流 |
| `useMemoryPolicy` | hooks/use-memory-policy.ts | 记忆策略 |
| `useBrainFetch` | hooks/use-brain-fetch.ts | 大脑数据获取 |
| `useReports` | hooks/use-reports.ts | 报告管理 |
| `useExchangeRates` | hooks/use-exchange-rates.ts | 汇率查询 |
| `useModelRouting` | hooks/use-model-routing.ts | 模型路由 |
| `useSandboxSubmit` | hooks/use-sandbox-submit.ts | 沙盒提交 |
| `useTaskExecution` | hooks/use-task-execution.ts | 任务执行 |
| `useActivityFeed` | hooks/use-activity-feed.ts | 活动流 |
| `useClipboard` | hooks/use-clipboard.ts | 剪贴板 |
| `useMounted` | hooks/use-mounted.ts | 挂载状态 |
| `useReducedMotion` | hooks/use-reduced-motion.ts | 减动效 |
| `useSilenceAlerts` | hooks/use-silence-alerts.ts | 静默告警 |

---

## 9. 状态管理

### 9.1 Zustand Stores

| Store | 路径 | 职责 |
|-------|------|------|
| `useAgentStore` | stores/agent-store.ts | 智能体状态 |
| `useConnectorStore` | stores/connector-store.ts | 连接器状态 |
| `useMemoryStore` | stores/memory-store.ts | 记忆状态 |
| `useProjectStore` | stores/project-store.ts | 项目状态 |
| `useSessionStore` | stores/session-store.ts | 会话状态 |
| `useSkillStore` | stores/skill-store.ts | 技能状态 |
| `useTradeStore` | stores/trade-store.ts | 外贸数据状态 |
| `useUiStore` | stores/ui-store.ts | UI 状态 (侧边栏、面板等) |

### 9.2 React Query

- `QueryClient` 全局配置在 `providers.tsx`
- 默认 `staleTime: 60s`, `gcTime: 5min`
- 窗口聚焦时不自动重取 (`refetchOnWindowFocus: false`)

### 9.3 事件总线

- `IntelEventBus` (contexts/intel-event-bus.ts) — 情报事件总线
- `EventBus` (lib/client/event-bus.ts) — 通用客户端事件总线
- `agent-os/src/adapter/event-stream` — 服务端事件发射器

---

## 10. 浏览器自动化子系统

### 10.1 架构概览

```
┌─────────────────────────────────────────────────────────────────┐
│                    浏览器自动化子系统                              │
├─────────────────────────────────────────────────────────────────┤
│  agent-os/src/adapter/browser/                                     │
│  ├── browser-runtime.ts          # 浏览器运行时主入口              │
│  ├── session-manager.ts          # 会话管理器                    │
│  ├── screencast-session.ts       # CDP Screencast 会话            │
│  ├── playwright-session.ts       # Playwright 会话               │
│  ├── search-url-builder.ts       # 搜索 URL 构建器               │
│  ├── proxy-router.ts             # 代理路由                      │
│  ├── entity-extractor.ts         # 实体提取器                    │
│  ├── receipt-writer.ts           # 回执写入器                    │
│  ├── evidence-pack-builder.ts    # 证据包构建器                  │
│  └── engines/                    # 浏览器引擎                    │
│      ├── playwright-stealth-engine.ts  # Playwright 隐身引擎     │
│      ├── patchright-engine.ts          # Patchright 引擎         │
│      └── static-engine.ts             # 静态引擎                  │
├─────────────────────────────────────────────────────────────────┤
│  apps/web/src/lib/server/                                        │
│  ├── browser-screencast-server.ts # Screencast WebSocket 服务器   │
│  └── browser/ai-bridge.ts         # AI 工具调用桥接              │
├─────────────────────────────────────────────────────────────────┤
│  agent-os/src/kernel/handlers/                                      │
│  └── browser-handler.ts           # AI 可调用的浏览器工具函数     │
└─────────────────────────────────────────────────────────────────┘
```

### 10.2 AI 浏览器工具

通过 `hermes-kernel` 暴露给 AI 的 7 个浏览器工具:
- `browserNavigate` — 导航到 URL
- `browserScreenshot` — 截取屏幕截图
- `browserExtractText` — 提取页面文本
- `browserClick` — 点击元素
- `browserInputText` — 输入文本
- `browserListInputs` — 列出输入框
- `browserListClickables` — 列出可点击元素

### 10.3 Screencast 实时预览

- WebSocket 服务器在 `port 7001` 启动 (通过 `instrumentation.ts`)
- 前端 `ScreencastBrowserPanel` 组件连接此端口
- 基于 CDP `Page.startScreencast` 协议实现实时帧传输
- 用户数据目录按 `profileId` 隔离，确保 Cookie/登录状态跨会话持久化

### 10.4 浏览器引擎

三引擎架构:
- **Playwright Stealth Engine** — 主流隐身浏览器自动化
- **Patchright Engine** — 增强反检测能力
- **Static Engine** — 静态 HTML 抓取 (轻量)

---

## 11. 安全与治理

### 11.1 认证与授权

- **Auth.js v5** (next-auth@5.0.0-beta.31) — 支持 Credentials + Google OAuth
- **RBAC**: OWNER > ADMIN > MEMBER > VIEWER
- **API 鉴权**: `withRBAC(handler, minRole)` 封装
- **跨工作空间隔离**: 所有查询强制带 `workspaceId`

### 11.2 审计体系

- 所有关键操作必须写 `AuditLog`
- `traceId` 贯穿整个请求生命周期
- 四层审计链: `AuditLog → ActionReceipt → ExecutionSummary → AgentLog`
- 禁止物理删除审计轨迹 (软删除策略)

### 11.3 上下文安全

- **ContextCapsule**: 受控上下文检索 + 脱敏 + 一次性消费
- **OutputDlpGate**: LLM 输出 DLP 裁决 (L4 泄露触发熔断)
- **CircuitBreaker**: 多实例一致性熔断 (DB 后端 + 内存退化)
- **DataSanitizer**: 路径/密钥/Token 模式匹配脱敏

### 11.4 安全响应头

- `X-Frame-Options: SAMEORIGIN`
- `X-Content-Type-Options: nosniff`
- `Referrer-Policy: strict-origin-when-cross-origin`
- `Permissions-Policy: camera=(), microphone=(), geolocation=()`
- CSP: 严格的 script-src / connect-src / frame-src 白名单

---

## 12. 部署与运行

### 12.1 本地开发

```bash
# 环境要求
Node.js 22+ | pnpm 11+ | PostgreSQL 15+

# 安装依赖
pnpm install

# 启动数据库 (可选，嵌入式 PostgreSQL)
cd apps/web && pnpm start-db

# 生成 Prisma 客户端
cd apps/web && pnpm db:generate

# 数据库迁移
cd apps/web && npx prisma migrate dev --schema=../../prisma/schema.prisma

# 种子数据
pnpm --filter @hermesclaw/web seed:trade
pnpm --filter @hermesclaw/web seed:skills
pnpm --filter @hermesclaw/web seed:tools

# 启动开发服务器
pnpm dev                        # 仅 Next.js
pnpm dev:all                    # Next.js + Sandbox 服务器
```

**环境变量** (`.env`):
```
DATABASE_URL=postgresql://postgres:postgres@localhost:5432/hermesclaw
AUTH_SECRET=<random-32-chars>
DEEPSEEK_API_KEY=sk-xxx
ANTHROPIC_API_KEY=sk-ant-xxx
GOOGLE_CLIENT_ID=xxx
GOOGLE_CLIENT_SECRET=xxx
```

### 12.2 Docker 部署

```bash
# 构建并启动
docker compose -f docker/docker-compose.yml up -d

# 服务拓扑
# - postgres:5432      (PostgreSQL 15)
# - app:3000           (Next.js + OpenClaw Gateway 双进程)
# - cron               (supercronic 定时任务)
# - research-service:8100 (Python 深度研究)
```

容器启动流程:
1. `prisma migrate deploy` — 数据库迁移
2. `m10-verify-tables.js` — 校验表数量
3. `seed-auto-workflow.js` — 初始化默认工作流
4. OpenClaw Gateway 启动 (`--auth token` 模式)
5. Next.js 生产启动

### 12.3 测试

```bash
pnpm test                 # 全部测试
pnpm test:kernel          # hermes-kernel 单元测试
pnpm test:e2e             # E2E 测试
pnpm test:smoke           # 外贸烟雾测试
pnpm test:boundary        # 跨租户边界测试
pnpm lint                 # ESLint 检查
pnpm check:boundaries     # 三域边界检查
```

### 12.4 构建

```bash
pnpm build                # 全量构建 (turbo)
pnpm build --filter=@hermesclaw/web  # 仅构建 Web
```

---

## 13. 术语表

| 术语 | 说明 |
|------|------|
| **Hermes** | 控制域 — 负责规划、记忆、策略、编排 |
| **OpenClaw** | 执行域 — 负责任务执行、连接器、浏览器自动化 |
| **Harness** | 自演化治理框架 — Agent 通过提案机制自我进化 |
| **三域原则** | Hermes 控制域 / OpenClaw 执行域 / Industry Pack 行业域 严格分离 |
| **薄门卫** | API Route 只做鉴权+校验+调用+返回，业务逻辑在 service 层 |
| **TaskEnvelope** | 任务封装信封 — 跨域任务传递的标准化契约 |
| **ExecutionEvent** | 执行事件 — 运行时的结构化事件记录 |
| **ActionReceipt** | 动作回执 — 每次 AI 动作的完整记录 |
| **ConnectorLease** | 连接器租约 — 连接器调用的授权与审计 |
| **HumanApprovalCheckpoint** | 人工审批检查点 — 高风险操作必经审批 |
| **ContextCapsule** | 上下文胶囊 — 受控检索结果的安全容器 |
| **ScenarioPack** | 场景包 — 预定义的外贸业务场景模板 |
| **IndustryPack** | 行业包 — 行业特定的模板、工作流、提示词集合 |
| **Screencast** | 屏幕录制 — 基于 CDP 的实时浏览器画面传输 |
| **Canary** | 金丝雀发布 — 部分流量验证后全量推广 |
| **DLP** | 数据防泄露 — 输出内容的安全裁决 |
| **SSE** | Server-Sent Events — 服务端推送事件流 |
| **L1-L4** | 自动化授权等级 — L1 最低 (全人工) 到 L4 最高 (全自动) |

---

> **文档维护说明**: 本文档基于 v3.00.00 代码库生成，涵盖 110+ 数据模型、50+ API 端点、7 个 monorepo 包、20+ 核心业务模块。随项目迭代更新。
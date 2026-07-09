# HermesClaw-v3 — Code Wiki

> **版本**: 3.43.00-dev
> **生成日期**: 2026-07-09
> **治理文档**: [AGENTS.md](AGENTS.md)
> **生成依据**: 基于仓库当前实际文件结构、源码 import 关系、Prisma schema 与命名约定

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
11. [附录](#附录)

---

## 1. 项目概述

### 1.1 一句话定义

**HermesClaw-v3** 是面向中小企业的 **AI 数字员工操作系统**，由三大运行域组成：

| 域 | 名称 | 职责 |
|---|------|------|
| 控制内核 | **Hermes Control Kernel** | 意图理解、规划、记忆、编排、策略、治理与进化 |
| 执行运行时 | **OpenClaw Execution Runtime** | 多通道会话、连接器动作、设备协作、现场数据采集与事件回传 |
| 行业插件层 | **Industry Pack Layer** | 行业模板、岗位技能、知识包、工作流模板、指标模型与连接器映射 |

**首个落地行业**: 外贸（foreign-trade），覆盖询盘、报价、客户跟进、市场情报、汇率监测全流程。

### 1.2 技术栈

| 层级 | 技术 |
|------|------|
| 框架 | Next.js 16.2.7 (App Router + Turbopack) |
| 前端 | React 19.2.4, Tailwind CSS 4, Zustand 5, @base-ui/react, Framer Motion 12 |
| 数据请求 | TanStack Query 5, 自研 SSE Parser |
| 后端 | Next.js API Routes, Prisma 7.x ORM, PostgreSQL (生产) / SQLite (开发) |
| 认证 | NextAuth.js v5 (JWT + OAuth) + @auth/prisma-adapter |
| AI/LLM | Anthropic Claude SDK, DeepSeek, Vercel AI SDK, Tavily Web Search |
| 可视化 | Three.js (3D), Recharts 3, D3.js (2D 降级) |
| 包管理 | pnpm 11.5.2 + Turborepo |
| 测试 | Vitest 4, Testing Library, Supertest |
| 部署 | Docker Compose, Vercel, 阿里云 ECS |
| 浏览器自动化 | playwright-core, patchright (peer dep), playwright-extra-stealth (peer dep) |

### 1.3 治理与项目文档索引

| 文档 | 路径 | 说明 |
|------|------|------|
| AGENTS.md | [AGENTS.md](AGENTS.md) | 最高规则文档，定义系统边界、三域原则、治理安全 |
| SOUL.md | [SOUL.md](SOUL.md) | Hermes Agent 人格与用户交互规范 |
| CLAUDE.md | [CLAUDE.md](CLAUDE.md) | 开发约定、版本演进、模块实现细节 |
| PRD | [prd.md](prd.md) / [prd2.0.md](prd2.0.md) | 产品需求文档 |
| API2.0.md | [API2.0.md](API2.0.md) | API 版本化规范 |
| TECH_DEBT.md | [TECH_DEBT.md](TECH_DEBT.md) | 技术债追踪 |
| ROUTE_CONVENTION.md | [apps/web/src/app/api/ROUTE_CONVENTION.md](apps/web/src/app/api/ROUTE_CONVENTION.md) | API 路由规范（≤40 行/薄门卫原则） |
| m11-staging-canary-report.md | [docs/m11-staging-canary-report.md](docs/m11-staging-canary-report.md) | M11 阶段交付报告（含 P0/P1/P2/P3 阶段） |

### 1.4 项目根目录骨架

```
HermesClaw-v3/
├── apps/                       # 应用目录
│   └── web/                    # Next.js 主应用（@hermesclaw/web v3.00.00）
├── packages/                   # 共享包目录
│   ├── event-contracts/        # 跨域契约（Zod 单源）
│   ├── hermes-kernel/          # Hermes 控制内核
│   ├── hermes-runtime-pool/    # Runtime 池（v3.43 新增）
│   ├── industry-pack-sdk/      # 行业包 SDK
│   ├── openclaw-adapter/       # OpenClaw 适配器
│   └── shared-types/           # 共享类型
├── prisma/                     # 数据库 Schema + 种子数据
├── docker/                     # Docker 部署配置
├── docs/                       # 项目文档（m0~m11 报告）
├── scripts/                    # 运维脚本
├── tests/                      # 端到端测试与单元测试
├── tools/                      # 工具脚本
├── .github/workflows/ci.yml    # CI 配置
├── AGENTS.md                   # 最高规则
├── CLAUDE.md                   # 工程说明
├── README.md                   # 项目 README
├── prd.md                      # 产品需求
├── CODE_WIKI.md                # 本文档
├── package.json                # Workspace 根配置
├── pnpm-workspace.yaml         # pnpm 工作区
└── turbo.json                  # Turborepo 配置
```

---

## 2. 系统架构

### 2.1 三域架构图

```
┌────────────────────────────────────────────────────────────────────┐
│                    HermesClaw-v3 System                             │
├────────────────────────────────────────────────────────────────────┤
│  ┌──────────────────────┐    ┌──────────────────────────────────┐   │
│  │ Hermes Control       │    │ OpenClaw Execution Runtime       │   │
│  │ Kernel               │◄──►│                                  │   │
│  │ • Intent 解析        │    │ • Channel/Device 路由            │   │
│  │ • Workflow 编排      │    │ • 连接器执行 (Email/GitHub/HTTP)  │   │
│  │ • Memory 管理        │    │ • 浏览器自动化 (3 引擎降级)      │   │
│  │ • Model Router       │    │ • ActionReceipt 回传             │   │
│  │ • Harness 治理       │    │ • Tavily Web Search 适配         │   │
│  │ • Audit 审计         │    │ • SSE 事件发射                   │   │
│  │ • Runtime Pool 管理  │    │                                  │   │
│  └─────────┬────────────┘    └────────────────┬─────────────────┘   │
│            │                                  │                     │
│            └──────────┬───────────────────────┘                     │
│                       │                                             │
│  ┌────────────────────┴───────────────────────────────────────┐    │
│  │ Industry Pack Layer                                          │    │
│  │ • 外贸行业包 (trade)  • 更多行业模板...                       │    │
│  │ • Skill Packs  • Workflow Templates  • Connector Mapping     │    │
│  └──────────────────────────────────────────────────────────────┘    │
│                                                                     │
│  ┌────────────────────────────────────────────────────────────┐    │
│  │ Hermes Runtime Pool (v3.43 多租户生产化)                     │    │
│  │ • RuntimeProvisioner  (Process / Mock)                       │    │
│  │ • LeaseStore (In-Memory / Prisma)                           │    │
│  │ • HeartbeatMonitor  • RuntimeIncidentMonitor                │    │
│  │ • FallbackProviderRouter                                    │    │
│  └────────────────────────────────────────────────────────────┘    │
└────────────────────────────────────────────────────────────────────┘
```

### 2.2 运行时契约（定义于 `packages/event-contracts/`）

跨域通信使用 Zod 单源定义（`CONTRACT_VERSION = "1.0"`），核心契约对象：

| 契约 | 方向 | 关键字段 |
|------|------|----------|
| `TaskEnvelope` | Hermes → OpenClaw | `taskId`, `workflowRunId`, `workspaceId`, `industryId`, `agentId`, `actionType`, `input`, `automationLevel`, `riskLevel`, `idempotencyKey`, `callbackTarget`, `policySnapshotVersion`, `version` |
| `ExecutionEvent` | OpenClaw → Hermes | `eventId`, `taskId`, `workflowRunId`, `runtimeId`, `eventType`, `status`, `timestamp`, `payload`, `connectorId?`, `deviceId?`, `receiptHash?`, `version` |
| `ActionReceipt` | OpenClaw → 审计 | `receiptId`, `traceId`, `taskId`, `workflowRunId`, `connectorId`, `outcome`, `executedAt`, `latencyMs`, `errorCode?` |
| `ExecutionSummary` | OpenClaw → Hermes | `summaryId`, `runId`, `finalStatus`, `totalSteps`, `succeededSteps`, `failedSteps`, `summary` |
| `CapabilityRegistration` | 上行 | `capabilityId`, `version` (semver), `capabilityType`, `descriptor` |
| `ConnectorLease` | 内部 | `leaseId`, `traceId`, `connectorId`, `approvalSnapshotId`, `policySnapshotVersion` |
| `HumanApprovalCheckpoint` | 内部 | `checkpointId`, `riskLevel`, `automationLevel`, `expiresAt` |
| `RuntimeLease` / `RuntimeIncident` | 内部 | 多租户 Runtime Pool 租约与事件 |

### 2.3 Session 三层边界（v3.43 M4 Session Triad）

四类 Session 物理拆表，禁止合并为单表 + type 字段：

| Session 类型 | 物理表 | 所属域 | 职责 |
|---|---|---|---|
| **UI Session** | 不落库 | 前端 | 仅前端投影，不持久化 |
| **HermesCognitiveSession** | `HermesCognitiveSession` | Hermes | 认知上下文（意图/规划/记忆） |
| **OpenClawDeliverySession** | `OpenClawDeliverySession` | OpenClaw | 投递上下文（通道/设备状态） |
| **WorkflowSession** | `WorkflowSession` | Hermes 编排 | 业务级封装，串联认知与投递 |

### 2.4 进化闭环（Harness Self-Evolution）

```
执行 → 反馈 → 评估 → 提案 → 审批 → 灰度 (Canary 24h) → 生效 → 复盘
                       ↓
              harness-eval.ts (LLM + 规则)
                       ↓
              HarnessProposal（提案）
                       ↓
              approval.ts (ApprovalCheckpoint, 72h/24h 时效)
                       ↓
              canary.ts (HarnessCanary, errorRate<5% 晋级)
                       ↓
              canary-eval Cron (每 5 分钟)
                       ↓
              晋级 或 rollback.ts
```

**降级路径**（v3.12）: 当 LLM 不可用时，proposal-engine 启用硬编码 Fallback Rule Engine，向 AuditLog 写 `proposal.generation.fallback`，降级提案 automationLevel 上限为 L2。

### 2.5 自动化授权等级 × 风险等级 矩阵

| riskLevel \ Level | L1 | L2 | L3 | L4 |
|-------------------|----|----|----|----|
| low | ✅ allowed | ✅ allowed | ✅ allowed | ⚠️ confirm |
| medium | ✅ allowed | ⚠️ confirm | 🔒 approval | 🚫 blocked |
| high | ⚠️ confirm | 🔒 approval | 🚫 blocked | 🚫 blocked |
| critical | 🔒 approval | 🚫 blocked | 🚫 blocked | 🚫 blocked |

- ✅ **allowed**: 直接执行
- ⚠️ **confirm**: 需人工确认
- 🔒 **approval**: 需显式审批
- 🚫 **blocked**: 当前等级不允许

---

## 3. Monorepo 包组织

### 3.1 包结构总览

```
HermesClaw-v3/
├── apps/
│   └── web/                            # Next.js 主应用 (@hermesclaw/web, v3.00.00)
├── packages/
│   ├── event-contracts/                # @hermesclaw/event-contracts (v0.1.0)
│   ├── hermes-kernel/                  # @hermesclaw/hermes-kernel (v0.1.0)
│   ├── hermes-runtime-pool/            # @hermesclaw/hermes-runtime-pool (v0.1.0, v3.43 新增)
│   ├── industry-pack-sdk/              # @hermesclaw/industry-pack-sdk (v0.1.0)
│   ├── openclaw-adapter/               # @hermesclaw/openclaw-adapter (v0.2.0)
│   └── shared-types/                   # @hermesclaw/shared-types (v0.1.0)
├── prisma/                             # 数据库 Schema + 种子数据
├── docker/                             # Docker 部署配置
├── docs/                               # 项目文档 (m0~m11 报告)
├── scripts/                            # 运维脚本
├── tests/                              # 端到期与单元测试
├── tools/                              # 工具脚本
└── .github/workflows/ci.yml            # CI 配置
```

### 3.2 包间依赖关系

```
event-contracts        ← 零依赖 (仅 zod)
hermes-kernel          ← event-contracts + zod
hermes-runtime-pool    ← event-contracts + zod
openclaw-adapter       ← event-contracts + zod (peer: playwright-*)
industry-pack-sdk      ← event-contracts + yaml + gray-matter + zod
shared-types           ← 零依赖
apps/web               ← 消费以上所有包
```

### 3.3 各包详细说明

#### 3.3.1 `packages/event-contracts` — 跨域契约层（v0.1.0, CONTRACT_VERSION=1.0）

**职责**: 使用 Zod 单源定义所有跨域契约对象，是三域通信的共享底层。

**核心导出**:

| 模块 | 主要类型/Schema |
|------|----------------|
| `shared.ts` | `CONTRACT_VERSION`, `AutomationLevel`, `RiskLevel`, `EventType`, `ExecutionStatus`, `TypedExecutionEvent` (discriminated union by `eventType`) |
| `task-envelope.ts` | `TaskEnvelope`, `createTaskEnvelope()` (TASK_ENVELOPE_VERSION) |
| `execution-event.ts` | `ExecutionEvent` (EXECUTION_EVENT_VERSION) |
| `action-receipt.ts` | `ActionReceipt`, `generateReceiptHash()` (SHA-256), `isHighRiskWithoutReceipt()` |
| `execution-summary.ts` | `ExecutionSummary` (含 `summaryId` 唯一索引) |
| `capability-registration.ts` | `CapabilityRegistration`, `CapabilityDescriptor`, `ResolvedCapability` |
| `connector-lease.ts` | `ConnectorLease`, `ConnectorExecuteInput` (discriminated union by `category`: http/im/scraper/code-executor/generic) |
| `human-approval-checkpoint.ts` | `HumanApprovalCheckpoint`, `isCheckpointExpired()` |
| `harness-proposal.ts` | `HarnessProposal`, `ProposalStatus`, `HarnessEvaluateSchema` |
| `harness-bundle.ts` | `HarnessBundle`, `AgentPolicy`, `WorkflowTemplate`, `SkillBinding`, `ConnectorPolicy`, `EvalRuleSet` |
| `industry-manifest.ts` | `IndustryManifest`, `MigrationRule` |
| `agent-message.ts` | `AgentMessage` (多 Agent 通信协议) |
| `orchestration-session.ts` | `OrchestrationSession` |
| `evolution-proposal.ts` | `EvolutionProposal` |
| `evaluation-report.ts` | `EvaluationReport`, `HarnessMetrics` |
| `search.ts` | `SearchTaskEnvelope`, `SearchEvidencePack`, `SearchReportBody`, `CaptchaEvidence` |
| `runtime-pool.ts` | `RuntimeLeaseRequest`, `RuntimeLease`, `RuntimeInvokeRequest`, `RuntimeIncident`, `LeaseMode` |
| `audit-action.ts` | `AuditAction` 枚举, `AUDIT_REQUIRED_ACTIONS` |
| `channel-metadata.ts` | `ChannelMetadata` (discriminated union by channelType, 8 种 channel) |
| `skill-draft.ts` | `SkillDraft` (Skill 自学习产出) |
| `memory-revision.ts` | `MemoryRevision` (KCL 知识变更日志) |
| `industry-pack-manifest.ts` | Industry Pack YAML 契约 |
| `industry-intel-snapshot.ts` | `IndustryIntelSnapshot`, `RadarDimension` |
| `intel-sse-events.ts` | `IntelSSEEvent` (5 种 phase-2 事件) |
| `sandbox-scenario.ts` | `SandboxScenarioRequest`, `ScenarioResult` |
| `dashboard-config.ts` | `DashboardConfig`, `PanelConfig`, `LayoutConfig` |
| `schema-registry.ts` | 跨域 schema 注册表 |
| `domain-boundary.ts` | 三域边界定义 |
| `reasoning-trace.ts` | 推理轨迹契约 |
| `task-payloads.ts` | `SkillPayload`, `GenericPayload` |

**零依赖原则**: 此包不导入任何 `src/lib/server/*` 或 `@/` 别名，是所有域的共享底层。

#### 3.3.2 `packages/hermes-kernel` — Hermes 控制内核（v0.1.0）

**职责**: 提供意图理解、规划、策略检查、记忆管理、工作流编排等核心能力。

**核心导出**:

| 子模块 | 关键函数 | 说明 |
|--------|---------|------|
| `orchestration/index.ts` | `createTaskEnvelope()`, `orchestrate()`, `parseIntent()` | 任务编排与意图解析 |
| `orchestration/dag-engine.ts` | DAG 引擎（旧版，仅作 fallback） | 状态机 + 拓扑 |
| `orchestration/intent-parser.ts` | `parseIntent()` | 意图解析 |
| `memory/index.ts` | `memoryRead()`, `memoryWrite()` | 记忆读写 |
| `policy/index.ts` | `checkPolicy()`, `checkPolicySync()`, `enforceBoundary()`, `enforceAutomationGate()` | 策略检查与边界执行 |
| `policy/boundary-enforcer.ts` | `enforceBoundary()` | 跨域访问限制 |
| `policy/roles.ts` | RBAC 角色定义 | |
| `harness/lifecycle.ts` | `canTransition()`, `shouldPromoteCanary()`, `DEFAULT_CANARY_THRESHOLDS`, `computeCanaryMetrics()` | Canary 生命周期（**唯一阈值源**） |
| `harness/index.ts` | Harness 引擎入口 | |
| `harness/proposal-writer.ts` | 提案持久化 | |
| `handlers/chat-handler.ts` | `executeChatStream()`, `createSseResponse()` | 聊天 SSE 流 |
| `handlers/task-handler.ts` | `handleQuickTask()` | 快捷任务处理 |
| `handlers/harness-handler.ts` | `runHarnessEvaluation()`, `approveHarnessProposal()`, `rejectHarnessProposal()`, `startCanary()`, `promoteCanaryToActive()` | Harness 治理 |
| `handlers/agent-handler.ts` | `listAgents()`, `createAgent()`, `executeAgent()` | Agent CRUD |
| `handlers/connector-handler.ts` | `listConnectors()`, `authorizeConnector()` | 连接器管理 |
| `handlers/orchestrator-handler.ts` | `createOrchestratorEnvelope()`, `dispatchOrchestration()` | 多 Agent 编排 |
| `handlers/report-handler.ts` | `generateReport()` | 报告生成 |
| `handlers/dashboard-handler.ts` | `getDashboardStats()`, `getDashboardOverview()` | 仪表盘统计 |
| `handlers/brain-handler.ts` | `getBrainStats()`, `getBrainOverview()` | 大脑中枢统计 |
| `handlers/workflow-handler.ts` | `listWorkflows()`, `cancelWorkflowRun()` | 工作流管理 |
| `handlers/workspace-handler.ts` | `listWorkspaceMembers()`, `updateWorkspaceSettings()` | 工作空间管理 |
| `search/index.ts` | `createSearchIntentRouter()`, `createSearchPolicy()` | 联网搜索策略 |
| `search/search-intent-router.ts` | 搜索意图路由 | |
| `search/search-policy.ts` | 搜索策略 | |
| `search/search-workflow-planner.ts` | 搜索工作流规划 | |

**三域约束**（ESLint 强制执行）:
- 禁止从此包导入任何 React 组件
- 禁止直接导入 openclaw-adapter 内部实现
- 与 OpenClaw 的通信必须通过 `@hermesclaw/event-contracts` 的类型

#### 3.3.3 `packages/hermes-runtime-pool` — Runtime 池管理（v0.1.0, v3.43.00-dev 引入）

**职责**: 管理 Hermes Agent 的多租户生产化 Runtime 生命周期，包括实例池化、租约管理、心跳监控、事件处理与 Fallback 路由。

**核心对象**:
- `RuntimePool` / `RuntimeInstance` / `RuntimeLease` / `RuntimeBinding` / `RuntimeHeartbeat` / `RuntimeIncident` (定义于 `event-contracts/runtime-pool.ts`)
- `RuntimePoolManager` — 池管理主类
- `InMemoryLeaseStore` — 内存态租约存储（M2 MVP）
- `InMemoryMockProvisioner` / `ProcessProvisioner` — 实例提供器
- `HeartbeatMonitor` — 心跳监控
- `RuntimeIncidentMonitor` — 事件监控（含 `decideFallback`, `decideAlarm`）
- `FallbackProviderRouter` — Fallback 提供者路由（M9 引入）

**租约模式**: `exclusive` (独占) / `sticky` (粘性长驻) / `ephemeral` (短租, Phase 2)

**实现状态演进**:
- M2 MVP: 纯内存态
- M5: 引入 `ProcessProvisioner`（真实进程提供器）
- M9: 引入 `RuntimeIncidentMonitor` + `FallbackProviderRouter`

**架构边界**（CLAUDE.md §12.1）:
- 禁止 import Hermes 认知层业务逻辑
- 禁止直接调用 OpenClaw Adapter

#### 3.3.4 `packages/industry-pack-sdk` — 行业包 SDK（v0.1.0, 公开包)

**职责**: 提供行业包开发所需的工具类和接口，处理行业相关的数据结构和技能注册逻辑。

**核心导出**:
- `index.ts` — 主导出
- `loader.ts` — Industry Pack 加载器
- `schemas.ts` — Manifest schema 校验
- `types.ts` — 行业包类型
- `manifest-compiler.ts` — Manifest 编译
- `output-extractors.ts` — 输出提取器
- `legacy-mapper.ts` — 旧版格式映射
- `critical-action-registry.ts` — 关键动作注册
- `skill-validator.ts` — Skill 校验

**三域归属**: 行业层，可被 hermes-kernel 与 openclaw-adapter 消费。

#### 3.3.5 `packages/openclaw-adapter` — OpenClaw 适配器（v0.2.0）

**职责**: 封装浏览器运行时、执行器功能，负责与外部系统交互。

**核心导出**:

| 子模块 | 关键导出 | 说明 |
|--------|---------|------|
| `executor/index.ts` | `createOpenClawAdapter()`, `ExecutionAdapter` | 执行适配器 |
| `executor/event-factory.ts` | `createExecutionEvent()` | 事件构造工厂 |
| `executor/skill-executor.ts` | `validateSkillConfig()`, `executeSkillTest()` | Skill 校验与测试 |
| `gateway/index.ts` | `createGatewayClient()` | Gateway 客户端 |
| `gateway/client.ts` | `OpenClawHttpClient` | 完整 HTTP 客户端 |
| `client/openclaw-client.ts` | `getConnectors()`, `updateConnector()` | 连接器管理 |
| `event-emitter.ts` | `emitEvent()`, `subscribeEvents()`, `registerEventPublisher()` | 事件发射器 |
| `execution-bus.ts` | `subscribeExecutionEvents()`, `dispatchTask()` | 执行总线 |
| `intel-stream.ts` | `subscribeIntelStream()`, `emitIntelEvent()` | Intel SSE 流 |
| `intel-mock-generator.ts` | `startIntelMockGenerator()` | Mock 事件发生器（dev/test） |
| `web-search.ts` | `searchWeb()`, `searchWebBatch()`, `isTavilyAvailable()`, `classifyTavilyError()` | Tavily 适配器 |
| `browser/index.ts` | `createBrowserRuntime()` 等 8 个工厂 | 浏览器运行时 |
| `browser/engines/index.ts` | `installBrowserEngines()`, `hasFullBrowserStack()` | 3 引擎工厂 |
| `browser/engines/patchright-engine.ts` | `createPatchrightEngine()` | Patchright 引擎 |
| `browser/engines/playwright-stealth-engine.ts` | `createPlaywrightStealthEngine()` | Playwright Stealth 引擎 |
| `browser/engines/static-engine.ts` | `createStaticEngine()` | 静态引擎（CF 防御） |
| `browser/search-url-builder.ts` | `buildSearchUrl()`, `isHttpUrl()` | URL 构造 |
| `browser/browser-runtime.ts` | 浏览器主运行时 | |
| `browser/captcha-handoff.ts` | `createCaptchaHandoff()` | 验证码交接 |
| `browser/entity-extractor.ts` | 实体提取 | |
| `browser/evidence-pack.ts` | 证据包构建 | |
| `browser/proxy-router.ts` | 代理路由 | |
| `browser/session-manager.ts` | 会话管理 | |
| `browser/action-receipt-writer.ts` | ActionReceipt 写入 | |
| `mock.ts` | Mock 适配器（开发用） | |

**三域归属**: 仅做外部 HTTP 封装与错误归一化，不做策略决策与 LLM 推理。

**Peer Dependencies**: `playwright-extra`, `playwright-extra-plugin-stealth`, `patchright` (均为可选)

#### 3.3.6 `packages/shared-types` — 共享类型（v0.1.0）

**职责**: 跨模块使用的通用类型定义。
- `session.ts` — Session 相关类型
- `index.ts` — 统一导出

---

## 4. 数据库模型

### 4.1 数据库概览

- **数据库**: PostgreSQL (生产) / SQLite (开发/测试)
- **ORM**: Prisma 7.x
- **Schema 位置**: [prisma/schema.prisma](prisma/schema.prisma)
- **Client 输出**: `apps/web/src/generated/prisma-v2/`
- **Migrations**: `prisma/migrations/`
- **种子数据**: 11 个 seed 脚本（trade/skills/workspace/inquiry-workflow/tools/logs 等）

### 4.2 核心模型分类（共 85 个模型）

#### 4.2.1 多租户与用户 (8 个)

| 模型 | 说明 |
|------|------|
| `Workspace` | 工作空间，多租户隔离根 |
| `WorkspaceSettings` | 模型路由、工作流引擎配置 |
| `WorkspaceMember` | 成员角色 (OWNER/ADMIN/MEMBER/VIEWER) |
| `User` | 用户认证 (next-auth) |
| `Account` / `Session` | OAuth 账户 / 会话 |
| `LoginAttempt` | 登录尝试日志 |
| `PasswordResetToken` | 密码重置令牌 |

#### 4.2.2 智能体生态 (9 个)

| 模型 | 说明 |
|------|------|
| `Agent` | 智能体定义 (name, role, skills, connectors, automationLevel) |
| `Skill` | 技能定义 (input/output schema, automationLevel, source) |
| `SkillBinding` | Agent ↔ Skill 多对多绑定 |
| `Connector` | 连接器 (email, GitHub, Slack 等) |
| `ConnectorSetup` | 连接器加密凭证 |
| `ToolRegistry` | 工具注册表（受控工具接入） |
| `ToolGrant` | 工具授权 Token（≤1h 有效期） |
| `LearnedSkillDraft` | Skill 自学习产出草稿 |
| `AgentMemoryEntry` | Agent 级记忆补丁 |

#### 4.2.3 记忆与知识 (5 个)

| 模型 | 说明 |
|------|------|
| `Memory` | 三级记忆 (short/mid/long) |
| `MemoryRevision` | 记忆修订历史 (KCL 知识变更日志) |
| `MemoryAccessLog` | 记忆访问日志 (hit/miss 统计) |
| `KnowledgeGap` | 知识缺口追踪 |
| `AgentTaskEvaluation` | Agent 任务评估 |

#### 4.2.4 工作流与编排 (7 个)

| 模型 | 说明 |
|------|------|
| `Workflow` | 工作流定义 (DAG nodes/edges) |
| `WorkflowRun` | 工作流运行实例 |
| `WorkflowNodeRun` | 旧版节点运行记录 |
| `StepRun` | 新版步骤运行记录 (stepId, capabilityId) |
| `OrchestrationSession` | 多 Agent 编排会话 |
| `SubAgentTask` | 子 Agent 任务 |
| `AgentMessage` | Agent 间通信消息 |

#### 4.2.5 治理与审计 (9 个)

| 模型 | 说明 |
|------|------|
| `AuditLog` | 审计日志（所有高危操作） |
| `ApprovalCheckpoint` | 审批检查点 |
| `RuntimeApprovalExecution` | Runtime 审批执行状态 |
| `HarnessProposal` | Harness 升级提案 |
| `HarnessSnapshot` | 策略快照 |
| `HarnessCanary` | Canary 灰度 |
| `HarnessRollback` | 回滚记录 |
| `EvolutionLog` | 进化调度器日志 |
| `ReasoningTrace` | 推理轨迹（透明化展示） |

#### 4.2.6 执行与交付 (5 个)

| 模型 | 说明 |
|------|------|
| `ActionReceipt` | 动作回执 (SHA-256 证据哈希) |
| `ExecutionSummary` | 执行摘要 |
| `ConnectorLease` | 连接器租约 |
| `Artifact` | AI 生成物 / 文件追踪 |
| `ExecutionEvent` | 执行事件 |
| `TaskEnvelope` | 任务封装（持久化副本） |

#### 4.2.7 Session Triad 模型 (M4, 3 个)

| 模型 | 说明 |
|------|------|
| `HermesCognitiveSession` | 认知会话（认知上下文） |
| `OpenClawDeliverySession` | 投递会话（通道/设备上下文） |
| `WorkflowSession` | 业务级会话（串联认知与投递） |

#### 4.2.8 搜索与浏览器 (6 个)

| 模型 | 说明 |
|------|------|
| `SearchTask` | 搜索任务 |
| `SearchActionReceipt` | 搜索动作回执 |
| `SearchEvidenceRecord` | 证据包索引 |
| `SearchReport` | 深度研究报告 |
| `BrowserProfile` | 浏览器会话画像 |
| `LiveBrowserSession` | 活跃浏览器会话 |

#### 4.2.9 业务域 (外贸, 7 个)

| 模型 | 说明 |
|------|------|
| `Project` | 项目空间 |
| `Inquiry` | 询盘 |
| `MarketIntelligence` | 市场情报 |
| `ExchangeRate` | 汇率监测 |
| `Quotation` | 报价 |
| `Task` | 任务 |
| `Report` | AI 报告 (晨报/晚报/周报) |

#### 4.2.10 能力版本与行业包 (4 个)

| 模型 | 说明 |
|------|------|
| `CapabilityVersion` | 能力版本管理（semver） |
| `CapabilityUsageLog` | 能力调用遥测 |
| `IndustryPackInstallation` | 行业包安装记录 |
| `Skill` | 技能定义（与 §4.2.2 共用） |

#### 4.2.11 邮件与计费 (8 个)

| 模型 | 说明 |
|------|------|
| `EmailTemplate` | 邮件模板 |
| `EmailSendLog` | 邮件发送日志 |
| `Subscription` / `Invoice` / `PaymentMethod` | 账单与订阅 |
| `CreditLedger` / `RewardLedger` / `Invite` | 积分与奖励 |

#### 4.2.12 Runtime Pool (6 个)

| 模型 | 说明 |
|------|------|
| `RuntimePool` | 运行时池 |
| `RuntimeInstance` | 运行时实例 |
| `RuntimeLease` | 运行时租约 |
| `RuntimeBinding` | 能力绑定 |
| `RuntimeHeartbeat` | 心跳 |
| `RuntimeIncident` | 事件 (故障/降级) |

#### 4.2.13 其他 (8 个)

| 模型 | 说明 |
|------|------|
| `FileRecord` | 文件资料库 |
| `UserSchedule` | 用户定时任务 |
| `Secret` / `ApiKey` | 密钥管理 |
| `UserPreference` | 用户偏好 |
| `Conversation` / `ConversationMessage` | 对话历史 |

### 4.3 关键设计原则

1. **多租户隔离**: 所有业务模型均包含 `workspaceId` + `@@index([workspaceId])`
2. **审计不可篡改**: AuditLog 禁止物理删除，仅软标记归档
3. **凭证安全**: 密码/密钥使用 `env:PLACEHOLDER` 前缀或 AES-256-GCM 加密存储
4. **幂等性**: 写操作使用 `idempotencyKey` 防重放
5. **四层日志链**: AuditLog → ActionReceipt → ExecutionSummary → AgentLog 通过 `workflowRunId` 顶层关联（AGENTS.md §3.5 v3.28.00-dev）

---

## 5. 后端服务层

### 5.1 服务层目录结构

```
apps/web/src/lib/server/
├── api-handler.ts                  # API 请求统一处理 (withRBAC 等)
├── api-response.ts                 # 标准响应格式
├── agents-md.ts                    # AGENTS.md 解析
├── approval.ts                     # 审批流程引擎
├── audit.ts                        # 审计日志服务
├── agent-log.ts                    # Agent 运行日志
├── boundary.ts                     # 三域边界检查
├── brain.ts                        # 大脑中枢服务
├── canary.ts                       # Canary 灰度服务
├── rollback.ts                     # 回滚服务
├── harness-snapshot.ts             # Harness 快照
├── harness-eval.ts                 # Harness 评估引擎
├── harness-llm.ts                  # LLM 评估工具
├── orchestrator.ts                 # 多 Agent 编排器
├── model-router.ts                 # 模型路由
├── llm-provider.ts                 # LLM 提供商
├── mail-service.ts                 # 邮件服务
├── connectors.ts                   # 连接器管理
├── skills.ts                       # 技能管理
├── capability-registry.ts          # 能力注册中心
├── guardrail.ts                    # 安全护栏
├── output-guard.ts                 # 输出安全护栏
├── exceptions.ts                   # 统一异常类型
├── validators.ts                   # 输入校验
├── crypto.ts                       # 加密工具
├── memory-service.ts               # 记忆服务
├── memory-mutations.ts             # 记忆变更
├── project-service.ts              # 项目服务
├── project-mutations.ts            # 项目变更
├── report-service.ts               # 报告服务
├── quotation-service.ts            # 报价服务
├── task-dispatch-service.ts        # 任务调度
├── task-mutations.ts               # 任务变更
├── agent-wizard-service.ts         # Agent 向导
├── intent-service.ts               # 意图解析
├── conversation-mutations.ts       # 会话变更
├── settings-service.ts             # 设置服务
├── file-upload-service.ts          # 文件上传
├── email-template-service.ts       # 邮件模板
├── recent-service.ts               # 最近活动
├── reasoning-trace.ts              # 推理轨迹
├── receipt-store.ts                # ActionReceipt 存储
├── prisma-lease-store.ts           # Prisma 租约存储
├── proposal-engine.ts              # 提案生成引擎
├── runtime-incident-scheduler.ts   # Runtime 事件调度
├── runtime-approval-binding.ts     # Runtime 审批绑定
├── openclaw-approval-gate.ts       # OpenClaw 审批门禁
├── manual-rollback-service.ts      # 手动回滚
├── industry-intel-service.ts       # 行业情报服务
├── industry-health.ts              # 行业健康度
├── industry-pack-loader.ts         # 行业包加载器
├── extract-file-text.ts            # 文件文本提取
├── evidence-helpers.ts             # 证据辅助
├── delivery-report-detector.ts     # 投递报告检测
├── credit-service.ts               # 积分服务
├── browser-cookie-crypto.ts        # 浏览器 Cookie 加密
├── chat-connector-service.ts       # 聊天连接器服务
├── session-migration-adapter.ts    # Session 迁移
├── audited-write.ts                # 审计写入工具
├── check-automation-gate.ts        # 自动化门禁
├── governance-timers.ts            # 治理定时器
├── mock-store.ts                   # Mock 数据存储
├── agents/workflow-generator.ts    # Agent 工作流生成
├── agent-runtime/                  # Agent 运行时
│   ├── agent-runner.ts             # Agent 执行器
│   ├── heartbeat-scheduler.ts      # 心跳调度器
│   └── skill-executor.ts           # Skill 执行器
├── adapters/                       # 适配器
│   ├── hermes/                     # Hermes 适配器
│   │   ├── client.ts
│   │   ├── memory-adapter.ts
│   │   ├── session-adapter.ts
│   │   ├── skill-invoke.ts
│   │   ├── prompt-assembler.ts
│   │   ├── mcp-client.ts
│   │   ├── mock.ts
│   │   └── types.ts
│   ├── openclaw/                   # OpenClaw 适配器
│   │   ├── client.ts
│   │   ├── channels/               # 渠道实现
│   │   ├── channel-config.ts
│   │   ├── device-pairing.ts
│   │   ├── event-emitter.ts
│   │   ├── execution-bus.ts
│   │   ├── execution-event-adapter.ts
│   │   ├── gateway-client.ts
│   │   ├── local-executor.ts
│   │   ├── mcp-registry.ts
│   │   ├── mock.ts
│   │   └── types.ts
│   └── dashboard/event-emitter.ts  # 仪表盘事件
├── config/
│   └── adapter-config.ts           # 适配器配置
├── connectors/                     # 连接器实现
│   ├── email-connector.ts          # send 路径 (SMTP 原生)
│   ├── email/                      # sync 路径 (IMAP + SMTP)
│   ├── github-connector.ts
│   ├── http-connector.ts
│   ├── openclaw-gateway-connector.ts
│   └── code-executor-connector.ts
├── harness/                        # Harness 服务
│   ├── eval-window.ts              # 评估窗口
│   ├── harness-rollback.ts         # Harness 回滚
│   ├── harness-spec-generator.ts   # 规格生成
│   ├── metrics.ts                  # 指标
│   ├── orchestrator.ts             # 编排器
│   └── report-builder.ts           # 报告构建
├── runtime-pool/                   # Runtime Pool 服务
│   ├── factory.ts                  # 工厂
│   └── prisma-audit-log-writer.ts  # 审计日志写入
├── sandbox/
│   └── server.ts                   # 沙盒服务器
├── search/                         # 搜索服务
│   ├── execute-search-task.ts      # 搜索执行
│   └── captcha-handoff-impl.ts     # 验证码交接实现
├── sessions/
│   └── sessions-service.ts         # Session 服务
├── workflow/                       # 工作流引擎
│   ├── runtime-engine.ts           # 运行时引擎 (新版)
│   ├── dag-engine.ts               # DAG 引擎 (旧版)
│   ├── dag-runner.ts               # DAG 运行器 (旧版)
│   ├── dag-types.ts                # DAG 类型
│   ├── skill-executor.ts           # Skill 节点执行器
│   ├── data-write-executor.ts      # Data-Write 节点
│   ├── subworkflow-executor.ts     # 子工作流节点
│   ├── scheduler.ts                # 任务调度器
│   ├── workflow-execute-service.ts # 工作流执行
│   ├── workflow-run-starter.ts     # 工作流启动
│   ├── workflow-run-completion-service.ts
│   └── utils/topo-sort.ts          # 拓扑排序
└── utils/
    └── semver.ts                   # Semver 解析
```

### 5.2 核心服务详解

#### 5.2.1 `audit.ts` — 审计日志服务

**职责**: 记录所有高危/治理操作，支持预记录模式 (pending → success/failed)。

**关键函数**:
- `writeAuditLog(input)` — 写入审计日志（向后兼容）
- `createAuditEntry(input)` — 预记录审计条目（pending 状态）
- `updateAuditEntry(id, status)` — 更新审计条目状态
- `actorFromSession()` — 从登录会话解析操作者

**顶层字段约定（AGENTS.md §3.5 v3.28.00-dev）**:
- `workflowRunId` 必须作为顶层字段传递，不得仅隐藏在 `contextSnapshot` 中
- 所有 `connector.execute` 写操作前必须预审计
- 自动化等级变更/行业包生命周期采用二阶段审计

#### 5.2.2 `approval.ts` — 审批流程引擎

**职责**: 管理 `HumanApprovalCheckpoint` 生命周期，支持提案审批 (72h) 和高危动作审批 (24h)。

**关键常量（顶层）**:
- `PROPOSAL_APPROVAL_EXPIRY_MS = 72 * 60 * 60 * 1000`
- `HIGH_RISK_ACTION_APPROVAL_EXPIRY_MS = 24 * 60 * 60 * 1000`
- `RISK_LEVEL_MAP` — 风险等级到审计风险等级的映射

**关键函数**:
- `createApprovalCheckpoint()` — 创建审批检查点
- `approveCheckpoint()` / `rejectCheckpoint()` — 审批决定
- `checkAutomationGate()` — 自动化门禁检查

**审批防线（AGENTS.md §6.5）**: 普通成员只能操作本人发起的审批工单（`requestedBy` 校验）。

**错误类型**: `ApprovalNotFoundError`, `ApprovalAlreadyDecidedError`, `ApprovalExpiredError`, `UnauthorizedSignerError`

#### 5.2.3 `orchestrator.ts` — 多 Agent 编排器

**职责**: 管理多 Agent 编排会话。

**关键常量（顶层）**:
- `ORCHESTRATOR_VERSION = "1.0"`
- `DEFAULT_SESSION_TIMEOUT_MS = 15 * 60 * 1000` (15 min)
- `MAX_SUB_AGENTS = 8`
- `SUB_AGENT_TASK_TIMEOUT_MS = 5 * 60 * 1000`
- `RESULT_MERGE_STRATEGY_DEFAULT = "union"`
- `MAX_TASK_RETRIES = 2`
- `TASK_RETRY_DELAY_MS = 2000`

**执行模式**: `sequential` | `parallel` | `conditional` | `human-in-loop`

**结果合并策略**: `union` | `append` | `first-wins` | `majority`

**错误类型（共 6 个）**:
- `OrchestrationSessionNotFoundError`
- `OrchestrationSessionAlreadyActiveError`
- `SubAgentNotAvailableError`
- `SubAgentLimitExceededError`
- `SessionTimeoutError`
- `TaskDispatchError`

#### 5.2.4 `canary.ts` — Canary 灰度

**职责**: 管理 Harness 提案的灰度发布、指标观察与自动晋级/回滚。

**关键阈值**（来自 `@hermesclaw/hermes-kernel/harness/lifecycle.ts` 的 `DEFAULT_CANARY_THRESHOLDS`）:
- 晋级: `errorRate < 5%`, `successRate > 90%`
- 紧急回滚: `errorRate > 20%`
- 观察窗口: 默认 24h，可自定义

#### 5.2.5 `rollback.ts` — 回滚服务

**职责**: 原子事务性回滚 Agent 状态，双向清退灰度期间新增的绑定关系。

**触发方式**:
- 自动: Cron 巡检（`/api/cron/canary-eval`）
- 手动: `POST /api/rollbacks` / `POST /api/rollbacks/[id]/retry`

**机制与约束**:
- 原子事务性: 单个 Prisma 事务原子恢复
- 双向关系解绑: 自动清退新增技能/连接器绑定
- 幂等保护: 已 completed 短路返回
- 高危二次确认: `POST` 操作需 `confirm === true`

#### 5.2.6 `capability-registry.ts` — 能力注册中心

**职责**: 集中管理所有能力 (Skill/Connector/Workflow) 的多版本注册、健康度监控、废弃/下架。

**关键常量（顶层）**:
- `HEALTH_SUCCESS_RATE_HEALTHY = 0.95`
- `HEALTH_SUCCESS_RATE_DEGRADED = 0.80`
- `HEALTH_MAX_LATENCY_DEGRADED_MS = 3000`
- `HEALTH_MAX_LATENCY_UNHEALTHY_MS = 8000`
- `HEALTH_CHECK_WINDOW_MS = 24h`
- `CAPABILITY_REGISTRY_VERSION = "1.0"`

**关键函数**:
- `registerCapability(input, deps?)` — 注册新能力版本
- `deprecateCapability()` — 软标记废弃
- `yankCapability()` — 立即下架
- `recordCapabilityUsage()` — 记录调用遥测

**错误类型**: `CapabilityNotFoundError`, `CapabilityAlreadyRegisteredError`, `CapabilityYankedError`, `InvalidVersionError`

#### 5.2.7 `llm-provider.ts` — LLM 提供商

**职责**: 统一 LLM 调用接口，支持 Anthropic 和 DeepSeek。

**关键函数**:
- `callDeepSeekJson()` — DeepSeek JSON 模式调用
- `callLlmText()` — 通用文本调用
- `openChatStream()` — 打开聊天流（SSE）
- `selectModel()` — 模型路由（与 `model-router.ts` 配合）

#### 5.2.8 `model-router.ts` — 模型路由

**职责**: 根据 `taskType` (chat/workflow/analysis/generation) 和 `WorkspaceSettings` 选择 LLM 提供商和模型。

#### 5.2.9 `industry-pack-loader.ts` — 行业包加载器

**流程（v3.06.00-dev）**:
1. Manifest 校验（非空/SemVer/重复能力 ID/自循环依赖）
2. 依赖解析与深度检测（最大深度 5）
3. 组件表实体创建/更新
4. 敏感词前缀转换（密码等转为 `env:PLACEHOLDER`）
5. 版本化注册至 Registry（已注册视为幂等跳过）
6. 更新为 `installed` 状态

**异常回滚**: 注册失败时遍历已注册能力逐一 `deprecateCapability`。

**卸载策略**: Graceful Deprecation，禁止物理删除。

#### 5.2.10 `workflow/runtime-engine.ts` — 工作流运行时引擎

**职责**: 新版工作流执行引擎，替代 `dag-engine.ts`（已 `@deprecated`）。

**关键常量（顶层）**:
- `RUNTIME_ENGINE_VERSION = "1.0"`
- `DEFAULT_STEP_TIMEOUT_MS = 60 * 1000` (60s)
- `MAX_PARALLEL_STEPS = 10`
- `MAX_WORKFLOW_RUN_DURATION_MS = 30 * 60 * 1000` (30 min)
- `STEP_RETRY_DELAY_MS = 3000`
- `MAX_STEP_RETRIES = 3`
- `WORKFLOW_HEARTBEAT_INTERVAL_MS = 10 * 1000`

**支持的节点类型**: `agent-call`, `skill-call`, `connector-call`, `condition`, `human-approval`, `merge`, `branch`, `delay`, `noop`（与简写 `agent`/`skill`/`connector` 等价）

**状态机**: `pending → running → waiting → completed | failed | cancelled`

**超时管理（AGENTS.md §3.5 v3.11）**: Serverless 环境下不得使用应用内 `Promise.race`，统一委托给 `/api/cron/workflow-timeout` 巡检补偿器。

**Fast-fail 契约（v3.11）**: 收到「权限阻断」或「人工拒绝」等明确安全拦截时，立即跳过常规重试机制。

**错误类型**: `WorkflowRunNotFoundError`, `StepRunNotFoundError`, `WorkflowRunTimeoutError`, `WorkflowNodeNotSupportedError`, `ParallelLimitExceededError`, `WorkflowRunAlreadyCompletedError`

#### 5.2.11 `connectors/email-connector.ts` — Email 连接器 (send 路径)

**职责**: SMTP 邮件发送（原生 socket），支持模板渲染、退订链接、速率限制、租约校验。

**关键常量（顶层）**:
- `EMAIL_DEFAULT_RATE_LIMIT_PER_HOUR = 100`
- `EMAIL_MAX_TO_RECIPIENTS = 50`
- `EMAIL_MAX_ATTACHMENT_SIZE_MB = 10`
- `EMAIL_RETRY_MAX_ATTEMPTS = 3`
- `EMAIL_CONNECTOR_CAPABILITY_ID = "built-in.email"`
- `EMAIL_CONNECTOR_VERSION = "1.0.0"`

**高危门禁**: 单次收件人 > 10 需 `leaseToken` 授权（`acp-` 前缀）。

**隐私防护**: AuditLog 和 EmailSendLog 中不记录 `bodyHtml`/`bodyText`。

**注意**: `apps/web/src/lib/server/connectors/email/email-connector.ts` 是 sync 路径（IMAP 收信 + nodemailer），二者命名冲突但业务不同，外部 import 必须明确路径。

---

## 6. API 路由

### 6.1 路由结构（apps/web/src/app/api/）

```
/api/
├── agents/                         # 智能体 CRUD
│   ├── route.ts                    # GET (列表) / POST (创建)
│   ├── [id]/                       # GET/PUT/DELETE
│   │   ├── execute/                # 执行
│   │   ├── harness/                # Harness 绑定
│   │   ├── logs/                   # 日志
│   │   ├── propose/                # 提案
│   │   ├── skill-bindings/         # 技能绑定
│   │   ├── governance/             # 治理
│   │   └── canary/decide/          # Canary 决策
│   ├── wizard/                     # 向导
│   │   ├── analyze/                # 分析
│   │   └── preview/                # 预览
│   └── wizard-create/              # 向导创建
├── agents-md/                      # AGENTS.md 内容
├── approvals/                      # 审批管理
├── audit/                          # 审计日志
│   └── trace/                      # 审计追踪
├── auth/                           # 认证
│   ├── [...nextauth]/              # NextAuth
│   ├── forgot-password/
│   ├── login/
│   ├── onboarding/
│   ├── register/
│   └── reset-password/
├── billing/                        # 计费
│   ├── checkout/
│   ├── credits/purchase/
│   ├── invoices/[id]/download/
│   ├── overview/
│   ├── portal/
│   ├── subscription/
│   └── usage/
├── brain/                          # 大脑中枢
│   ├── connectors/
│   ├── knowledge/
│   ├── kpi/
│   ├── memory/
│   ├── overview/
│   ├── quick-actions/
│   │   ├── preference/
│   │   └── route.ts
│   └── stats/
├── browser/                        # 浏览器管理
│   └── profiles/
│       ├── [id]/
│       │   ├── session/
│       │   └── stop/
│       └── route.ts
├── capabilities/                   # Capability Registry
│   ├── binding-status/
│   ├── [id]/
│   │   ├── [version]/
│   │   │   ├── deprecate/          # 软废弃
│   │   │   ├── yank/               # 立即下架
│   │   │   └── route.ts
│   │   └── route.ts
│   └── route.ts
├── chat/                           # 聊天 SSE 流
├── connectors/                     # 连接器管理
│   ├── [id]/
│   │   ├── authorize/              # 授权
│   │   ├── execute/                # 执行
│   │   ├── health/                 # 健康
│   │   ├── leases/                 # 租约
│   │   ├── receipts/               # 回执
│   │   ├── setup/                  # 配置
│   │   ├── test/                   # 测试
│   │   ├── usage/                  # 统计
│   │   └── route.ts
│   ├── email/                      # 邮件
│   │   ├── logs/                   # 日志
│   │   ├── send/                   # 发送
│   │   └── sync/                   # 同步
│   └── route.ts
├── conversations/                  # 会话历史
│   └── [id]/messages/
├── cron/                           # 定时任务（系统级）
│   ├── canary-eval/                # Canary 评估
│   ├── capability-health/          # 能力健康
│   ├── evaluation/                 # 评估
│   ├── expire-approvals/           # 审批过期
│   ├── intel-heartbeat/            # 情报心跳
│   ├── session-dualwrite-check/    # Session 双写检查
│   └── workflow-timeout/           # 工作流超时
├── dashboard/                      # 仪表盘
│   ├── activity-feed/
│   ├── silence-alerts/
│   ├── stats/
│   └── workflows/
├── email-templates/                # 邮件模板
│   └── [id]/
├── error-report/                   # 错误上报
├── exchange-rates/                 # 汇率
├── execution-events/[taskId]/      # 执行事件查询
├── fetch-meta/                     # 元信息
├── files/                          # 文件
│   ├── [id]/
│   │   ├── download/
│   │   └── route.ts
│   └── upload/
├── foreign-trade/                  # 外贸工作台
│   ├── follow-up-reminders/
│   ├── funnel/                     # 漏斗
│   └── health/                     # 健康度
├── harness/                        # Harness
│   ├── cron/                       # Cron
│   ├── evaluate/                   # 评估
│   ├── evolution-log/              # 进化日志
│   ├── generate-spec/              # 规格生成
│   ├── proposals/                  # 提案
│   │   └── [id]/
│   │       ├── activate/
│   │       ├── approve/
│   │       ├── canary/
│   │       ├── reject/
│   │       └── rollback/
│   └── status/
├── health/                         # 健康检查
├── hermes/                         # Hermes 控制面
│   ├── cron/
│   ├── sessions/
│   ├── suggestions/
│   └── task/
├── industry-intelligence/evidence/ # 行业情报证据
├── industry-packs/                 # 行业包
│   ├── [packId]/
│   │   ├── [version]/
│   │   │   ├── uninstall/
│   │   │   └── route.ts
│   │   ├── activate/
│   │   ├── agents/[agentId]/harness-proposals/[proposalId]/decide/
│   │   ├── capabilities/
│   │   ├── deactivate/
│   │   ├── rollback/
│   │   └── workflows/[workflowId]/
│   ├── available/
│   └── route.ts
├── inquiries/                      # 询盘
│   └── [id]/generate-email/
├── intelligence/                   # 情报 (dev-only)
│   ├── skill-test/[skillId]/       # 技能测试
│   └── route.ts
├── maintenance/cleanup/            # 维护清理
├── marketing/early-access/         # 营销
├── memory/                         # 记忆
│   ├── [id]/
│   │   ├── freeze/
│   │   ├── revisions/
│   │   └── route.ts
│   ├── gaps/
│   ├── stats/
│   └── route.ts
├── metrics/                        # 指标
├── models/                         # 模型配置
├── openclaw/                       # OpenClaw
│   ├── channels/                   # 渠道
│   │   ├── [channel]/
│   │   ├── send/
│   │   ├── sessions/
│   │   └── webhook/[channel]/
│   ├── checkin/                    # 签到
│   ├── events/                     # 事件
│   ├── mcp/                        # MCP
│   │   ├── [name]/
│   │   └── route.ts
│   └── sessions/                   # Session
│       └── [sessionId]/
│           ├── events/
│           └── route.ts
├── orchestration/                  # 编排
│   ├── [sessionId]/
│   │   ├── kanban/
│   │   ├── messages/
│   │   ├── resume/
│   │   ├── tasks/
│   │   └── route.ts
│   ├── assess-parallel/
│   └── route.ts
├── projects/                       # 项目
│   ├── [id]/
│   │   ├── activity/
│   │   ├── events/
│   │   ├── memory/
│   │   ├── receipts/
│   │   ├── tasks/
│   │   ├── workflow-runs/
│   │   └── route.ts
│   └── route.ts
├── quotations/                     # 报价
│   └── [id]/
├── reasoning-traces/[traceId]/     # 推理轨迹
├── recent/                         # 最近活动
├── reports/                        # 报告
│   ├── generate/
│   └── route.ts
├── rewards/                        # 奖励
│   ├── invite-link/
│   ├── invites/
│   └── tasks/
├── rollbacks/                      # 回滚
│   └── [id]/
│       ├── retry/
│       └── route.ts
├── runtime/                        # Runtime
│   ├── approvals/[id]/decide/
│   ├── approvals/
│   ├── incidents/
│   └── instances/[id]/terminate/
├── schedules/                      # 定时任务
│   └── [id]/
├── search/                         # 搜索
│   ├── _lib/dispatch-core.ts
│   ├── dispatch/
│   ├── handoff/[id]/resolve/
│   ├── reports/
│   │   └── [id]/
│   ├── runs/
│   │   └── [id]/
│   └── status/[id]/
├── sessions/                       # 会话
│   ├── [sessionId]/intents/
│   ├── list/
│   └── route.ts
├── settings/                       # 设置
│   ├── api-keys/
│   ├── automation-level/
│   ├── preferences/
│   ├── profile/
│   ├── secrets/
│   └── security/
├── skill-drafts/                   # Skill 草稿
│   └── [id]/
│       ├── approve/
│       └── reject/
├── skills/                         # 技能
│   ├── [id]/
│   │   ├── connectors/
│   │   ├── file-content/
│   │   ├── test/
│   │   └── route.ts
│   ├── install/
│   └── route.ts
├── tasks/                          # 任务
│   ├── [id]/
│   ├── dispatch/
│   └── route.ts
├── tools/                          # 工具
│   ├── grant/
│   └── route.ts
├── v1/                             # V1 兼容
│   ├── audit/latest-approval/
│   ├── evolution/
│   │   ├── adopt/
│   │   ├── reject/
│   │   └── view/
│   ├── harness/
│   │   ├── evaluation-report/
│   │   └── evolution-proposals/
│   ├── industry/
│   │   ├── knowledge-graph/
│   │   └── kpi-snapshot/
│   ├── runtime/connector-health/
│   ├── sandbox/
│   │   ├── scenario-results/[id]/
│   │   └── submit/
│   └── stream/industry-intel/
├── workflow-runs/                  # Workflow Run
│   ├── [id]/
│   │   ├── cancel/
│   │   ├── complete/
│   │   ├── execute/
│   │   ├── resume/
│   │   └── status/
│   ├── list/
│   └── route.ts
├── workflows/                      # 工作流
│   ├── [id]/
│   ├── generate/
│   ├── run/
│   └── route.ts
├── workspace/                      # 工作空间
│   ├── members/
│   ├── settings/
│   └── route.ts
└── workspaces/                     # 工作空间列表
```

### 6.2 路由约定（[ROUTE_CONVENTION.md](apps/web/src/app/api/ROUTE_CONVENTION.md) v1.0）

**硬性约束**:
- **文件行数 ≤ 40 行**（ESLint `max-lines`）
- **禁止 LLM prompt 拼装**（`no-restricted-syntax`）
- **禁止 Prisma 直接操作**（`no-restricted-syntax`）
- **禁止 fetch() 外部调用**（应在 adapter/connector 层）
- **业务分支 ≤ 2 层 if/else**

**薄门卫原则**: route.ts 只做 4 件事：
1. 鉴权（`getServerSession`/`withRBAC`/`buildWorkspaceContext`）
2. 参数解析（zod schema 结构校验）
3. 调用 service
4. 返回响应

**业务逻辑迁移位置**:
| 路由 | 首选迁移目标 |
| --- | --- |
| `/api/task/*` | `packages/hermes-kernel/src/handlers/task-handler.ts` |
| `/api/chat/*` | `packages/hermes-kernel/src/handlers/chat-handler.ts` |
| `/api/brain/*` | `packages/hermes-kernel/src/handlers/brain-handler.ts` |
| `/api/dashboard/*` | `packages/hermes-kernel/src/handlers/dashboard-handler.ts` |
| `/api/harness/*` | `packages/hermes-kernel/src/handlers/harness-handler.ts` |
| `/api/orchestration/*` | `packages/hermes-kernel/src/orchestration` |
| `/api/workflows/*` | `packages/hermes-kernel/src/handlers/workflow-handler.ts` |
| `/api/memory/*` | `packages/hermes-kernel/src/memory` |
| `/api/inquiries/*` | `industry-packs/foreign-trade/src/handlers/inquiry-handler.ts` |
| `/api/agents/*` | `packages/hermes-kernel/src/handlers/agent-handler.ts` |
| `/api/connectors/*` | `packages/hermes-kernel/src/handlers/connector-handler.ts` |
| `/api/workspace/*` | `packages/hermes-kernel/src/handlers/workspace-handler.ts` |
| `/api/reports/*` | `apps/web/src/lib/server/report-service.ts` |
| `/api/projects/*` | `apps/web/src/lib/server/project-service.ts` |
| `/api/conversations/*` | `apps/web/src/lib/server/conversation-mutations.ts` |
| `/api/quotations/*` | `apps/web/src/lib/server/quotation-service.ts` |
| `/api/files/upload` | `apps/web/src/lib/server/file-upload-service.ts` |

### 6.3 Middleware 认证流程（`apps/web/src/middleware.ts`）

**跳过路径前缀**:
- 静态资源: `/_next/`, `/static/`, `/favicon.ico`
- 认证回调: `/api/auth/`
- 健康检查: `/api/health`

**系统级路由**（无需 session）:
- `/api/maintenance/`
- `/api/harness/cron`

**开发环境免认证路由**（`DEV_BYPASS_AUTH=true`）:
- `/api/chat`, `/api/hermes/task`, `/api/conversations`
- `/api/v1/sandbox`, `/api/v1/runtime/connector-health`
- `/api/v1/industry/knowledge-graph`, `/api/v1/industry/kpi-snapshot`
- `/api/v1/harness`, `/api/v1/audit`
- `/api/tasks/dispatch`
- `/api/connectors` (ActionReceipt 持久化验证)
- `/api/openclaw` (OpenClaw 渠道管理)

**API 路由流程**:
1. 跳过静态/认证/健康检查
2. 系统级 cron/webhook 放行
3. 开发环境免认证路由放行
4. 写操作 (POST/PUT/PATCH/DELETE) → 检查 session token
5. **永不重定向到 /login**（避免前端数据请求被 307 打断）

**页面路由流程**:
- 公开页面: `/login`, `/register`, `/forgot-password`, `/industry-intelligence`, `/` → 放行
- 其他 → 未登录重定向 `/login`

### 6.4 Cron 定时任务

| 端点 | 频率 | 职责 |
|------|------|------|
| `/api/cron/canary-eval` | 每 5 分钟 | Canary 评估（自动晋级/回滚） |
| `/api/cron/capability-health` | 每小时 | 能力健康度刷新 |
| `/api/cron/workflow-timeout` | 每 5 分钟 | 工作流超时巡检 |
| `/api/cron/evaluation` | - | Harness 评估触发 |
| `/api/cron/expire-approvals` | - | 审批过期处理 |
| `/api/cron/intel-heartbeat` | - | 情报心跳 |
| `/api/cron/session-dualwrite-check` | - | Session 双写一致性检查 |
| `/api/maintenance/cleanup` | - | 维护清理 |

---

## 7. 前端架构

### 7.1 路由结构（App Router）

```
/app/
├── (auth)/                         # 认证路由组
│   ├── login/
│   └── layout.tsx
├── (marketing)/                    # 营销落地页
│   ├── layout.tsx
│   └── page.tsx                    # 首页
├── (workspace)/                    # 工作空间路由组（需登录）
│   ├── dashboard/
│   │   ├── _components/            # 仪表盘组件
│   │   │   └── panels/             # 面板
│   │   │       ├── active-agents-panel.tsx
│   │   │       ├── ai-suggestions-panel.tsx
│   │   │       ├── panel-container.tsx
│   │   │       ├── panel-error-boundary.tsx
│   │   │       ├── recommended-workflows-panel.tsx
│   │   │       ├── use-dashboard-heartbeat.ts
│   │   │       └── index.ts
│   │   ├── dashboard-client.tsx
│   │   ├── layout.tsx
│   │   ├── loading.tsx
│   │   └── page.tsx
│   ├── files/                      # 文件中心
│   ├── foreign-trade/              # 外贸工作台
│   │   ├── _components/
│   │   ├── _helpers/
│   │   ├── schedules/
│   │   ├── workflows/[id]/
│   │   ├── layout.tsx
│   │   └── page.tsx
│   ├── industry-intelligence/      # 行业舆情大屏
│   ├── industry-packs/             # 行业包管理
│   ├── knowledge/                  # 知识库
│   │   ├── _components/
│   │   ├── media/                  # 媒体库（语音/图像/视频）
│   │   │   ├── image/
│   │   │   ├── video/
│   │   │   └── voice/
│   │   └── page.tsx
│   ├── projects/                   # 项目空间
│   │   ├── [id]/
│   │   └── _components/
│   ├── recent/                     # 最近活动
│   ├── settings/                   # 设置
│   │   ├── api-keys/
│   │   ├── automation/             # 自动化等级
│   │   ├── billing/                # 计费
│   │   ├── capabilities/           # Capability × Runtime
│   │   ├── channels/               # 渠道
│   │   ├── harness/                # Harness 审批
│   │   │   └── _components/
│   │   ├── harness-governance/
│   │   ├── incidents/              # 事件
│   │   ├── industry-packs/
│   │   ├── mcp-servers/            # MCP 服务器
│   │   ├── preferences/
│   │   ├── profile/
│   │   ├── runtime/                # Runtime 实例
│   │   ├── runtime-approvals/      # Runtime 审批
│   │   ├── secrets/
│   │   ├── security/
│   │   ├── system/
│   │   └── team/                   # 团队与权限
│   ├── approvals/                  # 审批中心
│   └── layout.tsx
├── brain/                          # 智慧大脑（独立域）
│   ├── agents/                     # 大脑 Agent
│   ├── kpi/                        # 大脑 KPI
│   ├── memory/                     # 记忆体
│   ├── skills/                     # 技能
│   ├── layout.tsx
│   ├── loading.tsx
│   └── page.tsx
├── billing/
│   ├── plans/                      # 套餐
│   └── page.tsx
├── invite/[code]/                  # 邀请注册
├── mobile/
│   ├── tasks/                      # 移动端任务
│   └── layout.tsx
├── rewards/                        # 推荐奖励
├── workspace/                      # 旧版工作空间路由
│   ├── layout.tsx
│   └── page.tsx
├── error.tsx
├── global-error.tsx
├── globals.css
├── layout.tsx
├── manifest.ts
├── not-found.tsx
└── providers.tsx
```

### 7.2 状态管理（Zustand）

**三域 Store 隔离原则**（AGENTS.md §8.1）:

| Store | 文件 | 职责 |
|-------|------|------|
| `sessionStore` | `stores/session-store.ts` | 会话态: 流式聊天、历史列表、WebSocket 推送 |
| `agentConfigStore` | `stores/agent-store.ts` | 配置态: 智能体列表、技能 patches |
| `sessionContextStore` | (桥接) | 仅传递 `agentId`/`workspaceId` 等 ID 字符串 |

**完整 Store 列表**（`apps/web/src/stores/`）:
- `agent-store.ts` — Agent 配置
- `chat-store.ts` — 聊天状态
- `connector-store.ts` — 连接器
- `index.ts` — 统一导出
- `memory-store.ts` — 记忆
- `project-store.ts` — 项目
- `session-store.ts` — 会话
- `skill-store.ts` — 技能
- `trade-store.ts` — 外贸业务
- `ui-store.ts` — UI 状态

**隔离防线（AGENTS.md §8.2）**: `/brain` 页面绝对禁止 import 任何工作空间 Store (`sessionStore`, `agentConfigStore`)，数据必须通过 `api/brain/*` 管道获取。

### 7.3 Hooks（`apps/web/src/hooks/`）

**主要 Hooks**:
- `useChat.ts` — 聊天核心逻辑
- `useExecutionEvents.ts` — 执行事件订阅
- `useSearchStatus.ts` — 搜索状态
- `use-intel-stream.ts` — 行业情报 SSE 流
- `use-nebula-render.ts` — 3D 图谱渲染
- `use-intelligence.ts` — 智能数据
- `use-model-routing.ts` — 模型路由
- `use-brain-fetch.ts` — 大脑中枢数据
- `use-search-run.ts` — 搜索执行
- `use-tasks.ts` — 任务
- `use-user.ts` — 用户
- `use-workspace.ts` — 工作空间
- `use-workspace-role.ts` — 工作空间角色
- `use-activity-feed.ts` — 活动流
- `use-agent-heartbeat.ts` — Agent 心跳
- `use-container-size.ts` — 容器尺寸（公共 Hook）
- `use-dashboard-stats.ts` — 仪表盘统计
- `use-evolution-proposals.ts` — 进化提案
- `use-exchange-rates.ts` — 汇率
- `use-foreign-trade-capabilities.ts` — 外贸能力
- `use-foreign-trade-resources.ts` — 外贸资源
- `use-intel-snapshot.ts` — 情报快照
- `use-knowledge-graph.ts` — 知识图谱
- `use-mobile-checkin.ts` — 移动端签到
- `use-model-preference.ts` — 模型偏好
- `use-mounted.ts` — 挂载状态
- `use-openclaw-stream.ts` — OpenClaw 流
- `use-query-factory.ts` — 查询工厂
- `use-recent-conversations.ts` — 最近会话
- `use-recent-records.ts` — 最近记录
- `use-reports.ts` — 报告
- `use-runtime-approvals.ts` — Runtime 审批
- `use-sandbox-submit.ts` — 沙盒提交
- `use-silence-alerts.ts` — 静音告警
- `use-clipboard.ts` — 剪贴板
- `use-workflow-chat-bridge.ts` — 工作流聊天桥接

### 7.4 组件库

- **UI 基础组件**（`components/ui/`）: `badge`, `button`, `card`, `checkbox`, `dialog`, `input`, `popover`, `progress`, `select`, `sheet`, `skeleton`, `sonner`, `table`, `tabs`, `tooltip`
- **业务组件**: `components/agents/`, `components/chat/`, `components/dashboard/` 等
- **Markdown 渲染**: `lib/normalize-markdown.ts` + `repairMarkdownTables` 管道
  - 处理序列: `reconstructCompressedTable` → `fixAtxHeadingSpacing` → `fixListItemSpacing` → `wrapAsciiArt` → `closeUnclosedCodeFences` → `closeUnclosedBold` → `ensureTableBlankLines`

### 7.5 可视化

| 技术 | 用途 |
|------|------|
| Three.js | 3D 知识图谱（Nebula） |
| D3.js | 2D 降级渲染（移动端/低性能） |
| Recharts | 数据图表 |
| Framer Motion | 动画 |
| Three.js Nebula Worker | `apps/web/src/workers/nebula-layout.worker.ts`（O(n²) 斥力 + O(e) 引力） |

### 7.6 行业情报中心（SSE）

- **心跳调度器**: `lib/server/agent-runtime/heartbeat-scheduler.ts` — 基于 `setInterval`，每 10s 检查 Agent 心跳
- **Mock 发生器**: `packages/openclaw-adapter/src/intel-mock-generator.ts`（仅开发/测试）
- **SSE 事件类型**: `flowTick` (3s), `signal` (15s), `heartbeat` (10s), `alert` (120s, 40% 概率), `topology.updated`
- **图谱渲染**: Three.js 3D (桌面) + D3.js 2D (降级)

### 7.7 UI/UX 阶段交付（M11，2026-07-08~09）

M11 阶段完成了完整的前端 UI/UX 优化（详见 `docs/m11-staging-canary-report.md`）：

| 阶段 | 内容 | 关键组件 |
|------|------|----------|
| **P0** | 基础结构与瘦身 | Sidebar, TopBar, ConversationArea, ExecutionCollapser |
| **P1** | 仪表盘与设置重构 | TodoPanel, Settings 4 个分类, AGENTS 规则可视化（OWNER 限定） |
| **P2** | 高级交互 | CommandPalette (⌘K), 项目页会话流, 行业舆情 Banner, MobileShell |
| **P3** | 精细化打磨 | 键盘快捷键（⌘K/⌘N/⌘,），无障碍属性，Framer Motion 动画 |

---

## 8. 关键类与函数

### 8.1 契约层（event-contracts）

| 函数/类型 | 说明 |
|----------|------|
| `createTaskEnvelope(input)` | 创建标准 TaskEnvelope |
| `generateReceiptHash(receipt)` | 生成 SHA-256 ActionReceipt 证据哈希 |
| `isCheckpointExpired(checkpoint)` | 判断审批检查点是否过期 |
| `isHighRiskWithoutReceipt(action)` | 判断无回执写操作是否高风险 |
| `validateChannelMetadata(metadata)` | 校验渠道元数据（discriminated union） |
| `typedPayload(...)` | 类型化 payload 工具 |
| `parseSemver(version)` | Semver 解析（位于 `apps/web/src/lib/server/utils/semver.ts`） |
| `compareSemver(a, b)` | Semver 比较 |
| `AuditAction.*` | 所有必审计动作枚举 |
| `AUDIT_REQUIRED_ACTIONS` | 必审计动作集合 |

### 8.2 内核层（hermes-kernel）

| 函数 | 说明 |
|------|------|
| `parseIntent(input)` | 解析用户意图 |
| `orchestrate(plan)` | 编排任务执行 |
| `checkPolicy(input)` | 策略检查（matrix 矩阵） |
| `enforceBoundary(params)` | 跨域边界强制 |
| `enforceAutomationGate(params)` | 自动化门禁执行 |
| `executeChatStream(deps, input)` | 聊天 SSE 流执行 |
| `handleQuickTask(deps, input)` | 快捷任务处理 |
| `runHarnessEvaluation(deps, input)` | 触发 Harness 评估 |
| `shouldPromoteCanary(metrics, thresholds)` | Canary 晋级判断 |
| `computeCanaryMetrics(runs)` | 计算 Canary 指标 |
| `DEFAULT_CANARY_THRESHOLDS` | 默认 Canary 阈值（**唯一阈值源**，AGENTS.md §3.5 v3.28.00-dev） |
| `createSearchIntentRouter(deps)` | 创建搜索意图路由 |
| `createSearchPolicy(deps)` | 创建搜索策略 |

### 8.3 服务层（apps/web）

| 函数 | 文件 | 说明 |
|------|------|------|
| `writeAuditLog(input)` | `audit.ts` | 写入审计日志（向后兼容） |
| `createAuditEntry(input)` | `audit.ts` | 预记录审计条目（pending） |
| `updateAuditEntry(id, status)` | `audit.ts` | 更新审计条目状态 |
| `actorFromSession()` | `audit.ts` | 从会话解析操作者 |
| `createApprovalCheckpoint()` | `approval.ts` | 创建审批检查点 |
| `approveCheckpoint()` | `approval.ts` | 审批通过 |
| `rejectCheckpoint()` | `approval.ts` | 审批拒绝 |
| `checkAutomationGate()` | `check-automation-gate.ts` | 自动化门禁 |
| `selectModel(taskType, workspaceId)` | `model-router.ts` | 模型路由选择 |
| `callDeepSeekJson(prompt)` | `llm-provider.ts` | DeepSeek JSON 调用 |
| `openChatStream(opts, callbacks)` | `llm-provider.ts` | 打开聊天流 |
| `parseWizardIntent(input)` | `intent-service.ts` | 向导意图解析 |
| `createAgentWizard(input)` | `agent-wizard-service.ts` | Agent 向导创建 |
| `installIndustryPack(manifest)` | `industry-pack-loader.ts` | 行业包安装 |
| `sendEmail(connector, options)` | `connectors/email-connector.ts` | 邮件发送 |
| `registerCapability(input, deps?)` | `capability-registry.ts` | 注册能力 |
| `deprecateCapability()` / `yankCapability()` | `capability-registry.ts` | 废弃/下架 |
| `buildWorkspaceContext(request)` | `lib/workspace.ts` | 构工作空间上下文 |
| `withRBAC(handler, minRole)` | `lib/server/api-handler.ts` | RBAC 包装 |
| `validateBody(body, schema)` | `lib/server/validators.ts` | 请求体验证 |

### 8.4 工作流引擎（workflow/）

| 函数 | 文件 | 说明 |
|------|------|------|
| `runWorkflow(runId)` | `runtime-engine.ts` | 启动工作流执行 |
| `executeStep(step)` | `runtime-engine.ts` | 执行单个步骤 |
| `executeSkillNode(node)` | `skill-executor.ts` | 执行 Skill 节点 |
| `executeDataWrite(node)` | `data-write-executor.ts` | 执行数据写入节点 |
| `executeSubworkflow(node)` | `subworkflow-executor.ts` | 执行子工作流 |
| `topoSortFlat(nodes, edges)` | `utils/topo-sort.ts` | 拓扑排序（平铺） |
| `topoSortLayers(nodes, edges)` | `utils/topo-sort.ts` | 拓扑排序（分层） |
| `scheduleWorkflowRun()` | `workflow/scheduler.ts` | 调度工作流 |

### 8.5 多 Agent 编排（orchestrator.ts）

| 函数 | 说明 |
|------|------|
| `createOrchestratorEnvelope(input, deps)` | 创建编排任务封装 |
| `dispatchOrchestration(input, deps)` | 调度多 Agent 编排 |
| `mergeSubAgentResults(results, strategy)` | 合并 Sub-Agent 结果 |
| `isValidMergeStrategy(strategy)` | 校验合并策略 |

### 8.6 OpenClaw 适配器（openclaw-adapter）

| 函数 | 说明 |
|------|------|
| `createOpenClawAdapter(config)` | 创建 OpenClaw 适配器 |
| `createGatewayClient(config)` | 创建 Gateway 客户端 |
| `emitEvent(event)` | 发射事件 |
| `subscribeEvents(filter, callback)` | 订阅事件 |
| `searchWeb(options)` | Tavily 搜索 |
| `createBrowserRuntime(deps)` | 创建浏览器运行时 |
| `createPatchrightEngine(deps)` | Patchright 引擎 |
| `createPlaywrightStealthEngine(deps)` | Playwright Stealth 引擎 |
| `createStaticEngine(deps)` | 静态引擎 |
| `installBrowserEngines()` | 安装 3 引擎 |
| `hasFullBrowserStack()` | 检查双引擎可用性 |

### 8.7 Runtime Pool（hermes-runtime-pool）

| 类/函数 | 说明 |
|---------|------|
| `RuntimePoolManager` | Runtime 池管理主类 |
| `InMemoryMockProvisioner` | Mock 实例提供器 |
| `ProcessProvisioner` | 进程级实例提供器（M5） |
| `InMemoryLeaseStore` | 内存态租约存储 |
| `HeartbeatMonitor` | 心跳监控器 |
| `RuntimeIncidentMonitor` | 事件监控器 |
| `routeFallback(input)` | Fallback 提供者路由（M9） |
| `decideFallback(input)` | Fallback 决策 |
| `decideAlarm(input)` | 告警决策 |

### 8.8 Harness 治理

| 函数 | 文件 | 说明 |
|------|------|------|
| `getHarnessStatus(deps, input)` | `hermes-kernel/handlers/harness-handler.ts` | 获取 Harness 状态 |
| `runHarnessEvaluation(deps, input)` | 同上 | 触发 Harness 评估 |
| `approveHarnessProposal(deps, input)` | 同上 | 审批 Harness 提案 |
| `rejectHarnessProposal(deps, input)` | 同上 | 驳回 Harness 提案 |
| `startCanary(deps, input)` | 同上 | 启动 Canary 灰度 |
| `promoteCanaryToActive(deps, input)` | 同上 | Canary 晋级 |
| `activateProposal(deps, input)` | 同上 | 激活提案 |
| `recordProposalSnapshot(proposalId)` | `apps/web/.../harness-snapshot.ts` | 记录策略快照 |
| `triggerRollback(proposalId)` | `apps/web/.../rollback.ts` | 触发回滚 |
| `computeCanaryMetrics(runs)` | `hermes-kernel/harness/lifecycle.ts` | 计算 Canary 指标 |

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

### 9.2 apps/web 核心依赖（来自 `package.json`）

```jsonc
{
  "@hermesclaw/event-contracts": "workspace:*",
  "@hermesclaw/hermes-kernel": "workspace:*",
  "@hermesclaw/hermes-runtime-pool": "workspace:*",
  "@hermesclaw/industry-pack-sdk": "workspace:*",
  "@hermesclaw/openclaw-adapter": "workspace:*",
  "@hermesclaw/shared-types": "workspace:*",
  "@prisma/client": "^7.8.0",
  "@prisma/adapter-pg": "^7.8.0",        // PostgreSQL 适配器
  "@prisma/adapter-better-sqlite3": "^7.8.0",  // SQLite 适配器
  "@auth/prisma-adapter": "^2.11.2",
  "@anthropic-ai/sdk": "^0.101.0",
  "@base-ui/react": "^1.5.0",
  "@marsidev/react-turnstile": "^1.5.3",
  "@tanstack/react-query": "^5.101.0",
  "ai": "^6.0.197",                      // Vercel AI SDK
  "bcryptjs": "^3.0.3",                  // 密码哈希
  "better-sqlite3": "^12.10.0",          // SQLite 驱动
  "class-variance-authority": "^0.7.1",
  "clsx": "^2.1.1",
  "cmdk": "^1.1.1",                      // 命令面板
  "framer-motion": "^12.40.0",
  "imapflow": "^1.4.0",                  // IMAP 收信
  "lucide-react": "^1.17.0",             // 图标
  "mammoth": "^1.12.0",                  // DOCX 解析
  "next": "16.2.7",
  "next-auth": "5.0.0-beta.31",
  "nodemailer": "^9.0.3",                // SMTP 发信
  "pdf-parse": "^2.4.5",                 // PDF 解析
  "pg": "^8.22.0",                       // PostgreSQL 驱动
  "prisma": "^7.8.0",
  "react": "19.2.4",
  "react-dom": "19.2.4",
  "react-hook-form": "^7.80.0",
  "react-markdown": "^10.1.0",           // Markdown 渲染
  "recharts": "^3.8.1",                  // 图表
  "remark-gfm": "^4.0.1",                // GFM 表格
  "shadcn": "^4.10.0",
  "sonner": "^2.0.7",                    // Toast
  "tailwind-merge": "^3.6.0",
  "three": "^0.184.0",                   // 3D 渲染
  "tw-animate-css": "^1.4.0",
  "xlsx": "^0.18.5",                     // Excel 解析
  "yaml": "^2.9.0",                      // YAML 解析
  "zod": "^4.4.3",                       // Schema 校验
  "zustand": "^5.0.14"                   // 状态管理
}
```

### 9.3 数据流

```
用户输入
  ↓ React Component
  ↓ API Route (/api/*)
  ↓ lib/server/* Service
  ↓ Prisma → PostgreSQL / SQLite
  ↓ LLM Provider (Anthropic/DeepSeek)
  ↓ 响应返回
  ↓ Zustand Store
  ↓ UI 更新

治理流:
AgentLog/StepRun
  ↓ harness-eval.ts (LLM + 规则)
  ↓ HarnessProposal
  ↓ approval.ts → ApprovalCheckpoint
  ↓ canary.ts → HarnessCanary
  ↓ canary-eval Cron (每 5 分钟)
  ↓ 晋级 或 rollback.ts

Runtime 流:
apps/web Route
  ↓ hermes-runtime-pool/RuntimePoolManager
  ↓ ProcessProvisioner → Hermes 子进程
  ↓ RuntimeLease (exclusive/sticky/ephemeral)
  ↓ HeartbeatMonitor (周期心跳)
  ↓ RuntimeIncidentMonitor (异常事件)
  ↓ FallbackProviderRouter (M9)
```

### 9.4 关键约束（来自 AGENTS.md）

1. **包导出变更必须重新构建**（`pnpm -F @hermesclaw/<pkg> build`）
2. **包构建后必须重启 dev server**（Turbopack HMR 缓存问题）
3. **包消费方禁止跨越 dist 反向引用**（只能 `import "@hermesclaw/<pkg>"`）
4. **CI 必须执行 `pnpm -r build`**

---

## 10. 项目运行方式

### 10.1 环境要求

- **Node.js**: ≥ 20.x
- **pnpm**: ≥ 11.5.2
- **PostgreSQL**: 生产环境（开发可用 SQLite）
- **openclaw CLI**: 可选（渠道管理功能需要）
- **playwright-core**: 浏览器自动化（peer dep, 部分引擎可选）

### 10.2 环境变量

创建 `.env.local` 在项目根目录或 `apps/web/`:

```bash
# 数据库
DATABASE_URL="postgresql://user:password@localhost:5432/hermesclaw"
# 或开发: DATABASE_URL="file:./prisma/dev.db"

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

# 开发
DEV_BYPASS_AUTH="true"           # 开发环境免认证（middleware 识别）
CRON_SECRET="dev_secret"         # Cron 接口鉴权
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
pnpm -F @hermesclaw/web seed:skills
pnpm -F @hermesclaw/web seed:tools

# 5. 启动开发服务器
pnpm dev
# → http://localhost:3000

# 6. 启动沙盒服务器（可选）
pnpm dev:all  # 同时启动 web + sandbox
```

### 10.4 常用命令

| 命令 | 说明 |
|------|------|
| `pnpm dev` | 启动全栈开发服务器（Turborepo） |
| `pnpm dev:all` | 启动 web + sandbox 并行 |
| `pnpm dev:sandbox` | 启动沙盒服务器 |
| `pnpm build` | 构建所有包和应用 |
| `pnpm lint` | 运行 ESLint |
| `pnpm test` | 运行所有测试 |
| `pnpm test:kernel` | 运行 hermes-kernel 测试 |
| `pnpm test:e2e` | 运行 E2E 测试 |
| `pnpm test:smoke` | 运行冒烟测试 |
| `pnpm test:boundary` | 运行三域边界测试 |
| `pnpm check:boundaries` | 三域边界检查 |
| `pnpm -F @hermesclaw/web test` | 运行 web 测试 |
| `pnpm -F @hermesclaw/<pkg> build` | 构建指定包 |
| `pnpm review:export` | 导出审查包 |
| `pnpm review:export:staged` | 导出已暂存文件审查包 |
| `pnpm review:export:since` | 相对 base 的全部 diff |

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
pnpm -F @hermesclaw/hermes-kernel build
pnpm -F @hermesclaw/hermes-runtime-pool build
pnpm -F @hermesclaw/openclaw-adapter build
pnpm -F @hermesclaw/industry-pack-sdk build
pnpm -F @hermesclaw/shared-types build

# 2. 重启 dev server (Turbopack HMR 缓存问题)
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
pnpm -F @hermesclaw/web seed:skills
pnpm -F @hermesclaw/web seed:tools
pnpm -F @hermesclaw/web seed:logs
```

### 10.8 测试与质量保障

```bash
# 单元测试
pnpm -F @hermesclaw/web test

# E2E 测试（需 dev server 运行）
pnpm test:e2e

# 三域边界守卫
pnpm check:boundaries

# Prisma 客户端重新生成
pnpm -F @hermesclaw/web db:generate

# 沙盒冒烟测试
pnpm test:smoke
```

### 10.9 部署检查清单

- [ ] `pnpm -r build` 通过
- [ ] `pnpm test` 全部通过
- [ ] `pnpm check:boundaries` 通过
- [ ] Prisma schema 已同步 (`prisma db push`)
- [ ] 种子数据已加载
- [ ] 环境变量已配置
- [ ] `AUTH_SECRET` 已生成（生产）
- [ ] `DATABASE_URL` 指向生产数据库
- [ ] `CRON_SECRET` 已设置（生产）
- [ ] Docker 镜像已构建并推送

---

## 附录

### A. 自动化等级 (AutomationLevel)

| 等级 | 含义 | 典型场景 |
|------|------|----------|
| L1 | 仅建议级，AI 生成方案，人类手工执行 | 战略规划 |
| L2 | 半自动，AI 生成，人工点按触发执行 | 工作流编排 |
| L3 | 自动执行低风险动作，高风险动作需审批 | 默认生产等级 |
| L4 | 全部自动执行，异常时告警（默认禁止） | 仅极少数可证明安全场景 |

### B. 风险等级 (RiskLevel)

| 等级 | 含义 | 典型动作 |
|------|------|----------|
| `low` | 低风险（只读操作） | 数据查询、日志记录 |
| `medium` | 中风险（一般写操作） | 草稿保存、状态变更 |
| `high` | 高风险（需审批） | 对外发信、删除操作 |
| `critical` | 极高风险（资金/删除/对外承诺） | 批量发信、合同承诺 |

### C. Harness Bundle 生命周期

```
draft → pending → approved → canary → active
                                    ↘ rolled-back

观察窗口: 默认 24h
晋级阈值: errorRate < 5%, successRate > 90%
回滚阈值: errorRate > 20% (Early Abort)
```

### D. 自动化门禁裁决

| riskLevel \ Level | L1 | L2 | L3 | L4 |
|-------------------|----|----|----|----|
| low | ✅ allowed | ✅ allowed | ✅ allowed | ⚠️ confirm |
| medium | ✅ allowed | ⚠️ confirm | 🔒 approval | 🚫 blocked |
| high | ⚠️ confirm | 🔒 approval | 🚫 blocked | 🚫 blocked |
| critical | 🔒 approval | 🚫 blocked | 🚫 blocked | 🚫 blocked |

- ✅ **allowed**: 直接执行
- ⚠️ **confirm**: 需人工确认
- 🔒 **approval**: 需显式审批
- 🚫 **blocked**: 当前等级不允许

### E. 审计动作枚举（AuditAction）

`packages/event-contracts/src/audit-action.ts` 定义了所有必须留痕的审计动作，关键类别：

- `AGENT_*` — Agent CRUD 与执行
- `CONNECTOR_*` — 连接器授权/执行/配置
- `APPROVAL_*` — 审批生命周期
- `PROPOSAL_*` — Harness 提案
- `CANARY_*` / `HARNESS_*` — 灰度与回滚
- `PACK_*` — 行业包安装/卸载
- `RUNTIME_*` — Runtime Pool 操作
- `WORKFLOW_*` — 工作流生命周期
- `MEMORY_*` — 记忆变更
- `SEARCH_*` — 搜索任务
- `EMAIL_*` — 邮件发送
- `SESSIONS_*` — Session 迁移

### F. 关键不变量（Hard Invariants）

1. **多租户隔离**: 所有业务表强制 `workspaceId` 索引
2. **审计不可篡改**: AuditLog 永久保留，仅软标记归档
3. **凭证安全**: 密码 `env:PLACEHOLDER` 前缀，密钥 AES-256-GCM
4. **幂等性**: 写操作 `idempotencyKey` 强制
5. **四层日志链**: `AuditLog → ActionReceipt → ExecutionSummary → AgentLog` 通过 `workflowRunId` 顶层关联
6. **跨人审批防线**: `requestedBy` 校验（AGENTS.md §6.5）
7. **租约回校验**: 物理写操作前必须验证 `acp-` 租约（AGENTS.md §6.6）
8. **薄门卫原则**: API 路由 ≤ 40 行
9. **零依赖契约层**: `event-contracts` 不导入任何业务代码
10. **三域 Store 隔离**: `/brain` 禁止 import 工作空间 Store
11. **Session 物理拆表**: UI/HermesCognitive/OpenClawDelivery/Workflow 四类 Session 禁止合并
12. **Canary 唯一阈值源**: `DEFAULT_CANARY_THRESHOLDS` 来自 `hermes-kernel/harness/lifecycle.ts`
13. **Fast-fail 契约**: 执行引擎遇到安全拦截必须立即终止，不重试
14. **Fail-safe Trace**: Trace 埋点必须通过 `withTraceStep` 高阶函数调用

### G. 项目版本历史

| 版本 | 日期 | 主要变更 |
|------|------|---------|
| v3.00.00 | 2026-06 | 三域架构重构，Monorepo 化 |
| v3.02.00 | 2026-06-15 | 契约层实现，快照/Canary/回滚 |
| v3.05.00 | 2026-06-15 | Email Connector 实现 |
| v3.06.00 | 2026-06-15 | Industry Pack Loader v2 |
| v3.07.00 | 2026-06-15 | Multi-Agent Orchestration + Workflow Runtime |
| v3.11.00 | 2026-06-15 | 执行引擎超时机制（Serverless Cron） |
| v3.12.00 | 2026-06-20 | 推理透明化，节点执行器（Skill/DataWrite/Subworkflow） |
| v3.16.00 | 2026-06-16 | 6 套标准技能定义（inquiry-grade 等） |
| v3.20.00 | 2026-06-17 | WorkspaceMember 引入独立 id + createdAt |
| v3.28.00 | 2026-06-25 | 四层日志链顶层关联，净化审批防线 |
| v3.42.00 | 2026-06-23 | 行业情报中心，Tavily + DeepSeek 接入 |
| v3.42.04 | 2026-06-25 | Phase 2 真实数据接入 |
| v3.42.06 | 2026-06-25 | 审批防线与跨人防御，物理写租约回校验 |
| v3.43.00 | 2026-07-05 | Hermes Runtime Pool，M4 Session Triad，Skill 自学习 |
| **M11 P0** | 2026-07-08 | 前端 UI/UX 瘦身（Sidebar/TopBar/ConversationArea） |
| **M11 P1** | 2026-07-08 | 仪表盘 TodoPanel + Settings 4 分类 + AGENTS 规则 |
| **M11 P2** | 2026-07-09 | CommandPalette + 项目会话流 + 舆情 Banner + MobileShell |
| **M11 P3** | 2026-07-09 | 键盘快捷键 + 无障碍 + Framer Motion 动画优化 |

### H. 文档交叉索引

| 主题 | 文档 |
|------|------|
| 三域原则 | [AGENTS.md §1.2](AGENTS.md) |
| 运行时契约 | [AGENTS.md §3.1](AGENTS.md) |
| 进化闭环 | [AGENTS.md §5.1](AGENTS.md) |
| RBAC 与审计 | [AGENTS.md §6.1, §6.2](AGENTS.md) |
| Harness 治理 | [AGENTS.md §4.3-4.4](AGENTS.md) |
| 审批防线 | [AGENTS.md §6.5](AGENTS.md) |
| 租约回校验 | [AGENTS.md §6.6](AGENTS.md) |
| 前端三域 Store | [AGENTS.md §8.1-8.2](AGENTS.md) |
| 行业情报中心 | [AGENTS.md §9](AGENTS.md) |
| 包构建约定 | [AGENTS.md §10](AGENTS.md) |
| Runtime Pool | [AGENTS.md §3.6](AGENTS.md) |
| API 路由规范 | [apps/web/src/app/api/ROUTE_CONVENTION.md](apps/web/src/app/api/ROUTE_CONVENTION.md) |
| M11 阶段交付 | [docs/m11-staging-canary-report.md](docs/m11-staging-canary-report.md) |
| M0~M10 阶段报告 | [docs/](docs/) |

### I. 关键文件路径速查

```
# 治理
AGENTS.md
SOUL.md
CLAUDE.md
prd.md
prd2.0.md
CODE_WIKI.md            ← 本文档

# 配置
apps/web/package.json
packages/event-contracts/package.json
packages/hermes-kernel/package.json
packages/hermes-runtime-pool/package.json
turbo.json
pnpm-workspace.yaml

# 入口
apps/web/src/app/layout.tsx
apps/web/src/middleware.ts
apps/web/src/instrumentation.ts
packages/event-contracts/src/index.ts
packages/hermes-kernel/src/index.ts
packages/hermes-runtime-pool/src/index.ts
packages/openclaw-adapter/src/index.ts
packages/industry-pack-sdk/src/index.ts

# 核心服务
apps/web/src/lib/server/audit.ts
apps/web/src/lib/server/approval.ts
apps/web/src/lib/server/orchestrator.ts
apps/web/src/lib/server/capability-registry.ts
apps/web/src/lib/server/canary.ts
apps/web/src/lib/server/rollback.ts
apps/web/src/lib/server/industry-pack-loader.ts
apps/web/src/lib/server/workflow/runtime-engine.ts
apps/web/src/lib/server/connectors/email-connector.ts

# 数据库
prisma/schema.prisma

# 测试
tests/unit/
tests/reports/
apps/web/src/lib/server/__tests__/
packages/event-contracts/src/__tests__/
```

---

> **维护说明**: 本文档由 AI 助手基于仓库当前状态自动生成（2026-07-09）。当代码发生重大变更时（如新增包、关键服务、数据模型），应同步更新本文件。
>
> **生成依据**: 通过遍历目录结构、阅读 `package.json`、`AGENTS.md` 全文、关键服务源码（audit.ts, approval.ts, orchestrator.ts, runtime-engine.ts, capability-registry.ts, email-connector.ts, middleware.ts, runtime-pool/src/index.ts, event-contracts/src/index.ts, hermes-kernel/src/index.ts, openclaw-adapter/src/index.ts）以及 Prisma schema 抽取得到。

# HermesClaw-v3 — Code Wiki

> **版本**: 3.44.02-dev
> **生成日期**: 2026-07-10
> **治理文档**: [AGENTS.md](AGENTS.md)
> **生成依据**: 基于仓库当前实际文件结构、源码 import 关系、Prisma schema 与命名约定，经三路 Explore 子代理实测核实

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

**落地行业**: 外贸（foreign-trade，v1.2.0）覆盖询盘、报价、客户跟进、市场情报、汇率监测全流程；行业特种作战情报中心（industry-intelligence-v2，v2.0.0）提供跨行业情报大屏。

### 1.2 技术栈

| 层级 | 技术 |
|------|------|
| 框架 | Next.js 16.2.7 (App Router + Turbopack) |
| 前端 | React 19.2.4, Tailwind CSS 4, Zustand 5, @base-ui/react, Framer Motion 12 |
| 数据请求 | TanStack Query 5, 自研 SSE Parser |
| 后端 | Next.js API Routes, Prisma 7.8.x ORM, PostgreSQL |
| 认证 | NextAuth.js v5 (JWT + OAuth) + @auth/prisma-adapter |
| AI/LLM | Anthropic Claude SDK, DeepSeek, Vercel AI SDK, Tavily Web Search |
| 可视化 | Three.js (3D), Recharts 3, D3.js (2D 降级) |
| 包管理 | pnpm 11.5.2 + Turborepo |
| 测试 | Vitest 4, Testing Library, Supertest |
| 部署 | Docker Compose, Vercel, 阿里云 ECS |
| 浏览器自动化 | playwright-core (硬依赖), patchright / playwright-extra-stealth (peer dep, 可选) |

### 1.3 治理与项目文档索引

| 文档 | 路径 | 说明 |
|------|------|------|
| AGENTS.md | [AGENTS.md](AGENTS.md) | 最高规则文档，定义系统边界、三域原则、治理安全（V3.44.02-dev） |
| SOUL.md | [SOUL.md](SOUL.md) | Hermes Agent 人格与用户交互规范 |
| CLAUDE.md | [CLAUDE.md](CLAUDE.md) | 开发约定、版本演进、模块实现细节（v3.6，含 UIRR 五层流程） |
| PRD | [prd.md](prd.md) / [prd2.0.md](prd2.0.md) | 产品需求文档 |
| API2.0.md | [API2.0.md](API2.0.md) | API 版本化规范 |
| TECH_DEBT.md | [TECH_DEBT.md](TECH_DEBT.md) | 技术债追踪 |
| ROUTE_CONVENTION.md | [apps/web/src/app/api/ROUTE_CONVENTION.md](apps/web/src/app/api/ROUTE_CONVENTION.md) | API 路由规范（≤40 行/薄门卫原则） |

### 1.4 项目根目录骨架

```
HermesClaw-v3/
├── apps/                       # 应用目录
│   └── web/                    # Next.js 主应用（@hermesclaw/web v3.00.00）
├── packages/                   # 共享包目录
│   ├── event-contracts/        # 跨域契约（Zod 单源，33 个契约文件）
│   ├── hermes-kernel/          # Hermes 控制内核（含 budget 模块）
│   ├── hermes-runtime-pool/    # Runtime 池（v3.43 新增）
│   ├── industry-pack-sdk/      # 行业包 SDK（唯一可对外发布）
│   ├── openclaw-adapter/       # OpenClaw 适配器（4 引擎）
│   └── shared-types/           # 共享类型
├── industry-packs/             # 行业包资产（2 个包）
│   ├── foreign-trade/          # 外贸行业包 v1.2.0（含 src/ handler）
│   └── industry-intelligence-v2/  # 情报中心 v2.0.0（纯声明式）
├── prisma/                     # 数据库 Schema（94 模型）+ 13 种子脚本 + 20 迁移
├── docker/                     # Docker 部署配置
├── docs/                       # 项目文档（m0~m11 报告）
├── scripts/                    # 运维脚本
├── tests/                      # 端到端测试与单元测试
├── tools/                      # 工具脚本（含 review-bundle 导出）
├── .github/workflows/ci.yml    # CI 配置
├── AGENTS.md                   # 最高规则
├── CLAUDE.md                   # 工程说明
├── README.md                   # 项目 README
├── prd.md                      # 产品需求
├── CODE_WIKI.md                # 本文档
├── package.json                # Workspace 根配置
├── pnpm-workspace.yaml         # pnpm 工作区
└── turbo.json                  # Turborepo 配置（极简：build/dev/lint/test）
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
│  │ • Memory 管理        │    │ • 浏览器自动化 (4 引擎降级)      │   │
│  │ • Model Router       │    │ • ActionReceipt 回传             │   │
│  │ • Harness 治理       │    │ • Tavily Web Search 适配         │   │
│  │ • Budget 预算        │    │ • SSE 事件发射                   │   │
│  │ • Audit 审计         │    │                                  │   │
│  │ • Runtime Pool 管理  │    │                                  │   │
│  └─────────┬────────────┘    └────────────────┬─────────────────┘   │
│            │                                  │                     │
│            └──────────┬───────────────────────┘                     │
│                       │                                             │
│  ┌────────────────────┴───────────────────────────────────────┐    │
│  │ Industry Pack Layer                                          │    │
│  │ • 外贸行业包 (foreign-trade v1.2.0)                          │    │
│  │ • 情报中心 (industry-intelligence-v2 v2.0.0)                │    │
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

跨域通信使用 Zod 单源定义，`CONTRACT_VERSION = "1.0.0"`（`src/shared.ts`），`RUNTIME_POOL_CONTRACT_VERSION = "1.0.0"`（`src/runtime-pool.ts`，独立版本）。核心契约对象：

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
| `SupermemoryContract` | 设计中 | 0% 实现，仅设计契约（`SUPERMEMORY_VERSION`） |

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
│   ├── event-contracts/                # @hermesclaw/event-contracts (v0.1.0, 33 契约文件)
│   ├── hermes-kernel/                  # @hermesclaw/hermes-kernel (v0.1.0, 含 budget)
│   ├── hermes-runtime-pool/            # @hermesclaw/hermes-runtime-pool (v0.1.0, v3.43 新增)
│   ├── industry-pack-sdk/              # @hermesclaw/industry-pack-sdk (v0.1.0, private:false)
│   ├── openclaw-adapter/               # @hermesclaw/openclaw-adapter (v0.2.0, 4 引擎)
│   └── shared-types/                   # @hermesclaw/shared-types (v0.1.0)
├── industry-packs/                     # 行业包资产
│   ├── foreign-trade/                  # 外贸行业包 (v1.2.0, 含 src/ handler)
│   └── industry-intelligence-v2/       # 情报中心 (v2.0.0, 纯声明式)
├── prisma/                             # 数据库 Schema (94 模型) + 13 种子 + 20 迁移
├── docker/                             # Docker 部署配置
├── docs/                               # 项目文档 (m0~m11 报告)
├── scripts/                            # 运维脚本
├── tests/                              # 端到端测试与单元测试
└── tools/                              # 工具脚本
```

### 3.2 包间依赖关系

```
event-contracts        ← 零依赖 (仅 zod)
hermes-kernel          ← event-contracts + zod
hermes-runtime-pool    ← event-contracts + zod
openclaw-adapter       ← event-contracts + zod + playwright-core (硬依赖)
industry-pack-sdk      ← event-contracts + yaml + gray-matter + zod
shared-types           ← 零依赖
apps/web               ← 消费以上所有包
```

### 3.3 各包详细说明

#### 3.3.1 `packages/event-contracts` — 跨域契约层（v0.1.0）

**职责**: 使用 Zod 单源定义所有跨域契约对象，是三域通信的共享底层。`src/` 下共 **33 个契约文件**，`__tests__/` 下 **27 个测试文件**。

**核心导出**（按功能分组）:

| 分组 | 模块 | 主要类型/Schema |
|------|------|----------------|
| 基础 | `shared.ts` | `CONTRACT_VERSION="1.0.0"`, `AutomationLevel`, `RiskLevel`, `EventType`, `ExecutionStatus`, `TypedExecutionEvent` (discriminated union) |
| 任务 | `task-envelope.ts` | `TaskEnvelope`, `createTaskEnvelope()` |
| 执行 | `execution-event.ts` | `ExecutionEvent` |
| 回执 | `action-receipt.ts` | `ActionReceipt`, `generateReceiptHash()` (SHA-256), `isHighRiskWithoutReceipt()` |
| 摘要 | `execution-summary.ts` | `ExecutionSummary` (含 `summaryId`) |
| 能力 | `capability-registration.ts` | `CapabilityRegistration`, `CapabilityDescriptor`, `ResolvedCapability` |
| 连接器 | `connector-lease.ts` | `ConnectorLease`, `ConnectorExecuteInput` (discriminated union: http/im/scraper/code-executor/generic) |
| 审批 | `human-approval-checkpoint.ts` | `HumanApprovalCheckpoint`, `isCheckpointExpired()` |
| Harness | `harness-proposal.ts` / `harness-bundle.ts` | `HarnessProposal`, `AgentPolicy`, `WorkflowTemplate`, `SkillBinding`, `ConnectorPolicy`, `EvalRuleSet` |
| 行业包 | `industry-manifest.ts` / `industry-pack-manifest.ts` | `IndustryManifest`, `MigrationRule`, YAML 契约 |
| 编排 | `agent-message.ts` / `orchestration-session.ts` | `AgentMessage`, `OrchestrationSession`, `SubAgentTask`, `SessionStatus` |
| 进化 | `evolution-proposal.ts` / `evaluation-report.ts` | `EvolutionProposal`, `EvaluationReport`, `HarnessMetrics` |
| 搜索 | `search.ts` | `SearchTaskEnvelope`, `SearchEvidencePack`, `SearchReportBody`, `CaptchaEvidence` (`SEARCH_CONTRACT_VERSION`) |
| Runtime | `runtime-pool.ts` | `RuntimeLeaseRequest`, `RuntimeLease`, `RuntimeInvokeRequest`, `RuntimeInvokeResult`, `RuntimeHeartbeatEvent`, `RuntimeIncident`, `LeaseMode` (`RUNTIME_POOL_CONTRACT_VERSION="1.0.0"`) |
| 审计 | `audit-action.ts` | `AuditAction` 枚举, `AUDIT_REQUIRED_ACTIONS` |
| 渠道 | `channel-metadata.ts` | `ChannelMetadata` (discriminated union, 8 种 channel: Telegram/Slack/Feishu/Wecom/Email/WhatsApp 等) |
| 记忆 | `memory-revision.ts` | `MemoryRevision` (KCL 知识变更日志) |
| Skill 草稿 | `skill-draft.ts` | `SkillDraft` (M11.2 Skill 自学习产出) |
| 情报 | `industry-intel-snapshot.ts` / `intel-sse-events.ts` | `IndustryIntelSnapshot`, `RadarDimension`, `IntelSSEEvent` (5 种 phase-2 事件) |
| 沙盒 | `sandbox-scenario.ts` | `SandboxScenarioRequest`, `ScenarioResult` |
| 仪表盘 | `dashboard-config.ts` | `DashboardConfig`, `PanelConfig`, `LayoutConfig` |
| **Supermemory** | `supermemory.ts` | Supermemory 契约（`SUPERMEMORY_VERSION`，**0% 实现，仅设计**） |
| **邀约治理** | `invite.ts` / `governance-constants.ts` | 邀约治理（Stage 1 P0 新增） |
| 基础设施 | `schema-registry.ts` / `domain-boundary.ts` / `reasoning-trace.ts` / `task-payloads.ts` | 跨域 schema 注册表、三域边界、推理轨迹、任务 payload |

**零依赖原则**: 此包不导入任何 `src/lib/server/*` 或 `@/` 别名，是所有域的共享底层。

#### 3.3.2 `packages/hermes-kernel` — Hermes 控制内核（v0.1.0）

**职责**: 提供意图理解、规划、策略检查、记忆管理、工作流编排、预算管控等核心能力。

**多入口导出**: `.` / `./memory` / `./orchestration` / `./harness` / `./policy` / `./handlers` / `./handlers/chat-handler`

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
| `harness/index.ts` / `proposal-writer.ts` | Harness 引擎入口 / 提案持久化 | |
| **`budget/index.ts`** | `checkBudget()`, `emptyBudgetUsage()` | **预算管控（Stage 1 P0 新增，文档前版未记录）** |
| `search/index.ts` | `createSearchIntentRouter()`, `createSearchPolicy()` | 联网搜索策略 (SEARCH-P1-02) |
| `search/search-intent-router.ts` / `search-workflow-planner.ts` / `search-policy.ts` | 搜索意图路由 / 规划 / 策略 | |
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
| `types.ts` | `KernelIntent`, `WorkflowPlan`, `MemoryScope` | 核心类型 |

**三域约束**（ESLint 强制执行）:
- 禁止从此包导入任何 React 组件
- 禁止直接导入 openclaw-adapter 内部实现
- 与 OpenClaw 的通信必须通过 `@hermesclaw/event-contracts` 的类型

#### 3.3.3 `packages/hermes-runtime-pool` — Runtime 池管理（v0.1.0, v3.43 引入）

**职责**: 管理 Hermes Agent 的多租户生产化 Runtime 生命周期，包括实例池化、租约管理、心跳监控、事件处理与 Fallback 路由。

**src/ 结构**（扁平，无子目录）:

| 文件 | 关键导出 | 实现状态 |
|------|---------|---------|
| `ports.ts` | `RuntimeProvisionerPort`, `LeaseStorePort`, `AuditLogWriter`, `RuntimeApprovalPort`, `RuntimeBindingSnapshot`, `HighRiskOperationType` | 抽象端口（M6/M7 接口预留） |
| `runtime-pool-manager.ts` | `RuntimePoolManager` | 核心池管理主类 |
| `mock-provisioner.ts` | `InMemoryMockProvisioner` | **M2 MVP** |
| `in-memory-lease-store.ts` | `InMemoryLeaseStore` | **M2**（M6 替换为 Prisma） |
| `process-provisioner.ts` | `ProcessProvisioner` | **M5** 真实进程管理 |
| `heartbeat-monitor.ts` | `HeartbeatMonitor` | 心跳监控 |
| `runtime-incident-monitor.ts` | `RuntimeIncidentMonitor`, `decideFallback`, `decideAlarm` | **M9** |
| `fallback-provider-router.ts` | `routeFallback`, `buildIncidentFromFallback` | **M9** |

**租约模式**: `exclusive` (独占) / `sticky` (粘性长驻) / `ephemeral` (短租, Phase 2)

**架构边界**（CLAUDE.md §12.1）:
- 禁止 import Hermes 认知层业务逻辑（intent/workflow/policy）
- 禁止直接调用 OpenClaw Adapter（执行层与运行时池是平行关系）
- Hermes 通过 `HermesProviderPort` 接口调用 Runtime Pool

#### 3.3.4 `packages/industry-pack-sdk` — 行业包 SDK（v0.1.0, `private: false` 可对外发布）

**职责**: 提供行业包开发所需的工具类和接口，处理行业相关的数据结构和技能注册逻辑。

**多入口导出**: `.` / `./output-extractors` / `./types`

**模块组织**（扁平 src/）:

| 文件 | 关键导出 | 说明 |
|------|---------|------|
| `loader.ts` | `IndustryPackLoader`, `loadIndustryManifest()`, `loadIndustryWorkflows()`, `loadIndustryAgents()`, `loadIndustrySkills()`, `loadIndustryDashboards()` | 核心装载器（含 `manifestCache` 进程级缓存） |
| `schemas.ts` | `WorkflowMetaSchema`, `WorkflowDagFileSchema`, `WorkflowStepsFileSchema`, `PackAgentAssetSchema`, `PackWorkflowAssetSchema`, `PackSkillAssetSchema` | zod schema 校验 |
| `types.ts` | `IndustryPackManifest`, `IndustryPackLoaderOptions`, `IndustryPackAuditEvent`, `CompatibilityCheckResult` | 类型定义 |
| `manifest-compiler.ts` | `compilePackManifest()` | Manifest 编译（P1-7 从 Hermes 域迁移至 SDK 层） |
| `critical-action-registry.ts` | `registerCriticalActionTypes()`, `getCriticalActionTypes()`, `isCriticalActionTypeRegistered()` | 关键动作注册 |
| `skill-validator.ts` | `validateSkillMd()`, `parseFrontmatter()` | Skill 校验（基于 gray-matter） |
| `legacy-mapper.ts` | `mapLegacyManifest()` | 旧版格式映射 |
| `output-extractors.ts` | `extractWorkflowDevLetter()`, `extractWorkflowGradeInfo()` | 输出提取器 |

**三域归属**: 行业层，可被 hermes-kernel 与 openclaw-adapter 消费。

#### 3.3.5 `packages/openclaw-adapter` — OpenClaw 适配器（v0.2.0）

**职责**: 封装浏览器运行时、执行器功能，负责与外部系统交互。版本 0.2.0（高于其他包的 0.1.0）。

**多入口导出**: `.` / `./gateway` / `./executor` / `./browser` / `./browser/engines`

**硬依赖**: `playwright-core`（postinstall 自动 `npx playwright-core install chromium`）；peerDeps: `playwright-extra` / `playwright-extra-plugin-stealth` / `patchright`（均 optional）

| 子模块 | 关键导出 | 说明 |
|--------|---------|------|
| `executor/index.ts` | `createOpenClawAdapter()`, `ExecutionAdapter` | 执行适配器 |
| `executor/event-factory.ts` | `createExecutionEvent()` | 事件构造工厂 |
| `executor/skill-executor.ts` | `validateSkillConfig()`, `executeSkillTest()` | Skill 校验与测试 |
| `gateway/index.ts` / `client.ts` | `createGatewayClient()`, `OpenClawHttpClient` | Gateway 客户端 |
| `client/openclaw-client.ts` | `getConnectors()`, `updateConnector()` | 连接器管理 |
| `event-emitter.ts` | `emitEvent()`, `subscribeEvents()`, `registerEventPublisher()` | 事件发射器 |
| `execution-bus.ts` | `subscribeExecutionEvents()`, `dispatchTask()` | 执行总线 |
| `intel-stream.ts` | `subscribeIntelStream()`, `emitIntelEvent()` | Intel SSE 流 |
| `intel-mock-generator.ts` | `startIntelMockGenerator()` | Mock 事件发生器（dev/test） |
| `web-search.ts` | `searchWeb()`, `searchWebBatch()`, `isTavilyAvailable()`, `classifyTavilyError()` | Tavily 适配器 |
| `browser/index.ts` | `createBrowserRuntime()` 等 8 个工厂 | 浏览器运行时 |
| **`browser/engines/`** | **4 个引擎** | 见下表 |
| `browser/search-url-builder.ts` | `buildSearchUrl()`, `isHttpUrl()` | URL 构造 |
| `browser/captcha-handoff.ts` | `createCaptchaHandoff()` | 验证码交接 |
| `browser/entity-extractor.ts` / `evidence-pack.ts` / `proxy-router.ts` / `session-manager.ts` / `action-receipt-writer.ts` / `playwright-session.ts` | 实体提取 / 证据包 / 代理路由 / 会话管理 / 回执写入 / Playwright 会话 | |
| `mock.ts` | Mock 适配器（开发用） | |

**浏览器引擎（4 个）**:

| 引擎 | 文件 | 等级 | 说明 |
|------|------|------|------|
| Playwright Stealth | `playwright-stealth-engine.ts` | L1 主引擎 | 反检测能力最强 |
| Playwright Core | `playwright-core-engine.ts` | L1.5 硬依赖兜底 | 硬依赖 playwright-core |
| Patchright | `patchright-engine.ts` | L2 回退 | 回退引擎 |
| Static | `static-engine.ts` | L0 静态抓取 | 应对 CF 防御 |

`browser/engines/index.ts` 导出 `installBrowserEngines()` 与 `hasFullBrowserStack()`。

**三域归属**: 仅做外部 HTTP 封装与错误归一化，不做策略决策与 LLM 推理。

#### 3.3.6 `packages/shared-types` — 共享类型（v0.1.0）

**职责**: 跨模块使用的通用类型定义。极简，仅 `src/session.ts`，导出两个接口：

- `SessionContext` — 前端会话上下文桥接对象（`sessionId` / `workspaceId` / `agentId` / `industryId` / `createdAt`）
- `IntentPayload` — 用户发起 Intent 时的前端请求体（`input` / `sessionId` / `agentId` / `workspaceId`）

零运行时依赖，无测试文件。

---

## 4. 数据库模型

### 4.1 数据库概览

- **数据库**: PostgreSQL（`schema.prisma` 中 `provider = "postgresql"`）
- **ORM**: Prisma 7.8.x
- **Schema 位置**: [prisma/schema.prisma](prisma/schema.prisma)（111KB / 2800+ 行）
- **Client 输出**: `apps/web/src/generated/prisma-v2/`（schema 中 `output = "../apps/web/src/generated/prisma-v2"`）
- **prisma.config.ts 位置**: `apps/web/prisma.config.ts`（指向 `../../prisma/schema.prisma`，默认 URL `postgresql://postgres:postgres@localhost:5432/hermesclaw`）
- **Migrations**: `prisma/migrations/`（20 个迁移，20260613_init 至 20260710000000_invite_governance_stage1_p0）
- **种子数据**: 13 个 seed 脚本

### 4.2 核心模型分类（共 94 个模型 + 9 个枚举）

> **枚举**：`WorkspaceKind`、`SkillSource`、`HarnessProposalStatus`、`RuntimeExecutionStatus`、`RuntimeCompensationStatus`、`LearnedSkillDraftStatus`、`LearnedSkillDraftProposedBy` 等

#### 4.2.1 多租户与身份 (12 个)

| 模型 | 说明 |
|------|------|
| `Workspace` | 工作空间，多租户隔离根（`plan`, `automationLevel=L2`, `kind=STANDARD/TESTER`） |
| `WorkspaceSettings` | 模型路由、工作流引擎配置 |
| `WorkspaceMember` | 成员角色 (OWNER/ADMIN/MEMBER/VIEWER) |
| `User` / `Account` / `Session` | 用户认证 (next-auth) / OAuth 账户 / 会话 |
| `LoginAttempt` / `PasswordResetToken` | 登录尝试日志 / 密码重置令牌 |
| `UserPreference` / `ApiKey` / `Secret` | 用户偏好 / API Key / 密钥管理 |

#### 4.2.2 智能体生态 (9 个)

| 模型 | 说明 |
|------|------|
| `Agent` | 智能体定义 (name, role, bindSkills, bindConnectors, automationLevel) |
| `AgentLog` | Agent 运行日志 |
| `Skill` | 技能定义 (skillId, version, source: enum SkillSource) |
| `SkillBinding` | Agent ↔ Skill 多对多绑定 |
| `Connector` / `ConnectorSetup` | 连接器 / 加密凭证 |
| `ToolRegistry` / `ToolGrant` | 工具注册表 / 授权 Token（≤1h 有效期） |
| `LearnedSkillDraft` | Skill 自学习产出草稿（`sld-` 前缀，status: pending_review） |

#### 4.2.3 记忆与知识 (6 个)

| 模型 | 说明 |
|------|------|
| `Memory` | 三级记忆 (short/mid/long) |
| `MemoryRevision` | 记忆修订历史 (KCL 知识变更日志) |
| `MemoryAccessLog` | 记忆访问日志 (hit/miss 统计) |
| `KnowledgeGap` | 知识缺口追踪 |
| `AgentTaskEvaluation` | Agent 任务评估 |
| `AgentMemoryEntry` | Agent 级记忆补丁 |

#### 4.2.4 工作流与编排 (10 个)

| 模型 | 说明 |
|------|------|
| `Workflow` | 工作流定义 (templateId, DAG nodes/edges) |
| `WorkflowRun` | 工作流运行实例 (runId, status, envelopeSnapshot) |
| `WorkflowNodeRun` | 旧版节点运行记录 |
| `StepRun` | 新版步骤运行记录 (stepRunId, stepId, capabilityId) |
| `Task` / `TaskEnvelope` | 任务 / 任务封装（持久化副本） |
| `OrchestrationSession` | 多 Agent 编排会话 (mode: sequential/parallel) |
| `SubAgentTask` / `AgentMessage` | 子 Agent 任务 / Agent 间通信 |
| `WorkflowSession` | 业务级会话（串联认知与投递） |

#### 4.2.5 治理与审计 (9 个)

| 模型 | 说明 |
|------|------|
| `AuditLog` | 审计日志（action, riskLevel, workflowRunId 顶层字段） |
| `ApprovalCheckpoint` | 审批检查点（decision: pending/approved/rejected/expired/auto-approved） |
| `RuntimeApprovalExecution` | Runtime 审批执行状态 |
| `HarnessProposal` | Harness 升级提案（`HEP-` 前缀, canaryWindowHours, canaryMetrics） |
| `HarnessSnapshot` | 策略快照 |
| `HarnessCanary` | Canary 灰度（canaryMetrics, status） |
| `HarnessRollback` | 回滚记录（rollbackReason, rolledBackBy） |
| `EvolutionLog` | 进化调度器日志 |
| `ReasoningTrace` | 推理轨迹（透明化展示） |

#### 4.2.6 执行与交付 (6 个)

| 模型 | 说明 |
|------|------|
| `ActionReceipt` | 动作回执 (actionId, receiptType, success) |
| `ExecutionSummary` | 执行摘要 (runId, summary) |
| `ExecutionEvent` | 执行事件 |
| `ConnectorLease` | 连接器租约 |
| `Artifact` | AI 生成物 / 文件追踪 |
| `FileRecord` | 文件资料库 |

#### 4.2.7 Session Triad 模型 (M4, 3 个)

| 模型 | 说明 |
|------|------|
| `HermesCognitiveSession` | 认知会话（cognitiveSessionId, mode, memoryRefs JSON, policySnapshotVersion） |
| `OpenClawDeliverySession` | 投递会话（deliverySessionId, channelType, runtimeId, leaseId, presenceStatus, lastHeartbeatAt） |
| `WorkflowSession` | 业务级会话（workflowSessionId, workflowRunId, cognitiveSessionId, deliverySessionIds） |

#### 4.2.8 搜索与浏览器 (6 个)

| 模型 | 说明 |
|------|------|
| `SearchTask` | 搜索任务 (intentType, riskLevel, engineType, browserProfileId, idempotencyKey) |
| `SearchActionReceipt` | 搜索动作回执 |
| `SearchEvidenceRecord` | 证据包索引 |
| `SearchReport` | 深度研究报告 |
| `BrowserProfile` | 浏览器会话画像 |
| `LiveBrowserSession` | 活跃浏览器会话 |

#### 4.2.9 业务域 (外贸, 7 个)

| 模型 | 说明 |
|------|------|
| `Project` | 项目空间 |
| `ProjectContextPolicy` / `ProjectSkillBinding` / `ProjectConnectorPolicy` | 项目级策略与绑定 |
| `Inquiry` | 询盘 |
| `MarketIntelligence` | 市场情报 |
| `ExchangeRate` | 汇率监测 |
| `Quotation` | 报价 |

#### 4.2.10 能力版本与行业包 (4 个)

| 模型 | 说明 |
|------|------|
| `CapabilityVersion` | 能力版本管理（capabilityType: skill/connector/workflow, version semver, healthStatus） |
| `CapabilityUsageLog` | 能力调用遥测 |
| `IndustryPackInstallation` | 行业包安装记录（packId, packVersion, status, manifest JSON, installedCapabilities） |

#### 4.2.11 邮件、计费与邀约治理 (12 个)

| 模型 | 说明 |
|------|------|
| `EmailTemplate` / `EmailSendLog` | 邮件模板 / 发送日志（sendId, status: pending/sent/failed/bounced） |
| `Subscription` / `Invoice` / `PaymentMethod` | 账单与订阅 |
| `CreditLedger` / `RewardLedger` | 积分与奖励 |
| `BudgetPolicy` | 预算策略（Stage 1 P0 新增） |
| `InviteCampaign` / `InviteToken` / `TesterWorkspaceBinding` / `InviteOnboardingOutbox` | 邀约治理（Stage 1 P0 新增） |

#### 4.2.12 Runtime Pool (6 个)

| 模型 | 说明 |
|------|------|
| `RuntimePool` | 运行时池（poolId, providerType, maxInstances, cpuLimit） |
| `RuntimeInstance` | 运行时实例（runtimeId, status: starting/healthy/degraded/draining/dead, lastHeartbeatAt） |
| `RuntimeLease` | 运行时租约（leaseId, leaseToken, status） |
| `RuntimeBinding` | 能力绑定 |
| `RuntimeHeartbeat` | 心跳 |
| `RuntimeIncident` | 事件（type: heartbeat_timeout/process_crash 等, severity: low-critical, fallbackStrategy） |

#### 4.2.13 其他 (4 个)

| 模型 | 说明 |
|------|------|
| `UserSchedule` / `ScheduleExecution` | 用户定时任务（cronExpression, targetWorkflowTemplateId, nextRunAt）/ 执行记录 |
| `Conversation` / `ConversationMessage` | 对话历史 |
| `Report` | AI 报告 (晨报/晚报/周报) |

### 4.3 关键设计原则

1. **多租户隔离**: 所有业务模型均包含 `workspaceId` + `@@index([workspaceId])`
2. **审计不可篡改**: AuditLog 禁止物理删除，仅软标记归档
3. **凭证安全**: 密码/密钥使用 `env:PLACEHOLDER` 前缀或 AES-256-GCM 加密存储
4. **幂等性**: 写操作使用 `idempotencyKey` 防重放
5. **四层日志链**: AuditLog → ActionReceipt → ExecutionSummary → AgentLog 通过 `workflowRunId` 顶层关联（AGENTS.md §3.5 v3.28.00-dev）

### 4.4 种子脚本（13 个）

位于 `prisma/`：`seed.ts`、`seed-ft-skills.ts`、`seed-ft-workflows.ts`、`seed-industry-skill-md.ts`、`seed-inquiry-workflow.ts`、`seed-logs.ts`、`seed-skills.ts`、`seed-tools.ts`、`seed-trade.ts`、`seed-trade-workflows.ts`、`seed-utils.ts`、`seed-workspace.ts`、`verify-skill-executor.ts`

---

## 5. 后端服务层

### 5.1 服务层目录结构

`apps/web/src/lib/server/` 根目录共 **83 个 .ts 文件**，加上子目录。完整结构：

```
apps/web/src/lib/server/
├── api-handler.ts                  # API 请求统一处理 (withRBAC 等)
├── api-response.ts                 # 标准响应格式
├── agents-md.ts                    # AGENTS.md 解析
├── approval.ts                     # 审批流程引擎
├── audit.ts                        # 审计日志服务
├── agent-log.ts                    # Agent 运行日志
├── agent-execute-service.ts        # Agent 执行服务
├── boundary.ts                     # 三域边界检查
├── brain.ts                        # 大脑中枢服务
├── canary.ts                       # Canary 灰度服务
├── rollback.ts                     # 回滚服务
├── harness-snapshot.ts             # Harness 快照
├── harness-eval.ts                 # Harness 评估引擎
├── harness-llm.ts                  # LLM 评估工具
├── harness-proposal-service.ts     # Harness 提案服务
├── harness-proposal-rollback-service.ts  # 提案回滚服务
├── manual-rollback-service.ts      # 手动回滚
├── orchestrator.ts                 # 多 Agent 编排器（根目录版）
├── model-router.ts                 # 模型路由
├── llm-provider.ts                 # LLM 提供商 (listLlmProviders/resolveLlmProvider)
├── llm-output-guard.ts             # LLM 输出护栏
├── mail-service.ts                 # 邮件服务
├── connectors.ts                   # 连接器管理
├── connector-setup-service.ts      # 连接器配置服务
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
├── project-context-service.ts      # 项目上下文服务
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
├── execution-summary-store.ts      # 执行摘要存储
├── prisma-lease-store.ts           # Prisma 租约存储
├── prisma-incident-repository.ts   # Prisma 事件仓库
├── proposal-engine.ts              # 提案生成引擎
├── runtime-incident-scheduler.ts   # Runtime 事件调度
├── runtime-approval-binding.ts     # Runtime 审批绑定
├── openclaw-approval-gate.ts       # OpenClaw 审批门禁
├── industry-intel-service.ts       # 行业情报服务
├── industry-health.ts              # 行业健康度
├── industry-pack-loader.ts         # 行业包加载器
├── extract-file-text.ts            # 文件文本提取
├── evidence-helpers.ts             # 证据辅助
├── delivery-report-detector.ts     # 投递报告检测
├── credit-service.ts               # 积分服务
├── search-cost-tracker.ts          # 搜索成本追踪
├── browser-cookie-crypto.ts        # 浏览器 Cookie 加密
├── chat-connector-service.ts       # 聊天连接器服务
├── session-migration-adapter.ts    # Session 迁移
├── audited-write.ts                # 审计写入工具
├── check-automation-gate.ts        # 自动化门禁
├── governance-timers.ts            # 治理定时器
├── webhook-alarm-dispatcher.ts     # Webhook 告警分发
├── workspace-member-service.ts     # 工作空间成员服务
├── workflow-execute-service.ts     # 工作流执行服务
├── workflow-run-starter.ts         # 工作流启动
├── workflow-run-completion-service.ts  # 工作流完成服务
├── mock-store.ts                   # Mock 数据存储
├── agents/workflow-generator.ts    # Agent 工作流生成
├── agent-runtime/                  # Agent 运行时
│   ├── agent-runner.ts             # Agent 执行器
│   ├── heartbeat-scheduler.ts      # 心跳调度器
│   └── skill-executor.ts           # Skill 执行器
├── invite/                         # 邀约治理子模块（Stage 1 P0 新增）
│   ├── activate-campaign.ts        # 激活邀约活动
│   ├── reject-campaign.ts          # 拒绝邀约活动
│   ├── requires-owner-approval.ts  # 是否需要 OWNER 审批
│   └── token-hash.ts               # Token 哈希
├── sessions/
│   └── sessions-service.ts         # Session 服务
├── adapters/                       # 适配器
│   ├── hermes/                     # Hermes 适配器
│   │   ├── client.ts / index.ts
│   │   ├── memory-adapter.ts       # 记忆适配
│   │   ├── session-adapter.ts      # Session 适配
│   │   ├── skill-invoke.ts         # Skill 调用
│   │   ├── prompt-assembler.ts     # Prompt 装配
│   │   ├── mcp-client.ts           # MCP 客户端
│   │   ├── supermemory-adapter.ts  # Supermemory 适配（0% 实现）
│   │   ├── mock.ts / types.ts
│   ├── openclaw/                   # OpenClaw 适配器
│   │   ├── client.ts / index.ts
│   │   ├── channels/               # 渠道实现
│   │   ├── channel-config.ts       # 渠道配置（16 种渠道类型）
│   │   ├── device-pairing.ts       # 设备配对
│   │   ├── event-emitter.ts        # 事件发射
│   │   ├── execution-bus.ts        # 执行总线
│   │   ├── execution-event-adapter.ts  # 执行事件适配
│   │   ├── gateway-client.ts       # Gateway 客户端
│   │   ├── local-executor.ts       # 本地执行器
│   │   ├── mcp-registry.ts         # MCP 注册表
│   │   ├── mock.ts / types.ts
│   │   └── MIGRATION.md
│   └── dashboard/event-emitter.ts  # 仪表盘事件
├── config/
│   └── adapter-config.ts           # 适配器配置
├── connectors/                     # 连接器实现
│   ├── email-connector.ts          # send 路径 (SMTP 原生 socket)
│   ├── email/                      # sync 路径 (IMAP + SMTP)
│   │   ├── imap-client.ts          # IMAP 收信
│   │   ├── inquiry-parser.ts       # 询盘解析
│   │   └── smtp-sender.ts          # SMTP 发信
│   ├── github-connector.ts
│   ├── http-connector.ts
│   ├── openclaw-gateway-connector.ts
│   └── code-executor-connector.ts
├── harness/                        # Harness 服务
│   ├── orchestrator.ts             # Harness 编排器（与根目录 orchestrator.ts 同名，职责不同）
│   ├── harness-rollback.ts         # Harness 回滚
│   ├── harness-spec-generator.ts   # 规格生成
│   ├── eval-window.ts              # 评估窗口
│   ├── metrics.ts                  # 指标
│   └── report-builder.ts           # 报告构建
├── runtime-pool/                   # Runtime Pool 服务
│   ├── factory.ts                  # 工厂
│   └── prisma-audit-log-writer.ts  # 审计日志写入
├── sandbox/
│   └── server.ts                   # 沙盒 HTTP 服务器（独立进程，端口 3001）
├── search/                         # 搜索服务
│   ├── execute-search-task.ts      # 搜索执行
│   └── captcha-handoff-impl.ts     # 验证码交接实现
└── workflow/                       # 工作流引擎
    ├── runtime-engine.ts           # 运行时引擎 (新版)
    ├── dag-engine.ts               # DAG 引擎 (旧版 @deprecated)
    ├── dag-runner.ts               # DAG 运行器 (旧版)
    ├── dag-types.ts                # DAG 类型
    ├── skill-executor.ts           # Skill 节点执行器
    ├── data-write-executor.ts      # Data-Write 节点
    ├── subworkflow-executor.ts     # 子工作流节点
    ├── scheduler.ts                # 任务调度器
    └── utils/topo-sort.ts          # 拓扑排序
```

> **注意**: `orchestrator.ts`（根目录，多 Agent 编排）与 `harness/orchestrator.ts`（Harness 编排）同名但职责不同；`rollback.ts`（根）、`harness/harness-rollback.ts`、`manual-rollback-service.ts`、`harness-proposal-rollback-service.ts` 并存，存在多套回滚逻辑，外部 import 须明确路径。

### 5.2 核心服务详解

#### 5.2.1 `audit.ts` — 审计日志服务

**职责**: 记录所有高危/治理操作，支持预记录模式 (pending → success/failed)。

**关键函数**:
- `writeAuditLog(input)` — 写入审计日志（向后兼容）
- `createAuditEntry(input)` — 预记录审计条目（pending 状态）
- `updateAuditEntry(id, status)` — 更新审计条目状态
- `actorFromSession()` — 从登录会话解析操作者

**顶层字段约定**: `workflowRunId` 必须作为顶层字段传递；所有 `connector.execute` 写操作前必须预审计。

#### 5.2.2 `approval.ts` — 审批流程引擎

**关键常量（顶层）**:
- `PROPOSAL_APPROVAL_EXPIRY_MS = 72 * 60 * 60 * 1000`
- `HIGH_RISK_ACTION_APPROVAL_EXPIRY_MS = 24 * 60 * 60 * 1000`
- `RISK_LEVEL_MAP` — 风险等级到审计风险等级的映射

**关键函数**: `createApprovalCheckpoint()`, `approveCheckpoint()`, `rejectCheckpoint()`, `checkAutomationGate()`

**审批防线**（AGENTS.md §6.5）: 普通成员只能操作本人发起的审批工单（`requestedBy` 校验）。

#### 5.2.3 `orchestrator.ts` — 多 Agent 编排器

**关键常量**:
- `ORCHESTRATOR_VERSION = "1.0"`
- `DEFAULT_SESSION_TIMEOUT_MS = 15 * 60 * 1000` (15 min)
- `MAX_SUB_AGENTS = 8`
- `SUB_AGENT_TASK_TIMEOUT_MS = 5 * 60 * 1000`
- `RESULT_MERGE_STRATEGY_DEFAULT = "union"`
- `MAX_TASK_RETRIES = 2` / `TASK_RETRY_DELAY_MS = 2000`

**执行模式**: `sequential` | `parallel` | `conditional` | `human-in-loop`
**结果合并策略**: `union` | `append` | `first-wins` | `majority`

#### 5.2.4 `canary.ts` — Canary 灰度

阈值来自 `@hermesclaw/hermes-kernel/harness/lifecycle.ts` 的 `DEFAULT_CANARY_THRESHOLDS`（**唯一阈值源**）:
- 晋级: `errorRate < 5%`, `successRate > 90%`
- 紧急回滚: `errorRate > 20%`
- 观察窗口: 默认 24h

#### 5.2.5 `capability-registry.ts` — 能力注册中心

**关键常量**: `HEALTH_SUCCESS_RATE_HEALTHY = 0.95`, `HEALTH_SUCCESS_RATE_DEGRADED = 0.80`, `HEALTH_MAX_LATENCY_DEGRADED_MS = 3000`, `HEALTH_MAX_LATENCY_UNHEALTHY_MS = 8000`, `CAPABILITY_REGISTRY_VERSION = "1.0"`

**关键函数**: `registerCapability()`, `deprecateCapability()` (软废弃), `yankCapability()` (立即下架), `recordCapabilityUsage()`

#### 5.2.6 `workflow/runtime-engine.ts` — 工作流运行时引擎

**关键常量**: `RUNTIME_ENGINE_VERSION = "1.0"`, `DEFAULT_STEP_TIMEOUT_MS = 60s`, `MAX_PARALLEL_STEPS = 10`, `MAX_WORKFLOW_RUN_DURATION_MS = 30 min`, `MAX_STEP_RETRIES = 3`

**支持节点类型**: `agent-call`, `skill-call`, `connector-call`, `condition`, `human-approval`, `merge`, `branch`, `delay`, `noop`

**状态机**: `pending → running → waiting → completed | failed | cancelled`

**Fast-fail 契约（v3.11）**: 收到「权限阻断」或「人工拒绝」等明确安全拦截时，立即跳过常规重试机制。

#### 5.2.7 `connectors/email-connector.ts` — Email 连接器 (send 路径)

**关键常量**: `EMAIL_DEFAULT_RATE_LIMIT_PER_HOUR = 100`, `EMAIL_MAX_TO_RECIPIENTS = 50`, `EMAIL_RETRY_MAX_ATTEMPTS = 3`, `EMAIL_CONNECTOR_CAPABILITY_ID = "built-in.email"`

**高危门禁**: 单次收件人 > 10 需 `leaseToken` 授权（`acp-` 前缀）。
**隐私防护**: AuditLog 和 EmailSendLog 中不记录 `bodyHtml`/`bodyText`。
**注意**: `connectors/email/email-connector.ts` 是 sync 路径（IMAP 收信 + nodemailer），二者命名冲突但业务不同。

#### 5.2.8 `industry-pack-loader.ts` — 行业包加载器

**流程**: Manifest 校验 → 依赖解析（最大深度 5）→ 组件表实体创建 → 敏感词前缀转换 → 版本化注册 → 更新 `installed` 状态。
**异常回滚**: 遍历已注册能力逐一 `deprecateCapability`（禁止物理删除）。
**卸载策略**: Graceful Deprecation。

---

## 6. API 路由

### 6.1 路由结构（apps/web/src/app/api/，60+ 顶层路由）

```
/api/
├── agents/                         # 智能体 CRUD（含 [id]/{execute,harness,logs,propose,skill-bindings,governance,canary}）
├── agents-md/                      # AGENTS.md 内容
├── approvals/                      # 审批管理
├── audit/                          # 审计日志（含 trace/）
├── auth/                           # 认证（nextauth/forgot-password/login/onboarding/register/reset-password）
├── billing/                        # 计费（checkout/credits/invoices/overview/portal/subscription/usage）
├── brain/                          # 大脑中枢（connectors/knowledge/kpi/memory/overview/quick-actions/stats）
├── browser/                        # 浏览器管理（profiles/）
├── capabilities/                   # Capability Registry（[id]/[version]/{deprecate,yank}）
├── chat/                           # 聊天 SSE 流
├── connectors/                     # 连接器管理（[id]/{authorize,execute,health,leases,receipts,setup,test,usage}，email/{logs,send,sync}）
├── conversations/                  # 会话历史
├── cron/                           # 定时任务（canary-eval/capability-health/evaluation/expire-approvals/intel-heartbeat/session-dualwrite-check/workflow-timeout）
├── dashboard/                      # 仪表盘（activity-feed/silence-alerts/stats/workflows）
├── devices/                        # 设备管理
├── email-templates/                # 邮件模板
├── error-report/                   # 错误上报
├── exchange-rates/                 # 汇率
├── execution-events/[taskId]/      # 执行事件查询
├── fetch-meta/                     # 元信息
├── files/                          # 文件（[id]/{download}, upload/）
├── foreign-trade/                  # 外贸工作台（follow-up-reminders/funnel/health）
├── governance/                     # 治理
├── harness/                        # Harness（cron/evaluate/evolution-log/generate-spec/proposals/[id]/{activate,approve,canary,reject,rollback}/status）
├── health/                         # 健康检查
├── hermes/                         # Hermes 控制面（cron/sessions/suggestions/task）
├── industry-intelligence/evidence/ # 行业情报证据
├── industry-packs/                 # 行业包（[packId]/[version]/{uninstall}, activate, capabilities, deactivate, rollback, available）
├── inquiries/                      # 询盘（[id]/generate-email）
├── intelligence/                   # 情报 (dev-only, skill-test/)
├── maintenance/cleanup/            # 维护清理
├── marketing/early-access/         # 营销
├── memory/                         # 记忆（[id]/{freeze,revisions}, gaps, stats）
├── metrics/                        # 指标
├── models/                         # 模型配置
├── openclaw/                       # OpenClaw（channels/{[channel],send,sessions,webhook}, checkin, events, mcp/[name], sessions/[sessionId]/{events}）
├── orchestration/                  # 编排（[sessionId]/{kanban,messages,resume,tasks}, assess-parallel）
├── projects/                       # 项目（[id]/{activity,events,memory,receipts,tasks,workflow-runs}）
├── quotations/                     # 报价
├── reasoning-traces/[traceId]/     # 推理轨迹
├── receipts/                       # 回执
├── recent/                         # 最近活动
├── reports/                        # 报告（generate）
├── rewards/                        # 奖励（invite-link/invites/tasks）
├── rollbacks/                      # 回滚（[id]/{retry}）
├── runtime/                        # Runtime（approvals/[id]/decide, incidents, instances/[id]/terminate, leases）
├── schedules/                      # 定时任务（[id]）
├── search/                         # 搜索（dispatch, handoff/[id]/resolve, reports/[id], runs/[id], status/[id]）
├── sessions/                       # 会话（[sessionId]/intents, list）
├── settings/                       # 设置（api-keys/automation-level/preferences/profile/secrets/security）
├── skill-drafts/                   # Skill 草稿（[id]/{approve,reject}）
├── skills/                         # 技能（[id]/{connectors,file-content,test}, install）
├── supermemory/                    # Supermemory（0% 实现）
├── tasks/                          # 任务（[id], dispatch）
├── tools/                          # 工具（grant）
├── v1/                             # V1 兼容（audit/latest-approval, evolution/{adopt,reject,view}, harness/{evaluation-report,evolution-proposals}, industry/{knowledge-graph,kpi-snapshot}, runtime/connector-health, sandbox/{scenario-results/[id],submit}, stream/industry-intel）
├── workflow-runs/                  # Workflow Run（[id]/{cancel,complete,execute,resume,status}, list）
├── workflows/                      # 工作流（[id], generate, run）
├── workspace/                      # 工作空间（members/settings）
└── workspaces/                     # 工作空间列表
```

### 6.2 路由约定（ROUTE_CONVENTION.md v1.0）

**硬性约束**:
- **文件行数 ≤ 40 行**（ESLint `max-lines`）
- **禁止 LLM prompt 拼装**
- **禁止 Prisma 直接操作**
- **禁止 fetch() 外部调用**（应在 adapter/connector 层）
- **业务分支 ≤ 2 层 if/else**

**薄门卫原则**: route.ts 只做 4 件事：鉴权 → 参数解析 → 调用 service → 返回响应。

### 6.3 Middleware 认证流程（`apps/web/src/middleware.ts`）

全站唯一 middleware（根目录旧版已合并删除）。逻辑：
1. 跳过静态/认证回调/健康检查
2. 系统级路由（cron/maintenance/harness/cron）免认证放行
3. 开发环境（`DEV_BYPASS_AUTH=true`）对 `DEV_BYPASS_ROUTES` 放行（chat/hermes/task/sandbox/search/runtime 等）
4. 写操作 (POST/PUT/PATCH/DELETE) → 检查 session token，**永不重定向到 /login**
5. 页面路由：未登录重定向 `/login`（公开页面除外）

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
├── (auth)/                         # 认证路由组（forgot-password/login/onboarding/register）
├── (marketing)/                    # 营销落地页（仅 landing）
├── (workspace)/                    # 工作空间路由组（需登录）
│   ├── dashboard/                  # 仪表盘（_components/panels/）
│   ├── files/                      # 文件中心
│   ├── foreign-trade/              # 外贸工作台（_components/_helpers/schedules/workflows/[id]）
│   ├── industry-intelligence/      # 行业舆情大屏
│   ├── industry-packs/             # 行业包管理
│   ├── knowledge/                  # 知识库（media/{image,video,voice}）
│   ├── projects/                   # 项目空间（[id]/_components/）
│   ├── recent/                     # 最近活动
│   ├── settings/                   # 设置
│   │   ├── api-keys/ automation/ billing/ capabilities/ channels/
│   │   ├── harness/ harness-governance/ incidents/ industry-packs/
│   │   ├── mcp-servers/ preferences/ profile/ runtime/ runtime-approvals/
│   │   ├── secrets/ security/ system/ team/
│   ├── approvals/                  # 审批中心
│   └── workspace/automations/      # 自动化管理
├── brain/                          # 智慧大脑（独立域：agents/kpi/memory/skills）
├── billing/                        # 计费（plans）
├── invite/[code]/                  # 邀请注册
├── mobile/                         # 移动端（tasks）
├── rewards/                        # 推荐奖励
├── reset-password/
├── workspace/                      # 旧版工作空间路由
├── error.tsx / global-error.tsx
├── globals.css
├── layout.tsx
├── manifest.ts
├── not-found.tsx
└── providers.tsx
```

**路由重定向**（next.config.ts）: `proposals/*` → `harness/proposals/*`，`task/*` → `hermes/task/*`，`industry/*` → `industry-packs/*`

### 7.2 状态管理（Zustand，15 个 Store）

**三域 Store 隔离原则**（AGENTS.md §8.1）:

| Store | 文件 | 职责 |
|-------|------|------|
| `sessionStore` | `stores/session-store.ts` | 会话态: 流式聊天、历史列表、WebSocket 推送 |
| `agentConfigStore` | `stores/agent-config-store.ts` | 配置态: 智能体列表、技能 patches |
| `sessionContextStore` | `stores/session-context-store.ts` | 仅传递 `agentId`/`workspaceId` 等 ID 字符串 |

**完整 Store 列表**（`apps/web/src/stores/`）:
- `agent-store.ts` / `agent-config-store.ts` — Agent 配置
- `chat-store.ts` — 聊天状态
- `connector-store.ts` — 连接器
- `industry-intel-store.ts` — 行业情报
- `memory-store.ts` — 记忆
- `project-store.ts` / `project-context-store.ts` — 项目
- `session-store.ts` / `session-context-store.ts` — 会话
- `skill-store.ts` — 技能
- `trade-store.ts` — 外贸业务
- `ui-store.ts` — UI 状态
- `workflow-execution-store.ts` — 工作流执行
- `index.ts` — 统一导出

**隔离防线（AGENTS.md §8.2）**: `/brain` 页面绝对禁止 import 任何工作空间 Store，数据必须通过 `api/brain/*` 管道获取。

### 7.3 Hooks（40+ 个）

**主要 Hooks**（`apps/web/src/hooks/`）:
- `useChat.ts` — 聊天核心逻辑
- `useExecutionEvents.ts` — 执行事件订阅
- `useSearchStatus.ts` / `use-search-run.ts` — 搜索状态/执行
- `use-intel-stream.ts` / `use-intel-snapshot.ts` — 行业情报 SSE 流/快照
- `use-nebula-render.ts` — 3D 图谱渲染
- `use-knowledge-graph.ts` — 知识图谱
- `use-intelligence.ts` — 智能数据
- `use-model-routing.ts` / `use-model-preference.ts` — 模型路由/偏好
- `use-brain-fetch.ts` — 大脑中枢数据
- `use-tasks.ts` — 任务
- `use-user.ts` / `use-workspace.ts` / `use-workspace-role.ts` — 用户/工作空间/角色
- `use-activity-feed.ts` — 活动流
- `use-agent-heartbeat.ts` — Agent 心跳
- `use-container-size.ts` / `use-mounted.ts` / `use-clipboard.ts` — 公共 Hook
- `use-dashboard-stats.ts` — 仪表盘统计
- `use-evolution-proposals.ts` — 进化提案
- `use-exchange-rates.ts` — 汇率
- `use-foreign-trade-capabilities.ts` / `use-foreign-trade-resources.ts` — 外贸能力/资源
- `use-mobile-checkin.ts` — 移动端签到
- `use-openclaw-stream.ts` — OpenClaw 流
- `use-query-factory.ts` — 查询工厂
- `use-recent-conversations.ts` / `use-recent-records.ts` — 最近会话/记录
- `use-reports.ts` — 报告
- `use-runtime-approvals.ts` / `use-runtime-instances-sse.ts` — Runtime 审批/实例 SSE
- `use-sandbox-submit.ts` — 沙盒提交
- `use-silence-alerts.ts` — 静音告警
- `use-workflow-chat-bridge.ts` — 工作流聊天桥接

### 7.4 组件库

- **UI 基础组件**（`components/ui/`）: `badge`, `button`, `card`, `checkbox`, `dialog`, `input`, `popover`, `progress`, `select`, `sheet`, `skeleton`, `sonner`, `table`, `tabs`, `tooltip`
- **业务组件目录**: `components/agents/`, `components/brain/`, `components/common/`, `components/layout/`, `components/m8/`, `components/marketing/`, `components/pages/`, `components/search/`, `components/workspace/`
- **Markdown 渲染**: `lib/normalize-markdown.ts` + `repairMarkdownTables` 管道

### 7.5 可视化

| 技术 | 用途 |
|------|------|
| Three.js | 3D 知识图谱（Nebula） |
| D3.js | 2D 降级渲染（移动端/低性能） |
| Recharts | 数据图表 |
| Framer Motion | 动画 |
| Three.js Nebula Worker | `apps/web/src/workers/nebula-layout.worker.ts`（O(n²) 斥力 + O(e) 引力） |

### 7.6 行业情报中心（SSE 沙盒架构）

行业情报中心的 Agent 执行引擎存在阻塞操作，已通过**独立子进程沙盒**隔离：

```
apps/web/                       # Next.js — 纯展示层
  ├── SSE 代理 → localhost:3001  # 代理沙盒 SSE 流
  ├── API 路由                   # 只读查询
  └── sandbox/server.ts          # 沙盒 HTTP 服务器入口（端口 3001）

通信方式：
  Web → Sandbox:  HTTP GET /stream（SSE 代理）
  Sandbox → Web:   SSE 事件流（Web 反向代理到客户端）
  共享状态:        Prisma PostgreSQL（双方独立连接）
```

**SSE 事件类型**: `flowTick` (3s), `signal` (15s), `heartbeat` (10s), `alert` (120s, 40% 概率), `topology.updated`

**路径导入规范（沙盒兼容）**: 沙盒进程使用 `tsx` 直接运行 TypeScript，不支持 `@/` 路径别名。所有被沙盒直接或间接导入的模块必须使用**相对路径导入**。

### 7.7 tsconfig 路径别名

- `@/*` → `./src/*`
- `@foreign-trade/*` → `../../industry-packs/foreign-trade/src/*`（行业包直引）
- exclude 所有 `__tests__`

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
| `parseSemver(version)` / `compareSemver(a, b)` | Semver 解析/比较（`apps/web/src/lib/server/utils/semver.ts`） |
| `AuditAction.*` / `AUDIT_REQUIRED_ACTIONS` | 必审计动作枚举/集合 |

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
| `DEFAULT_CANARY_THRESHOLDS` | 默认 Canary 阈值（**唯一阈值源**） |
| `createSearchIntentRouter(deps)` / `createSearchPolicy(deps)` | 搜索意图路由/策略 |
| `checkBudget()` / `emptyBudgetUsage()` | 预算管控（Stage 1 P0 新增） |

### 8.3 服务层（apps/web）

| 函数 | 文件 | 说明 |
|------|------|------|
| `writeAuditLog(input)` | `audit.ts` | 写入审计日志 |
| `createAuditEntry(input)` / `updateAuditEntry(id, status)` | `audit.ts` | 预记录/更新审计条目 |
| `actorFromSession()` | `audit.ts` | 从会话解析操作者 |
| `createApprovalCheckpoint()` / `approveCheckpoint()` / `rejectCheckpoint()` | `approval.ts` | 审批检查点 |
| `checkAutomationGate()` | `check-automation-gate.ts` | 自动化门禁 |
| `selectModel(taskType, workspaceId)` | `model-router.ts` | 模型路由选择 |
| `listLlmProviders()` / `resolveLlmProvider()` | `llm-provider.ts` | LLM 提供商列表/解析 |
| `callDeepSeekJson(prompt)` / `openChatStream(opts, callbacks)` | `llm-provider.ts` | DeepSeek 调用/聊天流 |
| `parseWizardIntent(input)` / `createAgentWizard(input)` | `intent-service.ts` / `agent-wizard-service.ts` | 向导意图/创建 |
| `installIndustryPack(manifest)` | `industry-pack-loader.ts` | 行业包安装 |
| `sendEmail(connector, options)` | `connectors/email-connector.ts` | 邮件发送 |
| `registerCapability()` / `deprecateCapability()` / `yankCapability()` | `capability-registry.ts` | 能力注册/废弃/下架 |
| `buildWorkspaceContext(request)` | `lib/workspace.ts` | 构工作空间上下文 |
| `withRBAC(handler, minRole)` | `lib/server/api-handler.ts` | RBAC 包装 |
| `validateBody(body, schema)` | `lib/server/validators.ts` | 请求体验证 |

### 8.4 工作流引擎（workflow/）

| 函数 | 文件 | 说明 |
|------|------|------|
| `runWorkflow(runId)` / `executeStep(step)` | `runtime-engine.ts` | 启动/执行工作流 |
| `executeSkillNode(node)` | `skill-executor.ts` | 执行 Skill 节点 |
| `executeDataWrite(node)` | `data-write-executor.ts` | 执行数据写入节点 |
| `executeSubworkflow(node)` | `subworkflow-executor.ts` | 执行子工作流 |
| `topoSortFlat(nodes, edges)` / `topoSortLayers(nodes, edges)` | `utils/topo-sort.ts` | 拓扑排序（平铺/分层） |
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
| `emitEvent(event)` / `subscribeEvents(filter, callback)` | 发射/订阅事件 |
| `searchWeb(options)` / `searchWebBatch()` | Tavily 搜索 |
| `createBrowserRuntime(deps)` | 创建浏览器运行时 |
| `createPlaywrightStealthEngine(deps)` | L1 Playwright Stealth 引擎 |
| `createPatchrightEngine(deps)` | L2 Patchright 引擎 |
| `createStaticEngine(deps)` | L0 静态引擎 |
| `installBrowserEngines()` / `hasFullBrowserStack()` | 安装引擎/检查可用性 |

### 8.7 Runtime Pool（hermes-runtime-pool）

| 类/函数 | 说明 |
|---------|------|
| `RuntimePoolManager` | Runtime 池管理主类 |
| `InMemoryMockProvisioner` | Mock 实例提供器（M2） |
| `ProcessProvisioner` | 进程级实例提供器（M5） |
| `InMemoryLeaseStore` | 内存态租约存储（M2） |
| `HeartbeatMonitor` | 心跳监控器 |
| `RuntimeIncidentMonitor` | 事件监控器（M9） |
| `routeFallback(input)` / `decideFallback(input)` / `decideAlarm(input)` | Fallback 路由/决策/告警（M9） |

### 8.8 Harness 治理

| 函数 | 文件 | 说明 |
|------|------|------|
| `getHarnessStatus(deps, input)` | `hermes-kernel/handlers/harness-handler.ts` | 获取 Harness 状态 |
| `runHarnessEvaluation(deps, input)` | 同上 | 触发 Harness 评估 |
| `approveHarnessProposal(deps, input)` / `rejectHarnessProposal(deps, input)` | 同上 | 审批/驳回提案 |
| `startCanary(deps, input)` / `promoteCanaryToActive(deps, input)` | 同上 | 启动/晋级 Canary |
| `activateProposal(deps, input)` | 同上 | 激活提案 |
| `recordProposalSnapshot(proposalId)` | `apps/web/.../harness-snapshot.ts` | 记录策略快照 |
| `triggerRollback(proposalId)` | `apps/web/.../rollback.ts` | 触发回滚 |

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
  "@auth/prisma-adapter": "^2.11.2",
  "@anthropic-ai/sdk": "^0.101.0",
  "@base-ui/react": "^1.5.0",
  "@tanstack/react-query": "^5.101.0",
  "ai": "^6.0.197",                      // Vercel AI SDK
  "bcryptjs": "^3.0.3",                  // 密码哈希
  "cmdk": "^1.1.1",                      // 命令面板
  "framer-motion": "^12.40.0",
  "imapflow": "^1.4.0",                  // IMAP 收信
  "next": "16.2.7",
  "next-auth": "5.0.0-beta.31",
  "nodemailer": "^9.0.3",                // SMTP 发信
  "pg": "^8.22.0",                       // PostgreSQL 驱动
  "prisma": "^7.8.0",
  "react": "19.2.4",
  "react-markdown": "^10.1.0",
  "recharts": "^3.8.1",
  "sonner": "^2.0.7",
  "three": "^0.184.0",                   // 3D 渲染
  "yaml": "^2.9.0",
  "zod": "^4.4.3",
  "zustand": "^5.0.14"
}
```

### 9.3 数据流

```
用户输入
  ↓ React Component
  ↓ API Route (/api/*)
  ↓ lib/server/* Service
  ↓ Prisma → PostgreSQL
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
- **PostgreSQL**: 生产与开发（schema 已切换为 postgresql，better-sqlite3 仅作为备选适配器保留）
- **openclaw CLI**: 可选（渠道管理功能需要）
- **playwright-core**: 浏览器自动化（postinstall 自动安装 chromium）

### 10.2 环境变量

在 `apps/web/` 下创建 `.env.local`（**Next.js 在 monorepo 中只加载 `apps/web/.env*`，不加载根目录 `.env`**）:

```bash
# 数据库
DATABASE_URL="postgresql://postgres:postgres@localhost:5432/hermesclaw"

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

# 2. 生成 Prisma Client（schema 在 monorepo 根 prisma/）
pnpm -F @hermesclaw/web db:generate

# 3. 同步数据库 Schema（需先建好 PostgreSQL 数据库 hermesclaw）
cd prisma && npx prisma db push

# 4. 种子数据
pnpm -F @hermesclaw/web seed:trade
pnpm -F @hermesclaw/web seed:skills
pnpm -F @hermesclaw/web seed:tools

# 5. 启动开发服务器
pnpm dev
# → http://localhost:3000

# 6. 启动沙盒服务器（可选，行业情报中心需要）
pnpm dev:all  # 同时启动 web + sandbox（端口 3001）
```

> **生产模式推荐**: `next build && next start` 根治 dev 模式冷编译延迟问题（CLAUDE.md §15.3）。

### 10.4 常用命令

| 命令 | 说明 |
|------|------|
| `pnpm dev` | 启动全栈开发服务器（Turborepo） |
| `pnpm dev:all` | 启动 web + sandbox 并行 |
| `pnpm dev:sandbox` | 仅启动沙盒服务器（端口 3001） |
| `pnpm build` | 构建所有包和应用 |
| `pnpm lint` | 运行 ESLint |
| `pnpm lint:domains` | 检查 packages 三域边界 |
| `pnpm check:boundaries` | 三域边界检查（`lint:domains` + 输出确认） |
| `pnpm test` | 运行所有测试 |
| `pnpm test:kernel` | 运行 hermes-kernel 测试 |
| `pnpm test:e2e` | 运行 E2E 测试 |
| `pnpm test:smoke` | 运行冒烟测试（外贸流程） |
| `pnpm test:boundary` | 运行三域边界测试 |
| `pnpm review:export` | 导出代码审查包 |
| `pnpm -F @hermesclaw/<pkg> build` | 构建指定包 |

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

### 10.8 部署检查清单

- [ ] `pnpm -r build` 通过
- [ ] `pnpm test` 全部通过
- [ ] `pnpm check:boundaries` 通过
- [ ] Prisma schema 已同步 (`prisma db push`)
- [ ] 种子数据已加载
- [ ] 环境变量已配置（`apps/web/.env.local`）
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

### F. 行业包清单

| 行业包 | packId | 版本 | 兼容性 | 特征 |
|--------|--------|------|--------|------|
| 外贸行业包 | `foreign-trade` | 1.2.0 | Hermes/Runtime ≥0.12.0 ≤4.0.0 | 含 `src/` handler（inquiry-handler / critical-actions / harness-evolution-engine），12 个 skill YAML，11 个 workflow 模板，2 个 agent 模板（Atlas 履单监控 / Hunter 客开情报），声明 `criticalActionTypes`: trade.send-quotation / trade.sign-contract |
| 情报中心 | `industry-intelligence-v2` | 2.0.0 | Hermes/Runtime ≥1.0.0 | 纯声明式（无 src/），含 dashboards / kpiSchemas（4 KPI 源）/ agentBindings（A1-A5 绑 P1-P5）/ sseSubscriptions（6 事件流）/ routeConfig，迁移含 breaking |

### G. 关键不变量（Hard Invariants）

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
15. **沙盒相对路径**: 被沙盒导入的模块禁止 `@/` 别名，一律相对路径

### H. 性能优化关键教训（CLAUDE.md §11-§15）

| # | 反模式 | 诊断信号 | 修复 |
|---|--------|----------|------|
| 1 | 多组件各自创建 SSE/WS | 同一 endpoint 被连接 N 次 | Context Provider / 事件总线 |
| 2 | useEffect 依赖不稳定函数引用 | effect 频繁执行 | ref 持有回调 |
| 3 | Store selector 进入 effect deps | interval/连接反复重建 | getState() |
| 4 | 数据流更新阻塞交互 | 页面操作无响应 | startTransition |
| 5 | sync I/O 无缓存（热路径） | 每 3s 读盘阻塞 | 进程级缓存 |
| 6 | 同步 DB 驱动 | curl /api/health 超时 | 切换 PostgreSQL |
| 7 | SSE/WS 在编译前连接 | 全站 Failed to fetch 死亡螺旋 | dev 模式禁用 |
| 8 | SSE 推送频率过高 | 单页面停留卡死 | 限流渲染更新间隔 |

**核心教训**: "卡死"不是单一 bug，是系统性正反馈循环。修复必须从架构层面切断循环链路。生产模式 `next build && next start` 根治 dev 模式物理天花板。

### I. 项目版本历史

| 版本 | 日期 | 主要变更 |
|------|------|---------|
| v3.00.00 | 2026-06 | 三域架构重构，Monorepo 化 |
| v3.02.00 | 2026-06-15 | 契约层实现，快照/Canary/回滚 |
| v3.05.00 | 2026-06-15 | Email Connector 实现 |
| v3.06.00 | 2026-06-15 | Industry Pack Loader v2 |
| v3.07.00 | 2026-06-15 | Multi-Agent Orchestration + Workflow Runtime |
| v3.11.00 | 2026-06-15 | 执行引擎超时机制（Serverless Cron） |
| v3.12.00 | 2026-06-20 | 推理透明化，节点执行器 |
| v3.16.00 | 2026-06-16 | 6 套标准技能定义 |
| v3.20.00 | 2026-06-17 | WorkspaceMember 引入独立 id + createdAt |
| v3.28.00 | 2026-06-25 | 四层日志链顶层关联，净化审批防线 |
| v3.42.00 | 2026-06-23 | 行业情报中心，Tavily + DeepSeek 接入 |
| v3.42.04 | 2026-06-25 | Phase 2 真实数据接入 |
| v3.42.06 | 2026-06-25 | 审批防线与跨人防御，物理写租约回校验 |
| v3.43.00 | 2026-07-05 | Hermes Runtime Pool，M4 Session Triad，Skill 自学习 |
| v3.44.02-dev | 2026-07-09 | UIRR 五层流程强制，邀约治理 Stage 1 P0，预算管控 |
| M11 P0-P3 | 2026-07-08~09 | 前端 UI/UX 全面优化（CommandPalette/MobileShell/键盘快捷键） |

### J. 文档交叉索引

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
| UIRR 五层流程 | [CLAUDE.md §16](CLAUDE.md) |
| 性能优化实战 | [CLAUDE.md §11-§15](CLAUDE.md) |
| 沙盒架构 | [CLAUDE.md §12](CLAUDE.md) |
| API 路由规范 | [apps/web/src/app/api/ROUTE_CONVENTION.md](apps/web/src/app/api/ROUTE_CONVENTION.md) |

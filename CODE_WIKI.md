# HermesClaw-v3 — Code Wiki

> **版本**: V3.44.07-dev
> **生成日期**: 2026-07-28
> **治理文档**: [AGENTS.md](AGENTS.md)
> **生成依据**: 基于仓库实际文件结构、源码 import 关系、Prisma schema 与命名约定，经三路 Explore 子代理实测核实（111 models / 41 migrations / 127 server .ts / ~344 API routes / 12 Zustand stores / 65+ hooks）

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
| 前端 | React 19.2.4, Tailwind CSS 4, Zustand 5.0.14, @base-ui/react, Framer Motion 12 |
| 数据请求 | TanStack Query 5, 自研 SSE Parser |
| 后端 | Next.js API Routes, Prisma 7.8.x ORM, PostgreSQL |
| 认证 | NextAuth.js v5 (5.0.0-beta.31, JWT + OAuth) + @auth/prisma-adapter |
| AI/LLM | Anthropic Claude SDK, Vercel AI SDK 6, DeepSeek, MiniMax-M3, Tavily Web Search |
| 可视化 | Three.js (3D), Recharts 3, D3.js (2D 降级) |
| 包管理 | pnpm 11.5.2 + Turborepo |
| 测试 | Vitest 4, Testing Library, Supertest, Playwright |
| 部署 | Docker Compose, Vercel, 阿里云 ECS |
| 浏览器自动化 | playwright-core (硬依赖), patchright / playwright-extra-stealth (peer dep, 可选) |
| 数据库 | PostgreSQL（生产）/ better-sqlite3（开发，双适配器）+ embedded-postgres |

### 1.3 治理与项目文档索引

| 文档 | 路径 | 说明 |
|------|------|------|
| AGENTS.md | [AGENTS.md](AGENTS.md) | 最高规则文档，定义系统边界、三域原则、治理安全（V3.44.07-dev） |
| SOUL.md | [SOUL.md](SOUL.md) | Hermes Agent 人格与用户交互规范 |
| CLAUDE.md | [CLAUDE.md](CLAUDE.md) | 开发约定、版本演进、模块实现细节 |
| PRD | [prd.md](prd.md) / [prd2.0.md](prd2.0.md) | 产品需求文档 |
| API2.0.md | [API2.0.md](API2.0.md) | API 版本化规范 |
| TECH_DEBT.md | [TECH_DEBT.md](TECH_DEBT.md) | 技术债追踪 |
| ROUTE_CONVENTION.md | [apps/web/src/app/api/ROUTE_CONVENTION.md](apps/web/src/app/api/ROUTE_CONVENTION.md) | API 路由规范（≤40 行/薄门卫原则） |

### 1.4 项目根目录骨架

```
HermesClaw-v3/
├── apps/                       # 应用目录
│   └── web/                    # Next.js 主应用（@hermesclaw/web v3.00.00）
├── packages/                   # 共享包目录（6 个包）
│   ├── event-contracts/        # 跨域契约（Zod 单源，81 个 .ts 文件）
│   ├── hermes-kernel/          # Hermes 控制内核（62 个 .ts 文件）
│   ├── hermes-runtime-pool/    # Runtime 池（13 个 .ts 文件）
│   ├── industry-pack-sdk/      # 行业包 SDK（13 个 .ts 文件，唯一对外发布）
│   ├── openclaw-adapter/       # OpenClaw 适配器（67 个 .ts 文件，4 引擎）
│   └── shared-types/           # 共享类型（2 个 .ts 文件）
├── industry-packs/             # 行业包资产（2 个包）
│   ├── foreign-trade/          # 外贸行业包 v1.2.0（12 工作流 + 21 skills + src/ handler）
│   └── industry-intelligence-v2/  # 情报中心 v2.0.0（4 工作流 + 9 skills，纯声明式）
├── prisma/                     # 数据库 Schema（111 模型 + 7 enum）+ 18 种子脚本 + 41 迁移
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
├── package.json                # Workspace 根配置（name: hermesclaw-v2，18 scripts）
├── pnpm-workspace.yaml         # pnpm 工作区
└── turbo.json                  # Turborepo 配置（tasks: build/dev/lint/test）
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
| `HumanApprovalCheckpoint` | 内部 | `checkpointId`, `riskLevel`, `automationLevel`, `expiresAt`, `triggerReason` (12 枚举值) |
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
              HarnessProposal（提案，8 种 ProposalTriggerReason）
                       ↓
              approval.ts (ApprovalCheckpoint, 72h/24h 时效)
                       ↓
              canary.ts (HarnessCanary, 阈值继承自 DEFAULT_CANARY_THRESHOLDS)
                       ↓
              canary-eval Cron (每 5 分钟)
                       ↓
              晋级 或 rollback.ts
```

**降级路径**: 当 LLM 不可用时，proposal-engine 启用硬编码 Fallback Rule Engine，向 AuditLog 写 `proposal.generation.fallback`，降级提案 automationLevel 上限为 L2。

### 2.5 自动化授权等级 × 风险等级 矩阵

| riskLevel \ Level | L1 | L2 | L3 | L4 |
|-------------------|----|----|----|----|
| low | ✅ allowed | ✅ allowed | ✅ allowed | ⚠️ confirm |
| medium | ✅ allowed | ⚠️ confirm | 🔒 approval | 🚫 blocked |
| high | ⚠️ confirm | 🔒 approval | 🚫 blocked | 🚫 blocked |
| critical | 🔒 approval | 🚫 blocked | 🚫 blocked | 🚫 blocked |

- ✅ **allowed**: 直接执行
- ⚠️ **confirm**: 需人工确认
- 🔒 **approval**: 需显式审批（`HumanApprovalCheckpoint`，`triggerReason` 必须为 12 枚举值之一）
- 🚫 **blocked**: 当前等级不允许

### 2.6 三层认证模型（无 Next.js Middleware）

> **重要**: 项目根目录与 `apps/web/` 下均**不存在 `middleware.ts`**，未使用 Next.js Edge Middleware 做请求拦截。

| 认证层 | 实现文件 | 用途 |
|--------|----------|------|
| Auth.js v5 | `apps/web/src/lib/auth.ts` | 浏览器用户认证（JWT + OAuth） |
| Internal Auth | `apps/web/src/lib/server/internal-auth.ts` | 服务间互调认证 |
| CRON Secret | `apps/web/src/app/api/cron/*/route.ts` | Cron 任务认证（`CRON_SECRET` env） |

---

## 3. Monorepo 包组织

### 3.1 包结构总览

```
HermesClaw-v3/
├── apps/
│   └── web/                            # Next.js 主应用 (@hermesclaw/web, v3.00.00)
├── packages/
│   ├── event-contracts/                # @hermesclaw/event-contracts (v0.1.0, private, 81 .ts)
│   ├── hermes-kernel/                  # @hermesclaw/hermes-kernel (v0.1.0, private, 62 .ts)
│   ├── hermes-runtime-pool/            # @hermesclaw/hermes-runtime-pool (v0.1.0, private, 13 .ts)
│   ├── industry-pack-sdk/              # @hermesclaw/industry-pack-sdk (v0.1.0, private:false, 13 .ts)
│   ├── openclaw-adapter/               # @hermesclaw/openclaw-adapter (v0.2.0, private, 67 .ts)
│   └── shared-types/                   # @hermesclaw/shared-types (v0.1.0, private, 2 .ts)
├── industry-packs/                     # 行业包资产
│   ├── foreign-trade/                  # 外贸行业包 (v1.2.0, 含 src/ handler)
│   └── industry-intelligence-v2/       # 情报中心 (v2.0.0, 纯声明式)
├── prisma/                             # 数据库 Schema (111 模型 + 7 enum) + 18 种子 + 41 迁移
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

### 3.3 包元信息对比

| 包名 | version | private | main | exports 数 | src/.ts 总数 | README |
|---|---|---|---|---|---|---|
| event-contracts | 0.1.0 | true | ./dist/index.js | 1 | 81 | ✅ |
| hermes-kernel | 0.1.0 | true | 未声明 | 6 | 62 | ❌ |
| hermes-runtime-pool | 0.1.0 | true | ./dist/index.js | 1 | 13 | ❌ |
| industry-pack-sdk | 0.1.0 | **false** | ./dist/index.js | 3 | 13 | ❌ |
| openclaw-adapter | **0.2.0** | true | 未声明 | 5 | 67 | ❌ |
| shared-types | 0.1.0 | true | ./dist/index.js | 1 | 2 | ❌ |

### 3.4 各包详细说明

#### 3.4.1 `packages/event-contracts` — 跨域契约层（v0.1.0）

**职责**: 使用 Zod 单源定义所有跨域契约对象，是三域通信的共享底层。`src/` 下共 **81 个 .ts 文件**（45 个源文件 + 36 个测试文件）。

**核心导出**（按功能分组，45 个源文件）:

| 分组 | 模块 | 主要类型/Schema |
|------|------|----------------|
| 基础 | `shared.ts` | `CONTRACT_VERSION="1.0.0"`, `AutomationLevel`, `RiskLevel`, `EventType`, `ExecutionStatus`, `TypedExecutionEvent` (discriminated union) |
| 任务 | `task-envelope.ts` | `TaskEnvelope`, `createTaskEnvelope()` |
| 执行 | `execution-event.ts` | `ExecutionEvent` |
| 回执 | `action-receipt.ts` | `ActionReceipt`, `generateReceiptHash()` (SHA-256), `isHighRiskWithoutReceipt()` |
| 摘要 | `execution-summary.ts` | `ExecutionSummary` (含 `summaryId`) |
| 能力 | `capability-registration.ts` | `CapabilityRegistration`, `CapabilityDescriptor`, `ResolvedCapability` |
| 连接器 | `connector-lease.ts` | `ConnectorLease`, `ConnectorExecuteInput` (discriminated union: http/im/scraper/code-executor/generic) |
| 审批 | `human-approval-checkpoint.ts` | `HumanApprovalCheckpoint`, `ApprovalTriggerReason` (12 枚举), `isCheckpointExpired()` |
| Harness | `harness-proposal.ts` / `harness-bundle.ts` | `HarnessProposal`, `ProposalTriggerReason` (8 枚举), `AgentPolicy`, `WorkflowTemplate`, `SkillBinding`, `ConnectorPolicy`, `EvalRuleSet` |
| 行业包 | `industry-manifest.ts` / `industry-pack-manifest.ts` | `IndustryManifest`, `MigrationRule`, YAML 契约 |
| 编排 | `agent-message.ts` / `orchestration-session.ts` | `AgentMessage`, `OrchestrationSession`, `SubAgentTask`, `SessionStatus` |
| 进化 | `evolution-proposal.ts` / `evaluation-report.ts` | `EvolutionProposal`, `EvaluationReport`, `HarnessMetrics` |
| 执行提案 | `execution-proposal.ts` | `ExecutionProposal` 契约 |
| 搜索 | `search.ts` | `SearchTaskEnvelope`, `SearchEvidencePack`, `SearchReportBody`, `CaptchaEvidence` (`SEARCH_CONTRACT_VERSION`) |
| Runtime | `runtime-pool.ts` | `RuntimeLeaseRequest`, `RuntimeLease`, `RuntimeInvokeRequest`, `RuntimeInvokeResult`, `RuntimeHeartbeatEvent`, `RuntimeIncident`, `LeaseMode` (`RUNTIME_POOL_CONTRACT_VERSION="1.0.0"`) |
| 审计 | `audit-action.ts` | `AuditAction` 枚举, `AUDIT_REQUIRED_ACTIONS` |
| 渠道 | `channel-metadata.ts` | `ChannelMetadata` (discriminated union, 8 种 channel: Telegram/Slack/Feishu/Wecom/Email/WhatsApp 等) |
| 记忆 | `memory-revision.ts` | `MemoryRevision` (KCL 知识变更日志) |
| Skill 草稿 | `skill-draft.ts` | `SkillDraft` (M11.2 Skill 自学习产出) |
| 情报 | `industry-intel-snapshot.ts` / `intel-sse-events.ts` | `IndustryIntelSnapshot`, `RadarDimension`, `IntelSSEEvent` (5 种 phase-2 事件) |
| 沙盒 | `sandbox-scenario.ts` / `scenario-pack.ts` | `SandboxScenarioRequest`, `ScenarioResult` |
| 仪表盘 | `dashboard-config.ts` | `DashboardConfig`, `PanelConfig`, `LayoutConfig` |
| 工件 | `artifact.ts` | `Artifact` 契约（运行时制品） |
| 性能 | `perf-event.ts` | `PerfEvent` 契约 |
| 上下文安全 | `context-security.ts` | 上下文注入安全契约 |
| 对话投影 | `conversation-projection.ts` / `answer-composition.ts` / `answer-stream.ts` | Typed Blocks 架构契约 |
| 研究报告 | `research-projection.ts` / `research-report-profile.ts` / `research-workflow.ts` | 研究流程契约 |
| 推理 | `reasoning-trace.ts` | `ReasoningTrace` 推理透明化契约 |
| 任务负载 | `task-payloads.ts` | 强类型任务负载 |
| 基础设施 | `schema-registry.ts` / `domain-boundary.ts` / `governance-constants.ts` | 跨域 schema 注册表、三域边界、治理常量 |
| 邀约治理 | `invite.ts` | 邀约治理（Stage 1 P0 新增） |
| **Supermemory** | `supermemory.ts` | Supermemory 契约（`SUPERMEMORY_VERSION`，**0% 实现，仅设计**） |

**零依赖原则**: 此包不导入任何 `src/lib/server/*` 或 `@/` 别名，是所有域的共享底层。

#### 3.4.2 `packages/hermes-kernel` — Hermes 控制内核（v0.1.0）

**职责**: 提供意图理解、规划、策略检查、记忆管理、工作流编排、预算管控等核心能力。共 **62 个 .ts 文件**（46 源 + 16 测试）。

**多入口导出**: `.` / `./memory` / `./orchestration` / `./harness` / `./policy` / `./handlers` / `./handlers/chat-handler`

**子目录结构**:

| 子目录 | 文件数 | 主要导出 |
|--------|--------|----------|
| `budget/` | 3 | `check-budget.ts` — 预算校验 |
| `handlers/` | 15 | `agent-handler.ts`, `brain-handler.ts`, `browser-handler.ts`, `chat-handler.ts`, `connector-handler.ts`, `dashboard-handler.ts`, `harness-handler.ts`, `orchestrator-handler.ts`, `report-handler.ts`, `task-handler.ts`, `workflow-handler.ts`, `workspace-handler.ts` |
| `harness/` | 3 | `lifecycle.ts`, `proposal-writer.ts` — Harness 生命周期与提案写入 |
| `memory/` | 6 | `crud.ts`, `read.ts`, `search.ts`, `write.ts` — 记忆 CRUD |
| `orchestration/` | 3 | `dag-engine.ts`, `intent-parser.ts` — DAG 编排引擎 |
| `policy/` | 3 | `boundary-enforcer.ts`, `roles.ts` — 三域边界与角色 |
| `research/` | 9 | `evaluator.ts`, `validator.ts`, `workflow.ts`, `profile-registry.ts`, `generic-profile.ts` + `prompts/` (compose/eval/plan/rewrite) |
| `search/` | 10 | `search-intent-router.ts`, `search-policy.ts`, `search-workflow-planner.ts`, `research-budget.ts`, `social-intent-mapper.ts` |

**关键常量**: `DEFAULT_CANARY_THRESHOLDS`（Canary 评估唯一阈值源，apps 侧严禁硬编码）

#### 3.4.3 `packages/hermes-runtime-pool` — Runtime Pool（v0.1.0）

**职责**: v3.43 新增多租户 Runtime 池管理。共 **13 个 .ts 文件**（9 源 + 4 测试）。

**核心文件**:
- `runtime-pool-manager.ts` — Pool 管理主入口
- `process-provisioner.ts` / `mock-provisioner.ts` — 双 Provisioner 实现
- `in-memory-lease-store.ts` — 内存租约存储
- `heartbeat-monitor.ts` — 心跳监控
- `runtime-incident-monitor.ts` — 事件监控
- `fallback-provider-router.ts` — Fallback 路由
- `ports.ts` — 端口契约定义

#### 3.4.4 `packages/industry-pack-sdk` — 行业包 SDK（v0.1.0，唯一对外发布）

**职责**: 行业包开发 SDK，**唯一 `private: false` 的包**。共 **13 个 .ts 文件**（10 源 + 3 测试）。

**多入口导出**: `.` / `./output-extractors` / `./types`

**核心文件**:
- `loader.ts` / `manifest-compiler.ts` — 装载与编译
- `schemas.ts` / `types.ts` — Zod schema 与类型
- `skill-validator.ts` — Skill 校验
- `critical-action-registry.ts` — 关键动作注册
- `scenario-pack-loader.ts` — 场景包装载
- `output-extractors.ts` — 输出提取器
- `legacy-mapper.ts` — 遗留映射

#### 3.4.5 `packages/openclaw-adapter` — OpenClaw 适配器（v0.2.0）

**职责**: OpenClaw 执行运行时适配，4 浏览器引擎降级。共 **67 个 .ts 文件**（51 源 + 16 测试）。

**多入口导出**: `.` / `./gateway` / `./executor` / `./browser` / `./browser/engines`

**子目录结构**:

| 子目录 | 文件数 | 主要内容 |
|--------|--------|----------|
| 根目录 | 7 | `action-receipt-publisher.ts`, `execution-event-publisher.ts`, `execute-approved-proposal.ts`, `web-search.ts`, `mock.ts` |
| `artifacts/` | 6 | 制品写入、完整性、预览契约、存储适配 |
| `browser/` | 18 | `browser-runtime.ts`, `playwright-session.ts`, `screencast-session.ts`, `vnc-session.ts`, `captcha-handoff.ts`, `content-extractor.ts`, `evidence-pack.ts`, `proxy-router.ts`, `ssrf-guard.ts`, `session-manager.ts` |
| `browser/engines/` | 9 | `playwright-core-engine.ts`, `patchright-engine.ts`, `playwright-stealth-engine.ts`, `static-engine.ts` — 4 引擎 + 反爬分类 |
| `channel/` | 4 | `feishu.ts`, `wecom.ts` — 渠道适配 |
| `client/` | 2 | `openclaw-client.ts` — OpenClaw 客户端 |
| `event-stream/` | 5 | `event-emitter.ts`, `execution-bus.ts`, `intel-mock-generator.ts`, `intel-stream.ts` |
| `executor/` | 3 | `skill-executor.ts`, `event-factory.ts` |
| `gateway/` | 3 | `client.ts`, `gateway-client.ts` — Gateway 客户端 |

#### 3.4.6 `packages/shared-types` — 共享类型（v0.1.0）

**职责**: 跨包共享类型。共 **2 个 .ts 文件**: `index.ts`, `session.ts`。

### 3.5 行业包详细说明

#### 3.5.1 `industry-packs/foreign-trade` — 外贸行业包（v1.2.0）

**Manifest 关键字段**:
- packId: `foreign-trade`, industry: `foreign-trade`, status: active
- compatibleHermesApi: min 0.12.0 / max 4.0.0
- criticalActionTypes: `trade.send-quotation`, `trade.sign-contract`
- 3 段迁移历史（0.9.0 → 1.0.0 → 1.1.0 → 1.2.0，全部非破坏性）

**目录结构**:
```
foreign-trade/
├── manifest.yaml
├── agents/                  (10 个文件: 8 JSON + 2 YAML)
├── connectors/              (1 个: mapping.yaml)
├── dashboards/              (2 个: default + kpi)
├── eval-rules/              (2 个: default + rules)
├── knowledge/               (12 个 .md + extraction/ 子目录含 2 schema.json)
├── profiles/                (1 个: foreign-trade-research-profile.yaml)
├── prompts/                 (17 个: 10 agent-XXX.system.md + 7 业务 prompt)
├── scenarios/               (1 个工作流场景: inquiry-triage-v1)
├── schemas/                 (3 个: agent-evolution + fields + workflow-outputs)
├── skills/                  (21 个文件: 12 套 SKILL.md+yaml 组合)
├── src/                     (3 个 .ts: inquiry-handler + critical-actions + harness-evolution-engine)
└── workflows/               (12 个工作流: company-research/customer-profile/dev-letter/exhibition-leads/followup-remind/inquiry-followup/inquiry-grade/intelligent-response-v2/order-push/quote-gen/sample-mgmt)
```

#### 3.5.2 `industry-packs/industry-intelligence-v2` — 情报中心（v2.0.0）

**Manifest 关键字段**:
- packId: `industry-intelligence-v2`, industry: `cross-industry`, status: active
- 1 段迁移历史（1.0.0 → 2.0.0，**破坏性变更 breaking: true**）
- V2 门户特性：5 个 A1-A5 心跳 Agent、SSE 事件流、沙盘推演、进化闭环

**目录结构**:
```
industry-intelligence-v2/
├── manifest.yaml
├── agents/                  (5 个 A1-A5 yaml)
├── connectors/              (2 个: http-market-data + sse-gateway)
├── dashboards/              (1 个: industry-intelligence-v2.dashboard.yaml, isIntelCenter: true)
├── eval-rules/              (1 个: intel-eval-rules)
├── knowledge/               (1 个: index.yaml)
├── prompts/                 (1 个: intel-system.md)
├── schemas/                 (1 个: industry-intel-schemas)
├── skills/                  (9 个 skill yaml)
└── workflows/               (4 个心跳工作流: wf-data-flux-stream / wf-evolution / wf-nebula-topology / wf-strategic-awareness)
```

**V2 扩展字段**: `kpiSchemas`(4)、`agentBindings`(5, P1-P5 板块)、`sseSubscriptions`(6)、`routeConfig`(basePath: `/industry-intelligence`)

---

## 4. 数据库模型

### 4.1 Prisma Schema 概览

| 类型 | 数量 |
|------|------|
| **Model** | **111** |
| **Enum** | **7** |
| **Migration 文件夹** | **41** |
| **种子脚本** | **18** |

### 4.2 全部 Enum 清单

| # | Enum 名称 | 用途 |
|---|-----------|------|
| 1 | `WorkspaceKind` | 工作区类型 |
| 2 | `SkillSource` | 技能来源 |
| 3 | `HarnessProposalStatus` | Harness 提案状态 |
| 4 | `RuntimeExecutionStatus` | 运行时执行状态 |
| 5 | `RuntimeCompensationStatus` | 运行时补偿状态 |
| 6 | `LearnedSkillDraftStatus` | 自学习 Skill 草稿状态 |
| 7 | `LearnedSkillDraftProposedBy` | 自学习 Skill 草稿提案方 |

### 4.3 Model 按业务域分类（111 个）

#### 多租户身份与组织（10）
`Workspace`, `WorkspaceKind`(enum), `WorkspaceMember`, `WorkspaceSettings`, `User`, `UserPreference`, `Account`, `Session`, `ApiKey`, `Subscription`

#### Agent 生态（10）
`Agent`, `AgentLog`, `AgentMemoryEntry`, `AgentMessage`, `AgentTaskEvaluation`, `SubAgentTask`, `OrchestrationSession`, `HermesCognitiveSession`, `OpenClawDeliverySession`, `WorkflowSession`

#### 记忆与知识（7）
`Memory`, `MemoryRevision`, `MemoryAccessLog`, `KnowledgeGap`, `SupermemoryEntry`, `LearnedSkillDraft`, `ReasoningTrace`

#### 工作流编排（9）
`Workflow`, `WorkflowRun`, `WorkflowNodeRun`, `StepRun`, `Task`, `TaskEnvelope`, `Conversation`, `ConversationMessage`, `AnswerSnapshot`

#### 执行事件与回执（9）
`ExecutionEvent`, `ExecutionProposal`, `ExecutionProposalEvent`, `ExecutionProposalEvidenceLink`, `ExecutionSummary`, `ActionReceipt`, `SearchActionReceipt`, `AgentMessage`, `Artifact`

#### Harness 治理与进化（6）
`HarnessProposal`, `HarnessCanary`, `HarnessRollback`, `HarnessSnapshot`, `EvaluationReport`, `EvolutionLog`

#### 审批与租约（4）
`ApprovalCheckpoint`, `ConnectorLease`, `RuntimeLease`, `RuntimeApprovalExecution`

#### Runtime Pool（6）
`RuntimePool`, `RuntimeInstance`, `RuntimeHeartbeat`, `RuntimeIncident`, `RuntimeBinding`, `TesterWorkspaceBinding`

#### 连接器与能力（7）
`Connector`, `ConnectorSetup`, `CapabilityVersion`, `CapabilityUsageLog`, `Skill`, `SkillBinding`, `ToolRegistry`, `ToolGrant`

#### 审计与治理（4）
`AuditLog`, `CircuitBreakerState`, `RollbackRecord`, `BudgetPolicy`

#### 行业与项目（5）
`IndustryPackInstallation`, `Project`, `ProjectInstruction`, `ProjectPriorityLink`, `ProjectSkillBinding`

#### 外贸业务（4）
`Inquiry`, `Quotation`, `MarketIntelligence`, `ExchangeRate`

#### 搜索（5）
`SearchTask`, `SearchReport`, `SearchEvidenceRecord`, `SearchCacheEntry`, `SearchActionReceipt`

#### 邀请治理（5）
`Invite`, `InviteCampaign`, `InviteToken`, `InviteEmailOutbox`, `InviteOnboardingOutbox`, `InviteRecipientBatch`

#### 邮件与模板（3）
`EmailSendLog`, `EmailTemplate`, `Invoice`

#### 交付与计划（3）
`DeliveryPlan`, `DeliveryRecord`, `ScheduleExecution`

#### 浏览器与设备（3）
`BrowserProfile`, `LiveBrowserSession`, `UserSchedule`

#### 文件与制品（4）
`FileRecord`, `ArtifactRecord`, `ArtifactAccessGrant`, `ArtifactIntegrityCheck`

#### 其他（4）
`FeedbackRecord`, `CreditLedger`, `PaymentMethod`, `PasswordResetToken`, `LoginAttempt`, `Report`

### 4.4 迁移与种子

**41 个迁移**（覆盖 2026-06-13 ~ 2026-07-27），关键迁移节点：
- `20260613115916_init` — 初始化
- `20260621080745_add_account_center_models` — 账户中心
- `20260706000000_m9_complete_runtime_pool_tables` — Runtime Pool 完整表
- `20260714120000_phase1_chat_intent_routing` ~ `20260714160000_phase4_delivery_rollback` — 交付计划四阶段
- `20260719090000_project_space_r02_r03_r05a` + `20260719100000_project_space_p2_3_soft_delete` — 项目空间
- `20260719160000_b5_b16_b17_governance_fields` — 治理字段
- `20260727000000_p2_invite_traceability_fields` — 邀请溯源（最新）

**18 个种子脚本**（位于 `prisma/` 根目录，无独立 `seeds/` 子目录）：
`seed.ts`(主入口), `seed-utils.ts`, `seed-workspace.ts`, `seed-skills.ts`, `seed-tools.ts`, `seed-logs.ts`, `seed-ft-skills.ts`, `seed-ft-workflows.ts`, `seed-trade.ts`, `seed-trade-workflows.ts`, `seed-inquiry-workflow.ts`, `seed-industry-skill-md.ts`, `seed-budget-policy.ts`, `backfill-userId.ts`, `backfill-conversation-userId-v2.ts`, `cleanup-cn-skills.ts`, `cleanup-recent-pollution.ts`, `verify-skill-executor.ts`

---

## 5. 后端服务层

### 5.1 服务层规模

| 维度 | 数量 |
|------|------|
| `/lib/server/` 顶层 .ts 文件 | **127** |
| `/lib/server/` 子目录 | **19** |
| 子目录内 .ts 文件 | **150+** |
| 服务层总文件数 | **~280** |

### 5.2 顶层服务文件分类（127 个）

#### Audit 审计（2）
`audit.ts`, `audited-write.ts`

#### Approval 审批（3）
`approval.ts`, `runtime-approval-binding.ts`, `openclaw-approval-gate.ts`

#### Orchestration 编排（7）
`orchestrator.ts`, `conversation-orchestrator.ts`, `conversation-projection.ts`, `conversation-mutations.ts`, `task-dispatch-service.ts`, `task-mutations.ts`, `pending-conversations.ts`

#### Project 项目空间（5）
`project-context-service.ts`, `project-context-dispatcher.ts`, `project-helpers.ts`, `project-mutations.ts`, `project-service.ts`

#### Canary 灰度（1）
`canary.ts` — 阈值继承自 `DEFAULT_CANARY_THRESHOLDS`

#### Connector 连接器（9）
`connectors.ts`, `connector-automation.ts`, `connector-binding-proposal-service.ts`, `connector-mutations.ts`, `connector-registry.ts`, `connector-setup-execution-service.ts`, `connector-setup-service.ts`, `channel-bridge.ts`, `openclaw-dispatch-adapter.ts`

#### Capability/Skill 能力与技能（4）
`capability-registry.ts`, `skills.ts`, `skill-binding-proposal-service.ts`, `skill-binding-service.ts`

#### Memory 记忆（4）
`memory-service.ts`, `memory-mutations.ts`, `memory-policy-service.ts`, `chat-memory-service.ts`

#### Harness 评估（6）
`harness-eval.ts`, `harness-llm.ts`, `harness-proposal-rollback-service.ts`, `harness-proposal-service.ts`, `harness-snapshot.ts`, `agent-harness-service.ts`

#### Agent 智能体（9）
`agent-execute-service.ts`, `agent-governance-service.ts`, `agent-log.ts`, `agent-mutations.ts`, `agent-serializer.ts`, `agent-wizard-service.ts`, `agents-md.ts`, `brain.ts`, `intent-service.ts`

#### Execution 执行（10）
`execution-event-ingest-service.ts`, `execution-proposal-dispatch-service.ts`, `execution-proposal-policy.ts`, `execution-proposal-service.ts`, `execution-summary-service.ts`, `execution-summary-store.ts`, `workflow-execute-service.ts`, `workflow-run-completion-service.ts`, `workflow-run-resolver.ts`, `workflow-run-starter.ts`

#### Answer 回答组合（6）
`answer-composition-service.ts`, `answer-evidence-service.ts`, `answer-execution-projection-service.ts`, `answer-persistence.ts`, `answer-quality-evaluator.ts`, `answer-template-resolver.ts`

#### Artifact 制品（1）
`artifact-service.ts`

#### Delivery 交付（4）
`delivery-evaluation-service.ts`, `delivery-plan-service.ts`, `delivery-report-detector.ts`, `delivery-rollback-service.ts`

#### Rollback 回滚（2）
`rollback.ts`, `manual-rollback-service.ts`

#### Receipt 回执（3）
`action-receipt-ingest-service.ts`, `action-receipt-service.ts`, `receipt-store.ts`

#### Runtime/Lease 运行时（3）
`runtime-incident-scheduler.ts`, `prisma-incident-repository.ts`, `prisma-lease-store.ts`

#### Industry 行业包（5）
`industry-health.ts`, `industry-intel-service.ts`, `industry-pack-loader.ts`, `research-profile-governance.ts`, `research-profile-pack-source.ts`

#### LLM/AI 安全（12）
`llm-output-guard.ts`, `llm-provider.ts`, `model-router.ts`, `chat-cognitive-service.ts`, `chat-connector-service.ts`, `hermes-suggestions.ts`, `proposal-engine.ts`, `reasoning-trace.ts`, `output-guard.ts`, `confidential-output-filter.ts`, `confidential-prompt.ts`, `guardrail.ts`

#### Security/Auth 安全（9）
`browser-cookie-crypto.ts`, `crypto.ts`, `internal-auth.ts`, `browser-screencast-server.ts`, `check-automation-gate.ts`, `policy-snapshot-service.ts`, `governance-timers.ts`, `budget-usage.ts`, `webhook-alarm-dispatcher.ts`

#### 外贸/邮件（3）
`quotation-service.ts`, `email-template-service.ts`, `mail-service.ts`

#### Search 搜索（1）
`search-cost-tracker.ts`

#### Session/Workspace（5）
`session-migration-adapter.ts`, `settings-service.ts`, `workspace-member-service.ts`, `workspace-session.ts`, `credit-service.ts`

#### 通用工具（11）
`api-handler.ts`, `api-response.ts`, `boundary.ts`, `contract-versions.ts`, `exceptions.ts`, `extract-file-text.ts`, `file-upload-service.ts`, `feedback-service.ts`, `evidence-helpers.ts`, `validators.ts`, `tool-registry.ts`

### 5.3 子目录模块（19 个）

| 子目录 | 主要内容 |
|---|---|
| `adapters/` | hermes/openclaw/dashboard 适配器（client、mcp-client、execution-bus、event-emitter） |
| `agent-runtime/` | agent-runner、heartbeat-scheduler、skill-executor |
| `agents/` | workflow-generator |
| `ai-safety/` | auto-approve-policy、risk-assessor |
| `browser/` | ai-bridge |
| `chat/` | automation-extractor |
| `config/` | adapter-config |
| `connectors/` | email/（imap、smtp、sync）、github-connector、http-connector、code-executor-connector、openclaw-gateway-connector |
| `context-security/` | broker/context-broker、capsule-store、circuit-breaker、exfiltration-detector、prompt-injection-detector、output-dlp-gate、emergency-circuit-breaker、daily-leak-scanner、governance-kpi-collector、policy-version-manager、restricted-blocklist、audit-recorder |
| `harness/` | eval-window、harness-rollback、harness-spec-generator、metrics、orchestrator、report-builder |
| `invite/` | activate-campaign、budget-guard、email-consumer、email-outbox-claim、onboarding-consumer、onboarding-workflow、outbox-claim、recipient-crypto、redeem、reject-campaign、requires-owner-approval、revoke-binding、scenario-onboarding、scenario-token-guard、scenario-validator、sweep-expiry、token-hash |
| `memory/` | agent-memory-service |
| `runtime/` | mock-heartbeat-emitter、process-metrics、runtime-events-emitter |
| `runtime-pool/` | factory、prisma-audit-log-writer |
| `sandbox/` | server |
| `scheduler/` | automation-templates、cron-utils、user-cron-runner |
| `search/` | captcha-handoff-impl、chat-search-bridge、connector-data-source、deep-research-engine、execute-search-task、multi-search-engine、research-projection-builder、search-cache、social-connector、social-media-fetcher、topic-classifier |
| `sessions/` | sessions-service |
| `workflow/` | dag-engine、dag-runner、dag-types、data-write-executor、evaluation-report-store、research-llm、research-orchestrator、research-report-persist、runtime-engine、scheduler、skill-executor、subworkflow-executor、utils/topo-sort |

### 5.4 关键服务核心导出

#### `audit.ts`
- `type TriggeredBy = "user" | "system" | "cron" | "ai_agent"`
- `type AuditStatus = "pending" | "success" | "failed"`
- `writeAuditLog(input)`, `createAuditEntry`, `updateAuditEntry`, `actorFromSession()`
- 设计：审计非致命（写失败不阻塞主流程）、预记录 + 后更新两阶段模式

#### `approval.ts`
- `const PROPOSAL_APPROVAL_EXPIRY_MS = 72 * 60 * 60 * 1000`（72 小时）
- `const HIGH_RISK_ACTION_APPROVAL_EXPIRY_MS = 24 * 60 * 60 * 1000`（24 小时）
- `class ApprovalConfirmationRequiredError`
- `createApprovalCheckpoint`, `decideApprovalCheckpoint`
- 设计：依赖注入（`ApprovalDeps`）、L3/L4 二次确认门禁、AI 安全自动审批钩子

#### `orchestrator.ts`
- `const DEFAULT_SESSION_TIMEOUT_MS = 15 * 60 * 1000`（15 分钟）
- `const MAX_SUB_AGENTS = 8`
- `const SUB_AGENT_TASK_TIMEOUT_MS = 5 * 60 * 1000`（5 分钟）
- `const MAX_TASK_RETRIES = 2`
- `writeOrchestratorExecutionEvent(input)` — 每个 AuditLog 同步写入 ExecutionEvent

#### `project-context-service.ts`
- `const L4_AUTOMATION_LEVEL = "L4"`
- `const PROJECT_SKILL_BINDING_APPROVAL_EXPIRY_MS = 24 * 60 * 60 * 1000`
- `getProjectContext(projectId, workspaceId)` — 治理对象 CRUD 主入口
- 设计：4 个治理对象（ProjectInstruction/FileRecord/ProjectSkillBinding/ProjectPriorityLink）、SQL 层过滤 workspaceId、自动过滤软删除

#### `canary.ts`
- 阈值全部派生自 `@hermesclaw/hermes-kernel` 的 `DEFAULT_CANARY_THRESHOLDS`
- `const DEFAULT_TRAFFIC_PERCENT = 10`
- 错误类：`CanaryNotFoundError`, `CanaryAlreadyExistsError`, `CanaryInvalidStateError`, `ProposalNotApprovedError`

#### `capability-registry.ts`
- `const HEALTH_SUCCESS_RATE_HEALTHY = 0.95`（≥95% healthy）
- `const HEALTH_SUCCESS_RATE_DEGRADED = 0.80`（≥80% degraded）
- `const HEALTH_CHECK_WINDOW_MS = 24 * 60 * 60 * 1000`（24h 滚动）
- 错误类：`CapabilityNotFoundError`, `CapabilityAlreadyRegisteredError`, `CapabilityYankedError`, `InvalidVersionError`
- 设计：依赖注入（`RegistryDeps`）、`registerCapability` / `deprecateCapability` / `reactivateCapability`

#### `industry-pack-loader.ts`
- `const MAX_DEPENDENCY_DEPTH = 5`（防循环依赖）
- `const INSTALLATION_TIMEOUT_MS = 5 * 60 * 1000`（5 分钟超时）
- 错误类：`PackManifestInvalidError`, `PackAlreadyInstalledError`, `PackDependencyNotMetError`, `PackInstallationNotFoundError`, `PackCoreVersionIncompatibleError`
- 设计：依赖注入（`PackLoaderDeps`）、调用 SDK 的 `validateManifest`、异常回滚走 `deprecateCapability`（禁止物理删除）

---

## 6. API 路由

### 6.1 路由规模

| 维度 | 数量 |
|------|------|
| `route.ts` 文件总数 | **~344** |
| 顶层目录数 | **68** |
| Cron 定时任务 | **14** |

### 6.2 顶层路由分类（68 类）

| 功能类别 | 顶层目录 | route.ts 数量 |
|---|---|---|
| Agents | `agents/`, `agent/`, `agents-md/` | ~18 |
| Approvals | `approvals/`, `runtime/approvals/` | 5 |
| Audit | `audit/`, `v1/audit/` | 4 |
| Auth | `auth/` | 7 |
| Billing | `billing/` | 7 |
| Brain | `brain/` | 31 |
| Browser | `browser/` | 6 |
| Capabilities | `capabilities/` | 6 |
| Chat | `chat/` | 1 |
| Circuit Breaker | `circuit-breaker/` | 1 |
| Connectors | `connectors/` | 13 |
| Conversations | `conversations/` | 7 |
| Cron | `cron/` | 14 |
| Dashboard | `dashboard/` | 5 |
| Devices | `devices/` | 2 |
| Email Templates | `email-templates/` | 2 |
| Execution Events/Proposals | `execution-events/`, `execution-proposals/` | 6 |
| Feedback | `feedback/` | 2 |
| Files | `files/`, `fetch-meta/` | 5 |
| Foreign Trade | `foreign-trade/` | 3 |
| Governance | `governance/` | 15 |
| Harness | `harness/` | 12 |
| Health | `health/` | 1 |
| Hermes | `hermes/` | 5 |
| Industry | `industry-intelligence/`, `industry-packs/` | 12 |
| Inquiries | `inquiries/` | 2 |
| Intelligence | `intelligence/` | 2 |
| Internal | `internal/openclaw/` | 2 |
| Maintenance | `maintenance/` | 1 |
| Memory | `memory/` | 7 |
| Metrics | `metrics/` | 1 |
| Models | `models/` | 1 |
| OpenClaw | `openclaw/` | 13 |
| Orchestration | `orchestration/` | 7 |
| Projects | `projects/` | 15 |
| Quotations | `quotations/` | 2 |
| Reasoning Traces | `reasoning-traces/` | 2 |
| Receipts | `receipts/`, `action-receipts/` | 3 |
| Recent | `recent/` | 1 |
| Reports | `reports/` | 2 |
| Research | `research/` | 2 |
| Rewards | `rewards/` | 3 |
| Rollbacks | `rollbacks/` | 3 |
| Runtime | `runtime/`（instances/incidents/leases/approvals） | 8 |
| Schedules | `schedules/` | 6 |
| Search | `search/` | 11 |
| Sessions | `sessions/` | 3 |
| Settings | `settings/` | 6 |
| Skill Drafts | `skill-drafts/` | 3 |
| Skills | `skills/` | 7 |
| Supermemory | `supermemory/` | 1 |
| Tasks | `tasks/` | 3 |
| Tools | `tools/` | 3 |
| V1 (Legacy) | `v1/` | 12 |
| Workflow Runs/Workflows | `workflow-runs/`, `workflows/` | 13 |
| Workspace | `workspace/`, `workspaces/` | 4 |

### 6.3 Cron 定时任务（14 个）

| 路由 | 用途 |
|---|---|
| `cron/canary-eval/route.ts` | 灰度评估巡检（每 5 分钟） |
| `cron/capability-health/route.ts` | 能力健康度检查（每小时） |
| `cron/evaluation/route.ts` | 通用评估巡检 |
| `cron/expire-approvals/route.ts` | 审批超时过期处理 |
| `cron/expire-leases/route.ts` | 租约超时过期处理 |
| `cron/intel-heartbeat/route.ts` | 行业情报心跳采集 |
| `cron/invite-email-outbox/route.ts` | 邀请邮件 outbox 投递 |
| `cron/invite-onboarding-outbox/route.ts` | 邀请 onboarding outbox 派发 |
| `cron/invite-sweep-expiry/route.ts` | 邀请过期清理 |
| `cron/memory-consolidation/route.ts` | 记忆合并/巩固 |
| `cron/session-dualwrite-check/route.ts` | Session 双写一致性校验 |
| `cron/tavily-quota-check/route.ts` | Tavily 搜索 API 配额检查 |
| `cron/user-cron-tick/route.ts` | 用户自定义 cron 触发器 tick |
| `cron/workflow-timeout/route.ts` | 工作流超时检测与补偿 |

### 6.4 路由规范

参见 [apps/web/src/app/api/ROUTE_CONVENTION.md](apps/web/src/app/api/ROUTE_CONVENTION.md)：
- **≤40 行/薄门卫原则**: route.ts 仅做参数校验、调用 service、返回响应
- **禁止业务逻辑**: 业务逻辑必须下沉到 `lib/server/`
- **CRON_SECRET 认证**: 所有 cron 路由使用 `CRON_SECRET` 环境变量认证

---

## 7. 前端架构

### 7.1 状态管理（Zustand v5.0.14，12 个 store）

> 所有 store 通过 `create()` 工厂函数创建，未使用 Redux/Jotai 等其他状态库。`stores/index.ts` 严格遵循"三域原则"，仅导出 `useSessionStore`、`useAgentConfigStore`、`useSessionContextStore` 三个核心 store。

| # | 文件 | Hook 名 | 职责 |
|---|------|---------|------|
| 1 | `agent-config-store.ts` | `useAgentConfigStore` | 智能体模板配置（三域之一） |
| 2 | `agent-store.ts` | `useAgentStore` | 智能体列表管理（含 filter） |
| 3 | `connector-store.ts` | `useConnectorStore` | 连接器状态 |
| 4 | `industry-intel-store.ts` | `useIndustryIntelStore` | 行业情报中心（含 SSE、心跳、告警） |
| 5 | `project-store.ts` | `useProjectStore` | 项目空间管理 |
| 6 | `session-context-store.ts` | `useSessionContextStore` | 跨域桥接（三域之一） |
| 7 | `session-store.ts` | `useSessionStore` | 会话消息与执行事件流（三域之一） |
| 8 | `skill-store.ts` | `useSkillStore` + `useSkillEventBridge` | 技能库（含自动失效广播） |
| 9 | `trade-store.ts` | `useTradeStore` | 外贸模块（询盘/情报/报价/提案） |
| 10 | `ui-store.ts` | `useUiStore` | 全局 UI 交互态（侧边栏/通知/新话题） |
| 11 | `workflow-execution-store.ts` | `useWorkflowExecutionStore` | 工作流执行态 |
| 12 | `index.ts` | — | 中心导出（仅 3 个核心 store） |

### 7.2 自定义 Hooks（65+ 个）

共 **65+ 个 .ts/.tsx 文件**（含 15 个测试文件）。按功能分类：

#### 对话与执行（10+）
`useChat.ts`, `use-conversation-answer-runtime.ts`, `use-conversation-projection.ts`, `use-answer-execution-proposal.ts`, `use-answer-runtime-stream.ts`, `use-execution-proposal.ts`, `use-execution-proposal-stream.ts`, `use-task-execution.ts`, `use-tasks.ts`, `use-workflow-chat-bridge.ts`

#### 搜索与浏览器（8+）
`useSearchStatus.ts`, `use-search-run.ts`, `use-live-browser-panel.ts`, `use-live-browser-session-store.ts`, `use-open-live-browser.ts`, `use-intel-snapshot.ts`, `use-intel-stream.ts`, `use-sandbox-submit.ts`

#### 智能体与技能（6+）
`use-agent-heartbeat.ts`, `use-foreign-trade-capabilities.ts`, `use-evolution-proposals.ts`, `use-model-preference.ts`, `use-model-routing.ts`, `use-memory-policy.ts`

#### 工作区与用户（5+）
`use-user.ts`, `use-workspace.ts`, `use-workspace-role.ts`, `use-recent-conversations.ts`, `use-recent-records.ts`

#### 运行时审批（5+）
`use-runtime-approvals.ts` (含 5 个 hook: `useCapabilityStatus`, `useRuntimeInstances`, `useRuntimeApprovals`, `useAuditTrace`, `useRuntimeApprovalActions`), `use-runtime-instances-sse.ts`

#### 仪表盘与报告（4+）
`use-dashboard-stats.ts`, `use-reports.ts`, `use-activity-feed.ts`, `use-exchange-rates.ts`, `use-intelligence.ts`, `use-knowledge-graph.ts`

#### 通用工具（10+）
`use-clipboard.ts`, `use-container-size.ts`, `use-mounted.ts`, `use-reduced-motion.ts`, `use-smart-position.ts`, `use-brain-fetch.ts`, `use-link-verification.ts`, `use-artifact-preview-grant.ts`, `use-action-receipts.ts`, `use-silence-alerts.ts`, `use-mobile-checkin.ts`, `use-schedule-summary.ts`

#### 可视化（1）
`use-nebula-render.ts` — Three.js 3D + D3 2D 降级（500 节点上限）

### 7.3 组件目录结构

| 子目录 | 顶层文件数 | 说明 |
|---|---|---|
| `ui/` | **25** | shadcn/ui 基础组件（alert-dialog/badge/button/card/checkbox/dialog/dropdown-menu/input/select/table/tabs/tooltip 等） |
| `common/` | **24** | 通用业务组件（PageTransition/markdown-renderer/streamdown-renderer/empty-state/status-badge/risk-badge/automation-badge/thinking-block/upgrade-toast 等） |
| `conversation/` | 2 + `answer/`(21) + `execution/`(14) | 对话域（37 .tsx + 2 .ts 工具），分 answer/execution 两子域 |
| `pages/new/` | **29** | 核心对话/搜索/执行面板（含 `research-report-card-v2/` 11 文件） |
| `pages/` | 8 顶层 + 子目录 | panel-1~5、command-ticker、brain/、files/、recent/、settings/ |
| `layout/` | **13** | 布局组件（app-shell/TopBar/sidebar/workspace-sidebar/intel-banner/keyboard-shortcuts 等） |
| `marketing/` | 7 | 营销页区块（Hero/CTA/Governance 等） |
| `browser/` | 3 | live/screencast/vnc 三种浏览器面板 |
| `brain/` | agents/(6) + skills/(2) | Agent 详情/列表/徽章 + Skill 详情/创建 |
| `workspace/` | 4 | AgentConfigDrawer/ApprovalCheckpoint/ModelSelectorInline/WorkspaceSidebar |
| `agents/` | 1 | `AgentCreationWizard.tsx` |
| `governance/` | 1 | `GovernanceEvidencePanel.tsx` |
| `m8/` | 1 | `AuditTracePanel.tsx` |
| `feedback/` | 1 | `feedback-dialog.tsx` |
| `search/` | 2 | deep-research-progress、search-result-card |
| `__tests__/` | 3 | 顶层组件测试 |
| 根目录 | 1 | `command-palette.tsx` |

### 7.4 App Router 路由结构

#### Route Groups（3 个）
| Route Group | 内容 |
|---|---|
| `(auth)/` | `layout.tsx` + 4 页面: forgot-password/login/onboarding/register |
| `(marketing)/` | `layout.tsx` + 根 `page.tsx`（营销首页） |
| `(workspace)/` | `layout.tsx` + `error.tsx` + `loading.tsx` + 26 个子路由 |

#### Layout 层级（15 个 layout.tsx）
```
app/layout.tsx                              [根布局]
├── app/(auth)/layout.tsx                   [认证组]
├── app/(marketing)/layout.tsx              [营销组]
├── app/(workspace)/layout.tsx              [工作区组]
│   ├── app/(workspace)/dashboard/layout.tsx
│   ├── app/(workspace)/files/layout.tsx
│   ├── app/(workspace)/foreign-trade/layout.tsx
│   ├── app/(workspace)/knowledge/layout.tsx
│   ├── app/(workspace)/projects/layout.tsx
│   │   └── app/(workspace)/projects/[id]/layout.tsx
│   └── app/(workspace)/settings/layout.tsx
├── app/brain/layout.tsx                    [Brain 模块]
├── app/mobile/layout.tsx                   [移动端]
└── app/workspace/layout.tsx                [独立 workspace]
    └── app/workspace/chat/layout.tsx
```

#### 关键页面路由（顶层 + workspace）
- **顶层**: `admin/feedback`, `billing/`, `brain/`（含 12 子页: agents/skills/memory/long-memory/mid-memory/short-memory/memory-search/supermemory/skill-drafts/connectors/kpi/knowledge）, `invite/[code]`, `invite/redeem`, `mobile/`（approvals/notifications/tasks）, `reset-password`, `rewards`, `workspace/`（chat/research/runs/sessions/agents）
- **(workspace)组**: `approvals/`, `dashboard/`, `files/`, `foreign-trade/`（含 schedules）, `industry-intelligence/`, `industry-packs/`, `invite-campaigns/`, `invite-onboarding/`, `knowledge/`（含 media/image/video/voice）, `projects/`（含 [id]）, `recent/`, `settings/`（含 19 子页: agents/api-keys/audit/automation/billing/capabilities/channels/devices/harness/incidents/industry-packs/mcp-servers/models/preferences/profile/runtime/secrets/security/system/team）, `workspace/automations/`

### 7.5 Lib 工具层（28 个 .ts 文件，排除 server/）

| 文件 | 功能 |
|------|------|
| `auth.ts` | NextAuth v5 (beta.31) 认证配置中心 |
| `auth-secret.ts` | 认证密钥管理 |
| `prisma.ts` | Prisma Client 单例（双适配器: better-sqlite3 + pg） |
| `api-client.ts` | 前端统一 API 客户端（被多个 store 依赖） |
| `api-utils.ts` | API 工具函数 |
| `utils.ts` | 通用工具（含 `cn()` 类名合并） |
| `logger.ts` | 日志（带 PII redact） |
| `env.ts` | 类型安全环境变量访问 |
| `kernel-client.ts` | Hermes Kernel 客户端 |
| `anthropic.ts` | Anthropic SDK 封装 |
| `sse-parser.ts` | 自研 SSE 解析器 |
| `rate-limit.ts` | 限流 |
| `system-prompts.ts` | 系统 prompt |
| `workflow-system-prompt-factory.ts` | 工作流系统 prompt 工厂 |
| `search-chat-handoff.ts` | 搜索-聊天交接 |
| `streaming-constants.ts` | 流式常量 |
| `extract-thinking-blocks.ts` | 思考块提取 |
| `normalize-markdown.ts` | Markdown 规范化 |
| `strip-research-markers.ts` | 研究标记剥离 |
| `agent-utils.ts` | 智能体工具 |
| `country-utils.ts` | 国家工具 |
| `date-utils.ts` | 日期工具 |
| `diff-utils.ts` | 差异对比 |
| `workspace.ts` | 工作区工具 |
| `workspace-roles.ts` | 工作区角色 |
| `workspace-route-prewarm.ts` | 路由预热 |
| `answer-runtime-gate.ts` | Answer Runtime 门禁 |
| `error-reporter.ts` | 错误上报 |

**子目录**: `api/`（brain/workspace 辅助）、`browser/`（open-live-session）、`client/`（answer-stream-adapter/event-bus）、`industry-pack-sdk/`（前端 SDK 封装）、`models/`（openai-compat/registry/types 模型注册表）

---

## 8. 关键类与函数

### 8.1 契约层（`packages/event-contracts/`）

```typescript
// shared.ts
export const CONTRACT_VERSION = "1.0.0";
export type AutomationLevel = "L1" | "L2" | "L3" | "L4";
export type RiskLevel = "low" | "medium" | "high" | "critical";
export type ExecutionStatus = "pending" | "running" | "success" | "failed" | "cancelled";

// task-envelope.ts
export function createTaskEnvelope(input: TaskEnvelopeInput): TaskEnvelope;

// action-receipt.ts
export function generateReceiptHash(receipt: ActionReceipt): string; // SHA-256
export function isHighRiskWithoutReceipt(receipt: ActionReceipt): boolean;

// human-approval-checkpoint.ts
export const ApprovalTriggerReason = {
  RISK_LEVEL_HIGH: "risk.level.high",
  RISK_LEVEL_CRITICAL: "risk.level.critical",
  AUTOMATION_LEVEL_L3_L4: "automation.level.l3_l4",
  IRREVERSIBLE_ACTION: "irreversible.action",
  EVAL_PROPOSAL_GENERATED: "eval.proposal.generated",
  CANARY_ACTIVATION: "canary.activation",
  MANUAL_ESCALATION: "manual.escalation",
  PLAN_DELIVERY_PROPOSED: "plan.delivery.proposed",
  SKILL_BINDING_L4_APPROVAL: "skill.binding.l4_approval",
  SKILL_DRAFT_REVIEW: "skill.draft.review",
  MEMORY_POLICY_CHANGE: "memory.policy.change",
  EVAL_WINDOW_ADAPTIVE: "eval.window.adaptive",
} as const; // 12 枚举值

// harness-proposal.ts
export const ProposalTriggerReason = {
  CRON_EVALUATION: "cron.evaluation",
  EVAL_ENGINE_SIGNAL: "eval.engine.signal",
  RESEARCH_EVALUATOR: "research.evaluator",
  MANUAL_SUBMIT: "manual.submit",
  API_EXPLICIT: "api.explicit",
  SKILL_BINDING_MANUAL: "skill.binding.manual",
  CONNECTOR_BINDING_MANUAL: "connector.binding.manual",
  EVAL_WINDOW_ADAPTIVE: "eval.window.adaptive",
} as const; // 8 枚举值

// runtime-pool.ts
export const RUNTIME_POOL_CONTRACT_VERSION = "1.0.0";
export type LeaseMode = "exclusive" | "shared";
```

### 8.2 Hermes Kernel（`packages/hermes-kernel/`）

```typescript
// harness/index.ts
export const DEFAULT_CANARY_THRESHOLDS = {
  successRatePromote: number,
  errorRatePromote: number,
  errorRateRollback: number,
  observationWindowMs: number,
}; // Canary 评估唯一阈值源

// orchestration/dag-engine.ts
export class DAGEngine { ... } // DAG 工作流引擎
export class IntentParser { ... } // 意图解析

// policy/boundary-enforcer.ts
export class BoundaryEnforcer { ... } // 三域边界强制

// memory/crud.ts
export class MemoryCRUD { ... } // 记忆 CRUD
```

### 8.3 后端关键服务（`apps/web/src/lib/server/`）

```typescript
// audit.ts
export type TriggeredBy = "user" | "system" | "cron" | "ai_agent";
export type AuditStatus = "pending" | "success" | "failed";
export async function writeAuditLog(input: WriteAuditLogInput): Promise<void>;
export async function createAuditEntry(input): Promise<string>;
export async function updateAuditEntry(id, status, detail?): Promise<void>;

// approval.ts
export const PROPOSAL_APPROVAL_EXPIRY_MS = 72 * 60 * 60 * 1000;
export const HIGH_RISK_ACTION_APPROVAL_EXPIRY_MS = 24 * 60 * 60 * 1000;
export class ApprovalConfirmationRequiredError extends Error {}
export async function createApprovalCheckpoint(input, deps?): Promise<ApprovalCheckpoint>;
export async function decideApprovalCheckpoint(id, decision, deps?): Promise<void>;

// orchestrator.ts
export const ORCHESTRATOR_CONTRACT_VERSION = ...;
export const DEFAULT_SESSION_TIMEOUT_MS = 15 * 60 * 1000;
export const MAX_SUB_AGENTS = 8;

// canary.ts
// 阈值全部派生自 DEFAULT_CANARY_THRESHOLDS
export class CanaryNotFoundError extends Error {}
export class CanaryAlreadyExistsError extends Error {}
export class CanaryInvalidStateError extends Error {}
export class ProposalNotApprovedError extends Error {}

// capability-registry.ts
export const CAPABILITY_REGISTRY_CONTRACT_VERSION = ...;
export async function registerCapability(input, deps?): Promise<CapabilityVersion>;
export async function deprecateCapability(id, deps?): Promise<void>;
export async function reactivateCapability(id, deps?): Promise<void>;

// industry-pack-loader.ts
export const PACK_LOADER_CONTRACT_VERSION = ...;
export const MAX_DEPENDENCY_DEPTH = 5;
export async function installPack(manifestPath, deps?): Promise<IndustryPackInstallation>;
export async function uninstallPack(packId, deps?): Promise<void>;

// project-context-service.ts
export async function getProjectContext(projectId, workspaceId): Promise<ProjectContext>;
export async function addProjectSkillBinding(...): Promise<ProjectSkillBinding>;
export async function approveProjectSkillBinding(...): Promise<void>;
export async function rejectProjectSkillBinding(...): Promise<void>;

// check-automation-gate.ts
export async function checkAutomationGate(input: {
  automationLevel: AutomationLevel;
  riskLevel: RiskLevel;
  ...
}): Promise<{ allowed: boolean; needsConfirmation: boolean; needsApproval: boolean; }>;
```

### 8.4 前端关键 store

```typescript
// stores/session-store.ts (三域之一)
export const useSessionStore = create<SessionStore>((set, get) => ({
  sessionId, messages: ChatMessage[], executionEvents: ExecutionEvent[],
  isStreaming, eventStreamStatus,
  setSession, appendEvent, setEventStreamStatus, reset,
}));

// stores/agent-config-store.ts (三域之一)
export const useAgentConfigStore = create<AgentConfigStore>((set) => ({
  availableAgents, selectedAgentId, loading, error,
  selectAgent, loadAgents, patchNewAgent,
}));

// stores/session-context-store.ts (三域之一)
export const useSessionContextStore = create<SessionContextStore>((set) => ({
  context, loading, error,
  initSession, clearSession,
}));

// stores/ui-store.ts
export const useUiStore = create<UiStore>((set) => ({
  sidebarCollapsed, mobileSidebarOpen, commandPaletteOpen,
  notifications: Notification[], upgradeProposalCount,
  newTopicInput, newTopicModelId, newTopicAttachments,
  agentExecutionStates,
  // ... 20+ actions
}));
```

---

## 9. 依赖关系图

### 9.1 包间依赖

```
                    ┌──────────────────┐
                    │  event-contracts │ (零依赖，仅 zod)
                    └────────┬─────────┘
                             │
        ┌────────────────────┼────────────────────┐
        │                    │                    │
        ▼                    ▼                    ▼
┌───────────────┐  ┌──────────────────┐  ┌──────────────────┐
│ hermes-kernel │  │ hermes-runtime-  │  │ industry-pack-sdk│
│               │  │ pool             │  │ (private:false)  │
└───────┬───────┘  └──────────────────┘  └──────────────────┘
        │                    
        │           ┌──────────────────┐
        │           │ openclaw-adapter │ (v0.2.0, +playwright-core)
        │           └────────┬─────────┘
        │                    │
        └──────────┬─────────┘
                   │
                   ▼
           ┌──────────────┐
           │   apps/web   │ (消费所有包)
           └──────────────┘

┌──────────────────┐
│  shared-types    │ (零依赖，独立)
└──────────────────┘
```

### 9.2 apps/web 关键依赖

#### 框架与状态
- `next`: 16.2.7, `react`: 19.2.4, `next-auth`: 5.0.0-beta.31
- `zustand`: ^5.0.14, `@tanstack/react-query`: ^5.101.0
- `react-hook-form`: ^7.80.0 + `@hookform/resolvers`: ^5.4.0

#### UI
- `shadcn`: ^4.10.0, `tailwind-merge`: ^3.6.0, `class-variance-authority`: ^0.7.1
- `lucide-react`: ^1.17.0, `framer-motion`: ^12.40.0, `cmdk`: ^1.1.1, `sonner`: ^2.0.7
- `@base-ui/react`: ^1.5.0, `react-resizable-panels`: ^4.12.2

#### Markdown 与内容
- `react-markdown`: ^10.1.0, `remark-gfm`/`remark-math`, `rehype-highlight`/`rehype-katex`
- `streamdown`: ^2.5.0 + `@streamdown/cjk`/`code`/`math`
- `highlight.js`: ^11.11.1, `katex`: ^0.17.0

#### 数据库
- `prisma`: ^7.8.0, `@prisma/client`: ^7.8.0
- `@prisma/adapter-better-sqlite3`: ^7.8.0 (开发)
- `@prisma/adapter-pg`: ^7.8.0 (生产)
- `@auth/prisma-adapter`: ^2.11.2, `better-sqlite3`: ^12.10.0, `pg`: ^8.22.0

#### AI/LLM
- `@anthropic-ai/sdk`: ^0.101.0, `ai`: ^6.0.197

#### 邮件与文件
- `nodemailer`: ^9.0.3, `imapflow`: ^1.4.0
- `mammoth`: ^1.12.0 (Word), `pdf-parse`: ^2.4.5, `xlsx`: ^0.18.5

#### 可视化
- `recharts`: ^3.8.1, `three`: ^0.184.0, `@novnc/novnc`: ^1.7.0

#### 内部包（workspace:*）
- `@hermesclaw/event-contracts`, `@hermesclaw/hermes-kernel`, `@hermesclaw/hermes-runtime-pool`, `@hermesclaw/industry-pack-sdk`, `@hermesclaw/openclaw-adapter`, `@hermesclaw/shared-types`

#### 其他
- `bcryptjs`: ^3.0.3, `@marsidev/react-turnstile`: ^1.5.3, `ws`: ^8.21.1, `yaml`: ^2.9.0, `zod`: ^4.4.3

### 9.3 数据流依赖

```
用户操作 (React Component)
    ↓
Zustand Store (12 个)
    ↓
api-client.ts (前端统一 API 客户端)
    ↓
Next.js API Route (~344 个, 薄门卫)
    ↓
lib/server/ Service (127 顶层 + 19 子目录)
    ↓
Prisma ORM (111 models) + event-contracts (Zod 校验)
    ↓
PostgreSQL / SQLite
```

---

## 10. 项目运行方式

### 10.1 环境准备

**前置要求**:
- Node.js (推荐 20+)
- pnpm 11.5.2
- PostgreSQL（生产）或 better-sqlite3（开发）

**环境变量**（关键）:
- `DATABASE_URL` — PostgreSQL 连接串
- `AUTH_SECRET` — NextAuth 密钥
- `ADMIN_PASSWORD` — 管理员密码（**禁止在 seed.ts 中硬编码默认值**）
- `CRON_SECRET` — Cron 任务认证密钥
- `ANTHROPIC_API_KEY` / `MINIMAX_API_KEY` — LLM API Key
- `TAVILY_API_KEY` — 搜索 API Key

### 10.2 开发启动

```bash
# 1. 安装依赖
pnpm install

# 2. 复制环境变量模板
cp .env.example .env.local

# 3. 启动 PostgreSQL（开发环境使用 embedded-postgres）
cd apps/web && pnpm start-db

# 4. 生成 Prisma Client
pnpm db:generate

# 5. 运行数据库迁移
pnpm prisma migrate deploy

# 6. 执行种子脚本（可选）
pnpm tsx prisma/seed.ts

# 7. 启动开发服务器
pnpm dev                    # → http://localhost:3000

# 8. 同时启动沙盘服务（可选）
pnpm dev:all                # 同时启动 web + sandbox
```

### 10.3 常用命令

#### 开发
| 命令 | 说明 |
|------|------|
| `pnpm dev` | 启动开发服务器（Turbopack） |
| `pnpm dev:all` | 同时启动 web + sandbox |
| `pnpm dev:sandbox` | 仅启动沙盘服务 |
| `pnpm build` | 生产构建 |
| `pnpm lint` | ESLint 检查 |
| `pnpm exec tsc --noEmit` | TypeScript 类型检查 |

#### 数据库（位于 `apps/web/`）
| 命令 | 说明 |
|------|------|
| `pnpm db:generate` | 重新生成 Prisma Client |
| `pnpm start-db` | 启动 embedded-postgres |
| `pnpm stop-db` | 停止 embedded-postgres |
| `pnpm seed:logs` | 日志种子 |
| `pnpm seed:trade` | 外贸种子 |
| `pnpm seed:skills` | 技能种子 |
| `pnpm seed:tools` | 工具种子 |

#### 测试
| 命令 | 说明 |
|------|------|
| `pnpm test` | 运行所有测试 |
| `pnpm test:kernel` | 仅运行 hermes-kernel 测试 |
| `pnpm test:e2e` | E2E 测试（verbose） |
| `pnpm test:smoke` | 外贸冒烟测试 |
| `pnpm test:boundary` | 三域边界测试 |

#### 边界与契约
| 命令 | 说明 |
|------|------|
| `pnpm check:boundaries` | 三域边界检查（eslint packages） |
| `pnpm lint:domains` | 仅 lint packages 目录 |
| `pnpm contracts:check` (apps/web) | 契约使用检查 |

#### 代码审查导出
| 命令 | 说明 |
|------|------|
| `pnpm review:export` | 导出全部变更为单个 Markdown |
| `pnpm review:export:staged` | 仅导出已暂存的 |
| `pnpm review:export:since` | 相对 main 的全部 diff |

#### 性能
| 命令 | 说明 |
|------|------|
| `pnpm perf:baseline` | 性能基线 |
| `pnpm perf:report` | 性能报告 |

### 10.4 健康检查

```bash
curl http://localhost:3000/api/health   # 健康检查
```

### 10.5 生产部署

**Docker Compose**:
```bash
# 使用 docker/ 目录下的配置
docker-compose -f docker/docker-compose.yml up -d
```

**Vercel**: 直接连接 GitHub 仓库，自动识别 Next.js

**阿里云 ECS**: 使用 Docker Compose 部署

### 10.6 Turborepo 配置

`turbo.json` 使用新版 `tasks` 字段（非旧版 `pipeline`）:

```json
{
  "$schema": "https://turbo.build/schema.json",
  "tasks": {
    "build": { "dependsOn": ["^build"], "outputs": [".next/**", "dist/**"] },
    "dev":   { "cache": false, "persistent": true },
    "lint":  {},
    "test":  {}
  }
}
```

### 10.7 pnpm Workspace

`pnpm-workspace.yaml`:
```yaml
packages:
  - "apps/*"
  - "packages/*"
allowBuilds:
  '@embedded-postgres/darwin-x64': true
  '@prisma/engines': true
  # ... 11 个 allowBuilds 条目
```

---

## 附录

### A. 关键约定速查

| 约定 | 内容 |
|------|------|
| API 路由模式 | `/api/agents/[id]/[action]`（如 propose, harness） |
| 路由薄门卫 | ≤40 行，业务逻辑下沉到 `lib/server/` |
| 三域边界 | `pnpm check:boundaries` 通过 eslint 强制 |
| 软删除 | `ProjectSkillBinding`、`ProjectPriorityLink` 等使用 `deletedAt: null` 过滤 |
| 审计两阶段 | 操作前 `createAuditEntry`（pending）→ 操作后 `updateAuditEntry`（success/failed） |
| Canary 阈值 | 唯一源 `DEFAULT_CANARY_THRESHOLDS`，禁止 apps 侧硬编码 |
| 审批时效 | 提案 72h，高危动作 24h |
| `ApprovalTriggerReason` | 12 枚举值，禁止自由字符串 |
| `ProposalTriggerReason` | 8 枚举值，禁止自由字符串 |
| `withTraceStep` | 推理轨迹必须用此高阶函数，禁止直接调用 `addTraceStep` |
| `workflowRunId` 顶层字段 | 必须作为 `writeAuditLog` 顶层参数，禁止隐藏在 `contextSnapshot` |
| 连接器预执行审计 | 物理写操作前必须注册 `connector.execute` 预审计 |
| PostgreSQL 数据目录 | `/Users/Feng/.local/share/pgdata-v3` |
| Prisma 生成代码 | `src/generated/` 不入库，改 schema 后必须 `pnpm db:generate` |

### B. 技术债索引

详见 [TECH_DEBT.md](TECH_DEBT.md)，代码中用 `B14`、`B19` 等 ID 标记。

### C. 文档版本历史

| 版本 | 日期 | 说明 |
|------|------|------|
| V3.44.07-dev | 2026-07-28 | 基于 111 models / 41 migrations / 127 server .ts / ~344 API routes / 12 Zustand stores / 65+ hooks 实测核实 |
| V3.44.02-dev | 2026-07-10 | 早期版本（94 models / 20 migrations） |

---

> **说明**: 本文档基于 2026-07-28 仓库实际文件结构生成，所有数字均通过子代理实测核实。如发现与代码不一致，以代码为准。

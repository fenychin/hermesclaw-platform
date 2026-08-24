# HermesClaw Platform v3 — Code Wiki

> **代码基线**: V3.44.07-dev（AGENTS.md 治理版本） | **文档重制日期**: 2026-08-23
> **数据来源**: 全仓子代理实测扫描（prisma schema、lib/server、API routes、packages、industry-packs、docker/CI/vercel 配置逐项核实）
> **治理规则源**: [AGENTS.md](AGENTS.md)（最高工程宪法） | [README.md](README.md)（快速上手） | [CLAUDE.md](CLAUDE.md)（工程约束）

---

## 目录

1. [项目概述](#1-项目概述)
2. [系统架构](#2-系统架构)
3. [Monorepo 包组织](#3-monorepo-包组织)
4. [数据库模型](#4-数据库模型)
5. [后端服务层](#5-后端服务层)
6. [API 路由](#6-api-路由)
7. [前端架构](#7-前端架构)
8. [关键类与函数说明](#8-关键类与函数说明)
9. [依赖关系图](#9-依赖关系图)
10. [项目运行方式](#10-项目运行方式)
11. [附录](#11-附录)

---

## 1. 项目概述

### 1.1 项目定位

HermesClaw v3 是一个**多租户 AI Agent 平台**，采用"控制面 / 执行面分离"的操作系统式设计：

- **Hermes Control Kernel（控制内核）** — 负责意图理解、规划、记忆、编排、策略与治理，是"大脑"，不直接触碰物理世界。
- **OpenClaw Execution Runtime（执行运行时）** — 负责通道投递、连接器调用、浏览器/设备操控与事件回传，是"手脚"，不做决策。
- **Industry Pack Layer（行业插件层）** — 以声明式 manifest + 资产包形式注入行业知识（当前含外贸、跨行业情报中心两套）。
- **Hermes Runtime Pool（v3.43+ 壳层）** — 多租户生产化运行时池，管理 Runtime 实例租约、心跳与故障隔离。

两域之间**只通过 `@orrix/agent-os/event-contracts` 定义的 Zod 契约通信**（Contract-First），任何跨域直连都在 CI 的 domain-boundary 检查中被拦截。

### 1.2 核心数字速查（2026-08-23 实测）

| 维度 | 数量 | 备注 |
|------|------|------|
| Prisma Model | **148** | 较 2026-07 版 Wiki（111）新增约 37 个（知识中心/Growth/视频管线等域） |
| Prisma Enum | 7 | |
| 数据库迁移 | 41+ | 近期已调整为"基线 + 增量"迁移策略（见 §4.4） |
| 种子脚本 | 18 | 位于 `prisma/` 根目录 |
| API 路由文件 | **~421** | `apps/web/src/app/api/**/route.ts` |
| 后端服务层 .ts | **406** | `apps/web/src/lib/server/**`，25 个子目录 |
| Vercel Cron | **16 条** | `vercel.json`，region=hkg1，maxDuration 300s |
| Monorepo 包 | 2 | `packages/*`（agent-os 伞包 + shared-types 独立包） |
| 行业包 | 2 | `foreign-trade` v1.2.0、`industry-intelligence-v2` v2.0.0 |
| Zustand Store | 12 | `apps/web/src/stores/` |
| 前端 Hooks | 65+ | `apps/web/src/hooks/` |
| LLM 提供商 × 模型 | 7 × 11 | `src/config/models.ts` 注册表 |

### 1.3 技术栈总览

| 层 | 技术 |
|----|------|
| 框架 | Next.js 16.2.7（App Router + Turbopack）、React 19.2.4、TypeScript 5 |
| 状态 | Zustand ^5.0.14、TanStack Query ^5.101.0、react-hook-form |
| UI | Tailwind CSS v4、shadcn、framer-motion、cmdk、sonner、lucide-react |
| Markdown/渲染 | streamdown ^2.5.0（+ cjk/code/math 插件）、react-markdown、highlight.js、katex |
| ORM/DB | Prisma ^7.8.x；PostgreSQL（生产，@prisma/adapter-pg）/ better-sqlite3（开发适配器）；embedded-postgres（本地起库） |
| 认证 | Auth.js v5（next-auth 5.0.0-beta.31）、@auth/prisma-adapter |
| AI/LLM | @anthropic-ai/sdk、Vercel AI SDK 6（`ai`）、DeepSeek、MiniMax、Z.ai、Moonshot、Tavily |
| 可视化/3D | recharts、three、@novnc/novnc（VNC 接管） |
| 浏览器执行 | playwright-core、patchright、playwright-stealth（四级降级引擎） |
| 工程化 | pnpm 11.5.2 + Turborepo（tasks 字段）、ESLint、Vitest 4、Playwright Test |
| 部署 | Vercel（hkg1 + 16 cron）/ Docker Compose（ghcr.io 镜像流） |
| 辅助服务 | Python FastAPI research-service（深度研究，LangChain，端口 8100） |

---

## 2. 系统架构

### 2.1 三域架构总图

```
┌─────────────────────────────────────────────────────────────────────┐
│                        apps/web (Next.js)                           │
│  ┌───────────────┐   ┌──────────────────────────────────────────┐  │
│  │  前端 (React)  │──▶│  API Routes (~421, 薄门卫 ≤40 行)         │  │
│  └───────────────┘   └──────────────────┬───────────────────────┘  │
│                                         ▼                          │
│  ┌──────────────────────────────────────────────────────────────┐  │
│  │              lib/server/ 服务层 (406 .ts, 25 子目录)           │  │
│  └───────┬───────────────────────────────────────┬──────────────┘  │
└──────────┼───────────────────────────────────────┼─────────────────┘
           ▼                                       ▼
┌─────────────────────────┐    TaskEnvelope   ┌─────────────────────────┐
│  HERMES CONTROL KERNEL  │ ────────────────▶ │ OPENCLAW EXECUTION      │
│  @orrix/agent-os/kernel │                   │ RUNTIME                 │
│  · intent-parser        │ ◀──────────────── │ @orrix/agent-os/adapter  │
│  · dag-engine 编排       │  ExecutionEvent/  │ · browser 4 引擎降级     │
│  · policy/budget/memory │  ActionReceipt    │ · connectors/channel    │
│  · harness 治理闭环      │                   │ · executor/event-stream │
└───────────┬─────────────┘                   └───────────┬─────────────┘
            │        @orrix/agent-os/event-contracts         │
            │        （唯一跨域契约层, Zod 单源, 零依赖）      │
            ▼                                              ▼
┌─────────────────────────┐                   ┌─────────────────────────┐
│  INDUSTRY PACK LAYER    │                   │  HERMES RUNTIME POOL    │
│  industry-packs/*       │                   │ @orrix/agent-os/        │
│  foreign-trade v1.2.0   │                   │  runtime-pool           │
│  intel-center v2.0.0    │                   │  租约/心跳/故障隔离       │
│ (经 @orrix/agent-os/sdk │                   │  (多租户生产化壳层)      │
│   loader 安装激活)       │                   │                         │
└─────────────────────────┘                   └─────────────────────────┘

                    全部持久化 ▼ Prisma 148 models
              PostgreSQL(生产) / SQLite(开发)
```

### 2.2 Contract-First 运行时契约

所有跨域对象由 `@orrix/agent-os/event-contracts` 单源定义（`CONTRACT_VERSION = "1.0.0"`），核心契约：

| 契约 | 方向 | 最小字段集 |
|------|------|-----------|
| `TaskEnvelope` | Hermes → OpenClaw | taskId, workflowRunId, workspaceId, industryId, agentId, actionType, input, automationLevel, riskLevel, idempotencyKey, callbackTarget, policySnapshotVersion, version |
| `ExecutionEvent` | OpenClaw → Hermes | eventId, taskId, workflowRunId, runtimeId, eventType, status, timestamp, payload, connectorId?, deviceId?, receiptHash?, version |
| `ActionReceipt` | OpenClaw → 审计 | receiptId, traceId, taskId, workflowRunId, connectorId, outcome, executedAt, latencyMs, errorCode? |
| `ExecutionSummary` | OpenClaw → Hermes | summaryId, runId, finalStatus, totalSteps, succeededSteps, failedSteps, summary |
| `CapabilityRegistration` | 上行注册 | capabilityId, version(semver), capabilityType, descriptor |
| `ConnectorLease` | 内部租约 | leaseId, traceId, connectorId, approvalSnapshotId, policySnapshotVersion |
| `HumanApprovalCheckpoint` | 内部审批 | checkpointId, riskLevel, automationLevel, expiresAt, triggerReason(**12 枚举**) |
| `RuntimeLease` / `RuntimeIncident` | 内部 | 多租户 Runtime Pool 租约与事件 |
| `SupermemoryContract` | 设计中 | 0% 实现，仅设计契约（`SUPERMEMORY_VERSION`） |

幂等键约定：`idempotencyKey` 必须出现在 `TaskEnvelope` 顶层，执行侧据此去重。

### 2.3 Session 四层拆表（禁止合并单表）

| Session 类型 | 物理表 | 所属域 | 职责 |
|---|---|---|---|
| **UI Session** | 不落库 | 前端 | 仅前端投影，永不持久化 |
| **HermesCognitiveSession** | `hermes_cognitive_sessions` | Hermes | 认知上下文（意图/规划/记忆） |
| **OpenClawDeliverySession** | 同名表 | OpenClaw | 投递上下文（通道/设备状态） |
| **WorkflowSession** | 同名表 | Hermes 编排 | 业务级封装，串联认知与投递 |

跨域桥接只传 ID（见前端 `stores/session-context-store.ts`），禁止整对象透传。

### 2.4 Harness 自演化闭环

```
执行 → 反馈 → 评估(harness-eval: LLM+规则) → 提案(HarnessProposal,
        ProposalTriggerReason 8 枚举) → 审批(ApprovalCheckpoint,
        提案 72h / 高危动作 24h 时效) → Canary 灰度(24h,
        阈值唯一源 DEFAULT_CANARY_THRESHOLDS) → canary-eval Cron
        (每 5 分钟评估) → 晋级(promoteCanary) 或 回滚(rollback.ts)
```

**降级路径**：LLM 不可用时 proposal-engine 启用硬编码 Fallback Rule Engine，向 AuditLog 写 `proposal.generation.fallback`，降级提案的 automationLevel 上限为 L2。

### 2.5 自动化等级 × 风险等级策略矩阵

| riskLevel \ Level | L1 | L2 | L3 | L4 |
|-------------------|----|----|----|----|
| low | ✅ allowed | ✅ allowed | ✅ allowed | ⚠️ confirm |
| medium | ✅ allowed | ⚠️ confirm | 🔒 approval | 🚫 blocked |
| high | ⚠️ confirm | 🔒 approval | 🚫 blocked | 🚫 blocked |
| critical | 🔒 approval | 🚫 blocked | 🚫 blocked | 🚫 blocked |

- ✅ allowed：直接执行；⚠️ confirm：需人工确认；🔒 approval：需显式审批（`triggerReason` 必须为 12 枚举之一）；🚫 blocked：拒绝。
- 判定入口：`lib/server/policy/check-automation-gate.ts`。

### 2.6 认证与入口模型（无 Next.js Middleware）

> 项目中**不存在 `middleware.ts`**。请求拦截的唯一入口是 `apps/web/src/proxy.ts`。

| 认证层 | 实现 | 用途 |
|--------|------|------|
| Auth.js v5 | `lib/auth.ts` | 浏览器用户认证（JWT + OAuth） |
| Internal Auth | `lib/server/internal-auth.ts` | 服务间互调认证 |
| CRON Secret | `/api/cron/*/route.ts` | 定时任务认证（`CRON_SECRET`） |

`proxy.ts` 关键行为（实测）：

- **DEV 免认证三重条件**：`NODE_ENV !== 'production'` && 显式 bypass 开关 && 本地回环来源，三者同时满足才放行。
- **SKIP_PREFIXES**：`/_next`、`/api/auth`、`/api/health` 直接放行。
- **SYSTEM_ROUTES**（cron 等）：凭 `CRON_SECRET` 访问。
- **写方法保护**：POST/PUT/PATCH/DELETE 无 token 时返回 **401 JSON**（绝不重定向，避免前端拿到 HTML）。
- **CSP nonce 注入**：每请求生成 nonce 注入 Content-Security-Policy。

### 2.7 浏览器四级降级链

```
static fast path（纯 HTTP 抓取）
  → playwright-stealth（隐身 Playwright）
    → patchright（反检测强化版）
      → 人工接管（captcha-handoff / VNC 会话, noVNC 前端）
```

实现位于 `packages/agent-os/src/adapter/browser/engines/`（static/playwright-stealth/patchright 三引擎 + 反爬分类器），会话层由 `browser-runtime.ts`/`session-manager.ts` 统一调度，配套 `ssrf-guard.ts`、`proxy-router.ts` 安全设施。

### 2.8 双轨部署拓扑

| 轨道 | 说明 |
|------|------|
| **Vercel** | region=hkg1；16 条 cron（maxDuration 300s）；连接 GitHub 自动构建 |
| **Docker 自托管** | `ghcr.io/fenychin/hermesclaw-app` 镜像流；app 容器内双进程（Next.js :3000 + OpenClaw Gateway WS :18789）；独立 cron sidecar；可选 browser-vnc 调试容器 |

详见 §10。

---

## 3. Monorepo 包组织

### 3.1 目录结构总览

```
HermesClaw-v3/
├── apps/
│   ├── web/                            # Next.js 主应用 (@hermesclaw/web)
│   └── research-service/               # Python FastAPI 深度研究服务 (:8100)
├── packages/
│   ├── agent-os/                       # 底座伞包 @orrix/agent-os（Phase 5 合并五包）
│   │   ├── src/event-contracts/        # 跨域契约层 (Zod 单源, 零依赖)
│   │   ├── src/kernel/                 # Hermes 控制内核
│   │   ├── src/runtime-pool/           # 运行时池
│   │   ├── src/sdk/                    # 行业包 SDK
│   │   └── src/adapter/                # 执行运行时适配
│   └── shared-types/                   # 共享类型 (2 .ts, 独立包)
├── industry-packs/                     # 行业包资产（声明式 YAML + md + 少量 handler src）
│   ├── foreign-trade/                  # 外贸行业包 v1.2.0
│   └── industry-intelligence-v2/       # 跨行业情报中心 v2.0.0
├── prisma/                             # schema.prisma (148 models + 7 enum) + 18 种子 + 迁移
├── docker/                             # docker-compose.yml / prod / browser-vnc 调试 compose
├── docs/                               # 项目文档（含 docs/code-wiki/ 历史分册）
├── scripts/                            # 运维脚本（部署修复等）
├── tests/                              # E2E 与单元测试（含 boundary 测试）
├── tools/                              # 工具脚本
├── AGENTS.md                           # 最高治理文档（三域/契约/审计/UIRR）
├── turbo.json                          # Turborepo tasks
└── vercel.json                         # region hkg1 + 16 crons
```

### 3.2 包间依赖关系（静态事实）

```
@orrix/agent-os 伞包内子模块（src/*，多入口编译 ESM/CJS + DTS）：
  event-contracts  ← 零依赖（仅 zod）
  kernel           ← event-contracts + zod
  runtime-pool     ← event-contracts + zod
  adapter          ← event-contracts + zod + playwright-core（硬依赖）
  sdk              ← event-contracts + yaml + gray-matter + zod
@hermesclaw/shared-types ← 零依赖（独立包，保持五包合并范围之外）
apps/web           ← @orrix/agent-os（含全部子模块）+ shared-types（workspace:*）
```

边界由 `pnpm check:boundaries`（eslint 规则）与 CI `domain-boundary` job 双重强制：packages 内禁止导入 Prisma / Next.js / `@/` 别名，DI 一律通过 `*Deps` 注入参数。

### 3.3 包元信息对比

| 包名 | version | 说明 |
|---|---|---|
| @orrix/agent-os | 0.1.0（合并后） | 底座伞包；含 event-contracts/kernel/runtime-pool/sdk/adapter 五子模块多入口，产物 ESM/CJS + DTS |
| @orrix/agent-os/sdk | 继承原 0.1.0 | 对外发布入口（沿用原 industry-pack-sdk 的唯一可发布定位） |
| @hermesclaw/shared-types | 0.1.0 | 独立共享类型包，保持独立发布不受合并影响 |

### 3.4 各包职责详解

> 归档说明：以下五节对应 `@orrix/agent-os` 伞包内的五个子模块（源码位于 `packages/agent-os/src/`），自 Phase 5 起由原 `@hermesclaw` 作用域下五个独立包合并而来。`shared-types` 仍为独立包。

#### 3.4.1 `@orrix/agent-os/event-contracts` — 跨域契约层（`packages/agent-os/src/event-contracts/`）

45 个源文件按功能分组：基础枚举（`shared.ts`: AutomationLevel/RiskLevel/TypedExecutionEvent discriminated union）、任务/执行/回执/摘要四件套、能力注册与连接器租约、审批检查点、Harness 提案与 Bundle、行业 manifest 契约、编排会话（AgentMessage/OrchestrationSession/SubAgentTask）、搜索契约族（SEARCH_CONTRACT_VERSION）、Runtime Pool 契约族（RUNTIME_POOL_CONTRACT_VERSION）、审计动作清单（AUDIT_REQUIRED_ACTIONS）、渠道元数据（8 种 channel union）、记忆修订（MemoryRevision KCL）、SkillDraft、情报快照与 SSE 事件、沙盒场景、对话投影/答案合成/答案流（Typed Blocks）、研究报告 profile 族、ReasoningTrace、任务负载、schema-registry/domain-boundary/governance-constants、邀约治理（invite.ts）、Supermemory（0% 实现仅设计）。
关键工具函数：`createTaskEnvelope()`、`generateReceiptHash()`（SHA-256）、`isHighRiskWithoutReceipt()`、`isCheckpointExpired()`。

#### 3.4.2 `@orrix/agent-os/kernel` — 控制内核（`packages/agent-os/src/kernel/`）

多入口导出：`.` / `./memory` / `./orchestration` / `./harness` / `./policy` / `./handlers` / `./handlers/chat-handler`。子目录：

| 子目录 | 文件数 | 主要内容 |
|--------|--------|----------|
| budget/ | 3 | check-budget 预算校验 |
| handlers/ | 15 | agent/brain/browser/chat/connector/dashboard/harness/orchestrator/report/task/workflow/workspace-handler |
| harness/ | 3 | lifecycle、proposal-writer |
| memory/ | 6 | crud/read/search/write 记忆读写分离 |
| orchestration/ | 3 | dag-engine（DAG 编排引擎）、intent-parser（意图解析） |
| policy/ | 3 | boundary-enforcer（三域边界执行器）、roles |
| research/ | 9 | evaluator/validator/workflow/profile-registry/generic-profile + prompts(compose/eval/plan/rewrite) |
| search/ | 10 | search-intent-router、search-policy、search-workflow-planner、research-budget、social-intent-mapper |

关键常量：`DEFAULT_CANARY_THRESHOLDS` —— Canary 评估阈值唯一源，apps 侧严禁硬编码复制。

#### 3.4.3 `@orrix/agent-os/runtime-pool` — 运行时池（`packages/agent-os/src/runtime-pool/`）

`runtime-pool-manager.ts`（主入口）、`process-provisioner.ts`/`mock-provisioner.ts`（双 Provisioner）、`in-memory-lease-store.ts`（内存租约存储）、`heartbeat-monitor.ts`、`runtime-incident-monitor.ts`、`fallback-provider-router.ts`、`ports.ts`（端口契约）。配合 DB 侧 RuntimePool/RuntimeInstance/RuntimeHeartbeat/RuntimeIncident/RuntimeBinding/TesterWorkspaceBinding 六张表。

#### 3.4.4 `@orrix/agent-os/sdk` — 行业包 SDK（对外发布入口）（`packages/agent-os/src/sdk/`）

多入口 `.` / `./output-extractors` / `./types`。核心：loader 与 manifest-compiler（装载编译）、schemas/types（Zod）、skill-validator、critical-action-registry（关键动作注册）、scenario-pack-loader、output-extractors、legacy-mapper。

#### 3.4.5 `@orrix/agent-os/adapter` — 执行运行时适配（`packages/agent-os/src/adapter/`）

多入口 `.` / `./gateway` / `./executor` / `./browser` / `./browser/engines`。子目录：artifacts/（制品写入与完整性校验）、browser/（18 文件：browser-runtime、playwright-session、screencast-session、vnc-session、captcha-handoff、content-extractor、evidence-pack、proxy-router、ssrf-guard、session-manager）、browser/engines/（4 引擎）、channel/（feishu、wecom 渠道适配）、client/（openclaw-client）、event-stream/（execution-bus 事件总线、intel-stream）、executor/（skill-executor、event-factory）、gateway/（gateway-client）。根导出含 `execute-approved-proposal.ts`（审批通过提案的执行入口）、action-receipt/execution-event 发布器。

#### 3.4.6 `@hermesclaw/shared-types` — 共享类型（独立包）

`index.ts` + `session.ts`，跨包共享 TS 类型，零依赖。

### 3.5 行业包（industry-packs/）

#### foreign-trade v1.2.0（外贸）

- Manifest：packId=`foreign-trade`，status=active，compatibleHermesApi min 0.12.0 / max 4.0.0；**criticalActionTypes = `trade.send-quotation`、`trade.sign-contract`**（触发强制审批链）；3 段非破坏性迁移历史（0.9→1.0→1.1→1.2）。
- 资产规模（实测）：agents 10 个、workflows 13 个（38 文件）、skills 21 文件（12 套 SKILL.md+yaml）、prompts 17 个、connectors 13 个、knowledge 14 个（含 extraction schema）。
- 附带 `src/` 运行时 handler：inquiry-handler、critical-actions、harness-evolution-engine。
- 代表工作流：company-research / customer-profile / dev-letter（开发信）/ exhibition-leads / inquiry-grade（询盘分级）/ intelligent-response-v2 / order-push / quote-gen（报价生成）等。

#### industry-intelligence-v2 v2.0.0（跨行业情报中心）

- packId=`industry-intelligence-v2`，industry=cross-industry；1.0→2.0 为**破坏性迁移（breaking: true）**。
- **A1-A5 五个心跳 Agent**（300s 心跳 / 30s 事件驱动 / user-initiated 等混合触发模式）；SSE 事件流（`sseSubscriptions` 6 条）；沙盘推演；进化闭环。
- 9 个 skill、4 条心跳工作流（wf-data-flux-stream / wf-evolution / wf-nebula-topology / wf-strategic-awareness）、connectors（http-market-data + sse-gateway）、dashboard（`isIntelCenter: true`，routeConfig.basePath=/industry-intelligence）、kpiSchemas×4、agentBindings×5（P1-P5 板块）。

---

## 4. 数据库模型

### 4.1 Schema 概览

| 类型 | 数量 |
|------|------|
| **Model** | **148** |
| **Enum** | 7 |
| Migration | 41+（策略已改为基线 + 增量） |
| 种子脚本 | 18 |

配置要点（`prisma/schema.prisma`）：provider=postgresql；generator 输出到 `../apps/web/src/generated/prisma-v3`（**不入库**，改 schema 后必须 `pnpm db:generate` 并重启 dev server）。

### 4.2 Enum 清单

`WorkspaceKind`、`SkillSource`、`HarnessProposalStatus`、`RuntimeExecutionStatus`、`RuntimeCompensationStatus`、`LearnedSkillDraftStatus`、`LearnedSkillDraftProposedBy`

### 4.3 Model 按业务域分组（148 个）

以下为核心域分组（★ 标注 2026-07 底之后新增/显著扩充的域）：

| 业务域 | 代表 Model |
|--------|-----------|
| 多租户身份与组织 | Workspace, WorkspaceKind, WorkspaceMember, WorkspaceSettings, User, UserPreference, Account, Session, ApiKey, Subscription |
| Agent 生态与会话四层 | Agent, AgentLog, AgentMemoryEntry, AgentMessage, SubAgentTask, OrchestrationSession, HermesCognitiveSession, OpenClawDeliverySession, WorkflowSession, AgentTaskEvaluation |
| 工作流编排 | Workflow, WorkflowRun, WorkflowNodeRun, StepRun, Task, TaskEnvelope, Conversation, ConversationMessage, AnswerSnapshot |
| 执行事件与回执 | ExecutionEvent, ExecutionProposal(+Event/EvidenceLink), ExecutionSummary, ActionReceipt, SearchActionReceipt, Artifact |
| Harness 治理与进化 | HarnessProposal, HarnessCanary, HarnessRollback, HarnessSnapshot, EvaluationReport, EvolutionLog |
| 审批与租约 | ApprovalCheckpoint, ConnectorLease, RuntimeLease, RuntimeApprovalExecution |
| Runtime Pool | RuntimePool, RuntimeInstance, RuntimeHeartbeat, RuntimeIncident, RuntimeBinding, TesterWorkspaceBinding |
| 记忆 | Memory, MemoryRevision, MemoryAccessLog, KnowledgeGap, SupermemoryEntry, LearnedSkillDraft, ReasoningTrace |
| Skill 与工具 | Skill, SkillBinding, ToolRegistry, ToolGrant, CapabilityVersion, CapabilityUsageLog |
| ★ 知识中心（Knowledge） | KB 条目/分块/嵌入/生命周期状态相关模型（配合 lib/server/knowledge/ 治理链，2026-08 新增） |
| Connector 与设备 | Connector, ConnectorSetup, BrowserProfile, LiveBrowserSession |
| 审计与治理 | AuditLog, CircuitBreakerState, RollbackRecord, BudgetPolicy |
| 行业与项目空间 | IndustryPackInstallation, Project, ProjectInstruction, ProjectPriorityLink, ProjectSkillBinding（软删除 deletedAt） |
| 外贸业务 | Inquiry, Quotation, MarketIntelligence, ExchangeRate |
| 搜索 | SearchTask, SearchReport, SearchEvidenceRecord, SearchCacheEntry |
| ★ Schedule 与交付 | DeliveryPlan, DeliveryRecord, ScheduleExecution, UserSchedule |
| 邀请治理与账单 | Invite, InviteCampaign, InviteToken, InviteEmailOutbox, InviteOnboardingOutbox, InviteRecipientBatch, EmailSendLog, EmailTemplate, Invoice, CreditLedger, PaymentMethod |
| ★ Growth / Orrix / 视频管线 | 2026-08 新增域：增长运营、Orrix 业务、视频生产管线（byteplus/tiktok/youtube publish 连接器对应的任务与制品模型） |
| 其他 | FileRecord, ArtifactRecord(+AccessGrant/IntegrityCheck), FeedbackRecord, PasswordResetToken, LoginAttempt, Report 等 |

> 完整 148 表清单以 `prisma/schema.prisma` 为准；本表给出域级地图，避免与代码漂移。

### 4.4 迁移与种子

- 迁移覆盖 2026-06-13（init）至今；关键节点：账户中心、M9 Runtime Pool 全表、交付计划四阶段、项目空间 R02/R03/R05a + 软删除、B5/B16/B17 治理字段、P2 邀请溯源。
- **近期变更**：迁移策略由"全量基线重建"调整为**基线 + 增量**模式（2026-08），新环境先应用基线再依序增量，降低冷启动成本。
- 种子脚本 18 个（`prisma/` 根）：`seed.ts` 主入口、workspace/skills/tools/logs/trade/trade-workflows/inquiry-workflow/ft-skills/ft-workflows/industry-skill-md/budget-policy 等种子，及 backfill-userId、cleanup-cn-skills、cleanup-recent-pollution、verify-skill-executor 等维护脚本。

---

## 5. 后端服务层（`apps/web/src/lib/server/`）

### 5.1 服务层规模

| 维度 | 数量 |
|------|------|
| .ts 文件总数 | **406** |
| 子目录数 | **25** |

API Route 是薄门卫（≤40 行），全部业务逻辑下沉至此层。

### 5.2 编排与工作流核心

```typescript
// orchestrator.ts — 多子代理编排
MAX_SUB_AGENTS = 8;
createOrchestrationSession(...);      // 创建编排会话
dispatchSubAgentTask(...);            // 分发子代理任务（≤8 并发）
runOrchestration(...);                // 运行 DAG 编排
resumeOrchestrationSession(...);      // 断点恢复

// workflow/runtime-engine.ts — 工作流运行时
// 限制：单步超时 60s / 并行分支 ≤10 / 整 Run ≤30min
startWorkflowRun(...);
executeWorkflowRun(...);
resumeWorkflowRun(...);               // 从失败节点恢复
cancelWorkflowRun(...);               // 取消并落补偿状态
```

### 5.3 LLM 统一门面与模型路由

```typescript
// llm-provider.ts — 七厂统一门面
callLlmText(...);                     // 文本补全统一入口
callDeepSeekJson(...) / callMiniMaxJson(...);  // JSON 模式便捷封装
openChatStream(...);                  // SSE 流式对话
classifyUpstreamError(...);           // 上游错误归类（限流/欠费/超时…）
recordLlmUsage(...);                  // 用量记账（对接预算与账单）

// model-router.ts — TaskType × RiskLevel 路由
selectModel(...);                     // 按任务类型+风险选模型
getWorkspaceModelSettings(...);       // 工作区级模型偏好
```

模型注册表在 `src/config/models.ts`：**7 provider × 11 model**（anthropic/google/openai/zai/moonshot/deepseek/minimax）。当前实际可用 provider：zai/moonshot/deepseek/minimax（anthropic/google/openai 视 Key 配置启用），默认模型 minimax-m3。路由决策同时受工作区设置与预算策略约束。

### 5.4 Harness 治理链服务

```typescript
// approval.ts — 审批检查点
createApprovalCheckpoint(...);        // 创建检查点（普通 72h / 高危 24h 时效）
decideApprovalCheckpoint(...);        // 审批决定（approve/reject）
expireStaleCheckpoints(...);          // 过期清理（cron 驱动）

// canary.ts — 金丝雀灰度（24h 观察窗）
startCanary(...);
evaluateCanaryHealth(...);            // 阈值来自 DEFAULT_CANARY_THRESHOLDS
promoteCanary(...) / abortCanary(...);

// rollback.ts — 回滚
executeRollback(...) / retryFailedRollback(...) / listRollbacks(...);

// capability-registry.ts — 能力注册与健康度
registerCapability(...) / resolveCapability(...) / yankCapability(...)
bindRuntimeToCapability(...);
// 健康度判定：score ≥0.95 healthy / ≥0.80 degraded / 评估窗口 24h

// industry-pack-loader.ts — 行业包安装器
installPack(...) / uninstallPack(...) / activatePack(...) / rollbackPack(...);
// 约束：依赖深度 ≤5，安装超时 5min，关键动作必须登记 critical-action

// audit.ts — 两阶段审计
writeAuditLog(...);                   // 通用写入（workflowRunId 必须为顶层参数）
createAuditEntry(...);                // 操作前 pending 记录
updateAuditEntry(...);                // 操作后 success/failed 收口
actorFromSession(...);                // 从会话提取操作者
```

### 5.5 连接器子系统（connectors/）

| 模块 | 职责 |
|------|------|
| connector-registry / schema | 连接器注册表与参数 schema 校验 |
| real-connectors/ http / github / code-executor | HTTP 抓取、GitHub、代码沙盒执行 |
| email/ (+imap/smtp/sync 子目录) | 邮件收发与同步（nodemailer + imapflow） |
| byteplus-video / tiktok-publish / youtube-publish | 视频生产与多平台发布管线（2026-08 扩充） |
| openclaw-gateway | 与 OpenClaw Gateway WS(:18789) 的网关对接 |

物理写操作前必须注册 `connector.execute` 预审计（AGENTS.md §6.2 强制）。

### 5.6 ★ 知识中心治理链（knowledge/，2026-08 新增）

围绕 KB 生命周期新增的服务链：

```typescript
// retrieval.ts — 混合检索
hybridRetrieve(...);                  // BM25 关键词 + 向量 cosine 双路召回融合
// 其余模块：
store/        入库与版本化
repository/   KB 条目仓储（生命周期状态机：草稿→生效→归档）
embedding/    嵌入生成与向量写库
harness-bridge/ 将知识检索结果桥接进 Harness 评估上下文
multimodal-parser/ 多模态文档解析（PDF/Word/图片 OCR，喂给入库链）
```

### 5.7 ★ 对话双速路由（chat/，2026-08 新增）

对话系统引入"快慢车道"分流：

| 模块 | 职责 |
|------|------|
| dual-speed-router | 意图分级：简单问答走快道（直接 LLM 回答），复杂任务走慢道（完整编排管线） |
| slow-lane-pipeline | 慢道管线：规划 → 工具调用 → 证据聚合 → 合成回答 |
| automation-extractor | 从自然语言对话中提取可自动化动作候选（喂给 Harness 提案） |
| evidence-fusion | 多源证据融合（搜索/连接器/知识库）后统一合成 |

### 5.8 其他重要子目录（25 个子目录节选）

audit、auth、budget、canary、capability、chat、connectors、knowledge、llm、memory、orchestration、policy、project（项目空间）、research、search、session、skill、trade、workflow 等——命名与服务域一一对应，均遵循"顶层薄文件 + 子目录聚簇"的组织法。

---

## 6. API 路由（`apps/web/src/app/api/`）

### 6.1 规模与模式

- **~421 个 route.ts**（2026-08-23 实测，7 月底约 344 → 一个月净增 ~77）。
- 统一模式：`/api/<资源>/[id]/[action]`（如 `/api/agents/[id]/propose`、`/api/agents/[id]/harness`）。
- 薄门卫：鉴权 → 参数 Zod 校验 → 委托 lib/server → 统一错误映射；写方法未带 token 由 proxy.ts 直接 401 JSON。

### 6.2 主要路由族

| 路由族 | 说明 |
|--------|------|
| `/api/auth/*` | Auth.js v5（放行前缀） |
| `/api/health` | 健康检查（放行前缀） |
| `/api/chat*` | 对话与流式回答（接 chat/ 双速路由） |
| `/api/agents/[id]/*` | Agent 管理、propose/harness 治理入口 |
| `/api/workflows*` | 工作流 CRUD 与 Run 控制 |
| `/api/approvals*` | 审批队列与决定 |
| `/api/harness*` | 提案/Canary/回滚治理面板数据 |
| `/api/connectors*` | 连接器注册、租约、健康 |
| `/api/skills*` | Skill 库与绑定 |
| `/api/projects*` | 项目空间（指令/优先级/SkillBinding） |
| `/api/knowledge*` | ★ 知识中心 KB CRUD/检索（新增） |
| `/api/search/*` | internal（内部搜索聚合，供 research-service 复用）、deep-research（透传 FastAPI） |
| `/api/intel*` | 情报中心（A1-A5 心跳、SSE 订阅） |
| `/api/industry-packs*` | 行业包安装/激活/回滚 |
| `/api/memory*` | 记忆读写与修订 |
| `/api/trade/*` | 外贸业务（询盘/报价/汇率） |
| `/api/invites*` | 邀请治理 |
| `/api/cron/*` | 16 条定时任务入口（CRON_SECRET 保护） |
| `/api/artifacts*`、`/api/files*` | 制品存取 |
| `/api/runtime-pool*` | 运行时池管理面板 |

### 6.3 Cron 任务矩阵（vercel.json，共 16 条）

region=hkg1，全部 maxDuration=300s。代表性任务：

| Cron 路径 | 频率 | 职责 |
|-----------|------|------|
| canary-eval | 每 5 分钟 | Canary 健康评估 → 晋级/中止 |
| workflow-timeout | 每 5 分钟 | 超时 Run 清理（30min 上限执行者） |
| user-cron-tick | 每分钟 | 用户级定时器 tick |
| capability-health | 每小时 | 能力健康度打分（24h 窗口） |
| memory-consolidation | 每日 02:00 | 记忆整理固化 |
| session-dualwrite-check | 每日 09:00 | Session 四层双写一致性校验 |
| tavily-quota-check | 每日 08:00 | Tavily 配额巡检 |
| intel-heartbeat（多条） | 分钟级拆分 | A1-A5 心跳 Agent 触发 |
| invite 系列（多条） | 日/周 | 邀请活动与 onboarding outbox 投递 |

Docker 自托管场景下这些 cron 由 sidecar 容器的 crond/supercronic 以相同路径回调本机 API 实现。

### 6.4 系统路由防护

cron 类路由属 proxy.ts 的 SYSTEM_ROUTES：仅接受 `CRON_SECRET` 凭据；其余系统管理路由走 Internal Auth。

---

## 7. 前端架构（`apps/web/src/`）

### 7.1 App Router 结构

```
app/
├── (auth)/                 登录注册
├── (dashboard)/layout.tsx  主工作台布局（侧栏+顶栏+命令面板）
│   ├── chat/               对话主界面（快慢车道渲染）
│   ├── agents/             Agent 管理与治理面板
│   ├── workflows/          工作流编辑与 Run 观测
│   ├── projects/           项目空间
│   ├── knowledge/          ★ 知识中心（新增页面）
│   ├── connectors/ skills/ trade/ invites/ ...
│   └── industry-intelligence/  情报中心门户（isIntelCenter）
├── api/                    ~421 路由（§6）
└── layout.tsx              根布局（providers/session/CSP nonce）
```

proxy.ts 作为全局入口承担鉴权与 CSP nonce；页面数据获取以 TanStack Query 为主，实时事件用 SSE（intel-stream / execution-bus 对应的前端订阅）。

### 7.2 状态管理（12 个 Zustand Store）

| Store | 职责 |
|-------|------|
| session-store | sessionId、消息流、ExecutionEvent 流、streaming 状态 |
| session-context-store | 三域桥接（**仅传 ID**，init/clear 生命周期） |
| agent-config-store / agent-store | Agent 列表与选中态 |
| project-store | 项目空间状态 |
| workflow-execution-store | Run 执行观测 |
| connector-store / skill-store / trade-store | 各资源域 |
| industry-intel-store | 情报中心门户状态 |
| ui-store | 侧栏/命令面板/通知/新话题草稿/agent 执行态（20+ actions） |
| index.ts | 统一出口 |

### 7.3 Hooks 与组件

- `hooks/` 65+：数据查询（use-agents/use-workflows/...）、SSE 订阅、浏览器 VNC 会话、命令面板快捷键等。
- `components/`：shadcn 基础组件 + 业务组件（chat 消息流、workflow DAG 画布、治理面板、情报仪表盘、noVNC 接管窗口）。
- 可视化：recharts（图表）、three（3D 拓扑）、d3（关系图）。

### 7.4 ★ Markdown 渲染管线（勘误，2026-08）

> **AGENTS.md §11 已过时**：文中描述的 markdown 修复管线（repairMarkdownTables → validateTableIntegrity → splitMarkdownIntoBlocks）**已从代码移除**（采用"方案 B"）。

现行实现：

- `lib/normalize-markdown.ts` 仅保留 `stripInternalReasoningHeaders()`（剥离内部推理头）；
- 流式渲染统一交给 `streamdown-renderer.tsx`（基于 streamdown ^2.5.0 + cjk/code/math 插件），表格完整性由 streamdown 自身容错保证。

---

## 8. 关键类与函数说明

### 8.1 契约层关键签名

```typescript
// event-contracts
createTaskEnvelope(input): TaskEnvelope;              // 补齐 idempotencyKey/version
generateReceiptHash(receipt: ActionReceipt): string;  // SHA-256 回执指纹
isHighRiskWithoutReceipt(events): boolean;            // 高危无回执检测（审计兜底）
isCheckpointExpired(cp: HumanApprovalCheckpoint): boolean;

// hermes-kernel
DEFAULT_CANARY_THRESHOLDS;                            // Canary 阈值唯一源
// orchestration/dag-engine.ts: DAG 解析与拓扑执行
// orchestration/intent-parser.ts: 自然语言 → 结构化意图
// policy/boundary-enforcer.ts: 三域越界拦截
```

### 8.2 后端服务层关键签名

```typescript
// orchestrator.ts
export async function createOrchestrationSession(...): Promise<OrchestrationSessionDTO>;
export async function dispatchSubAgentTask(...): Promise<void>;   // MAX_SUB_AGENTS=8
export async function runOrchestration(sessionId): Promise<void>;
export async function resumeOrchestrationSession(sessionId): Promise<void>;

// workflow/runtime-engine.ts
export async function startWorkflowRun(input: { workflowId, workspaceId, trigger, ... });
export async function executeWorkflowRun(runId): Promise<ExecutionSummary>;
export async function resumeWorkflowRun(runId, fromNodeId?): Promise<void>;
export async function cancelWorkflowRun(runId, reason): Promise<void>;

// llm-provider.ts
export async function callLlmText(req: { provider, model, messages, ... }): Promise<string>;
export async function callDeepSeekJson<T>(...) / callMiniMaxJson<T>(...): Promise<T>;
export function openChatStream(...): ReadableStream;              // SSE
export function classifyUpstreamError(err: unknown): UpstreamErrorClass;
export async function recordLlmUsage(usage: LlmUsageRecord): Promise<void>;

// model-router.ts
export async function selectModel(input: { taskType, riskLevel, workspaceId }): Promise<ModelSelection>;
export async function getWorkspaceModelSettings(workspaceId);

// approval.ts
export async function createApprovalCheckpoint(input: {
  riskLevel, automationLevel, triggerReason /* 12 枚举 */, payload, ...
}): Promise<ApprovalCheckpoint>;
export async function decideApprovalCheckpoint(id, decision, actor);
export async function expireStaleCheckpoints(): Promise<number>;

// canary.ts
export async function startCanary(proposalId): Promise<HarnessCanary>;
export async function evaluateCanaryHealth(canaryId): Promise<{ healthy, metrics }>;
export async function promoteCanary(canaryId) / abortCanary(canaryId, reason);

// capability-registry.ts
export async function registerCapability(reg: CapabilityRegistration);
export async function resolveCapability(query): Promise<ResolvedCapability | null>;
export async function yankCapability(capabilityId, reason);       // 紧急摘除
export async function bindRuntimeToCapability(capabilityId, runtimeId);

// audit.ts
export async function writeAuditLog(entry: { actorId, action, workflowRunId /*顶层必填*/, ... });
export async function createAuditEntry(...): Promise<{ auditId }>; // pending
export async function updateAuditEntry(auditId, outcome);          // success/failed

// knowledge/retrieval.ts
export async function hybridRetrieve(query: { text, workspaceId, topK, filters })
  : Promise<KnowledgeHit[]>;                                       // BM25 + cosine 融合
```

### 8.3 前端关键 Store 签名

```typescript
// stores/session-store.ts
useSessionStore: { sessionId, messages, executionEvents, isStreaming,
  eventStreamStatus, setSession, appendEvent, setEventStreamStatus, reset }

// stores/session-context-store.ts（跨域桥接，只传 ID）
useSessionContextStore: { context, loading, error, initSession, clearSession }

// stores/ui-store.ts（20+ actions）
useUiStore: { sidebarCollapsed, commandPaletteOpen, notifications,
  upgradeProposalCount, newTopicInput, newTopicModelId, newTopicAttachments,
  agentExecutionStates, ... }
```

### 8.4 策略判定入口

```typescript
// policy/check-automation-gate.ts
export async function checkAutomationGate(input: {
  automationLevel, riskLevel, ...,
}): Promise<{ allowed, needsConfirmation, needsApproval }>;
```

---

## 9. 依赖关系图

### 9.1 包间依赖（构建期）

```
                    ┌──────────────────┐
                    │  event-contracts │  ← 零依赖（仅 zod），全平台地基
                    └────────┬─────────┘
                             │
        ┌────────────────────┼────────────────────┬──────────────────┐
        ▼                    ▼                    ▼                  ▼
┌───────────────┐  ┌──────────────────┐  ┌──────────────────┐  ┌─────────────┐
│ hermes-kernel │  │ hermes-runtime-  │  │ openclaw-adapter │  │ industry-   │
│               │  │ pool             │  │ (+playwright-core│  │ pack-sdk    │
│               │  │                  │  │  patchright      │  │ (+yaml,     │
│               │  │                  │  │  stealth)        │  │  gray-matter)│
└───────┬───────┘  └────────┬─────────┘  └────────┬─────────┘  └──────┬──────┘
        └───────────────────┴────────────────────┴───────────────────┘
                                   │ 全部 workspace:* 依赖
                                   ▼
                          ┌──────────────────┐      ┌──────────────┐
                          │    apps/web      │      │ shared-types │
                          │ (消费所有六包)    │      │  (零依赖独立) │
                          └──────────────────┘      └──────────────┘
```

### 9.2 apps/web 关键外部依赖

| 分类 | 依赖 |
|------|------|
| 框架/状态 | next 16.2.7、react 19.2.4、next-auth 5.0.0-beta.31、zustand ^5、@tanstack/react-query ^5、react-hook-form + resolvers |
| UI | shadcn、tailwind-merge、class-variance-authority、lucide-react、framer-motion、cmdk、sonner、@base-ui/react、react-resizable-panels |
| Markdown | streamdown ^2.5.0（+cjk/code/math）、react-markdown、remark-gfm/math、rehype-highlight/katex、highlight.js、katex |
| 数据库 | prisma/@prisma/client ^7.8、@prisma/adapter-better-sqlite3（开发）、@prisma/adapter-pg（生产）、@auth/prisma-adapter、better-sqlite3、pg |
| AI/LLM | @anthropic-ai/sdk、ai（Vercel AI SDK 6） |
| 邮件/文档 | nodemailer、imapflow、mammoth（Word）、pdf-parse、xlsx |
| 可视化/远控 | recharts、three、@novnc/novnc、d3 |
| 浏览器执行 | playwright-core、patchright、playwright-stealth |
| 其他 | bcryptjs、@marsidev/react-turnstile、ws、yaml、zod ^4 |

内部包：底座伞包 `@orrix/agent-os`（含 event-contracts/kernel/runtime-pool/sdk/adapter 五子模块）＋独立共享类型 `@hermesclaw/shared-types`。

### 9.3 运行时数据流

```
用户操作 (React Component)
    ↓ dispatch
Zustand Store (12 个) / TanStack Query
    ↓ fetch (api-client.ts 统一客户端)
Next.js API Route (~421 个, 薄门卫 ≤40 行)
    ↓ import
lib/server/ 服务层 (406 .ts, 25 子目录)
    ↓                      ↓
Prisma ORM (148 models)   event-contracts (Zod 校验)
    ↓                      ↓
PostgreSQL / SQLite      OpenClaw Gateway (WS :18789)
                           ↕ ExecutionEvent / ActionReceipt 回流
```

### 9.4 research-service 依赖（Python）

fastapi + uvicorn、langchain（planner→execution→aggregator 三段流水线）、LLM=deepseek-chat；搜索三层降级：Tavily API → Bing HTML 解析 → DuckDuckGo；内部搜索复用主应用 `/api/search/internal`（凭 CRON_SECRET）。前端经 `/api/search/deep-research` 透明透传调用。

---

## 10. 项目运行方式

### 10.1 环境准备

前置要求：

- Node.js 20+
- pnpm 11.5.2（`packageManager` 字段锁定）
- PostgreSQL 15（生产/Docker；本地开发可用 embedded-postgres 免安装）

关键环境变量（模板 `.env.example` → 复制为 `.env.local`）：

| 变量 | 用途 |
|------|------|
| `DATABASE_URL` | PostgreSQL 连接串 |
| `AUTH_SECRET` | Auth.js v5 密钥 |
| `ADMIN_PASSWORD` | 管理员密码（**严禁在 seed 中硬编码默认值**） |
| `CRON_SECRET` | cron/系统路由 + research-service 内部调用凭据 |
| `MINIMAX_API_KEY` / `DEEPSEEK_API_KEY` / `ZAI_API_KEY` / `MOONSHOT_API_KEY` / `ANTHROPIC_API_KEY` 等 | 各 LLM 提供商密钥（当前默认可用：zai/moonshot/deepseek/minimax） |
| `TAVILY_API_KEY` | 搜索配额 |

### 10.2 本地开发启动

```bash
# 1. 安装依赖
pnpm install

# 2. 环境变量
cp .env.example .env.local

# 3. 启动本地数据库（embedded-postgres）
cd apps/web && pnpm start-db        # 停止: pnpm stop-db

# 4. 生成 Prisma Client（schema 变更后必须执行并重启 dev server）
pnpm db:generate

# 5. 应用迁移
pnpm prisma migrate deploy

# 6. 种子数据（可选）
pnpm tsx prisma/seed.ts             # 主入口；另有 seed:logs/seed:trade/seed:skills/seed:tools

# 7. 启动开发服务器
pnpm dev                            # → http://localhost:3000（Turbopack）

# 8. 同时启动沙盘（可选）
pnpm dev:all                        # web + sandbox 并行（concurrently）
pnpm dev:sandbox                    # 仅沙盘
```

健康检查：`curl http://localhost:3000/api/health`。

> 开发免认证：proxy.ts 的 DEV_BYPASS_AUTH 三重条件（非生产 + 显式开关 + 本地回环）同时满足才生效。

### 10.3 常用命令速查

| 命令 | 说明 |
|------|------|
| `pnpm build` / `lint` / `typecheck` / `test` | Turborepo 全仓任务 |
| `pnpm test:kernel` | 仅 hermes-kernel 测试 |
| `pnpm test:e2e` | Playwright E2E（verbose） |
| `pnpm test:boundary` | 三域边界测试 |
| `pnpm check:boundaries` | eslint 三域边界静态检查 |
| `pnpm lint:domains` | 仅 lint packages/ |
| `pnpm contracts:check`（apps/web 内） | 契约使用检查 |
| `pnpm review:export[ :staged | :since]` | 导出变更 Markdown 供审查 |
| `pnpm perf:baseline` / `perf:report` | 性能基线与报告 |
| `pnpm seed:auto-workflow` | 自动工作流种子 |

### 10.4 Docker Compose 运行

**本地联调**（`docker/docker-compose.yml`，4 服务）：

```bash
docker-compose -f docker/docker-compose.yml up -d
```

| 服务 | 镜像/说明 | 端口 |
|------|-----------|------|
| postgres | postgres:15-bookworm | 5432 |
| app | Next.js + OpenClaw Gateway **双进程同容器** | 3000 (HTTP) + 18789 (WS Gateway) |
| cron | supercronic sidecar，按 vercel.json 同表回调本机 API | - |
| research-service | FastAPI 深度研究 | 8100 |

**生产自托管**（`docker-compose.prod.yml` 差异）：

- 镜像固定为 `ghcr.io/fenychin/hermesclaw-app:${IMAGE_TAG}`（IMAGE_TAG 必填）；
- 密钥变量使用 `${VAR:?}` 语法（缺失即启动失败）；
- cron 改用 alpine crond（替代 supercronic）；
- 新增 **browser-vnc service**：CDP 9222 仅内网、noVNC 6080 仅绑定 127.0.0.1（人工接管通道）；
- 不含 research-service；根文件系统只读（read_only）。

另有独立的 browser-vnc 调试 compose 供本地排查浏览器引擎问题。

### 10.5 Vercel 部署

- 连接 GitHub 自动识别 Next.js；region 固定 hkg1；
- 16 条 cron 见 §6.3（maxDuration 均 300s）；
- 环境变量在 Vercel 项目设置中配置（与 .env.local 同名）。

### 10.6 CI/CD（GitHub Actions）

`.github/workflows/ci.yml` 共 **7 个 job**：

| Job | 内容 |
|-----|------|
| domain-boundary | 三域边界违规检查 |
| typecheck | 全仓 tsc --noEmit |
| lint | ESLint（基线豁免清单） |
| build | 生产构建 |
| vitest | 全局单元测试 |
| release-gate | PG 环境迁移冒烟（prisma migrate deploy + 冒烟断言） |
| gitleaks | 凭据泄漏扫描 |

`build-push.yml`：构建并推送 `ghcr.io/fenychin/hermesclaw-app` 镜像，供 prod compose 消费（IMAGE_TAG 对应）。

### 10.7 research-service 单独运行

```bash
cd apps/research-service
pip install -r requirements.txt
uvicorn main:app --host 0.0.0.0 --port 8100
# CONFIG 为 frozen dataclass：internal_search_url 默认指向 http://app:3000/api/search/internal
```

主应用未部署该服务时，前端 deep-research 功能不可用但主流程不受影响。

### 10.8 工程配置要点

- `turbo.json` 使用新版 `tasks` 字段：build（dependsOn ^build，outputs .next/dist）、dev（persistent, no cache）、lint、test、typecheck。
- `pnpm-workspace.yaml`：workspaces = apps/* + packages/*；allowBuilds 含 @prisma/engines、embedded-postgres 平台包等 11 项。
- packages 导出变更后必须 `pnpm -F @orrix/agent-os build` 并重启 dev server（AGENTS.md §10）。

---

## 11. 附录

### A. 关键约定速查

| 约定 | 内容 |
|------|------|
| API 路由模式 | `/api/agents/[id]/[action]`（propose/harness 等） |
| 薄门卫 | route.ts ≤40 行，逻辑下沉 lib/server/ |
| 三域边界 | `pnpm check:boundaries` + CI domain-boundary 双强制；packages 禁止依赖 Prisma/Next.js，DI 走 *Deps |
| 幂等键 | TaskEnvelope.idempotencyKey 顶层必填 |
| 软删除 | ProjectSkillBinding / ProjectPriorityLink 等以 `deletedAt: null` 过滤 |
| 审计两阶段 | createAuditEntry(pending) → updateAuditEntry(success/failed)；workflowRunId 必须是 writeAuditLog 顶层参数 |
| 连接器预审计 | 物理写操作前必须注册 `connector.execute` 审计 |
| 审批时效 | 提案 72h / 高危动作 24h；triggerReason 限 12 枚举（提案 8 枚举） |
| Canary 阈值 | 唯一源 DEFAULT_CANARY_THRESHOLDS，apps 侧禁硬编码 |
| withTraceStep | 推理轨迹必须经此高阶函数，禁直接调 addTraceStep |
| Prisma 产物 | `src/generated/prisma-v3` 不入库；改 schema 后 `pnpm db:generate` + 重启 |
| 包导出变更 | `pnpm -F @orrix/agent-os build` + 重启 dev server |
| ★ Markdown 渲染 | repair 管线已移除；normalize 仅 stripInternalReasoningHeaders，渲染交 streamdown-renderer（AGENTS.md §11 待修订） |
| 写方法 401 | 未认证写请求返回 401 JSON，绝不 302 重定向 |

### B. 近期变更摘要（2026-07-28 → 2026-08-23）

| 变更 | 影响章节 |
|------|---------|
| 知识中心 KB 生命周期治理链落地（store/repository/retrieval/embedding/harness-bridge/multimodal-parser） | §5.6、§6.2、§7.1 |
| 对话双速路由（dual-speed-router 快慢车道 + slow-lane-pipeline + evidence-fusion + automation-extractor） | §5.7 |
| 审计 P2-5/P2-6 缺陷修复 | §5.4、附录 A |
| 迁移策略改为基线 + 增量 | §4.4 |
| 部署脚本修复：prod 环境 cron 容器与 browser-vnc 容器静默缺失问题 | §10.4 |
| 动态浏览器 500 错误修复 | §2.7 |
| Markdown 修复管线移除（方案 B），AGENTS.md §11 与代码脱节 | §7.4（勘误） |
| 数字刷新：111→148 models、~344→~421 routes、~280→406 server .ts、14→16 crons | 全文 |

### C. 相关文档索引

| 文档 | 说明 |
|------|------|
| [AGENTS.md](AGENTS.md) | 最高治理规则（三域/契约/审计/UIRR） |
| [README.md](README.md) | 快速上手与技术栈 |
| [CLAUDE.md](CLAUDE.md) | 工程约束补充 |
| [TECH_DEBT.md](TECH_DEBT.md) | 技术债索引（B14/B19 等 ID） |
| docs/code-wiki/ | 历史版分册 Wiki（2026-07-23/24，部分内容已过时，以本文档为准） |

### D. 文档版本历史

| 版本 | 日期 | 说明 |
|------|------|------|
| V3.44.07-dev (rev.2) | 2026-08-23 | 重制：148 models / 41+ migrations / 406 server .ts / ~421 routes / 16 cron 实测核实；新增知识中心、双速路由、research-service、CI/CD、Docker 生产差异等章节；勘误 Markdown 渲染管线 |
| V3.44.07-dev (rev.1) | 2026-07-28 | 基于 111 models / 41 migrations / 127 server .ts / ~344 routes 实测 |
| V3.44.02-dev | 2026-07-10 | 早期版本（94 models / 20 migrations） |

---

> **说明**：本文档基于 2026-08-23 仓库实际结构由子代理全量扫描生成，所有数字均经实测核实。如发现与代码不一致，以代码为准。

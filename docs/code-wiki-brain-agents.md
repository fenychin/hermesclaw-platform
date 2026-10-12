# Brain / Agents 主页面 Code Wiki

> **文档版本**: 1.0.0
> **生成日期**: 2026-07-19
> **审查范围**: `apps/web/src/app/brain/agents/**` + 关联 API 路由 + 服务层 + Prisma 模型
> **生成依据**: 基于仓库当前实际文件结构、源码 import 关系、Prisma schema、AGENTS.md §3/§4/§6/§8/§12 治理规则，经 4 路并行 Explore 子代理实测核实
> **治理规范**: [AGENTS.md](../AGENTS.md) V3.44.04-dev · [CLAUDE.md](../CLAUDE.md) v3.6 · [docs/ai-task-protocol.md](ai-task-protocol.md)
> **关联文档**: [CODE_WIKI.md](../CODE_WIKI.md) v3.44.02-dev §6.1（本文档对其错误声明进行修正，详见附录 B）

---

## 目录

1. [概述](#1-概述)
2. [整体架构](#2-整体架构)
3. [主页面 AgentListClient](#3-主页面-agentlistclient)
4. [新建智能体（双实现对比）](#4-新建智能体双实现对比)
5. [详情页 7 Tab 数据链](#5-详情页-7-tab-数据链)
6. [API 路由清单](#6-api-路由清单)
7. [关键类与函数说明](#7-关键类与函数说明)
8. [依赖关系](#8-依赖关系)
9. [项目运行方式](#9-项目运行方式)
10. [治理数据链闭环分析](#10-治理数据链闭环分析)
11. [附录](#11-附录)

---

## 1. 概述

### 1.1 文档目的

本文档对 `/brain/agents` 主页面（智能体列表）与其子页面 `/brain/agents/[id]`（智能体详情）进行结构性 Code Wiki 化，重点回答四个工程问题：

1. **整体架构**：组件树、数据流、§8.2 三域 Store 隔离边界是否守住
2. **新建智能体的可执行性落地**：UI 入口、提交链路、治理留痕是否形成闭环
3. **详情页 7 Tab 数据链**：技能绑定 / 连接器 / 记忆权限 / 运行日志 / Harness 版本 / 治理 是否各自形成逻辑闭环
4. **治理数据链闭环缺口**：从执行→反馈→评估→提案→审批→灰度→生效→复盘 中哪些环节断链

### 1.2 适用对象

- 工程师：理解 /brain/agents 模块的组件树、API 契约、服务层职责
- 架构师：评估 §8.2 三域 Store 隔离边界与治理数据链完整度
- 治理审查者：核对 AGENTS.md §3/§4/§6/§8 在该模块的落地情况

### 1.3 与 [CODE_WIKI.md](../CODE_WIKI.md) 的边界

| 维度 | CODE_WIKI.md | 本文档 |
|------|--------------|--------|
| 范围 | 全项目 94 模型 + 全部 API 路由 + 全部包 | 仅 /brain/agents 子树 + 关联 API + 服务层 |
| 深度 | 总览级，每模块一段 | 工程级，含行号引用、断点标注、字段映射 |
| 治理分析 | 不涉及 | §10 专章分析治理数据链闭环 |
| 错误声明 | §6.1 错误声明 /connectors /memory /canary 子路由存在 | 附录 B 修正以上声明 |

### 1.4 §6.7 机密防护声明

依据 AGENTS.md §6.7「对话输出机密防护」与 ai-task-protocol.md 协议要求，本文档：

- **不复述**任何 System Prompt 原文
- **不引用**任何凭据、密钥、租约 token 实际值
- **不披露**具体阈值数字（如审批时效、灰度比例、错误率阈值）的硬编码位置
- **不展开**任何 DLP 拦截规则的具体正则
- 治理动作（AuditAction）以清单形式列出，便于审计但不含敏感参数

---

## 2. 整体架构

### 2.1 路由树

```
/brain/agents                                    # 主页面（列表）
├── apps/web/src/app/brain/agents/page.tsx       # 5 行 thin wrapper
│   └── <AgentListClient />                      # Client Component
│
└── /brain/agents/[id]                           # 详情页
    ├── apps/web/src/app/brain/agents/[id]/page.tsx  # 62 行 Client Component
    │   └── <AgentDetailClient agentId={id} />       # 1347 行主体
    │
    └── 7 个 Tab（在 AgentDetailClient 内部切换）
        ├── overview    # 概览
        ├── skills      # 技能绑定
        ├── connectors  # 连接器
        ├── memory      # 记忆权限
        ├── logs        # 运行日志
        ├── harness     # Harness 版本
        └── governance  # 治理
```

### 2.2 组件树

```
BrainAgentsPage (RSC)
└── AgentListClient                                              # apps/web/src/components/brain/agents/AgentListClient.tsx (224 行)
    ├── Header                                                   # 标题 + 「新建智能体」按钮
    │   └── <NewAgentDialog trigger={<Button>...</Button>} />   # ⚠ 跨域 import（见 §8.2）
    │       └── apps/web/src/app/workspace/agents/_components/new-agent-dialog.tsx (1411 行)
    │
    ├── AgentStats                                               # 智能体统计
    ├── FilterBar                                                # 筛选条
    └── AgentGrid / AgentList
        └── AgentCard                                            # 单卡片
            ├── HarnessStatusBadge                               # ⚠ 依赖 v3.5 字段（Prisma 无对应列）
            ├── AutomationLevelBadge                             # L1-L4 等级徽章
            └── 「查看详情」Button → window.location.href         # ⚠ 整页跳转，非 SPA

BrainAgentDetailPage (Client Component)
└── AgentDetailClient                                            # apps/web/src/components/brain/agents/AgentDetailClient.tsx (1347 行)
    ├── Header（agent.name / agent.status / harnessStatus）
    ├── TabBar                                                   # 7 Tab
    │   ├── OverviewTab      # 概览（agent 基础信息）
    │   ├── SkillsTab        # 技能绑定
    │   ├── ConnectorsTab    # 连接器
    │   ├── MemoryTab        # 记忆权限（⚠ 完全本地占位）
    │   ├── LogsTab          # 运行日志
    │   ├── HarnessTab       # Harness 版本（⚠ 版本号硬编码）
    │   └── GovernanceTab    # 治理（apps/web/src/components/brain/agents/GovernanceTab.tsx, 814 行）
    │
    └── 各 Tab 内嵌子组件
```

### 2.3 数据流图

```
┌─────────────────────────────────────────────────────────────────────────┐
│                          Browser (Client)                                │
│  AgentListClient                                                         │
│  ├── useQuery({ queryKey: ["agents"], queryFn: () =>                    │
│  │     fetch("/api/agents")  ⚠ 非 /api/brain/* 路径（违反 §8.2）         │
│  │   })                                                                  │
│  └── staleTime: 30_000  // 30 秒缓存                                     │
│                                                                          │
│  AgentDetailClient                                                       │
│  ├── useQuery(["agent", id])        → fetch("/api/agents/[id]")          │
│  ├── useQuery(["agent-logs", id])   → fetch("/api/agents/[id]/logs")     │
│  ├── useQuery(["agent-skills", id]) → fetch("/api/agents/[id]/skill-bindings")
│  ├── useQuery(["agent-harness", id])→ fetch("/api/agents/[id]/harness")  │
│  └── useQuery(["agent-gov", id])    → fetch("/api/agents/[id]/governance")
│                                                                          │
│  MemoryTab    ⚠ 不调 API，本地 useState 占位                            │
│  ConnectorsTab → PATCH /api/agents/[id]（bindConnectors 字段）            │
└─────────────────────────────────────────────────────────────────────────┘
                                  │
                                  ▼
┌─────────────────────────────────────────────────────────────────────────┐
│                       Next.js API Routes                                 │
│  GET    /api/agents                       VIEWER  返回 Agent[]           │
│  POST   /api/agents                       MEMBER  创建 Agent（⚠ 重复审计）│
│  GET    /api/agents/[id]                  VIEWER  返回 Agent             │
│  PATCH  /api/agents/[id]                  MEMBER  更新 Agent             │
│  DELETE /api/agents/[id]                  ADMIN   硬删除                  │
│  GET    /api/agents/[id]/logs             VIEWER  AgentLog[] (take:50)   │
│  GET    /api/agents/[id]/skill-bindings   VIEWER  SkillBinding[]         │
│  PUT    /api/agents/[id]/skill-bindings   MEMBER  创建 Proposal+Checkpoint│
│  GET    /api/agents/[id]/harness          VIEWER  HarnessSnapshot[]      │
│  GET    /api/agents/[id]/governance       VIEWER  聚合 6 个数据源         │
│  POST   /api/agents/[id]/propose          MEMBER  创建 HarnessProposal   │
│  POST   /api/agents/[id]/execute          MEMBER  ⚠ 前端无入口           │
│  POST   /api/agents/[id]/canary/decide    ADMIN   审批 Canary            │
│  POST   /api/rollbacks                    ADMIN   ⚠ 字段不匹配（P0）     │
└─────────────────────────────────────────────────────────────────────────┘
                                  │
                                  ▼
┌─────────────────────────────────────────────────────────────────────────┐
│                          Prisma + PostgreSQL                             │
│  Agent (prisma/schema.prisma L185-213)                                   │
│    ⚠ 不含 harnessStatus / riskLevel / activeCanaryId 等 9 个 v3.5 字段   │
│  SkillBinding (L595-621)                                                 │
│    ⚠ 不含 version / orderId / automationLevel                           │
│  AuditLog (L752-779)    含 workflowRunId + traceId 双顶层字段            │
│  HarnessSnapshot (L1585-1617)  含 workflowRunId 顶层字段                 │
│  HarnessProposal / HarnessCanary / ApprovalCheckpoint                    │
└─────────────────────────────────────────────────────────────────────────┘
```

### 2.4 §8.2 三域 Store 隔离核对

AGENTS.md §8.2 要求：/brain 子页面禁止 import 工作空间 Store，必须通过 `api/brain/*` 管道。

| 检查项 | 实际状态 | 严重程度 |
|--------|----------|----------|
| AgentListClient 是否 import workspace Store | ❌ import `NewAgentDialog` from `@/app/workspace/agents/_components/new-agent-dialog`（[AgentListClient.tsx#L18](../apps/web/src/components/brain/agents/AgentListClient.tsx)） | P1 |
| AgentListClient 是否通过 /api/brain/* | ❌ 调用 `/api/agents`（[AgentListClient.tsx#L160](../apps/web/src/components/brain/agents/AgentListClient.tsx)） | P1 |
| `/api/brain/agents` 路由是否存在 | ❌ Glob 检索无结果 | P1 |
| AgentDetailClient 是否 import workspace Store | ✅ 未发现 import 工作空间 Store | — |
| AgentDetailClient 是否通过 /api/brain/* | ❌ 调用 `/api/agents/[id]/*` 系列 | P1 |

**结论**：/brain/agents 子树整体未建立 `/api/brain/*` 管道，§8.2 边界在该模块未落地。

---

## 3. 主页面 AgentListClient

### 3.1 文件位置与导入

文件：[apps/web/src/components/brain/agents/AgentListClient.tsx](../apps/web/src/components/brain/agents/AgentListClient.tsx)（224 行）

关键导入：
- L18：`import { NewAgentDialog } from "@/app/workspace/agents/_components/new-agent-dialog";` — **跨域 import**，违反 §8.2
- L19-L21：导入 `HarnessStatusBadge` / `AutomationLevelBadge` 等本地徽章组件

### 3.2 状态与数据获取

| 行号 | 代码 | 说明 |
|------|------|------|
| L40-42 | `hasHarnessStatus` / `hasCanary` 标志位 | 依赖 v3.5 字段，但 Prisma Agent 模型无对应列 |
| L46 | `window.location.href = ...` | 整页跳转（非 SPA），不利于用户体验 |
| L114 | `window.location.href = ...` | 同上，用于「查看详情」按钮 |
| L160 | `fetch("/api/agents")` | 调用非 /api/brain/* 路径，违反 §8.2 |
| L166 | `staleTime: 30_000` | 30 秒 TanStack Query 缓存 |

### 3.3 渲染结构

```
<div className="...">
  <Header>
    <h1>智能体</h1>
    <NewAgentDialog trigger={<Button><Plus />新建智能体</Button>} />   # L187-194
  </Header>
  <AgentStats agents={agents} />
  <FilterBar ... />
  <AgentGrid>
    {agents.map(agent => <AgentCard ... />)}
  </AgentGrid>
</div>
```

### 3.4 关键交互

| 交互 | 触发 | 行为 |
|------|------|------|
| 点击「新建智能体」 | L187-194 | 打开 `NewAgentDialog`（落地版 Wizard，见 §4.2） |
| 点击「查看详情」 | L114 | `window.location.href = /brain/agents/${agent.id}` |
| 筛选 / 排序 | L120-145 | 客户端 useState 过滤 |

### 3.5 已知问题

1. **跨域 import**：L18 从 `@/app/workspace/agents/_components/new-agent-dialog` 导入 NewAgentDialog，违反 §8.2
2. **API 路径违规**：L160 调用 `/api/agents` 而非 `/api/brain/agents`
3. **整页跳转**：L46、L114 使用 `window.location.href`，破坏 SPA 体验
4. **v3.5 字段悬挂**：L40-42 的 `hasHarnessStatus` / `hasCanary` 永远为 false，因 Prisma Agent 模型无对应列

---

## 4. 新建智能体（双实现对比）

### 4.1 孤岛版（AgentCreationWizard）

> **状态**：已实现完整治理链路，**但无 UI 入口**

| 文件 | 行数 | 职责 |
|------|------|------|
| [apps/web/src/components/agents/AgentCreationWizard.tsx](../apps/web/src/components/agents/AgentCreationWizard.tsx) | 864 | 3 步向导 UI |
| [apps/web/src/app/api/agents/wizard-create/route.ts](../apps/web/src/app/api/agents/wizard-create/route.ts) | 34 | `withRBAC(handler, "MEMBER")` 薄门卫 |
| [apps/web/src/lib/server/agent-wizard-service.ts](../apps/web/src/lib/server/agent-wizard-service.ts) | 817 | 含 LLM 解析、HarnessSnapshot、Canary、ApprovalCheckpoint 完整链路 |
| [apps/web/src/lib/server/intent-service.ts](../apps/web/src/lib/server/intent-service.ts) L350-396 | — | `parseWizardIntent`，L364-377 走 fallback 关键词匹配（confidence=0.5），L461-468 调用 `callLlmText` |

**链路完整性**：
- ✅ 创建 Agent 主表
- ✅ 生成 HarnessSnapshot
- ✅ 创建 ApprovalCheckpoint（acp- 前缀租约）
- ✅ 创建 Canary 配置
- ❌ **未持久化** SkillBinding / ConnectorSetup / MemoryPolicy
- ❌ `callbackTarget: "/api/agents/wizard-create/callback"` — **该路由不存在**

### 4.2 落地版（NewAgentDialog）

> **状态**：被 AgentListClient 实际使用，**但治理留痕缺失**

文件：[apps/web/src/app/workspace/agents/_components/new-agent-dialog.tsx](../apps/web/src/app/workspace/agents/_components/new-agent-dialog.tsx)（1411 行）

5 步向导：
1. 模板选择
2. 角色描述
3. 任务边界
4. 授权配置
5. 绑定技能

| 行号 | 代码 | 说明 |
|------|------|------|
| L268 | `fetch("/api/agents/interpret-intent", ...)` | **该路由不存在**（Glob 无结果） |
| L744 | `fetch("/api/agents", {method:"POST"})` | 仅写 Agent 一张表，无治理留痕 |
| L1294, L1305 | `router.push("/industry-packs?tab=agents&...")` | 成功后跳行业包页面（跨域跳转） |

### 4.3 双实现对比表

| 维度 | 孤岛版（AgentCreationWizard） | 落地版（NewAgentDialog） |
|------|------------------------------|--------------------------|
| UI 入口 | ❌ 无 | ✅ AgentListClient L187-194 |
| 步骤数 | 3 步 | 5 步 |
| 提交路由 | POST /api/agents/wizard-create | POST /api/agents |
| Agent 主表写入 | ✅ | ✅ |
| HarnessSnapshot | ✅ | ❌ |
| ApprovalCheckpoint | ✅（acp- 前缀） | ❌ |
| Canary 配置 | ✅ | ❌ |
| SkillBinding 持久化 | ❌ | ❌ |
| ConnectorSetup 持久化 | ❌ | ❌ |
| MemoryPolicy 持久化 | ❌ | ❌ |
| LLM 意图解析 | ✅（intent-service.ts） | ❌（调用不存在的 /interpret-intent） |
| 审计留痕 | ✅ | ⚠ POST /api/agents 重复审计（见 §6.1） |
| 成功后跳转 | N/A | /industry-packs?tab=agents（跨域） |

### 4.4 可执行性结论

**当前生产路径**：用户点击「新建智能体」→ 落地版 Wizard → POST /api/agents → 仅写入 Agent 一张表 → 跳转 /industry-packs

**问题**：
1. 落地版 Wizard **不创建** HarnessSnapshot / ApprovalCheckpoint / Canary，违反 AGENTS.md §4「Harness 治理闭环」
2. 落地版 L268 调用 `/api/agents/interpret-intent`，**该路由不存在**，导致意图解析失败（可能有 fallback 但需核实）
3. 孤岛版 Wizard 已实现完整治理链路，但**无 UI 入口**，代码资产闲置
4. 成功跳转到 `/industry-packs?tab=agents` 属跨域跳转，用户感知割裂

**修复方向**（不在本文档范围，仅作记录）：
- 优先方案：为孤岛版 Wizard 添加 UI 入口，替换落地版
- 次优方案：补齐落地版的 HarnessSnapshot / ApprovalCheckpoint / Canary 创建逻辑
- 必须修复：补建 `/api/agents/interpret-intent` 路由或移除 L268 调用

---

## 5. 详情页 7 Tab 数据链

文件：[apps/web/src/components/brain/agents/AgentDetailClient.tsx](../apps/web/src/components/brain/agents/AgentDetailClient.tsx)（1347 行）

Tab 定义位于 L500-523，共 7 个 Tab：`overview` / `skills` / `connectors` / `memory` / `logs` / `harness` / `governance`

### 5.1 概览（overview）

**数据源**：`useQuery(["agent", id])` → GET /api/agents/[id]

**展示内容**：
- agent.name / agent.status / agent.description
- agent.industryId / agent.roleTemplate
- agent.harnessStatus（⚠ 永不渲染，因 Prisma 无对应列）
- agent.riskLevel（⚠ 同上）

**闭环状态**：⚠ 部分断链 — 基础信息可渲染，v3.5 治理字段全部失效

### 5.2 技能绑定（skills）

**数据源**：`useQuery(["agent-skills", id])` → GET /api/agents/[id]/skill-bindings

**API 路由**：[apps/web/src/app/api/agents/[id]/skill-bindings/route.ts](../apps/web/src/app/api/agents/[id]/skill-bindings/route.ts)（357 行）

**关键流程**：
- GET：返回 SkillBinding[]
- PUT：创建 HarnessProposal + ApprovalCheckpoint（acp- 前缀租约）

**闭环状态**：✅ **完整闭环** — 技能绑定变更走完整 Proposal + Checkpoint 流程

**已知问题**：
- SkillBinding Prisma 模型（L595-621）**不含** version / orderId / automationLevel 字段
- 前端类型 `types/agent.ts` 声明这些字段，但 API 返回值永远为 undefined

### 5.3 连接器（connectors）

**数据源**：从 `agent.bindConnectors` 字段读取（PATCH /api/agents/[id] 写入）

**变更路径**：PATCH /api/agents/[id] → `agent-mutations.ts` L90 `bindConnectors` 直接 `JSON.stringify` 入库

**闭环状态**：❌ **断链** — 连接器变更**绕过治理**，不创建 Proposal / Checkpoint

**对比**：
- 技能绑定：走 /skill-bindings 提案流程 ✅
- 连接器：走 PATCH Agent 字段直写 ❌

**问题**：违反 AGENTS.md §4「Harness 治理闭环」与 CLAUDE.md §2.3「Runtime-First Evolution」原则

### 5.4 记忆权限（memory）

**数据源**：⚠ **完全本地占位**，不调 API，不持久化

文件：[AgentDetailClient.tsx#L826-908](../apps/web/src/components/brain/agents/AgentDetailClient.tsx)

**实现**：
- 使用 useState 维护本地表单状态
- 提交按钮无 onClick 或 onClick 仅 console.log
- 不调用任何 API

**API 路由**：
- ❌ `/api/agents/[id]/memory` 不存在（CODE_WIKI.md §6.1 错误声明，见附录 B）
- ✅ `/api/memory/*` 路径下存在记忆相关 API（但与 agent 维度脱钩）

**闭环状态**：❌ **完全断链** — 用户在此 Tab 的任何操作不会持久化

### 5.5 运行日志（logs）

**数据源**：`useQuery(["agent-logs", id])` → GET /api/agents/[id]/logs

**API 路由**：[apps/web/src/app/api/agents/[id]/logs/route.ts](../apps/web/src/app/api/agents/[id]/logs/route.ts)（27 行）

**实现**：
- `take: 50`，无分页
- 返回 AgentLog[]

**workflowRunId 链接 Bug**：[AgentDetailClient.tsx#L970-976](../apps/web/src/components/brain/agents/AgentDetailClient.tsx)
- href 指向当前详情页自身（`/brain/agents/${currentAgent.id}`）
- 应指向 workflow-run 详情页

**§3.5 四层日志链核对**：

| 层级 | 数据源 | 关联字段 | 实际状态 |
|------|--------|----------|----------|
| AuditLog | AuditLog 表 | workflowRunId + traceId（双顶层） | ✅ |
| ActionReceipt | ActionReceipt 表 | workflowRunId | ✅ |
| ExecutionSummary | ExecutionSummary 表 | runId | ✅ |
| AgentLog | AgentLog 表 | workflowRunId（顶层） | ⚠ 无 traceId |

**闭环状态**：⚠ **部分断链** — AgentLog 缺 traceId，无法与 AuditLog 形成完整四层关联

### 5.6 Harness 版本（harness）

**数据源**：`useQuery(["agent-harness", id])` → GET /api/agents/[id]/harness

**API 路由**：[apps/web/src/app/api/agents/[id]/harness/route.ts](../apps/web/src/app/api/agents/[id]/harness/route.ts)（95 行）
- 返回 HarnessSnapshot[]

**已知问题**：

| 行号 | 问题 | 严重程度 |
|------|------|----------|
| L1067-1073 | Harness 六大组件版本号硬编码 v1.0.0 | P2 |
| L1217-1221 | Canary 进度条硬编码 `width: 100%` | P2 |

**闭环状态**：⚠ **部分断链** — 数据可获取但渲染层硬编码，无法反映真实版本与灰度进度

### 5.7 治理（governance）

**数据源**：`useQuery(["agent-gov", id])` → GET /api/agents/[id]/governance

**API 路由**：[apps/web/src/app/api/agents/[id]/governance/route.ts](../apps/web/src/app/api/agents/[id]/governance/route.ts)（353 行）
- 聚合 6 个数据源：HarnessProposal / ApprovalCheckpoint / HarnessCanary / HarnessSnapshot / AuditLog / AgentLog

**组件**：[apps/web/src/components/brain/agents/GovernanceTab.tsx](../apps/web/src/components/brain/agents/GovernanceTab.tsx)（814 行）

| 行号 | 代码 | 说明 |
|------|------|------|
| L174 | `GET /api/agents/[id]/governance` | 数据获取 |
| L494-536 | recentProposals 列表 | 只读，**无审批操作按钮** |
| L613-621 | 「触发升级提案」按钮 | POST /api/agents/[id]/propose |

**API 路由**：[apps/web/src/app/api/agents/[id]/propose/route.ts](../apps/web/src/app/api/agents/[id]/propose/route.ts)（280 行）
- 仅创建 HarnessProposal
- **不创建** Canary

**回滚链路 P0 Bug**：

| 角色 | 字段 | 期望 |
|------|------|------|
| 前端 [AgentDetailClient.tsx#L379-388](../apps/web/src/components/brain/agents/AgentDetailClient.tsx) | `{agentId, snapshotId, reason, confirm: true}` | — |
| 后端 [apps/web/src/app/api/rollbacks/route.ts](../apps/web/src/app/api/rollbacks/route.ts) L34 | 期望 `canaryId` 字段 | — |
| 服务层 [apps/web/src/lib/server/manual-rollback-service.ts](../apps/web/src/lib/server/manual-rollback-service.ts) | `ManualRollbackInput` 只接受 `canaryId` | — |

**结果**：回滚操作 100% 失败，前端传 snapshotId 后端要 canaryId

**闭环状态**：❌ **断链** — 提案→灰度链路断开（propose 不创建 canary），回滚链路字段不匹配

---

## 6. API 路由清单

### 6.1 实际存在的路由

| 方法 | 路径 | 角色 | 文件 | 行数 | 说明 |
|------|------|------|------|------|------|
| GET | /api/agents | VIEWER | [route.ts](../apps/web/src/app/api/agents/route.ts) | 175 | 返回 Agent[] |
| POST | /api/agents | MEMBER | 同上 | 同上 | ⚠ 重复审计（agent.create 二阶段 + agent.created 直接 success） |
| GET | /api/agents/[id] | VIEWER | [\[id\]/route.ts](../apps/web/src/app/api/agents/[id]/route.ts) | 61 | 返回 Agent |
| PATCH | /api/agents/[id] | MEMBER | 同上 | 同上 | 更新 Agent（bindConnectors 直写） |
| DELETE | /api/agents/[id] | ADMIN | 同上 | 同上 | 硬删除 |
| GET | /api/agents/[id]/logs | VIEWER | [logs/route.ts](../apps/web/src/app/api/agents/[id]/logs/route.ts) | 27 | take:50，无分页 |
| GET | /api/agents/[id]/skill-bindings | VIEWER | [skill-bindings/route.ts](../apps/web/src/app/api/agents/[id]/skill-bindings/route.ts) | 357 | SkillBinding[] |
| PUT | /api/agents/[id]/skill-bindings | MEMBER | 同上 | 同上 | 创建 Proposal+Checkpoint |
| GET | /api/agents/[id]/harness | VIEWER | [harness/route.ts](../apps/web/src/app/api/agents/[id]/harness/route.ts) | 95 | HarnessSnapshot[] |
| GET | /api/agents/[id]/governance | VIEWER | [governance/route.ts](../apps/web/src/app/api/agents/[id]/governance/route.ts) | 353 | 聚合 6 个数据源 |
| POST | /api/agents/[id]/propose | MEMBER | [propose/route.ts](../apps/web/src/app/api/agents/[id]/propose/route.ts) | 280 | 仅创建 HarnessProposal，不创建 Canary |
| POST | /api/agents/[id]/execute | MEMBER | [execute/route.ts](../apps/web/src/app/api/agents/[id]/execute/route.ts) | 18 | ⚠ 已实现但前端无入口 |
| POST | /api/agents/[id]/canary/decide | ADMIN | [canary/decide/route.ts](../apps/web/src/app/api/agents/[id]/canary/decide/route.ts) | 186 | 审批 Canary |
| POST | /api/rollbacks | ADMIN | [api/rollbacks/route.ts](../apps/web/src/app/api/rollbacks/route.ts) | 34 | ⚠ 期望 canaryId，前端传 snapshotId（P0） |
| POST | /api/agents/wizard-create | MEMBER | [wizard-create/route.ts](../apps/web/src/app/api/agents/wizard-create/route.ts) | 34 | 孤岛版 Wizard 入口（无 UI 引用） |

### 6.2 CODE_WIKI.md §6.1 错误声明修正表

CODE_WIKI.md §6.1 声称以下子路由存在，实际不存在：

| CODE_WIKI.md 声明 | 实际状态 | 修正说明 |
|-------------------|----------|----------|
| `/api/agents/[id]/connectors` | ❌ 不存在 | 连接器变更走 PATCH /api/agents/[id]（bindConnectors 字段） |
| `/api/agents/[id]/memory` | ❌ 不存在 | 记忆 API 在 /api/memory/* 路径下，与 agent 维度脱钩 |
| `/api/agents/[id]/canary` | ❌ 不存在 | 仅有 /api/agents/[id]/canary/decide（POST 审批） |

详见附录 B。

### 6.3 关键路由职责矩阵

| 路由 | 读 | 写 | 治理留痕 | 提案 | 灰度 | 回滚 |
|------|----|----|----------|------|------|------|
| /api/agents | ✅ | ✅ | ⚠ 重复审计 | ❌ | ❌ | ❌ |
| /api/agents/[id] | ✅ | ✅ | ✅ | ❌ | ❌ | ❌ |
| /api/agents/[id]/skill-bindings | ✅ | ✅ | ✅ | ✅ | ❌ | ❌ |
| /api/agents/[id]/harness | ✅ | ❌ | ❌ | ❌ | ❌ | ❌ |
| /api/agents/[id]/governance | ✅ | ❌ | ❌ | ❌ | ❌ | ❌ |
| /api/agents/[id]/propose | ❌ | ✅ | ✅ | ✅ | ❌ | ❌ |
| /api/agents/[id]/canary/decide | ❌ | ✅ | ✅ | ❌ | ✅ | ❌ |
| /api/rollbacks | ❌ | ✅ | ⚠ 字段不匹配 | ❌ | ❌ | ❌ |

---

## 7. 关键类与函数说明

### 7.1 服务层

#### 7.1.1 [apps/web/src/lib/server/agent-serializer.ts](../apps/web/src/lib/server/agent-serializer.ts)（28 行）

**职责**：序列化 Agent 实体为 API 响应

**关键函数**：`serializeAgent(agent)`

**问题**：
- 只做 JSON 反序列化
- **不脱敏、不隐藏字段**
- `...agent` 透传所有 DB 字段，可能泄露内部字段

#### 7.1.2 [apps/web/src/lib/server/agent-mutations.ts](../apps/web/src/lib/server/agent-mutations.ts)（125 行）

**职责**：Agent 实体的 PATCH / DELETE 操作

**关键函数**：
- `patchAgent(id, input)` — 更新 Agent
- `deleteAgent(id)` — 硬删除 Agent

**关键代码**：
- L86-90 注释明确 `bindSkills` 变更必须走 /skill-bindings 提案流程
- L90 `bindConnectors` 直接 `JSON.stringify` 入库（治理绕过）

#### 7.1.3 [apps/web/src/lib/server/agent-execute-service.ts](../apps/web/src/lib/server/agent-execute-service.ts)（52 行）

**职责**：执行智能体任务

**问题**：
- 不生成 TaskEnvelope（违反 AGENTS.md §3.3 必备字段）
- `duration: "1s"` 硬编码

#### 7.1.4 [apps/web/src/lib/server/agent-log.ts](../apps/web/src/lib/server/agent-log.ts)（48 行）

**职责**：写入 AgentLog

**关键函数**：`writeAgentLog(input)`

**问题**：
- 只写 AgentLog 表
- workflowRunId 是顶层字段但**无 traceId**（违反 §3.5 四层日志链关联）

#### 7.1.5 [apps/web/src/lib/server/manual-rollback-service.ts](../apps/web/src/lib/server/manual-rollback-service.ts)

**职责**：手动回滚 Canary

**关键类型**：`ManualRollbackInput`
- 只接受 `canaryId` 字段
- 不接受 `snapshotId`

**问题**：与前端 AgentDetailClient.tsx L379-388 字段不匹配，导致回滚 100% 失败

#### 7.1.6 [apps/web/src/lib/server/agent-wizard-service.ts](../apps/web/src/lib/server/agent-wizard-service.ts)（817 行）

**职责**：孤岛版 Wizard 的服务端实现

**关键能力**：
- LLM 解析（intent-service.ts parseWizardIntent）
- HarnessSnapshot 创建
- ApprovalCheckpoint 创建（acp- 前缀）
- Canary 配置创建

**问题**：
- 未持久化 SkillBinding / ConnectorSetup / MemoryPolicy
- `callbackTarget: "/api/agents/wizard-create/callback"` — 该路由不存在

#### 7.1.7 [apps/web/src/lib/server/evidence-helpers.ts](../apps/web/src/lib/server/evidence-helpers.ts)（572 行）

**职责**：派生智能体证据信息

**关键函数**：`getAgentEvidence(agent)`
- 派生 riskLevel / policySnapshotVersion / auditTraceId / leaseStatus / runtimeHealth

#### 7.1.8 [apps/web/src/lib/server/output-guard.ts](../apps/web/src/lib/server/output-guard.ts)

**职责**：DLP 输出防护（§6.7 机密防护）

**实现**：14 条 DLP 规则，拦截式（非过滤替换）

**说明**：本文档不披露具体规则正则（§6.7 合规）

### 7.2 类型与 Schema

#### 7.2.1 [apps/web/src/types/agent.ts](../apps/web/src/types/agent.ts)（78 行）

**关键声明**：
- L57-77：9 个 v3.5 派生字段（harnessStatus / riskLevel / activeCanaryId / latestProposalId 等）
- `source: 'builtin' | 'custom' | 'industry' | 'pack'`（但 Zod schema 不接受 'pack'）
- `harnessSpec?` 孤儿字段

#### 7.2.2 [prisma/schema.prisma](../prisma/schema.prisma)

| 模型 | 行号 | 说明 |
|------|------|------|
| Agent | L185-213 | 不含 9 个 v3.5 派生字段 |
| SkillBinding | L595-621 | 不含 version / orderId / automationLevel |
| AuditLog | L752-779 | 含 workflowRunId + traceId 双顶层字段 |
| HarnessSnapshot | L1585-1617 | 含 workflowRunId 顶层字段 |

### 7.3 工具函数

#### 7.3.1 [apps/web/src/lib/server/intent-service.ts](../apps/web/src/lib/server/intent-service.ts)

**关键函数**：`parseWizardIntent(input)`
- L350-396：函数定义
- L364-377：fallback 关键词匹配（confidence=0.5）
- L461-468：调用 `callLlmText`（Anthropic / DeepSeek via model-router）

#### 7.3.2 [apps/web/src/lib/server/audit.ts](../apps/web/src/lib/server/audit.ts)

**职责**：写入 AuditLog（治理真相源）

**AuditAction 清单**（部分，不含敏感参数）：
- `agent.create` / `agent.created`
- `agent.update` / `agent.delete`
- `proposal.create` / `proposal.approve` / `proposal.reject` / `proposal.rollback`
- `canary.decide` / `canary.promote` / `canary.rollback`
- `approval.requested` / `approval.granted` / `approval.rejected` / `approval.expired` / `approval.verified`
- `skill_binding.update`
- `harness.snapshot.created`

---

## 8. 依赖关系

### 8.1 模块依赖图

```
┌─────────────────────────────────────────────────────────────┐
│  apps/web/src/app/brain/agents/page.tsx                     │
│  └── imports AgentListClient                                │
│                                                             │
│  apps/web/src/app/brain/agents/[id]/page.tsx                │
│  └── imports AgentDetailClient                              │
└─────────────────────────────────────────────────────────────┘
                  │
                  ▼
┌─────────────────────────────────────────────────────────────┐
│  apps/web/src/components/brain/agents/                      │
│  ├── AgentListClient.tsx                                    │
│  │   ├── imports NewAgentDialog (⚠ 跨域)                    │
│  │   ├── imports HarnessStatusBadge (本地)                  │
│  │   └── imports AutomationLevelBadge (本地)                │
│  │                                                          │
│  ├── AgentDetailClient.tsx                                  │
│  │   ├── imports GovernanceTab (本地)                       │
│  │   ├── imports HarnessStatusBadge (本地)                  │
│  │   └── imports AutomationLevelBadge (本地)                │
│  │                                                          │
│  └── GovernanceTab.tsx                                      │
└─────────────────────────────────────────────────────────────┘
                  │
                  ▼
┌─────────────────────────────────────────────────────────────┐
│  apps/web/src/app/workspace/agents/_components/             │
│  └── new-agent-dialog.tsx (⚠ 被跨域 import)                 │
└─────────────────────────────────────────────────────────────┘
                  │
                  ▼
┌─────────────────────────────────────────────────────────────┐
│  apps/web/src/lib/server/                                   │
│  ├── agent-mutations.ts                                     │
│  ├── agent-serializer.ts                                    │
│  ├── agent-execute-service.ts                               │
│  ├── agent-wizard-service.ts                                │
│  ├── agent-log.ts                                           │
│  ├── manual-rollback-service.ts                             │
│  ├── evidence-helpers.ts                                    │
│  ├── output-guard.ts                                        │
│  ├── audit.ts                                               │
│  └── intent-service.ts                                      │
└─────────────────────────────────────────────────────────────┘
                  │
                  ▼
┌─────────────────────────────────────────────────────────────┐
│  prisma/schema.prisma                                       │
│  ├── Agent (L185-213)                                       │
│  ├── SkillBinding (L595-621)                                │
│  ├── AuditLog (L752-779)                                    │
│  ├── HarnessSnapshot (L1585-1617)                           │
│  ├── HarnessProposal                                        │
│  ├── HarnessCanary                                          │
│  └── ApprovalCheckpoint                                     │
└─────────────────────────────────────────────────────────────┘
```

### 8.2 跨域 import 违规

| 文件 | 行号 | 违规 import | 违反规则 |
|------|------|-------------|----------|
| [AgentListClient.tsx](../apps/web/src/components/brain/agents/AgentListClient.tsx) | L18 | `@/app/workspace/agents/_components/new-agent-dialog` | AGENTS.md §8.2 |

### 8.3 数据库模型依赖

```
Agent (主表)
├── 1:N SkillBinding
├── 1:N HarnessSnapshot
├── 1:N HarnessProposal
├── 1:N HarnessCanary
├── 1:N ApprovalCheckpoint
├── 1:N AgentLog
├── 1:N AuditLog
└── 1:N ActionReceipt
```

---

## 9. 项目运行方式

### 9.1 启动顺序

依据 [docs/ai-task-protocol.md](ai-task-protocol.md) 与 [CLAUDE.md](../CLAUDE.md)：

```bash
# 1. 启动 PostgreSQL（embedded-postgres，数据目录固定）
pnpm --filter @hermesclaw/web run start-db

# 2. 执行 Prisma migration + seed
pnpm --filter @hermesclaw/web run db:migrate
pnpm --filter @hermesclaw/web run db:seed

# 3. 启动 Web 开发服务器
pnpm --filter @hermesclaw/web run dev
# → http://localhost:3000/brain/agents
```

### 9.2 数据库管理脚本

依据项目记忆 `project_memory.md`：

| 脚本 | 路径 | 职责 |
|------|------|------|
| start-db.ts | apps/web/scripts/start-db.ts | 启动 embedded-postgres，数据目录 `/Users/Feng/.local/share/pgdata-v3` |
| stop-db.ts | apps/web/scripts/stop-db.ts | 停止 embedded-postgres |
| fix-admin.ts | apps/web/scripts/fix-admin.ts | 重置 admin 密码、创建用户、管理 workspace 所有权 |

**硬约束**：
- PostgreSQL 数据目录必须为 `/Users/Feng/.local/share/pgdata-v3`
- Admin 密码必须通过 `ADMIN_PASSWORD` 环境变量设置（seed.ts 不含默认值）
- 数据库连接使用 `DATABASE_URL` 环境变量

### 9.3 治理流水线

依据 AGENTS.md §3.5 + §4：

```
执行 → 反馈 → 评估 → 提案 → 审批 → 灰度(Canary) → 生效 → 复盘
  │       │       │       │       │       │         │       │
  │       │       │       │       │       │         │       └─ AuditLog: review.completed
  │       │       │       │       │       │         └─ AuditLog: canary.promoted
  │       │       │       │       │       └─ HarnessCanary (canary/decide)
  │       │       │       │       └─ ApprovalCheckpoint (acp- 前缀，72h/24h 时效)
  │       │       │       └─ HarnessProposal (propose)
  │       │       └─ harness-eval.ts (LLM + 规则)
  │       └─ ActionReceipt + ExecutionSummary
  └─ TaskEnvelope (必备 12 字段)
```

**本模块涉及的治理留痕点**：
- POST /api/agents → `agent.create` / `agent.created`（⚠ 重复）
- PUT /api/agents/[id]/skill-bindings → `proposal.create` + `approval.requested`
- POST /api/agents/[id]/propose → `proposal.create`
- POST /api/agents/[id]/canary/decide → `canary.decide`
- POST /api/rollbacks → `proposal.rollback`（⚠ 字段不匹配，100% 失败）

---

## 10. 治理数据链闭环分析

### 10.1 闭环理想路径

```
[新建智能体]
  └─ 创建 Agent + HarnessSnapshot + ApprovalCheckpoint + Canary
       │
       ├─ [技能绑定]
       │    └─ PUT /skill-bindings → HarnessProposal + ApprovalCheckpoint
       │         │
       │         └─ [审批] → canary/decide → Canary 灰度
       │               │
       │               └─ [回滚] → /api/rollbacks → ManualRollbackInput
       │
       ├─ [连接器]
       │    └─ PATCH /api/agents/[id]（bindConnectors）→ ⚠ 应走 Proposal 流程
       │
       ├─ [记忆权限]
       │    └─ /api/agents/[id]/memory → ⚠ 路由不存在
       │
       ├─ [运行日志]
       │    └─ GET /logs → AgentLog[] → workflowRunId 关联 AuditLog
       │
       ├─ [Harness 版本]
       │    └─ GET /harness → HarnessSnapshot[] → 渲染真实版本
       │
       └─ [治理]
            └─ GET /governance → 6 数据源聚合 → 审批操作
```

### 10.2 实际断点

| # | 位置 | 断点描述 | 严重程度 | 影响范围 |
|---|------|----------|----------|----------|
| B1 | 新建智能体 | 落地版 Wizard 不创建 HarnessSnapshot/ApprovalCheckpoint/Canary | P0 | 所有新建智能体无治理基础 |
| B2 | 新建智能体 | 落地版 L268 调用 `/api/agents/interpret-intent` 不存在 | P1 | 意图解析失败 |
| B3 | 连接器 Tab | bindConnectors 直写入库，绕过 Proposal 流程 | P1 | 连接器变更无治理留痕 |
| B4 | 记忆权限 Tab | 完全本地占位，不调 API，不持久化 | P1 | 用户操作丢失 |
| B5 | 运行日志 Tab | AgentLog 无 traceId，无法关联 AuditLog | P2 | 四层日志链断裂 |
| B6 | 运行日志 Tab | workflowRunId 链接 href 指向当前页自身 | P2 | 跳转失效 |
| B7 | Harness Tab | 六大组件版本号硬编码 v1.0.0 | P2 | 渲染失真 |
| B8 | Harness Tab | Canary 进度条硬编码 width:100% | P2 | 渲染失真 |
| B9 | 治理 Tab | propose 路由不创建 Canary | P1 | 提案→灰度链路断开 |
| B10 | 治理 Tab | 回滚字段不匹配（snapshotId vs canaryId） | P0 | 回滚 100% 失败 |
| B11 | 主页面 | 调用 /api/agents 而非 /api/brain/agents | P1 | §8.2 边界违规 |
| B12 | 主页面 | import workspace 路径下的 NewAgentDialog | P1 | §8.2 边界违规 |
| B13 | API | POST /api/agents 重复审计（agent.create + agent.created） | P2 | 审计冗余 |
| B14 | 服务层 | agent-execute-service 不生成 TaskEnvelope | P1 | 违反 §3.3 必备字段 |
| B15 | 服务层 | agent-serializer 不脱敏，透传所有 DB 字段 | P2 | 潜在字段泄露 |
| B16 | 类型 | TS 类型声明 9 个 v3.5 字段，Prisma 无对应列 | P2 | 类型与 DB 不一致 |
| B17 | 类型 | SkillBinding 类型含 version/orderId/automationLevel，Prisma 无 | P2 | 同上 |
| B18 | API | /api/agents/[id]/execute 已实现但前端无入口 | P3 | 代码资产闲置 |
| B19 | Wizard | 孤岛版 wizard-create 完整但无 UI 入口 | P3 | 代码资产闲置 |
| B20 | Wizard | wizard-create callbackTarget 路由不存在 | P2 | 回调失败 |

### 10.3 闭环缺口分级

```
                      完整闭环理想路径
                              │
              ┌───────────────┼───────────────┐
              │               │               │
        新建智能体         详情页 7 Tab      治理操作
              │               │               │
              ▼               ▼               ▼
        ❌ B1, B2        ❌ B3-B8         ❌ B9, B10
        (P0+P1)          (P1+P2)          (P0+P1)
              │               │               │
              └───────────────┼───────────────┘
                              │
                              ▼
                    整体闭环状态：❌ 未形成
```

**核心结论**：
1. **新建智能体无治理基础**（B1）：所有新建智能体缺少 HarnessSnapshot / ApprovalCheckpoint / Canary，治理闭环从源头断链
2. **回滚操作 100% 失败**（B10）：前端传 snapshotId，后端要 canaryId，字段不匹配
3. **连接器变更绕过治理**（B3）：与技能绑定形成治理不对称
4. **记忆权限完全断链**（B4）：用户操作不持久化
5. **§8.2 边界整体未落地**（B11, B12）：/api/brain/* 管道缺失

---

## 11. 附录

### 附录 A：问题清单（按严重程度排序）

#### P0（阻断级，影响核心功能）

| # | 问题 | 位置 | 修复方向 |
|---|------|------|----------|
| B1 | 落地版 Wizard 不创建 HarnessSnapshot/ApprovalCheckpoint/Canary | new-agent-dialog.tsx L744 | 改用孤岛版 Wizard 或补齐治理链路 |
| B10 | 回滚字段不匹配（snapshotId vs canaryId） | AgentDetailClient.tsx L379-388 ↔ api/rollbacks/route.ts L34 | 前端改传 canaryId 或后端接受 snapshotId |

#### P1（严重，影响治理闭环）

| # | 问题 | 位置 | 修复方向 |
|---|------|------|----------|
| B2 | /api/agents/interpret-intent 路由不存在 | new-agent-dialog.tsx L268 | 补建路由或移除调用 |
| B3 | 连接器变更绕过 Proposal 流程 | agent-mutations.ts L90 | 改走 /skill-bindings 类似的提案流程 |
| B4 | 记忆权限 Tab 完全本地占位 | AgentDetailClient.tsx L826-908 | 接入 /api/memory/* 或新建 /api/agents/[id]/memory |
| B9 | propose 路由不创建 Canary | propose/route.ts | 补齐 Canary 创建逻辑 |
| B11 | 调用 /api/agents 而非 /api/brain/agents | AgentListClient.tsx L160 | 建立 /api/brain/agents 管道 |
| B12 | 跨域 import NewAgentDialog | AgentListClient.tsx L18 | 将 NewAgentDialog 迁移至 brain 域 |
| B14 | agent-execute-service 不生成 TaskEnvelope | agent-execute-service.ts | 补齐 TaskEnvelope 12 必备字段 |

#### P2（中等，影响数据准确性）

| # | 问题 | 位置 | 修复方向 |
|---|------|------|----------|
| B5 | AgentLog 无 traceId | agent-log.ts | 补齐 traceId 顶层字段 |
| B6 | workflowRunId 链接指向当前页 | AgentDetailClient.tsx L970-976 | 修正 href 指向 workflow-run 详情 |
| B7 | Harness 六大组件版本号硬编码 | AgentDetailClient.tsx L1067-1073 | 从 HarnessSnapshot 读取真实版本 |
| B8 | Canary 进度条硬编码 | AgentDetailClient.tsx L1217-1221 | 从 HarnessCanary 读取真实进度 |
| B13 | POST /api/agents 重复审计 | api/agents/route.ts | 合并为单次审计 |
| B15 | agent-serializer 不脱敏 | agent-serializer.ts | 增加字段白名单 |
| B16 | TS 类型声明 9 个 v3.5 字段，Prisma 无 | types/agent.ts ↔ schema.prisma L185-213 | 同步类型与 schema |
| B17 | SkillBinding 类型字段缺失 | types/agent.ts ↔ schema.prisma L595-621 | 同步 |
| B20 | wizard-create callbackTarget 路由不存在 | agent-wizard-service.ts L159 | 补建 callback 路由或移除引用 |

#### P3（低，代码资产闲置）

| # | 问题 | 位置 | 修复方向 |
|---|------|------|----------|
| B18 | /api/agents/[id]/execute 前端无入口 | execute/route.ts | 添加 UI 入口或移除路由 |
| B19 | 孤岛版 Wizard 无 UI 入口 | AgentCreationWizard.tsx | 替换落地版或移除孤岛版 |

### 附录 B：CODE_WIKI.md §6.1 错误声明修正表

[CODE_WIKI.md](../CODE_WIKI.md) §6.1 声称以下 `/api/agents/[id]/*` 子路由存在，实际不存在：

| CODE_WIKI.md 声明 | 实际状态 | 修正说明 | 建议动作 |
|-------------------|----------|----------|----------|
| `/api/agents/[id]/connectors` | ❌ 不存在 | 连接器变更走 PATCH /api/agents/[id]（bindConnectors 字段直写） | 修正 CODE_WIKI.md §6.1 |
| `/api/agents/[id]/memory` | ❌ 不存在 | 记忆 API 在 /api/memory/* 路径下，与 agent 维度脱钩 | 修正 CODE_WIKI.md §6.1 |
| `/api/agents/[id]/canary` | ❌ 不存在 | 仅有 /api/agents/[id]/canary/decide（POST 审批） | 修正 CODE_WIKI.md §6.1 |

### 附录 C：字段映射总表（TS 类型 vs Prisma 模型 vs API 返回）

| 字段 | TS 类型 (types/agent.ts) | Prisma 模型 (schema.prisma) | API 返回 (/api/agents/[id]) | 状态 |
|------|--------------------------|------------------------------|------------------------------|------|
| id | ✅ | ✅ (L185-213) | ✅ | 一致 |
| name | ✅ | ✅ | ✅ | 一致 |
| status | ✅ | ✅ | ✅ | 一致 |
| description | ✅ | ✅ | ✅ | 一致 |
| industryId | ✅ | ✅ | ✅ | 一致 |
| roleTemplate | ✅ | ✅ | ✅ | 一致 |
| bindSkills | ✅ | ✅ | ✅ | 一致 |
| bindConnectors | ✅ | ✅ | ✅ | 一致 |
| harnessStatus | ✅ (L57-77) | ❌ | ❌ | **不一致** |
| riskLevel | ✅ | ❌ | ❌ | **不一致** |
| activeCanaryId | ✅ | ❌ | ❌ | **不一致** |
| latestProposalId | ✅ | ❌ | ❌ | **不一致** |
| policySnapshotVersion | ✅ | ❌ | ❌ | **不一致** |
| auditTraceId | ✅ | ❌ | ❌ | **不一致** |
| leaseStatus | ✅ | ❌ | ❌ | **不一致** |
| runtimeHealth | ✅ | ❌ | ❌ | **不一致** |
| source | ✅ (`'builtin' \| 'custom' \| 'industry' \| 'pack'`) | ✅ | ✅ | Zod 不接受 'pack' |
| harnessSpec | ✅ (孤儿字段) | ❌ | ❌ | **不一致** |

**SkillBinding 字段映射**：

| 字段 | TS 类型 | Prisma 模型 (L595-621) | API 返回 | 状态 |
|------|---------|------------------------|----------|------|
| id | ✅ | ✅ | ✅ | 一致 |
| agentId | ✅ | ✅ | ✅ | 一致 |
| skillId | ✅ | ✅ | ✅ | 一致 |
| version | ✅ | ❌ | ❌ | **不一致** |
| orderId | ✅ | ❌ | ❌ | **不一致** |
| automationLevel | ✅ | ❌ | ❌ | **不一致** |

### 附录 D：文档交叉索引

| 文档 | 章节 | 关联 |
|------|------|------|
| [AGENTS.md](../AGENTS.md) | §3 运行时契约 | 本文档 §6, §7, §10 |
| [AGENTS.md](../AGENTS.md) | §4 Harness 治理 | 本文档 §4, §5, §10 |
| [AGENTS.md](../AGENTS.md) | §6 治理安全审计 | 本文档 §6, §7, §10 |
| [AGENTS.md](../AGENTS.md) | §8.2 三域 Store 隔离 | 本文档 §2.4, §3.5, §8.2 |
| [AGENTS.md](../AGENTS.md) | §12 UIRR 五层流程 | 本文档 §1.4, §10 |
| [CLAUDE.md](../CLAUDE.md) | §2.3 Runtime-First Evolution | 本文档 §5.3, §10 |
| [CLAUDE.md](../CLAUDE.md) | §16 UIRR 五层清单 | 本文档 §1.4 |
| [CODE_WIKI.md](../CODE_WIKI.md) | §6.1 API 路由 | 本文档 §6, 附录 B（修正） |
| [docs/ai-task-protocol.md](ai-task-protocol.md) | 任务协议 | 本文档生成依据 |

---

## 文档生成元数据

| 字段 | 值 |
|------|-----|
| 文档版本 | 1.0.0 |
| 生成日期 | 2026-07-19 |
| 生成方式 | 4 路并行 Explore 子代理 + 主代理整合 |
| 审查文件数 | 17 个源码文件 + Prisma schema + 类型定义 |
| 识别问题数 | 20 条（P0×2, P1×7, P2×9, P3×2） |
| 治理断点数 | 10 处（详见 §10.2） |
| 协议合规 | docs/ai-task-protocol.md（Plan 获批后生成） |
| §6.7 机密防护 | ✅ 不复述 System Prompt、不披露敏感阈值、不展开 DLP 规则 |
| UIRR 决策 | L1-L5 ❌，L6 自研文档为唯一路径 |

---

**文档结束**

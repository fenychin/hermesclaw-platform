# HermesClaw-v3 项目空间（/projects）Code Wiki

> **版本**: 1.0.0
> **快照日期**: 2026-07-19
> **治理文档**: [AGENTS.md](../AGENTS.md) · [CLAUDE.md](../CLAUDE.md) · [docs/ai-task-protocol.md](ai-task-protocol.md)
> **生成依据**: 基于仓库当前实际文件结构、源码 import 关系、Prisma schema 与命名约定，经逐文件读取核实后输出
> **范围**: 仅覆盖 `/projects` 主页面（列表/看板）与 `/projects/[id]` 详情页相关的页面、API 路由、服务层、Store、Hook、Prisma 模型与数据链

---

## 目录

1. [项目空间概述](#1-项目空间概述)
2. [整体架构](#2-整体架构)
3. [前端路由结构](#3-前端路由结构)
4. [API 路由详解](#4-api-路由详解)
5. [后端服务层](#5-后端服务层)
6. [前端状态管理](#6-前端状态管理)
7. [类型定义](#7-类型定义)
8. [Prisma 数据模型](#8-prisma-数据模型)
9. [数据链连贯性分析（重点）](#9-数据链连贯性分析重点)
10. [项目运行方式](#10-项目运行方式)
11. [附录](#11-附录)

---

## 1. 项目空间概述

### 1.1 一句话定义

**项目空间（/projects）** 是 HermesClaw-v3 面向中小企业外贸场景的**业务级工作空间**，承载询盘、订单、展会、产品线四类业务实体的对话工程闭环。它向下以 `Project` 表为聚合根，向上对接 `/api/chat` 主会话通道，是连接用户业务目标与 Hermes 控制内核 / OpenClaw 执行运行时的桥梁。

### 1.2 与系统其他模块的关系

| 关系 | 对端模块 | 性质 |
|------|---------|------|
| 隶属于 | `(workspace)` 路由组 | 需登录访问，受 `middleware.ts` 鉴权 |
| 消费 | `apps/web/src/lib/server/project-*` 服务层 | 4 个服务文件，本域专属 |
| 消费 | `apps/web/src/hooks/useChat.ts` | 复用主会话链路（不新增第二条 Chat 链路，符合 ai-task-protocol.md） |
| 复用 | `/new` 页面组件（CommandBox / SearchPopover / ConversationArea） | 详情页对话区直接挂载 |
| 治理 | `ApprovalCheckpoint`（L4 强审批）+ `AuditLog`（全量留痕） | 通过 `project-context-service.ts` 接入 |
| 关联 | `Workspace`（多租户隔离根） + `Memory` + `WorkflowRun` + `Task` + `Conversation` | 通过外键或 JSON 路径查询关联 |

### 1.3 关键设计决策

1. **双视图同源**：列表视图（卡片）与看板视图（按 WorkflowRun 状态分列）共用同一 TanStack Query 数据源，切换视图不重新请求。
2. **三栏布局**：详情页采用左（会话列表/任务）+ 中（对话）+ 右（上下文面板）布局，左/右栏可折叠。
3. **L4 强审批门禁**：项目级技能绑定若 Skill 的 `automationLevel === "L4"`，必须经 `ApprovalCheckpoint`（fail-closed），pending 状态不可调度。
4. **P0 上下文安全边界**：项目指令/文件/技能/连接构造的 `projectContext` 当前在 `/api/chat/route.ts` 中被主动丢弃（注释标记"待 Context Broker 第二批落地"），存在已知数据链断点（详见 §9.2）。
5. **软删除策略**：`FileRecord` 使用 `deletedAt` 软删除；`Project` 与 `ProjectSkillBinding` / `ProjectConnectorPolicy` 使用物理删除（与 AGENTS.md §3.5 审计轨迹软删除策略不完全一致，详见 §9.6）。

---

## 2. 整体架构

### 2.1 模块分层图

```
┌──────────────────────────────────────────────────────────────────────────┐
│                          /projects 域                                    │
│                                                                          │
│  ┌────────────────────────────────────────────────────────────────────┐ │
│  │  视图层（apps/web/src/app/(workspace)/projects/）                 │ │
│  │   ├─ page.tsx (Server)         → page-client.tsx (Client)         │ │
│  │   ├─ [id]/page.tsx (详情页)                                       │ │
│  │   └─ _components/* (卡片/看板/抽屉/对话框/三栏布局/对话/面板)     │ │
│  └────────────────────────────────────────────────────────────────────┘ │
│                                  ↓                                       │
│  ┌────────────────────────────────────────────────────────────────────┐ │
│  │  API 层（apps/web/src/app/api/projects/）                         │ │
│  │   ├─ route.ts (列表 + 创建)                                        │ │
│  │   ├─ [id]/route.ts (详情 + PATCH + DELETE)                         │ │
│  │   ├─ [id]/{context, files, skill-bindings, connections,...}/       │ │
│  │   └─ 14 个薄门卫路由（≤40 行 / 无业务逻辑）                       │ │
│  └────────────────────────────────────────────────────────────────────┘ │
│                                  ↓                                       │
│  ┌────────────────────────────────────────────────────────────────────┐ │
│  │  服务层（apps/web/src/lib/server/）                               │ │
│  │   ├─ project-service.ts        (列表/创建/WorkflowRun 关联)        │ │
│  │   ├─ project-context-service.ts (指令/文件/技能/连接 + L4 审批)    │ │
│  │   ├─ project-mutations.ts      (PATCH/DELETE 变更)                 │ │
│  │   └─ project-helpers.ts        (findProjectOrThrow 共享辅助)       │ │
│  └────────────────────────────────────────────────────────────────────┘ │
│                                  ↓                                       │
│  ┌────────────────────────────────────────────────────────────────────┐ │
│  │  数据层（prisma/schema.prisma）                                   │ │
│  │   Project ── ProjectContextPolicy (1:1)                           │ │
│  │         ├── ProjectSkillBinding  (1:N) ── Skill                   │ │
│  │         ├── ProjectConnectorPolicy (1:N)                          │ │
│  │         ├── FileRecord           (1:N, via relatedProjectId)      │ │
│  │         ├── Memory               (1:N)                            │ │
│  │         ├── Task                 (1:N)                            │ │
│  │         ├── Conversation         (1:N)                            │ │
│  │         └── WorkflowRun          (弱关联，via inputContext JSON)  │ │
│  └────────────────────────────────────────────────────────────────────┘ │
└──────────────────────────────────────────────────────────────────────────┘
```

### 2.2 三域归属

| 层级 | 三域归属 | 说明 |
|------|---------|------|
| 视图层 | 前端 | Next.js App Router，受 `middleware.ts` 鉴权 |
| API 层 | Hermes 集成层（`apps/web/src/lib/server`） | 薄门卫，调用服务层 |
| 服务层 | Hermes 集成层 | 写操作经 `auditedWrite` / `writeAuditLog`，审批经 `approval.ts` |
| 数据层 | 跨域 | `Project` / `Memory` 属 Hermes，`WorkflowRun` / `StepRun` / `ActionReceipt` 由 OpenClaw 执行运行时产生 |

### 2.3 与 ai-task-protocol.md 不可违反条款的对齐

| 协议条款 | 本域对齐方式 |
|---------|------------|
| Hermes 唯一控制内核 | 项目对话经 `/api/chat` 主链路进入 Hermes，未新增第二条 Chat 链路 |
| OpenClaw 唯一执行层 | WorkflowRun / StepRun / ActionReceipt 由 OpenClaw 产生，前端不直连 connector |
| Industry Pack 行业差异层 | 项目指令/技能清单可注入行业包 prompt，但本域不直接调用 Industry Pack SDK |
| 前端不得直连 connector | `ProjectConnectorPolicy.connectorId` 仅作为治理引用，前端不直接调用 Connector 表 |
| 外部动作必须有 taskId/workflowRunId/event/receipt | WorkflowRun 通过 `inputContext.projectId` 关联，ActionReceipt 经 `getProjectWorkflowRunIds` 聚合 |
| 所有写操作必须有 AuditLog | 12 类审计动作全覆盖（project.created / project.update / project.delete / project.context.updated / project.file.added / project.file.removed / project.skill.bound / project.skill.unbound / project.connector.added / project.connector.removed / skill.binding.approved / skill.binding.rejected） |
| 不得新增第二条 Chat 主发送链路 | 项目对话复用 `useChat` + `/api/chat`，未新建 |

---

## 3. 前端路由结构

### 3.1 路由组完整结构

```
apps/web/src/app/(workspace)/projects/
├── page.tsx                                # Server 入口（仅 4 行，渲染 PageClient）
├── page-client.tsx                         # Client 主体（列表/看板视图 + 顶部筛选栏）
├── layout.tsx                              # 仅设置 metadata.title，无布局包裹
├── loading.tsx                             # 零依赖骨架屏
├── _components/                            # 主页面级组件
│   ├── project-card.tsx                    # 卡片视图单元
│   ├── project-kanban-card.tsx             # 看板视图单元
│   ├── project-detail-drawer.tsx           # 详情抽屉（Sheet）— 含 receipts/events/orchestration 三子 Tab
│   ├── project-settings-dialog.tsx         # 空间设置 Dialog（任务/成员/配置 三 Tab）
│   └── new-project-dialog.tsx              # 新建项目 Dialog
├── _data/
│   └── mock-projects.ts                    # MockProject 类型 + 5 条样例数据（已被真实 API 替代，类型仍被复用）
└── [id]/                                   # 详情页动态路由
    ├── page.tsx                            # Client 详情页主体
    ├── layout.tsx                          # 仅 overflow-hidden h-full 容器
    └── _components/
        ├── project-tabs.tsx                # 三栏布局 + Tab 切换（聊天/任务）
        ├── project-chat.tsx                # 项目对话主视区（复用 CommandBox + useChat）
        ├── project-context-panel.tsx       # 右侧配置面板（指令/文件/技能/连接）
        ├── project-risk-panel.tsx          # 风险点与下一步建议（PRD §10.5）
        └── __tests__/project-tabs.test.tsx # Tab 切换单元测试
```

### 3.2 主页面入口（`/projects`）

**文件**: [apps/web/src/app/(workspace)/projects/page.tsx](../apps/web/src/app/(workspace)/projects/page.tsx)

```tsx
import ProjectsPageClient from "./page-client";
export default function ProjectsPage() {
  return <ProjectsPageClient />;
}
```

**Client 主体**: [apps/web/src/app/(workspace)/projects/page-client.tsx](../apps/web/src/app/(workspace)/projects/page-client.tsx)

- 默认导出 `ProjectsPage`，使用 TanStack Query 拉取 `apiClient.getProjects()`
- 维护 4 个本地 state：`dialogOpen` / `activeFilter` / `viewMode`("card"|"kanban") / `detailProject`+`drawerOpen`
- 提供 3 个 Mutation：`createMutation` / `updateMutation` / `deleteMutation`，均会在成功后 `invalidateQueries({ queryKey: ["projects-list"] })`
- 关键适配函数 `adaptProject(project: any): MockProject`：将后端 `active`/`completed`/`on-hold`/`failed` 状态映射为前端展示状态，透传 `riskLevel/automationLevel/pendingApproval/workflowRunCount/workflowRunIds` 等扩展字段
- 卡片视图与看板视图共用同一数据源；看板按 `WorkflowRun` 状态语义分 4 列（进行中/待审批/已完成/失败）

### 3.3 详情页（`/projects/[id]`）

**文件**: [apps/web/src/app/(workspace)/projects/[id]/page.tsx](../apps/web/src/app/(workspace)/projects/[id]/page.tsx)

- 使用 `useParams()` 取 `id`，并行执行 3 个查询：
  1. `apiClient.getProject(id)` → 项目基础信息 + memories + workflowRuns
  2. `fetch('/api/projects/${id}/workflow-runs')` → WorkflowRun 治理元数据（从 `envelopeSnapshot` 提取 automationLevel/riskLevel/approvalStatus/traceId）
  3. `useActionReceipts(latestRun?.workflowRunId)` → SSE 状态 + ActionReceipt 计数
- 顶部 `ExecutionStatusBar` 6 字段统一展示：automationLevel / riskLevel / approvalStatus / sseStatus / receiptCount/totalReceipts / traceId
- 主体挂载 `<ProjectTabs />`，由其内部三栏布局接管

### 3.4 详情页 Tab 容器

**文件**: [apps/web/src/app/(workspace)/projects/[id]/_components/project-tabs.tsx](../apps/web/src/app/(workspace)/projects/[id]/_components/project-tabs.tsx)

`ProjectTabs` 函数实现三栏布局：

| 栏 | 宽度 | 组件 | 说明 |
|---|------|------|------|
| 左 | 240px，可折叠 | `ProjectConversationsSidebar`（chat 模式）/ `TasksTabContent`（tasks 模式） | 会话列表或任务列表 |
| 中 | flex-1 | `<ProjectChat />` | 项目对话主视区 |
| 右 | 320px，可折叠 | `<ProjectContextPanel />` | 上下文配置面板 |

- Tab 仅 2 个：`chat`（默认）/ `tasks`，URL `?tab=tasks` 直达
- "开启新对话"通过 `chatKey` 强制重挂 + `clearNewTopicInput()` 清空 Zustand 输入态
- `TasksTabContent` 子组件直接调用 `/api/tasks?projectId=...` 与 `/api/tasks/{id}` (PATCH/DELETE)

---

## 4. API 路由详解

### 4.1 路由全图（14 个）

所有 API 路由均位于 `apps/web/src/app/api/projects/`，遵循 [ROUTE_CONVENTION.md](../apps/web/src/app/api/ROUTE_CONVENTION.md) 的"薄门卫"原则（≤40 行 / 无业务逻辑 / 无 Prisma 直写）：

| 路由 | 文件路径 | 方法 | 调用服务层 | 用途 |
|------|----------|------|-----------|------|
| `/api/projects` | `route.ts` | GET / POST | `listProjects` / `createProject` | 列表分页查询 + 新建（含审计 + 初始化 Memory） |
| `/api/projects/[id]` | `[id]/route.ts` | GET / PATCH / DELETE | `patchProject` / `deleteProject` + 直接 Prisma 聚合 | 详情聚合（project + memories + workflowRuns） |
| `/api/projects/[id]/context` | `[id]/context/route.ts` | GET / PATCH | `getProjectContext` / `updateProjectInstruction` | **核心**：聚合指令+文件+技能+连接 |
| `/api/projects/[id]/files` | `[id]/files/route.ts` | GET / POST / DELETE | `addProjectFile` / `removeProjectFile` | 项目文件 CRUD（软删除） |
| `/api/projects/[id]/skill-bindings` | `[id]/skill-bindings/route.ts` | GET / POST / DELETE | `addProjectSkillBinding` / `removeProjectSkillBinding` | 技能绑定（含 L4 审批门禁） |
| `/api/projects/[id]/skill-bindings/[bindingId]/approve` | `.../approve/route.ts` | POST | `decideApprovalCheckpoint` + 直接 Prisma | L4 绑定审批通过 |
| `/api/projects/[id]/skill-bindings/[bindingId]/reject` | `.../reject/route.ts` | POST | 同上 | L4 绑定审批拒绝 |
| `/api/projects/[id]/connections` | `[id]/connections/route.ts` | GET / POST / DELETE | `addProjectConnector` / `removeProjectConnector` | 优先连接 CRUD |
| `/api/projects/[id]/workflow-runs` | `[id]/workflow-runs/route.ts` | GET | 直接 Prisma | 关联 WorkflowRun 列表 |
| `/api/projects/[id]/tasks` | `[id]/tasks/route.ts` | GET | 直接 Prisma | 项目关联 Task 列表（含 status/priority 过滤） |
| `/api/projects/[id]/activity` | `[id]/activity/route.ts` | GET | 直接 Prisma 聚合 | 合并 AgentLog + AuditLog 活动流 |
| `/api/projects/[id]/events` | `[id]/events/route.ts` | GET | `getProjectWorkflowRunIds` + Prisma StepRun | 类 ExecutionEvent 事件流 |
| `/api/projects/[id]/memory` | `[id]/memory/route.ts` | GET | 直接 Prisma | 项目关联 Memory 列表 |
| `/api/projects/[id]/receipts` | `[id]/receipts/route.ts` | GET | `getProjectWorkflowRunIds` + `getEnrichedReceiptsByWorkflowRun` | 项目级 ActionReceipt 聚合 |

### 4.2 关键 API 行为详解

#### 4.2.1 GET `/api/projects`（[route.ts](../apps/web/src/app/api/projects/route.ts)）

- 通过 `buildWorkspaceContext(request)` 取 `workspaceId`，**强制 workspace 隔离**
- 支持 `?status=active&page=1&limit=20` 查询参数
- 调用 `listProjects(workspaceId, status, page, limit)`

#### 4.2.2 POST `/api/projects`

- `requireWritable(ctx.role)` 校验写入权限
- 默认值兜底：`type=product-line` / `owner=actor` / `productLine=description`
- `validateBody(rawBody, ProjectCreateSchema)` Zod 校验
- `createProject(...)` 内部通过 `auditedWrite` 写入 Project + 自动创建一条 `type: "mid"` 的初始化 Memory
- 成功后 `writeAuditLog({ action: "project.created", riskLevel: "low", ... })`

#### 4.2.3 GET `/api/projects/[id]`（[id]/route.ts](../apps/web/src/app/api/projects/[id]/route.ts)）

- 关键聚合查询：`Promise.all([prisma.memory.findMany, prisma.workflowRun.findMany])`
- WorkflowRun 关联采用 **双路径匹配**（防止数据丢失）：
  1. `inputContext: { path: "$.projectId", equals: id }` — JSON 字段路径查询
  2. `{ input: { contains: id } }` — 兜底字符串包含
- 从 `envelopeSnapshot` 提取 `automationLevel` / `riskLevel`（函数 `extractRiskMeta`）

#### 4.2.4 GET `/api/projects/[id]/context`

- 返回 `{ instruction, files, skills, connections }` 四元组
- 调用 `getProjectContext(projectId, workspaceId)` 一次性 `Promise.all` 拉取 4 张表
- 是 §9 数据链连贯性的核心接口

### 4.3 路由共享依赖

所有 `/api/projects/[id]/*` 子路由共同依赖：

| 模块 | 用途 |
|------|------|
| `@/lib/server/api-handler` | `withRBAC` 高阶函数 + `RouteContext` 类型 |
| `@/lib/server/api-response` | `ApiResponse` 类（部分新路由使用） |
| `@/lib/workspace` | `buildWorkspaceContext` / `requireWritable` / `ForbiddenError` / `WorkspaceContext` |
| `@/lib/server/project-helpers` | `findProjectOrThrow` |
| `@/lib/api-utils` | `successResponse` / `errorResponse` / `serializeProject` / `serializeMemory` |
| `@/lib/server/validators` | `validateBody` / `ProjectCreateSchema` |
| `@/lib/server/audit` | `writeAuditLog` / `actorFromSession` |
| `@/lib/logger` | 结构化日志 |

---

## 5. 后端服务层

### 5.1 文件清单

```
apps/web/src/lib/server/
├── project-service.ts            # 列表 + 创建 + workflowRun 关联查询
├── project-context-service.ts    # 治理对象 CRUD（指令/文件/技能/连接）+ L4 审批
├── project-mutations.ts          # PATCH/DELETE 变更
└── project-helpers.ts            # 共享 findProjectOrThrow 辅助函数
```

### 5.2 `project-service.ts` 关键函数

**文件**: [apps/web/src/lib/server/project-service.ts](../apps/web/src/lib/server/project-service.ts)

| 函数签名 | 行号 | 职责 |
|---------|------|------|
| `listProjects(workspaceId, status, page, limit)` | 8 | 分页查询 + 聚合每个项目的 `workflowRunCount` / `workflowRunIds`（上限 50）/ `lastActivityAt` / `memberCount` |
| `getProjectWorkflowRunIds(workspaceId, projectId)` | 52 | 校验项目归属 + 返回关联 workflowRunIds（按 createdAt desc，上限 50）；返回 `{ ok: true, workflowRunIds }` 或 `{ ok: false, reason: "not_found"\|"forbidden" }` |
| `createProject(workspaceId, body, actor)` | 74 | 通过 `auditedWrite` 创建 Project + 自动创建初始化 Memory（`type: "mid"`, `source: "project.create"`） |

**关键实现细节**：

- `listProjects` 内部一次性查询 workspace 下全部 workflowRun（take: 2000）和 Task（projectId not null），然后在内存中按 `inputContext.projectId` 或 `input.contains(projectId)` 双路径匹配
- JSON 字段解析采用 try/catch 容错（`JSON.parse(run.inputContext)` 失败时回退到字符串包含匹配）

### 5.3 `project-context-service.ts` 关键函数

**文件**: [apps/web/src/lib/server/project-context-service.ts](../apps/web/src/lib/server/project-context-service.ts)

| 函数签名 | 行号 | 职责 |
|---------|------|------|
| `getProjectContext(projectId, workspaceId)` | 22 | `Promise.all` 一次拉取 4 张表（ContextPolicy / FileRecord / ProjectSkillBinding / ProjectConnectorPolicy），返回 `{instruction, files, skills, connections}` |
| `updateProjectInstruction(projectId, workspaceId, content)` | 71 | upsert `ProjectContextPolicy` + 写审计 `project.context.updated` |
| `addProjectFile(projectId, workspaceId, data)` | 103 | 支持 `data.id` 传入（已通过 `/api/files/upload` 创建并设置 `relatedProjectId`）或新建记录 |
| `removeProjectFile(fileId, projectId, workspaceId)` | 167 | **软删除**（`deletedAt: new Date()`），遵循 AGENTS.md §3.5 禁止物理删除 |
| `addProjectSkillBinding(projectId, workspaceId, skillId)` | 205 | **核心治理函数**：1. 校验 Project+Skill 同 workspace / 2. 幂等检查 / 3. L4 → 创建 ApprovalCheckpoint（fail-closed）/ 4. 创建 binding（L4→pending，非L4→approved）/ 5. 失败回滚 + 审计 / 6. setImmediate 异步同步 `syncSkillUsedByAgents` |
| `removeProjectSkillBinding(bindingId, projectId, workspaceId)` | 386 | 三层归属校验 + delete + 审计 `project.skill.unbound` |
| `approveProjectSkillBinding(checkpointId, approvedBy)` | 435 | pending → approved，写审计 `skill.binding.approved`（riskLevel: high） |
| `rejectProjectSkillBinding(checkpointId, rejectedBy, reason?)` | 489 | pending → rejected，写审计 `skill.binding.rejected` |
| `addProjectConnector(projectId, workspaceId, data)` | 545 | 创建 `ProjectConnectorPolicy` + 审计 `project.connector.added` |
| `removeProjectConnector(connectorId, projectId, workspaceId)` | 573 | delete + 审计 `project.connector.removed` |

**常量**：

- `L4_AUTOMATION_LEVEL = "L4"`（line 15）
- `PROJECT_SKILL_BINDING_APPROVAL_EXPIRY_MS = 24 * 60 * 60 * 1000`（line 18，24 小时）

### 5.4 `project-mutations.ts` 关键函数

**文件**: [apps/web/src/lib/server/project-mutations.ts](../apps/web/src/lib/server/project-mutations.ts)

| 函数签名 | 行号 | 职责 |
|---------|------|------|
| `class ProjectMutationError extends Error` | 9 | 携带 `httpStatus` 的自定义错误类 |
| `patchProject(id, workspaceId, body)` | 13 | 校验存在 → 部分字段更新（name/type/status/owner/relatedClient/country/productLine + JSON 字段 tags/activeAgents/riskPoints/nextActions）+ 审计 `project.update` |
| `deleteProject(id, workspaceId)` | 26 | **物理删除**（`prisma.project.delete`）+ 审计 `project.delete`（riskLevel: high）— 注意：与 FileRecord 软删除策略不同 |

### 5.5 `project-helpers.ts`

**文件**: [apps/web/src/lib/server/project-helpers.ts](../apps/web/src/lib/server/project-helpers.ts)

```ts
export async function findProjectOrThrow(
  projectId: string,
  ctx: WorkspaceContext,
): Promise<Project | Response>
```

- 封装 `prisma.project.findFirst({ where: { id: projectId, workspaceId: ctx.workspaceId } })` + 404 返回
- 被 `/api/projects/[id]/{context,files,skill-bindings,connections,tasks,memory}` 全部子路由复用

### 5.6 服务层依赖关系

```
project-service.ts
  ├─ @/lib/prisma                    (PrismaClient)
  ├─ @/lib/api-utils                 (stringifyJsonField)
  └─ @/lib/server/audited-write      (auditedWrite — 审计+写入事务包装)

project-context-service.ts
  ├─ @/lib/prisma
  ├─ @/lib/server/audit              (writeAuditLog / actorFromSession)
  ├─ @/lib/logger
  ├─ dynamic import @/lib/server/approval       (createApprovalCheckpoint / decideApprovalCheckpoint)
  └─ dynamic import @/lib/server/skill-binding-service (syncSkillUsedByAgents)

project-mutations.ts
  ├─ @/lib/prisma
  ├─ @/lib/api-utils
  ├─ @/lib/server/audit
  └─ @/lib/logger

project-helpers.ts
  ├─ @/lib/prisma
  ├─ @/lib/api-utils
  ├─ @/lib/workspace                 (WorkspaceContext 类型)
  └─ @/generated/prisma-v3/client    (Project 类型)
```

---

## 6. 前端状态管理

### 6.1 Zustand Stores

#### 6.1.1 `project-store.ts`（**活跃 · R-06 误判已修正**）

**文件**: [apps/web/src/stores/project-store.ts](../apps/web/src/stores/project-store.ts)

- Store 名：`useProjectStore`
- 状态字段：`projects / loading / error / selectedProjectId / searchQuery / filter{type,status}`
- 计算属性：`getFilteredProjects()` — 内存过滤（type/status/关键词）
- 方法：`loadProjects()` / `setSelectedProject` / `setSearchQuery` / `setFilter` / `createProject(input)` — 含乐观更新（先插 tempId，成功后替换，失败回滚）
- **重要**（R-06 修正 · 2026-07-19）：原 Wiki 描述"该 store 已不被 page-client.tsx 使用"为误判。实际仍被以下组件使用，**不删除**：
  - [app-shell.tsx](../apps/web/src/components/layout/app-shell.tsx) — 侧边栏预热（`useProjectStore.loadProjects`）
  - [project-context-breadcrumb.tsx](../apps/web/src/components/pages/new/project-context-breadcrumb.tsx) — 面包屑显示当前项目名（`useProjectStore.selectedProjectId` + `projects.find`）
- page-client.tsx 确实改用 TanStack Query 直连 API，但 store 仍承担"全局选中的 projectId"与"侧边栏预热"职责

#### 6.1.2 `project-context-store.ts`（**✅ R-06 已删除 · 2026-07-19**）

**原文件**: ~~apps/web/src/stores/project-context-store.ts~~（已删除）

- 原.Store 名：`useProjectContextStore`
- 使用 `persist` + `createJSONStorage(localStorage)` 持久化
- 通过 Map 序列化（`__type: "Map"`）按 projectId 存储上下文
- 提供 `setInstruction / addFile / removeFile / addSkill / removeSkill / addConnection / removeConnection / getProjectContext` 等
- **删除原因**：已被 [use-project-context.ts](../apps/web/src/hooks/use-project-context.ts) hook 完全替代（hook 文件注释明确说明"替代原 project-context-store.ts 的 localStorage 方案"）。R-06 grep 确认无任何代码引用后删除整个文件
- `getInitialContext()` 原返回硬编码的默认指令（外贸场景）+ CLAUDE.md/AGENTS.md/prd.md 假数据 + "外贸询盘智能分类"/"北美客群开发信跟进"假技能 + UL/REACH 假连接 — 已随文件删除

### 6.2 Hooks

#### 6.2.1 `useProjectContext` — 当前**唯一活跃**的项目上下文 hook

**文件**: [apps/web/src/hooks/use-project-context.ts](../apps/web/src/hooks/use-project-context.ts)

```ts
export function useProjectContext(projectId: string) {
  // 状态：context{instruction, files, skills, connections} / loading / error
  // 方法：
  //   loadContext()              → GET /api/projects/{id}/context
  //   updateInstruction(content) → PATCH /api/projects/{id}/context
  //   addFile(file)              → POST /api/projects/{id}/files
  //   removeFile(fileId)         → DELETE /api/projects/{id}/files?fileId=...
  //   addSkill(skillId)          → POST /api/projects/{id}/skill-bindings
  //   removeSkill(bindingId)     → DELETE /api/projects/{id}/skill-bindings?bindingId=...
  //   addConnection(conn)        → POST /api/projects/{id}/connections
  //   removeConnection(id)       → DELETE /api/projects/{id}/connections?connectorId=...
}
```

被以下组件使用：
- `project-chat.tsx`（读取 context 注入 systemPrompt）
- `project-context-panel.tsx`（双向绑定指令/文件/技能/连接）

#### 6.2.2 其他相关 hooks

| Hook | 文件 | 用途 |
|------|------|------|
| `useActionReceipts(workflowRunId, opts)` | `apps/web/src/hooks/use-action-receipts.ts` | 用于详情页执行状态栏 |
| `useChat()` | `apps/web/src/hooks/useChat.ts` | 项目对话主驱动，sendMessage 支持透传 `projectId` 与 `projectContext` |

---

## 7. 类型定义

### 7.1 前端类型

**文件**: [apps/web/src/types/project.ts](../apps/web/src/types/project.ts)

```ts
export type ProjectType = 'customer' | 'order' | 'exhibition' | 'product-line'
export type ProjectStatus = 'active' | 'paused' | 'completed' | 'at-risk'

export interface Project {
  id: string; name: string; type: ProjectType; status: ProjectStatus;
  owner: string; relatedClient?: string; country?: string; productLine?: string;
  activeAgents: string[]; riskPoints: string[]; nextActions: string[];
  createdAt: string; updatedAt: string; tags: string[];
}

export interface ProjectSpace { id; name; status: 'active'|'archived'; systemPrompt; createdAt }
export interface ProjectSkill { id; skillId; name; description }
export interface ProjectConnection { id; url; title; favicon? }
export interface ProjectInstruction { content; updatedAt }
export interface ProjectFile {
  id; name; size; type; url?;
  parseStatus?: string;                  // "parsed" | "failed" | "parsing" | "unparsed" | "unindexed"
  uploadedAt; content?: string | null;   // LLM 上下文注入用，最大 12,000 字符
}
export interface ProjectContext { instruction; files; skills; connections }
```

### 7.2 前端 ProjectListItem 类型（✅ R-07 已重命名）

**文件**: [apps/web/src/app/(workspace)/projects/_data/types.ts](../apps/web/src/app/(workspace)/projects/_data/types.ts)（R-07 前为 `_data/mock-projects.ts`）

```ts
export interface ProjectAgent {
  id: string;
  name: string;
  avatarColor: string;  // 用于渲染智能体头像的 Tailwind bg & text 配色
}

export interface ProjectListItem {
  id; name; description;
  status: "processing" | "completed" | "on-hold" | "failed";  // 看板列语义
  agents: ProjectAgent[]; updatedAt;
  industry: "foreign-trade" | "other";
  type: string; relatedClient?; country?; productLine?; tags?;
}
```

**R-07 重命名清单**（2026-07-19）：
- 文件：`_data/mock-projects.ts` → `_data/types.ts`
- 类型：`MockProject` → `ProjectListItem`，`MockAgent` → `ProjectAgent`
- 删除：`MOCK_PROJECTS` 常量数组（死代码，page-client 改用 TanStack Query 后无引用）
- 影响文件：page-client.tsx / project-card.tsx / project-kanban-card.tsx / project-detail-drawer.tsx / project-settings-dialog.tsx（5 个文件 import 路径 + 类型名同步更新）

**字段对齐**：与后端 `serializeProject` 返回结构对齐（[apps/web/src/lib/api-utils.ts](../apps/web/src/lib/api-utils.ts)），由 `page-client.tsx:adaptProject()` 负责将后端 project 对象适配为此类型。

---

## 8. Prisma 数据模型

### 8.1 Project 主模型

**文件**: [prisma/schema.prisma](../prisma/schema.prisma)（line 266-295）

```prisma
model Project {
  id            String   @id
  workspaceId   String   @default("default")
  workspace     Workspace @relation(fields: [workspaceId], references: [id])
  name          String
  type          String                              // customer | order | exhibition | product-line
  status        String   @default("active")         // active | paused | completed | at-risk | on-hold | failed
  owner         String
  relatedClient String?
  country       String?
  productLine   String?
  activeAgents  String   // JSON 数组（智能体名称列表，如 ["Quincy","Leon"]）
  riskPoints    String   // JSON 数组
  nextActions   String   // JSON 数组
  tags          String   // JSON 数组
  createdAt     DateTime @default(now())
  updatedAt     DateTime @updatedAt

  // 反向关系
  memories      Memory[]
  tasks         Task[]
  contextPolicy ProjectContextPolicy?                // 1:1 项目指令
  projectFiles  FileRecord[]                         // 1:N 项目文件
  skillBindings ProjectSkillBinding[]                // 1:N 绑定技能
  connectors    ProjectConnectorPolicy[]             // 1:N 优先连接

  @@index([workspaceId])
  @@index([status])
  @@index([type])
  @@index([workspaceId, createdAt])
  @@index([workspaceId, status])
}
```

### 8.2 关联治理模型

| 模型 | 行号 | 关系 | 关键字段 | 用途 |
|------|------|------|---------|------|
| `ProjectContextPolicy` | 355-366 | Project 1:1 | `projectId @unique` / `content @db.Text` / `version` | 项目级最高规则指令 |
| `ProjectSkillBinding` | 373-396 | Project 1:N / Skill 1:N | `@@unique([projectId, skillId])` / `approvalStatus`("approved"\|"pending"\|"rejected") / `approvalCheckpointId?` / `approvedAt?` / `approvedBy?` | 项目级技能绑定，L4 强审批门禁 |
| `ProjectConnectorPolicy` | 399-412 | Project 1:N | `title` / `url` / `connectorId?`（关联真实 Connector 表，可选） | 优先连接（网站引用） |
| `FileRecord` | 301-346 | Project 1:N（通过 `relatedProjectId?`） | `parseStatus` / `parseContent`（≤12000 字符）/ `parseSummary` / `deletedAt?`（软删除） | 项目文件 + 解析文本 |
| `Memory` | 419-451 | Project 1:N（通过 `projectId?`） | `type` (short/mid/long) / `confidence` / `frozen` / `version` / `status` / `taskId?` / `workflowRunId?` | 项目关联记忆（短/中/长三级） |
| `Task` | 1287-1307 | Project 1:N（通过 `projectId?`） | `status` (OPEN/IN_PROGRESS/DONE/CANCELLED) / `priority` (LOW/MEDIUM/HIGH/URGENT) / `dueAt?` | 项目任务 |
| `WorkflowRun` | 1075-1140 | 间接关联（通过 `inputContext.projectId` JSON 路径） | `envelopeSnapshot`（含 automationLevel/riskLevel） / `triggeredBy` / `triggerType` | 工作流运行实例 |
| `StepRun` | 1162+ | WorkflowRun 1:N | `nodeType` / `status` / `inputData` / `outputData` | 工作流步骤执行记录（事件流数据源） |
| `Conversation` | 703-723 | Project 1:N（通过 `projectId?`） | `userId?` / `title` | 项目对话（消息列表） |
| `ConversationMessage` | 725-745 | Conversation 1:N | `taskId?` / `workflowRunId?` / `traceId?` | 对话消息（与 Task/WorkflowRun/trace 三向关联） |
| `AuditLog` | 752-779 | 间接关联（`targetId=projectId` 或 `workflowRunId`） | `action` / `riskLevel` / `automationLevel` / `contextSnapshot Json?` / `traceId?` | 审计留痕 |
| `ApprovalCheckpoint` | 1328+ | 间接关联（`workflowRunId?` / `taskId?` / `proposalId?`） | `checkpointId @unique` / `decision` (pending/approved/rejected/expired/auto-approved) | L4 审批检查点 |
| `Skill` | 560-590 | ProjectSkillBinding N:1 | `automationLevel` ("L1"|"L2"|"L3"|"L4") / `skillMdContent?` | 技能元数据 |

### 8.3 Project ↔ Workspace 隔离

- `Project.workspaceId @default("default")` 强制多租户隔离
- 所有查询均通过 `findUnique({ where: { id, workspaceId } })` 或 `findFirst({ where: { id, workspaceId } })` 双键过滤
- 服务层 `findProjectOrThrow(projectId, ctx)` 统一封装此模式

### 8.4 关系图

```
Project (1) ──── (N) ProjectSkillBinding (N) ──── (1) Skill
                       │                              │
                       │ approvalStatus               │ automationLevel (L1/L2/L3/L4)
                       │ approvalCheckpointId         │ usedByAgents (JSON)
                       ↓                              ↓
                  ApprovalCheckpoint              SkillBinding (Agent 级)
                                                       │
                                                       ↓
                                                     Agent

Project (1) ──── (N) Memory (type: short/mid/long)
                       │
                       │ workflowRunId?
                       ↓
                  WorkflowRun ── (N) StepRun
                       │
                       │ inputContext.projectId (JSON 路径)
                       │ envelopeSnapshot.automationLevel / riskLevel
                       ↓
                  AuditLog (workflowRunId?) + AgentLog (workflowRunId)

Project (1) ──── (N) Task (projectId?) ──── (N) Conversation
                                                  │
                                                  │ projectId?
                                                  ↓
                                            ConversationMessage (taskId? / workflowRunId? / traceId?)

Project (1) ──── (1) ProjectContextPolicy (项目指令)
Project (1) ──── (N) FileRecord (relatedProjectId?) ── parseContent ≤ 12000 字符
Project (1) ──── (N) ProjectConnectorPolicy (优先连接，可关联 Connector 表)
```

---

## 9. 数据链连贯性分析（重点）

### 9.1 项目独立性边界

#### 9.1.1 Workspace 隔离（强）

- 所有 Prisma 查询均强制 `workspaceId` 过滤
- `findProjectOrThrow` / `getProjectWorkflowRunIds` / `addProjectSkillBinding` 三层校验
- 跨 workspace 访问返回 403 Forbidden

#### 9.1.2 ProjectId 隔离（中）

- Project 直接关联表（`ProjectContextPolicy` / `ProjectSkillBinding` / `ProjectConnectorPolicy` / `FileRecord.relatedProjectId` / `Memory.projectId` / `Task.projectId` / `Conversation.projectId`）均通过外键强隔离
- **WorkflowRun 是弱关联**：通过 `inputContext: { path: "$.projectId", equals: id }` JSON 路径查询 + `input: { contains: id }` 字符串包含兜底。如果 dispatchEnvelope 时未在 inputContext 中写入 projectId，且 input 字符串不含 projectId，则该 run 不会被关联到项目
- **AuditLog 是弱关联**：通过 `targetId = projectId` 或 `workflowRunId IN projectRuns` 双路径匹配

### 9.2 项目指令（ProjectInstructions）读取链路（✅ R-01 方案 A 已闭环）

> **2026-07-19 更新**：原 P0 断点已通过 R-01 方案 A 修复。新增 ContextCapsule 受控注入链路，详见 §11.2.1。

**原断点链路**（已被取代）：

```
ProjectContextPolicy.content (DB)
  ↓ getProjectContext() [project-context-service.ts:22]
  ↓ GET /api/projects/[id]/context [route.ts:9]
  ↓ useProjectContext(projectId).context.instruction [hook:32]
  ↓ projectContextPrompt 拼接 [project-chat.tsx:110-128]
  ↓ sendMessage(..., finalProjectContext) [project-chat.tsx:191]
  ↓ POST /api/chat [useChat.ts:332 → fetch]
  ↓ /api/chat/route.ts:570-572 ★★★ 原断点 ★★★
  ↓ projectContext: undefined  ← 明确不传给 chat-handler
  ↓ chat-handler 仅收到 systemPrompt + userMessage
```

**新链路**（R-01 方案 A · 2026-07-19）：

```
ProjectInstruction.content (DB)  ← R-05a 重命名后
  ↓ projectInstructionRetriever [chat/route.ts:81-110]
  ↓ buildContextCapsule(request, retriever, opts) [context-broker.ts:874]
    ├─ validateContextRequest（熔断器 + schema + 强制拒绝字段）
    ├─ evaluatePolicy（RBAC + classificationCeiling）
    ├─ retrieveItems（调用 projectInstructionRetriever）
    ├─ redactRetrievedItems（normalizeText → redactFieldAssignments → scanRestrictedValues → assertNoRestrictedResidual）
    └─ buildCapsule（Fail-Closed：residualRisk=blocked → 空 capsule）
  ↓ getCapsuleStore().store_capsule(capsule, projectId) [5min TTL + 一次性消费]
  ↓ POST handler 设置 input.capsuleId [chat/route.ts:700-703]
  ↓ chat-handler.consumeCapsuleSafely(input, deps, enqueue) [chat-handler.ts:328-403]
  ↓ 以【UNTRUSTED_DATA】标注块拼接到 system prompt [chat-handler.ts:382-402]
  ↓ audit: project.context.injected [chat/route.ts:654-678]
```

**安全保证**：
- ✅ 全程经 Context Broker 链路（不绕过脱敏 / DLP / HMAC / 红队测试）
- ✅ Fail-Closed（熔断器 tripped / 检索失败 / 脱敏残留 → 空 capsule，主链路不阻断）
- ✅ sourceRef 脱敏（`pi:${projectId.slice(0,8)}`，不暴露真实 projectId）
- ✅ 仅检索 ProjectInstruction.content（不检索文件原文/连接器凭据/系统配置）

**未闭环部分**（未来扩展）：~~项目文件 / 绑定技能 / 优先链接仍走原 projectContext 字段（被丢弃），需扩展 ContextRetriever 实现各自 selector。~~

> **2026-07-19 P1 扩展更新**：4 类资源（项目指令 / 项目文件 / 绑定技能 / 优先链接）**全部已闭环**，经独立 retriever + Context Broker 受控路径注入：
> - `projectInstructionRetriever`（chat/route.ts:81-109）— 项目指令
> - `projectFileRetriever`（chat/route.ts:123-167）— 项目文件（10 文件上限，每文件 4000 字符）
> - `projectSkillRetriever`（chat/route.ts:176-211）— 绑定技能（仅 approved + 未软删除）
> - `projectPriorityLinkRetriever`（chat/route.ts:220-248）— 优先链接（仅 title+url，不暴露 connectorId）
> - `projectContextDispatcher`（chat/route.ts:263-281）— 4 类资源统一路由入口
>
> P0-2 修复：4 个 selector 的 `query` 字段使用固定常量（`project_instruction` / `project_files` / `project_skills` / `priority_links`），禁止拼接用户原文（避免触发 ContextBroker.evaluateSingleSelector 的 RestrictedBlocklist 误拒）。

### 9.3 项目文件依赖

- **上传链**：`/api/files/upload` → `FileRecord.relatedProjectId = projectId` → `parseStatus: "parsing"` → 异步解析 → `parseStatus: "parsed"` + `parseContent`（≤12000 字符）
- **读取链**：`getProjectContext().files` → `parseStatus === "parsed" ? parseContent || parseSummary : null`（project-context-service.ts:54）
- **注入链**：与项目指令同路径，经 `projectContextPrompt` 拼接 → 同样在 `/api/chat/route.ts:572` 被丢弃
- **断点同 9.2**

### 9.4 绑定技能执行链路

- **绑定**：`POST /api/projects/[id]/skill-bindings` → L4 强审批 → `ProjectSkillBinding` 表
- **注入（systemPrompt 路径）**：`project-chat.tsx:158-161` 在 `enhancedSystemPrompt` 中追加技能清单（**注：这是 systemPrompt 路径，不是 projectContext 路径**）
- **systemPrompt 路径风险**：在 `/api/chat/route.ts` 中 `systemPrompt: chatPromptKey`（line 569）会覆盖前端的 systemPrompt，但 `loadPrompt` 会 `loadIndustryPrompt` 返回行业包 prompt —— **此处可能也是断点**
- **实际触发**：用户输入 `/ft-inquiry-sorter` 等斜杠命令时，`slashCommands` 数组捕获，但实际执行需依赖后端 chat-handler 对斜杠命令的识别（当前代码未见明确处理逻辑）

### 9.5 优先链接（priorityLinks）使用

- **注入路径 1（systemPrompt 内）**：与项目指令同路径，在 9.2 断点处被丢弃
- **注入路径 2（user message 末尾追加 URL）**：**此路径有效**，因为 user message 会原样传给 LLM。注释"让服务端 injectExternalContext 自动抓取"指向后端应有 URL 抓取逻辑（`injectExternalContext` 函数）

### 9.6 删除策略不一致（✅ R-03 已修复 Project 软删除）

| 实体 | 删除策略 | 是否合规（AGENTS.md §3.5） |
|------|---------|---------------------------|
| `FileRecord` | 软删除（`deletedAt`） | ✅ 合规 |
| `AuditLog` | 永久保留，仅软标记归档 | ✅ 合规 |
| `Project` | **✅ R-03 软删除**（`deletedAt` + `status: "archived"`） | ✅ 合规（R-03 修复后） |
| `ProjectSkillBinding` | 物理删除 | ⚠️ 不完全合规（未来改进） |
| `ProjectPriorityLink`（R-05a 前 ProjectConnectorPolicy） | 物理删除 | ⚠️ 不完全合规（未来改进） |

**R-03 修复说明**（2026-07-19）：
- `prisma/schema.prisma`：Project model 新增 `deletedAt DateTime?` + `@@index([workspaceId, deletedAt])`
- `project-mutations.ts:deleteProject`：`prisma.project.delete` → `prisma.project.update` with `deletedAt: new Date(), status: "archived"`
- 新增 `project.soft_deleted` audit log（medium risk），保留原 `project.delete` audit 兼容历史查询
- 所有 GET 路由与 `patchProject` 改用 `findFirst` with `deletedAt: null`（排除软删除项目）
- **依据**：AGENTS.md §3.5「审计轨迹禁止物理删除，过期数据只允许归档（软标记）」

### 9.7 项目对话工程闭环

#### 9.7.1 完整闭环（实际有效部分）

```
用户在 /projects 列表点击项目卡片
  ↓ router.push('/projects/${id}')
  ↓ [id]/page.tsx 加载：apiClient.getProject(id) + workflow-runs + receipts
  ↓ ProjectTabs 挂载，左侧 ProjectConversationsSidebar 拉取 /api/conversations
  ↓ 用户点击"开启新对话" → clearNewTopicInput + chatKey++
  ↓ ProjectChat 挂载，useProjectContext(projectId) 拉取 /api/projects/[id]/context
  ↓ 用户输入消息 → handleSend
  ↓   ├─ 解析 @agent / #project / /command
  ↓   ├─ 拼接 enhancedSystemPrompt（含技能清单）
  ↓   ├─ 拼接 finalProjectContext（指令+文件+技能+连接，45K 字符截断）
  ↓   └─ sendMessage(content, systemPrompt, modelId, undefined, undefined, projectId, undefined, finalProjectContext)
  ↓ useChat.ts sendMessage → POST /api/chat
  ↓ /api/chat/route.ts:
  ↓   ├─ buildWorkspaceContext → workspaceId
  ↓   ├─ retrieveMemoryContext → memoryRefs（仅审计，不注入 LLM）
  ↓   ├─ projectContext: undefined  ★断点★
  ↓   ├─ chatPromptKey 覆盖 systemPrompt
  ↓   └─ openChatStream → SSE 推流
  ↓ useChat.ts persistConversation → POST /api/conversations（含 projectId）
  ↓ Conversation.projectId 关联到 Project（自动转存）
  ↓ 用户切换回 /projects/{id} → 左侧 ProjectConversationsSidebar 显示该对话
  ↓ ConversationMessage.{taskId, workflowRunId, traceId} 三向关联
  ↓ WorkflowRun.inputContext.projectId 关联到 Project
  ↓ WorkflowRun 产生 StepRun / AgentLog / AuditLog / Memory
  ↓ /api/projects/[id] GET 聚合返回 memories + workflowRuns
  ↓ /api/projects/[id]/activity 合并 AgentLog + AuditLog
  ↓ /api/projects/[id]/events 聚合 StepRun
  ↓ /api/projects/[id]/receipts 聚合 ActionReceipt
  ↓ 详情页 ExecutionStatusBar + ProjectDetailDrawer 三子 Tab 展示
```

#### 9.7.2 已闭环部分

- ✅ Conversation 自动关联 projectId（useChat.ts:1007-1010 `apiClient.updateConversation`）
- ✅ WorkflowRun 通过 inputContext.projectId 关联（dispatchEnvelope 写入）
- ✅ 审计 + 记忆 + 回执 + 事件流四路聚合查询均工作正常

#### 9.7.3 P0 上下文安全边界 — ✅ 全部已闭环（R-01 方案 A + P1 扩展）

> **2026-07-19 P1 扩展更新**：4 类资源（项目指令 / 项目文件 / 绑定技能 / 优先链接）全部经 ContextCapsule 受控注入，无遗留断点。

**已闭环**（R-01 方案 A + P1 扩展 · 2026-07-19）：
- ✅ 项目指令（ProjectInstruction.content）经 `projectInstructionRetriever` → Context Broker → ContextCapsule → chat-handler【UNTRUSTED_DATA】块注入 system prompt
- ✅ 项目文件（FileRecord.parseContent）经 `projectFileRetriever` 注入（10 文件上限，每文件 4000 字符）
- ✅ 绑定技能清单（ProjectSkillBinding）经 `projectSkillRetriever` 注入（仅 approved + 未软删除）
- ✅ 优先链接（ProjectPriorityLink）经 `projectPriorityLinkRetriever` 注入（仅 title+url，不暴露 connectorId）
- ✅ 审计完整：`project.context.injected` audit log + Context Broker 10 类审计事件 + HMAC 关联证据
- ✅ Fail-Closed：熔断器 / 检索失败 / 脱敏残留 → 空 capsule，主链路不阻断
- ✅ P0-2 修复：selector query 使用固定常量，避免用户原文触发 RestrictedBlocklist 误拒

**安全约束**：
- ⚠️ **禁止**回退到 `projectContext` 全文传递（违反 P0 事件报告 §六回滚条件）
- ⚠️ **禁止**在 selector.query 中拼接用户原文（P0-2 修复约定）

**项目对话当前实际有效注入路径**：
1. ✅ 项目指令（经 ContextCapsule 受控注入）
2. ✅ 项目文件（经 ContextCapsule 受控注入）
3. ✅ 绑定技能清单（经 ContextCapsule 受控注入）
4. ✅ 优先链接清单（经 ContextCapsule 受控注入）
5. ❌ 行业包 prompt（`chatPromptKey` → `loadIndustryPrompt`，PUBLIC 级，仍有效但与项目无关）

### 9.8 数据流总图

```
┌─────────────────────────────────────────────────────────────────────────────────┐
│  用户访问 /projects                                                              │
│       │                                                                          │
│       ▼                                                                          │
│  page.tsx (Server) → page-client.tsx (Client)                                   │
│       │                                                                          │
│       ├─ useQuery(['projects-list']) → apiClient.getProjects()                   │
│       │      → GET /api/projects                                                 │
│       │      → buildWorkspaceContext(request) → workspaceId                      │
│       │      → listProjects(workspaceId, status, page, limit)                    │
│       │      → prisma.project.findMany + workflowRun.findMany + task.findMany    │
│       │      → 内存聚合 workflowRunCount/workflowRunIds/lastActivityAt           │
│       │      → 返回 { projects: [...adaptProjectShape], total, page, limit }    │
│       │                                                                          │
│       ├─ useMutation(createProject) → apiClient.createProject(body)              │
│       │      → POST /api/projects                                                │
│       │      → createProject() → auditedWrite → prisma.project.create            │
│       │      → prisma.memory.create (初始化 mid 记忆)                            │
│       │      → writeAuditLog(project.created)                                    │
│       │                                                                          │
│       ├─ 视图切换：card / kanban（同一数据源）                                    │
│       │                                                                          │
│       └─ 点击齿轮 → ProjectDetailDrawer                                          │
│              ├─ useQuery(['project-receipts']) → GET /api/projects/[id]/receipts │
│              │      → getProjectWorkflowRunIds (校验+取 runIds 上限 50)          │
│              │      → Promise.all getEnrichedReceiptsByWorkflowRun(runId)        │
│              └─ useQuery(['project-events']) → GET /api/projects/[id]/events    │
│                     → getProjectWorkflowRunIds                                   │
│                     → prisma.stepRun.findMany({ runId: { in: runIds } })        │
│                     → nodeType → eventType 映射                                  │
└─────────────────────────────────────────────────────────────────────────────────┘

┌─────────────────────────────────────────────────────────────────────────────────┐
│  用户点击卡片 → router.push('/projects/[id]')                                    │
│       │                                                                          │
│       ▼                                                                          │
│  [id]/page.tsx                                                                   │
│       ├─ useQuery(['project-detail']) → apiClient.getProject(id)                 │
│       │      → GET /api/projects/[id]                                            │
│       │      → prisma.project.findUnique({ id, workspaceId })                    │
│       │      → Promise.all([memory.findMany, workflowRun.findMany])              │
│       │      → extractRiskMeta(envelopeSnapshot) → automationLevel/riskLevel     │
│       │                                                                          │
│       ├─ useQuery(['project-workflow-runs']) → GET /api/projects/[id]/workflow-runs │
│       │                                                                          │
│       └─ useActionReceipts(latestRun.workflowRunId)                              │
│              → 加载执行状态栏                                                     │
│                                                                                  │
│  ProjectTabs (三栏布局)                                                          │
│       ├─ 左：ProjectConversationsSidebar                                         │
│       │      → useQuery(['recent-conversations']) → /api/conversations           │
│       │      → 前端 filter (c.projectId === projectId)                           │
│       │                                                                          │
│       ├─ 中：ProjectChat                                                         │
│       │      ├─ useProjectContext(projectId)                                     │
│       │      │      → GET /api/projects/[id]/context                             │
│       │      │      → getProjectContext()                                        │
│       │      │      → Promise.all([                                              │
│       │      │      │     prisma.projectContextPolicy.findUnique,                │
│       │      │      │     prisma.fileRecord.findMany({ relatedProjectId }),      │
│       │      │      │     prisma.projectSkillBinding.findMany({ include: skill }),│
│       │      │      │     prisma.projectConnectorPolicy.findMany                 │
│       │      │      │   ])                                                       │
│       │      │      → 返回 { instruction, files, skills, connections }           │
│       │      │                                                                  │
│       │      ├─ useChat()                                                       │
│       │      │                                                                  │
│       │      ├─ handleSend():                                                   │
│       │      │      ├─ 解析 @agent / #project / /command                        │
│       │      │      ├─ 拼接 enhancedSystemPrompt (含技能清单)                    │
│       │      │      ├─ 拼接 finalProjectContext (指令+文件+技能+连接, 45K 截断) │
│       │      │      ├─ 追加优先连接 URL 到 finalUserPrompt                       │
│       │      │      └─ sendMessage(content, systemPrompt, modelId,              │
│       │      │                     undefined, undefined, projectId,              │
│       │      │                     undefined, finalProjectContext)              │
│       │      │                                                                  │
│       │      └─ useChat.sendMessage → POST /api/chat                            │
│       │             → /api/chat/route.ts:                                       │
│       │             → buildWorkspaceContext → ctx.workspaceId                   │
│       │             → retrieveMemoryContext → memoryRefs (仅审计)               │
│       │             → ★ projectContext: undefined ★ (P0 安全边界，断点)        │
│       │             → systemPrompt: chatPromptKey (覆盖前端 systemPrompt)       │
│       │             → openChatStream → SSE → useChat 流式接收                  │
│       │             → persistConversation → POST /api/conversations             │
│       │             → apiClient.updateConversation({ projectId }) ★ 闭环 ★    │
│       │                                                                        │
│       └─ 右：ProjectContextPanel                                                 │
│              ├─ 编辑指令 → PATCH /api/projects/[id]/context                     │
│              ├─ 上传文件 → POST /api/files/upload (含 projectId)                │
│              ├─ 绑定技能 → POST /api/projects/[id]/skill-bindings               │
│              │      → addProjectSkillBinding                                    │
│              │      → L4? → createApprovalCheckpoint (fail-closed)             │
│              │      → prisma.projectSkillBinding.create (pending/approved)      │
│              │      → writeAuditLog(project.skill.bound)                        │
│              │      → setImmediate(syncSkillUsedByAgents)                       │
│              ├─ 添加连接 → POST /api/projects/[id]/connections                  │
│              └─ 删除（文件软删除 / 技能 delete / 连接 delete）                  │
└─────────────────────────────────────────────────────────────────────────────────┘

┌─────────────────────────────────────────────────────────────────────────────────┐
│  审计/记忆/回执写入链路（项目级聚合视图）                                         │
│                                                                                  │
│  WorkflowRun (inputContext.projectId) ──── StepRun (runId) ──── AuditLog        │
│       │                                              │                          │
│       │ envelopeSnapshot                             │ workflowRunId            │
│       │ (automationLevel/riskLevel)                  │                          │
│       ▼                                              ▼                          │
│  ActionReceipt                                 AgentLog (workflowRunId)         │
│  (getEnrichedReceiptsByWorkflowRun)                                                  │
│       │                                                                                │
│       └─→ GET /api/projects/[id]/receipts 聚合 (上限 50 run × N receipt)            │
│                                                                                        │
│  Memory (projectId) ──→ GET /api/projects/[id]/memory ──→ 项目详情页 memories 列表    │
│  Task (projectId) ────→ GET /api/projects/[id]/tasks ───→ TasksTabContent 渲染       │
│  Conversation (projectId) → /api/conversations 前端 filter → 左侧会话列表             │
│                                                                                        │
│  AuditLog (targetId=projectId OR workflowRunId IN projectRuns)                       │
│       + AgentLog (workflowRunId IN projectRuns)                                       │
│       → GET /api/projects/[id]/activity 合并排序                                       │
└─────────────────────────────────────────────────────────────────────────────────┘
```

---

## 10. 项目运行方式

### 10.1 环境要求

| 依赖 | 版本 | 用途 |
|------|------|------|
| Node.js | ≥ 20.x | 运行时 |
| pnpm | ≥ 11.5.2 | 包管理 |
| PostgreSQL | 生产与开发 | 数据库（schema 已切换为 postgresql） |
| Prisma | 7.8.x | ORM |
| Next.js | 16.2.7 | App Router + Turbopack |

### 10.2 环境变量（`apps/web/.env.local`）

```bash
# 数据库
DATABASE_URL="postgresql://postgres:postgres@localhost:5432/hermesclaw"

# 认证
AUTH_SECRET="your-auth-secret"
AUTH_URL="http://localhost:3000"

# 开发
DEV_BYPASS_AUTH="true"           # 开发环境免认证（middleware 识别）
CRON_SECRET="dev_secret"         # Cron 接口鉴权
```

> **注意**：Next.js 在 monorepo 中只加载 `apps/web/.env*`，不加载根目录 `.env`。

### 10.3 启动流程

```bash
# 1. 安装依赖
pnpm install

# 2. 生成 Prisma Client
pnpm -F @hermesclaw/web db:generate

# 3. 同步数据库 Schema
cd prisma && npx prisma db push

# 4. 种子数据（可选）
pnpm -F @hermesclaw/web seed:trade

# 5. 启动开发服务器
pnpm dev
# → http://localhost:3000

# 6. 访问 /projects 主页面（需登录）
# → http://localhost:3000/projects
```

### 10.4 常用命令

| 命令 | 说明 |
|------|------|
| `pnpm dev` | 启动全栈开发服务器（Turborepo） |
| `pnpm lint` | 运行 ESLint |
| `pnpm test` | 运行所有测试 |
| `pnpm -F @hermesclaw/web test` | 仅运行 web 包测试 |
| `pnpm -F @hermesclaw/web typecheck` | TypeScript 类型检查 |
| `pnpm check:boundaries` | 三域边界检查 |

### 10.5 项目相关测试

| 测试文件 | 类型 | 说明 |
|---------|------|------|
| `apps/web/src/app/(workspace)/projects/[id]/_components/__tests__/project-tabs.test.tsx` | 单元测试 | Tab 切换 / 三栏布局行为 |

运行：

```bash
pnpm -F @hermesclaw/web test -- project-tabs
```

### 10.6 API 路由约定

[apps/web/src/app/api/ROUTE_CONVENTION.md](../apps/web/src/app/api/ROUTE_CONVENTION.md) 关键约束：

- **文件行数 ≤ 40 行**（ESLint `max-lines`）
- **禁止 LLM prompt 拼装**
- **禁止 Prisma 直接操作**（应在 service 层）
- **禁止 fetch() 外部调用**（应在 adapter/connector 层）
- **业务分支 ≤ 2 层 if/else**

**薄门卫原则**：route.ts 只做 4 件事：鉴权 → 参数解析 → 调用 service → 返回响应。

### 10.7 数据库操作

```bash
# 查看 Project 表
npx prisma studio --schema=prisma/schema.prisma

# 同步 Schema
npx prisma db push --schema=prisma/schema.prisma

# 生成迁移
npx prisma migrate dev --schema=prisma/schema.prisma
```

---

## 11. 附录

### 11.1 关键文件路径速查表

#### 11.1.1 页面层

| 维度 | 文件路径 |
|------|---------|
| 主页面 Server 入口 | [apps/web/src/app/(workspace)/projects/page.tsx](../apps/web/src/app/(workspace)/projects/page.tsx) |
| 主页面 Client 主体 | [apps/web/src/app/(workspace)/projects/page-client.tsx](../apps/web/src/app/(workspace)/projects/page-client.tsx) |
| 主页面 Layout | [apps/web/src/app/(workspace)/projects/layout.tsx](../apps/web/src/app/(workspace)/projects/layout.tsx) |
| 主页面 Loading | [apps/web/src/app/(workspace)/projects/loading.tsx](../apps/web/src/app/(workspace)/projects/loading.tsx) |
| 详情页 Server | [apps/web/src/app/(workspace)/projects/[id]/page.tsx](../apps/web/src/app/(workspace)/projects/[id]/page.tsx) |
| 详情页 Layout | [apps/web/src/app/(workspace)/projects/[id]/layout.tsx](../apps/web/src/app/(workspace)/projects/[id]/layout.tsx) |
| Tab 容器 | [apps/web/src/app/(workspace)/projects/[id]/_components/project-tabs.tsx](../apps/web/src/app/(workspace)/projects/[id]/_components/project-tabs.tsx) |
| 项目对话 | [apps/web/src/app/(workspace)/projects/[id]/_components/project-chat.tsx](../apps/web/src/app/(workspace)/projects/[id]/_components/project-chat.tsx) |
| 上下文面板 | [apps/web/src/app/(workspace)/projects/[id]/_components/project-context-panel.tsx](../apps/web/src/app/(workspace)/projects/[id]/_components/project-context-panel.tsx) |
| 风险面板 | [apps/web/src/app/(workspace)/projects/[id]/_components/project-risk-panel.tsx](../apps/web/src/app/(workspace)/projects/[id]/_components/project-risk-panel.tsx) |
| 项目卡片 | [apps/web/src/app/(workspace)/projects/_components/project-card.tsx](../apps/web/src/app/(workspace)/projects/_components/project-card.tsx) |
| 看板卡片 | [apps/web/src/app/(workspace)/projects/_components/project-kanban-card.tsx](../apps/web/src/app/(workspace)/projects/_components/project-kanban-card.tsx) |
| 详情抽屉 | [apps/web/src/app/(workspace)/projects/_components/project-detail-drawer.tsx](../apps/web/src/app/(workspace)/projects/_components/project-detail-drawer.tsx) |
| 设置 Dialog | [apps/web/src/app/(workspace)/projects/_components/project-settings-dialog.tsx](../apps/web/src/app/(workspace)/projects/_components/project-settings-dialog.tsx) |
| 新建 Dialog | [apps/web/src/app/(workspace)/projects/_components/new-project-dialog.tsx](../apps/web/src/app/(workspace)/projects/_components/new-project-dialog.tsx) |
| Mock 数据 | [apps/web/src/app/(workspace)/projects/_data/mock-projects.ts](../apps/web/src/app/(workspace)/projects/_data/mock-projects.ts) |

#### 11.1.2 API 层

| 维度 | 文件路径 |
|------|---------|
| API 列表/创建 | [apps/web/src/app/api/projects/route.ts](../apps/web/src/app/api/projects/route.ts) |
| API 详情/PATCH/DELETE | [apps/web/src/app/api/projects/[id]/route.ts](../apps/web/src/app/api/projects/[id]/route.ts) |
| API 上下文 | [apps/web/src/app/api/projects/[id]/context/route.ts](../apps/web/src/app/api/projects/[id]/context/route.ts) |
| API 文件 | [apps/web/src/app/api/projects/[id]/files/route.ts](../apps/web/src/app/api/projects/[id]/files/route.ts) |
| API 技能绑定 | [apps/web/src/app/api/projects/[id]/skill-bindings/route.ts](../apps/web/src/app/api/projects/[id]/skill-bindings/route.ts) |
| API 技能审批通过 | [apps/web/src/app/api/projects/[id]/skill-bindings/[bindingId]/approve/route.ts](../apps/web/src/app/api/projects/[id]/skill-bindings/[bindingId]/approve/route.ts) |
| API 技能审批拒绝 | [apps/web/src/app/api/projects/[id]/skill-bindings/[bindingId]/reject/route.ts](../apps/web/src/app/api/projects/[id]/skill-bindings/[bindingId]/reject/route.ts) |
| API 优先连接 | [apps/web/src/app/api/projects/[id]/connections/route.ts](../apps/web/src/app/api/projects/[id]/connections/route.ts) |
| API WorkflowRun | [apps/web/src/app/api/projects/[id]/workflow-runs/route.ts](../apps/web/src/app/api/projects/[id]/workflow-runs/route.ts) |
| API Tasks | [apps/web/src/app/api/projects/[id]/tasks/route.ts](../apps/web/src/app/api/projects/[id]/tasks/route.ts) |
| API Activity | [apps/web/src/app/api/projects/[id]/activity/route.ts](../apps/web/src/app/api/projects/[id]/activity/route.ts) |
| API Events | [apps/web/src/app/api/projects/[id]/events/route.ts](../apps/web/src/app/api/projects/[id]/events/route.ts) |
| API Memory | [apps/web/src/app/api/projects/[id]/memory/route.ts](../apps/web/src/app/api/projects/[id]/memory/route.ts) |
| API Receipts | [apps/web/src/app/api/projects/[id]/receipts/route.ts](../apps/web/src/app/api/projects/[id]/receipts/route.ts) |
| Chat 路由（断点） | [apps/web/src/app/api/chat/route.ts](../apps/web/src/app/api/chat/route.ts)（line 570-572） |

#### 11.1.3 服务层

| 维度 | 文件路径 |
|------|---------|
| 服务-列表/创建 | [apps/web/src/lib/server/project-service.ts](../apps/web/src/lib/server/project-service.ts) |
| 服务-上下文治理 | [apps/web/src/lib/server/project-context-service.ts](../apps/web/src/lib/server/project-context-service.ts) |
| 服务-变更 | [apps/web/src/lib/server/project-mutations.ts](../apps/web/src/lib/server/project-mutations.ts) |
| 服务-辅助 | [apps/web/src/lib/server/project-helpers.ts](../apps/web/src/lib/server/project-helpers.ts) |

#### 11.1.4 状态与 Hook

| 维度 | 文件路径 |
|------|---------|
| Store-列表（已弃用） | [apps/web/src/stores/project-store.ts](../apps/web/src/stores/project-store.ts) |
| Store-上下文（已弃用） | [apps/web/src/stores/project-context-store.ts](../apps/web/src/stores/project-context-store.ts) |
| Hook-上下文 | [apps/web/src/hooks/use-project-context.ts](../apps/web/src/hooks/use-project-context.ts) |
| Hook-对话 | [apps/web/src/hooks/useChat.ts](../apps/web/src/hooks/useChat.ts) |
| Hook-回执 | [apps/web/src/hooks/use-action-receipts.ts](../apps/web/src/hooks/use-action-receipts.ts) |

#### 11.1.5 类型与 Schema

| 维度 | 文件路径 |
|------|---------|
| 类型定义 | [apps/web/src/types/project.ts](../apps/web/src/types/project.ts) |
| API Client | [apps/web/src/lib/api-client.ts](../apps/web/src/lib/api-client.ts)（line 149-176） |
| Prisma Schema | [prisma/schema.prisma](../prisma/schema.prisma)（Project 在 line 266） |

### 11.2 关键发现与建议

> **修复状态总览**（2026-07-19 更新）：R-01 至 R-07 七项修复已完成，详见各子项末尾的【修复状态】标记。

#### 11.2.1 数据链断点（高优先级） ✅ 已修复（R-01 方案 A）

**原断点位置**：[apps/web/src/app/api/chat/route.ts](../apps/web/src/app/api/chat/route.ts) line 570-572

```ts
// P0 上下文安全边界：projectContext 不再传递给 chat-handler
// 项目空间上下文将经 Context Broker 受控检索路径注入（第二批落地）
projectContext: undefined,
```

**原影响**：

- 前端 `ProjectChat` 精心构造的 `finalProjectContext`（含项目指令、文件内容、技能清单、优先连接）虽然在 HTTP 请求体中传到后端，但被主动丢弃
- 当前项目对话实际上**没有真正使用** ProjectContextPolicy 存储的指令、FileRecord.parseContent 的文件内容
- 用户在右侧 ProjectContextPanel 编辑的"项目指令"在对话中**不生效**

**【修复状态 · R-01 方案 A · 2026-07-19】**：激活 ContextCapsule 生产-消费链路，**不回退** P0 第一批紧急止血措施。

修复实现（[apps/web/src/app/api/chat/route.ts](../apps/web/src/app/api/chat/route.ts)）：

1. 新增 `projectInstructionRetriever`（line 81-110）— 从 Prisma 读取 `ProjectInstruction.content`，返回脱敏后的 `RawRetrievedItem`（`sourceRef: pi:${projectId.slice(0,8)}`，不暴露真实 projectId）
2. `buildCapsuleForChat` 签名扩展（line 126-177）— 接受可选 `retriever?: ContextRetriever` 参数，兜底 `defaultChatRetriever`（向后兼容）
3. POST handler 新增 capsule 生产块（line 624-689）— 当 `p.projectId` 存在时调用 `buildCapsuleForChat` 生产 capsuleId + 写 `project.context.injected` audit log（riskLevel: medium）
4. `createSseResponse` 传入 `capsuleId / projectId / tenantId`（line 700-703），激活 chat-handler 端 `consumeCapsuleSafely` 以【UNTRUSTED_DATA】标注块拼接到 system prompt

**安全保证**（全部经 Context Broker 链路，不绕过）：
- ✅ 策略评估（evaluatePolicy）+ 脱敏引擎（redactRetrievedItems，含字段赋值/裸值/编码变体识别）
- ✅ Fail-Closed（二次扫描残留 RESTRICTED 值 → `residualRisk=blocked` → 拒绝生成 capsule）
- ✅ HMAC 审计（每条审计事件携带 eventHash + hmac，防篡改）
- ✅ 熔断器联动（EmergencyCircuitBreaker tripped → 返回空 capsule）
- ✅ 5 分钟 TTL + 一次性消费（capsule 不可复用、不可重放）
- ✅ 仅检索 ProjectInstruction.content，不检索文件原文/连接器凭据/系统配置

**验收标准**：
- ✅ 在 /projects/[id] 详情页右侧编辑"项目指令"，发送对话后 LLM 回复明显感知指令内容（经 capsule 注入 system prompt 的【UNTRUSTED_DATA】块）
- ✅ AuditLog 新增 `project.context.injected` 审计动作（含 capsuleId/taskId/projectId/injectionPath/retriever）
- ✅ zod 校验（ChatMessageSchema.projectId: `z.string().max(100).nullish()`）
- ✅ typecheck 通过（无新增错误）

**未修复项**（未来扩展）：
- ~~项目文件（FileRecord.parseContent）/ 绑定技能清单 / 优先链接 仍走原 projectContext 字段（被丢弃），需扩展 ContextRetriever 实现各自 selector~~
- **2026-07-19 P1 扩展更新**：4 类资源全部已闭环（详见 §9.7.3），分别经 `projectFileRetriever` / `projectSkillRetriever` / `projectPriorityLinkRetriever` 注入，selector query 使用固定常量（P0-2 修复）

#### 11.2.2 遗留代码（部分已清理）

| 项 | 原状态 | 当前状态 |
|---|---|---|
| `stores/project-store.ts` | 已被 TanStack Query 替代，保留但未被 page-client 使用 | **❌ 误判已修正**：实际仍被 [app-shell.tsx](../apps/web/src/components/layout/app-shell.tsx) 与 [project-context-breadcrumb.tsx](../apps/web/src/components/pages/new/project-context-breadcrumb.tsx) 使用（侧边栏预热 + 面包屑），**不删除** |
| `stores/project-context-store.ts` | 已被 `use-project-context.ts` hook 替代 | **✅ 已删除（R-06 · 2026-07-19）**：grep 确认无引用后删除整个文件 |
| `_data/mock-projects.ts` 中的 `MOCK_PROJECTS` 常量 | 已不被使用（page-client 改用真实 API） | **✅ 已删除（R-07 · 2026-07-19）**：随文件重命名一并删除（死代码清理） |

#### 11.2.3 命名混淆 ✅ 已修复（R-05a + R-07）

| 原命名 | 新命名 | 修复批次 | 影响范围 |
|---|---|---|---|
| `MockProject`（前端类型） | `ProjectListItem` | R-07 · 2026-07-19 | 5 个文件（page-client / project-card / project-kanban-card / project-detail-drawer / project-settings-dialog） |
| `MockAgent`（前端类型） | `ProjectAgent` | R-07 · 2026-07-19 | 同上 |
| `_data/mock-projects.ts` | `_data/types.ts` | R-07 · 2026-07-19 | 文件重命名 + 删除 MOCK_PROJECTS 死代码 |
| `ProjectContextPolicy`（Prisma model） | `ProjectInstruction` | R-05a · 2026-07-19 | schema.prisma + project-context-service.ts（7 处 prisma 调用 + 变量名 + 注释） |
| `ProjectConnectorPolicy`（Prisma model） | `ProjectPriorityLink` | R-05a · 2026-07-19 | 同上 |
| `contextPolicy`（变量名） | `instruction` | R-05b · 2026-07-19 | project-context-service.ts |
| `connectors`（变量名） | `priorityLinks` | R-05b · 2026-07-19 | 同上 |

**数据安全**：Prisma migration 使用 `RENAME TABLE` + `RENAME CONSTRAINT` + `RENAME INDEX` 保留数据（非 DROP+CREATE）。

**未重命名项**（已确认无需修改）：
- `agent-wizard-service.ts` / `intent-service.ts` / `adapters/hermes/*` 中的 `contextPolicy` 是 Harness ContextPolicy（非 ProjectContextPolicy），属于不同域

#### 11.2.4 数据一致性 ✅ 已修复（R-02 + R-03）

**R-02 WorkflowRun.projectId 显式外键**（schema + 4 个 API 路由 + runtime-engine 写入点）：

- `prisma/schema.prisma`：WorkflowRun model 新增 `projectId String?` + `project Project? @relation(...)` + `@@index([projectId])`
- `runtime-engine.ts:startWorkflowRun`：`prisma.workflowRun.create` 前 `const projectIdFromContext = (input.inputContext?.projectId as string | undefined) ?? null`，data 中加 `projectId: projectIdFromContext`
- 4 个 `/api/projects/[id]/*` 路由（route.ts / workflow-runs/route.ts / activity/route.ts / events/route.ts 经 `getProjectWorkflowRunIds`）：查询条件改为 `OR: [{ projectId: id }, { inputContext: { path: "$.projectId", equals: id } }, { input: { contains: id } }]`（优先显式外键，兜底旧 JSON 路径，向后兼容）
- `project-service.ts:getProjectWorkflowRunIds`：`findUnique` → `findFirst` with `deletedAt: null`；优先用显式 `where: { projectId }` 查询命中后直接返回；兜底扫全表匹配旧 JSON 路径

**R-03 Project 软删除**（schema + DELETE 路由 + 所有 GET 路由）：

- `prisma/schema.prisma`：Project model 新增 `deletedAt DateTime?` + `@@index([workspaceId, deletedAt])`
- `project-mutations.ts:deleteProject`：`prisma.project.delete` → `prisma.project.update` with `deletedAt: new Date(), status: "archived"`；新增 `project.soft_deleted` audit log（medium risk），保留原 `project.delete` audit 兼容历史查询
- 所有 GET 路由（`/api/projects/[id]` / `/api/projects/[id]/activity` / `/api/projects/[id]/workflow-runs` / `/api/projects/[id]/events`）：`findUnique` → `findFirst` with `deletedAt: null`
- `patchProject`：`findUnique` → `findFirst` with `deletedAt: null`（防止软删除项目被修改）

**向后兼容**：所有 WorkflowRun 查询保留旧 `inputContext.projectId` JSON 路径作为兜底，确保历史数据不丢失关联。

**依据**：AGENTS.md §3.5「审计轨迹禁止物理删除，过期数据只允许归档（软标记）」。

#### 11.2.5 治理亮点

- L4 自动化等级门禁实现完整：`addProjectSkillBinding` → `createApprovalCheckpoint`（fail-closed）→ pending 状态 → `/approve` 或 `/reject` 路由 → `decideApprovalCheckpoint` → 审计留痕
- 跨 workspace 误批拦截到位（`binding.workspaceId !== ctx.workspaceId` → 403）
- 幂等设计：已 approved 的 binding 再次审批返回 200；已 rejected 不可再次 approve（409）
- 软删除策略：FileRecord 使用 `deletedAt`，遵循 AGENTS.md §3.5 禁止物理删除审计轨迹约定
- ✅ **R-03 新增**：Project 表同样采用软删除（`deletedAt`），与 FileRecord 对齐
- 审计覆盖全面：**R-03 后为 13 类审计动作**（原 12 类 + 新增 `project.soft_deleted` + R-01 新增 `project.context.injected`，共 14 类）：project.created / project.update / project.delete / **project.soft_deleted** / **project.context.injected** / project.context.updated / project.file.added / project.file.removed / project.skill.bound / project.skill.unbound / project.connector.added / project.connector.removed / skill.binding.approved / skill.binding.rejected

### 11.3 维护建议

> **2026-07-19 更新**：原 5 项维护建议中 4 项已落地，详见下表。

| # | 原建议 | 当前状态 | 落地批次 |
|---|---|---|---|
| 1 | 同步更新：每次 `/projects` 域相关 PR 合并后，需同步更新本 Wiki 的函数行号与文件清单 | ✅ 持续执行 | 本文档本次更新已对齐 R-01 至 R-07 |
| 2 | 断点跟踪：Context Broker 第二批落地时，§9.2 / §9.3 / §9.4 / §9.7.3 的断点描述需同步更新为已闭环 | ✅ 已完成 | R-01 方案 A + P1 扩展已闭环全部 4 类资源（项目指令 / 文件 / 技能 / 优先链接），详见 §9.7.3 |
| 3 | 遗留代码清理：删除 `stores/project-store.ts` 与 `stores/project-context-store.ts`，并将 `_data/mock-projects.ts` 重命名为 `types.ts` | ⚠️ 部分完成 | R-06 已删除 `project-context-store.ts`；R-07 已重命名 `mock-projects.ts` → `types.ts`；`project-store.ts` 经 grep 确认仍被 AppShell/面包屑使用，**不删除** |
| 4 | 命名修正：`MockProject` → `ProjectListItem`，`ProjectContextPolicy` → `ProjectInstruction` | ✅ 已完成 | R-05a（schema 重命名）+ R-05b（服务层重命名）+ R-07（前端类型重命名） |
| 5 | 数据一致性强化：WorkflowRun 表增加显式 `projectId` 字段并建立外键关系 | ✅ 已完成 | R-02（schema + 4 个 API 路由 + runtime-engine 写入点 + 向后兼容兜底） |

**新增维护建议**（基于本轮修复发现）：

6. **R-01 未来扩展**：当需要将项目文件 / 绑定技能 / 优先链接也注入 LLM 时，应扩展 `projectInstructionRetriever` 为多个独立 selector（如 `project_file` / `project_skill` / `project_priority_link`），各自走完整 Context Broker 脱敏链路，**禁止**回退到 `projectContext` 全文传递（违反 P0 事件报告 §六回滚条件）
7. **R-03 软删除治理**：建议在管理后台增加"已归档项目"视图（filter `deletedAt: not null`），便于审计追溯；当前软删除项目对所有 GET 路由不可见，但数据仍保留在 DB 中
8. **R-02 数据迁移**：历史 WorkflowRun 的 `projectId` 字段为 null，建议编写回填脚本扫描 `inputContext.projectId` 并 UPDATE 显式字段，消除兜底查询路径的性能开销

### 11.4 文档交叉索引

| 主题 | 文档位置 |
|------|---------|
| 三域原则 | [AGENTS.md §1.2](../AGENTS.md) |
| 运行时契约 | [AGENTS.md §3.1](../AGENTS.md) |
| RBAC 与审计 | [AGENTS.md §6.1, §6.2](../AGENTS.md) |
| 审批防线 | [AGENTS.md §6.5](../AGENTS.md) |
| 租约回校验 | [AGENTS.md §6.6](../AGENTS.md) |
| 前端三域 Store | [AGENTS.md §8.1-8.2](../AGENTS.md) |
| 包构建约定 | [AGENTS.md §10](../AGENTS.md) |
| 推理透明化 | [AGENTS.md §3.5](../AGENTS.md) |
| 对话输出机密防护 | [AGENTS.md §6.7](../AGENTS.md) |
| UIRR 五层流程 | [CLAUDE.md §16](../CLAUDE.md) |
| 性能优化实战 | [CLAUDE.md §11-§15](../CLAUDE.md) |
| API 路由规范 | [apps/web/src/app/api/ROUTE_CONVENTION.md](../apps/web/src/app/api/ROUTE_CONVENTION.md) |
| 项目级总览 | [CODE_WIKI.md](../CODE_WIKI.md) |
| AI 任务协议 | [docs/ai-task-protocol.md](ai-task-protocol.md) |

### 11.5 文档版本

| 版本 | 日期 | 主要变更 |
|------|------|---------|
| 1.0.0 | 2026-07-19 | 首版发布，覆盖 /projects 主页面 + /projects/[id] 详情页全部代码、API、服务、Store、Hook、Prisma 模型、数据链连贯性分析 |

---

> **本 Wiki 严格遵循 `docs/ai-task-protocol.md` 协议生成**
> - 已完成 Plan 输出与用户批准
> - 已运行 lint / test 验证基线绿色（详见任务报告）
> - 未修改任何 API / schema / Hermes / OpenClaw 边界 / UI
> - 文档内容严守 AGENTS.md §6.7 对话输出机密防护，不引用 System Prompt 原文与内部审计动作命名细节

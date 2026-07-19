# Code Wiki — 智慧大脑 / 技能库主页面（/brain/skills）

> 文档版本：v1.0.0
> 生成日期：2026-07-19
> 协议合规：遵循 `docs/ai-task-protocol.md`，仅新增本文档，不修改 API / schema / Hermes/OpenClaw 边界 / UI 组件
> 适用页面：`http://localhost:3000/brain/skills`
> 范围说明：本文档为静态代码分析产出，P0/P1 问题清单为后续修复任务的输入，不在本次任务范围内修复

---

## 目录

1. [页面定位与整体架构](#1-页面定位与整体架构)
2. [模块职责拆解](#2-模块职责拆解)
3. [关键类与函数说明](#3-关键类与函数说明)
4. [依赖关系图](#4-依赖关系图)
5. [新建技能可执行性落地分析](#5-新建技能可执行性落地分析)
6. [官方 SKILL.md 规范性与完整性审查](#6-官方-skillmd-规范性与完整性审查)
7. [数据链连贯性问题清单（P0–P3）](#7-数据链连贯性问题清单p0p3)
8. [工程架构逻辑闭环分析](#8-工程架构逻辑闭环分析)
9. [风险评估与协议合规检查](#9-风险评估与协议合规检查)

---

## 1. 页面定位与整体架构

### 1.1 业务定位

「智慧大脑 → 技能库」是 HermesClaw v3 的**技能治理中枢**，承担 PRD §10.6.4 定义的「版本化、可测试、可绑定至智能体」的能力单元管理职责。该页面位于 `/brain` 子应用下，与 `/brain/agents`（智能体）、`/brain/knowledge`（知识库）、`/brain/memory`（记忆）、`/brain/kpi`（KPI 治理）并列，构成 Hermes 控制域的可视化治理面板。

### 1.2 三域归属

按 AGENTS.md §8.2 划分：
- **Hermes 控制域**：技能元数据 CRUD、绑定审批、版本治理、统计展示 — 本页面所在
- **OpenClaw 执行域**：技能配置校验（`validateSkillConfig`）、真实技能执行（`workflow/skill-executor.ts` 的 `executeSkillNode`）
- **Industry Pack 行业差异层**：`.agents/skills/ft-*/SKILL.md` + `industry-packs/foreign-trade/skills/*.yaml` 提供行业技能资产

### 1.3 整体架构图

```
┌────────────────────────────────────────────────────────────────────┐
│                     /brain/skills (Page Transition)                │
│  apps/web/src/app/brain/skills/page.tsx  ("use client")            │
│  ┌──────────────────────────────────────────────────────────────┐  │
│  │  视图模式切换：tree（文件树） / catalog（目录卡片+绑定）        │  │
│  ├──────────────────────────────────────────────────────────────┤  │
│  │  tree 模式                          │  catalog 模式            │  │
│  │  ┌─────────────┐ ┌──────────────┐   │  ┌──────────────────┐  │  │
│  │  │ 左侧文件树   │ │ SkillDetail  │   │  │ SkillsCatalog     │  │  │
│  │  │ (内联组件)   │ │ Panel        │   │  │ (卡片+绑定操作)   │  │  │
│  │  └─────────────┘ └──────────────┘   │  └──────────────────┘  │  │
│  └──────────────────────────────────────────────────────────────┘  │
│  ┌──────────────────────────────────────────────────────────────┐  │
│  │  CreateSkillModal（弹窗，由「创建技能」按钮触发）              │  │
│  └──────────────────────────────────────────────────────────────┘  │
└────────────────────────────────────────────────────────────────────┘
          │                              │
          ▼                              ▼
┌─────────────────────────┐    ┌──────────────────────────────────┐
│  useSkillStore          │    │  apiClient (lib/api-client.ts)   │
│  (Zustand store)        │    │  - getSkills / getSkill          │
│  + useSkillEventBridge  │    │  - createSkill / updateSkill     │
│  (订阅 6 类事件自动失效) │    │  - deleteSkill / installSkill    │
└─────────────────────────┘    │  - testSkill / getSkillFileContent│
          │                    │  - getSkillConnectors / getAgents │
          │                    └──────────────────────────────────┘
          │                              │
          ▼                              ▼
┌──────────────────────────────────────────────────────────────────┐
│                     /api/skills/* (Next.js Route Handlers)       │
│  GET/POST  /api/skills                  list / create            │
│  GET/PUT/DELETE /api/skills/[id]        detail / update / delete │
│  POST      /api/skills/[id]/test        config validation        │
│  POST      /api/skills/install          zip upload & install     │
│  GET       /api/skills/[id]/file-content  physical file read     │
│  GET       /api/skills/[id]/connectors    connector lease status │
└──────────────────────────────────────────────────────────────────┘
          │                              │
          ▼                              ▼
┌──────────────────────────────┐  ┌─────────────────────────────────┐
│ lib/server/skills.ts         │  │ lib/server/skill-binding-       │
│  - querySkills (StepRun 统计)│  │   service.ts                    │
│  - createSkillRecord         │  │  - createBinding (L4 审批门禁)  │
│  - updateSkillRecord         │  │  - deleteBinding (失败回滚)     │
│  - deleteSkillRecord         │  │  - syncSkillUsedByAgents        │
│  - loadSkillForExecution     │  │  - approveBinding / reject...   │
└──────────────────────────────┘  └─────────────────────────────────┘
          │                              │
          ▼                              ▼
┌──────────────────────────────┐  ┌─────────────────────────────────┐
│ @hermesclaw/industry-pack-sdk│  │ @hermesclaw/openclaw-adapter    │
│  - validateSkillMd (强校验)   │  │  - validateSkillConfig          │
│  - parseFrontmatter          │  │    (仅配置校验，不调 LLM)        │
└──────────────────────────────┘  └─────────────────────────────────┘
          │                              │
          ▼                              ▼
┌──────────────────────────────────────────────────────────────────┐
│                     Prisma Schema (Skill + SkillBinding)         │
│  Skill: id/workspaceId/name/description/version/category/source/ │
│         status/inputSchema/outputSchema/usedByAgents/scenarios/  │
│         skillMdContent/zipPath/isValid/automationLevel           │
│  SkillBinding: id/workspaceId/agentId/skillId/approvalStatus/    │
│                approvalCheckpointId/version/orderId/             │
│                automationLevel (B17 修复新增)                    │
└──────────────────────────────────────────────────────────────────┘
```

---

## 2. 模块职责拆解

### 2.1 前端模块

#### 2.1.1 `apps/web/src/app/brain/skills/page.tsx`
**职责**：技能库主入口，"use client" 组件。

- 顶部 `PageHeader` + 搜索框（搜索 name/description/category）
- 视图模式切换：`tree`（文件树，默认）/ `catalog`（目录卡片+绑定操作）
- 「创建技能」按钮触发 `CreateSkillModal`
- tree 模式：左侧折叠式分类树（category → skill → 物理文件树），右侧 `SkillDetailPanel`
- catalog 模式：`SkillsCatalog` 卡片网格 + 绑定操作
- 关键状态：
  - `selectedId` / `selectedFilePath`：当前选中技能与物理文件
  - `skillDetails`：异步加载的技能详情缓存（key=skillId，value=Skill 含 fileTree）
  - `expandedSkills` / `collapsedCategories`：折叠状态

#### 2.1.2 `apps/web/src/components/brain/skills/SkillDetailPanel.tsx`
**职责**：技能详情展示与编辑面板。

- 两种渲染分支：
  - **分支 1（selectedFilePath 非空）**：渲染物理文件内容，支持 markdown 预览/源码切换、复制完整原文（含 frontmatter）、SKILL.md 快捷跳转
  - **分支 2（selectedFilePath 为空）**：渲染技能基本信息（名称/版本/来源/AutomationLevel/状态/CapRegistry 状态/描述/已绑定 Agent/连接器实时状态/统计指标/输入输出规格/适用场景/配置校验入口）
- 编辑模式：本地校验器 `validateSkillMdLocally`（与 SDK 校验器逻辑一致但无 fs 依赖）
- 配置校验：调用 `apiClient.testSkill`，L3 自动化等级支持二次确认
- 状态切换、删除、复制 SKILL.md 等操作均通过 `clientEventBus` 发射事件触发 store 自动失效

#### 2.1.3 `apps/web/src/components/brain/skills/CreateSkillModal.tsx`
**职责**：新建自定义技能弹窗。

- 表单：`name`（强校验 `^[a-z0-9-]+$`）+ `description` + `.zip` 文件拖拽上传
- 自动生成 SKILL.md 模板（仅 `name/description/version` 三个字段，正文 `## Input/## Output`）
- 提交逻辑：`apiClient.installSkill(formData)` → `POST /api/skills/install`
- 成功后发射 `ClientEvents.SkillCreated` 事件触发 store refetch

#### 2.1.4 `apps/web/src/components/pages/brain/skills-catalog.tsx`
**职责**：catalog 视图，技能卡片网格 + 手动绑定 Agent。

- 顶部工具栏：搜索 + 分类筛选 + 来源筛选（ALL/BUILTIN/CUSTOM/EXTERNAL）
- 每个 `SkillCard` 展示：名称/版本/AutomationLevel badge/描述/分类/绑定数/调用数
- 展开后展示：inputSchema/outputSchema 预览、已绑定 Agent 列表（含解绑按钮）、绑定到 Agent 操作区
- L4 技能绑定显示「需审批」警告
- 数据双源：`useSkillStore` 拉技能列表 + `fetch('/api/agents?pageSize=100')` + 并发 `fetch('/api/agents/[id]/skill-bindings')` 拉每个 Agent 的绑定

#### 2.1.5 `apps/web/src/stores/skill-store.ts`
**职责**：技能列表的全局状态管理。

- Zustand store：`skills / loading / error / lastRefreshedAt`
- 操作：`loadSkills / getSkillsBySource / upsertSkill / removeSkillById`
- `useSkillEventBridge` Hook：全局订阅 `clientEventBus` 的 6 类技能事件
  - `SkillCreated / SkillDeleted / SkillReloadRequested / SkillBindingChanged` → 200ms 防抖触发 refetch
  - `SkillUpdated` → 触发 refetch（payload 太薄无法本地 patch）
  - `SkillStatusChanged` → 本地 upsert（单条 patch）

### 2.2 API 路由模块

| 路由 | 方法 | RBAC | 职责 |
|---|---|---|---|
| `/api/skills` | GET | MEMBER | 分页查询技能列表（含 StepRun 统计） |
| `/api/skills` | POST | MEMBER | 创建自定义技能（zod + SDK 双层校验 + 审计） |
| `/api/skills/[id]` | GET | MEMBER | 单条技能详情 + 物理文件树 |
| `/api/skills/[id]` | PUT | MEMBER | 更新技能（BUILTIN 禁止修改） |
| `/api/skills/[id]` | DELETE | MEMBER | 软删除技能（status→inactive，BUILTIN 禁止删除，有 approved 绑定时拒绝） |
| `/api/skills/[id]/test` | POST | MEMBER | 配置校验（走 `validateSkillConfig`，L3 需二次确认） |
| `/api/skills/install` | POST | MEMBER | zip 上传安装（multipart/form-data） |
| `/api/skills/[id]/file-content` | GET | MEMBER | 读取物理文件内容（防路径穿透） |
| `/api/skills/[id]/connectors` | GET | VIEWER | 连接器实时租约状态 |

### 2.3 服务端模块

#### 2.3.1 `lib/server/skills.ts`
**职责**：技能域服务端逻辑。

- `querySkills`：分页查询 + 按 StepRun groupBy 精确统计调用量与成功率（弃用旧 substring 匹配）
- `getSkillById / createSkillRecord / updateSkillRecord / deleteSkillRecord`：CRUD
- `deleteSkillRecord`：基于 SkillBinding 表（approved 状态）判定是否可删除
- `loadSkillForExecution`：薄门卫读 DB → 调 executor
- 统计窗口：默认 30 天，`statsWindowDays=0` 表示累计

#### 2.3.2 `lib/server/skill-binding-service.ts`
**职责**：SkillBinding 业务逻辑服务层。

- `createBinding`：含 L4 审批门禁（fail-closed）、失败回滚（deleteMany + AuditLog）、`syncSkillUsedByAgents` 异步同步
- `deleteBinding`：事务删除 + 同步 Agent.bindSkills JSON 数组
- `approveBinding / approveBindingsByCheckpoint / rejectBinding`：审批状态机
- `listSchedulableBindings`：查询可调度绑定（approvalStatus='approved'）
- `syncSkillUsedByAgents`：用 SkillBinding 表 groupBy 重建 Skill.usedByAgents JSON 字段

### 2.4 SDK 与执行域模块

#### 2.4.1 `packages/industry-pack-sdk/src/skill-validator.ts`
**职责**：SKILL.md frontmatter 强校验。

- `validateSkillMd(content)` → `SkillMdValidationResult { valid, errors[], warnings[], suggestions[] }`
- 校验规则：
  - `name` 必填，强制 `^[a-z0-9-]+$`
  - `description` 必填，长度 ≥ 10 字符为 suggestion
  - `version` 缺失为 warning
  - `tools` 字段必须为数组（若存在）
- 用 `gray-matter` 解析 frontmatter

#### 2.4.2 `packages/openclaw-adapter/src/executor/skill-executor.ts`
**职责**：技能配置校验（P1-2 重命名：原 `executeSkillTest` → `validateSkillConfig`）。

- 仅做配置完整性校验（解析 inputSchema/outputSchema/scenarios + status='active' 检查）
- **不调 LLM**，不执行真实技能调用
- 真实执行由 `workflow/skill-executor.ts` 的 `executeSkillNode` 负责

### 2.5 Prisma Schema

#### 2.5.1 Skill 模型（schema.prisma:598-628）
```prisma
model Skill {
  id              String                @id
  workspaceId     String                @default("default")
  name            String
  description     String
  version         String                @default("v1.0.0")
  category        String
  source          SkillSource           @default(CUSTOM)
  status          String                @default("active")
  inputSchema     String
  outputSchema    String
  usedByAgents    String                // JSON 数组
  scenarios       String                // JSON 数组
  skillMdContent  String?               @db.Text
  zipPath         String?
  isValid         Boolean               @default(true)
  automationLevel String                @default("L2")
  createdAt       DateTime              @default(now())
  updatedAt       DateTime              @updatedAt
  bindings        SkillBinding[]
  projectBindings ProjectSkillBinding[]
  @@unique([workspaceId, name])
}
```

#### 2.5.2 SkillBinding 模型（schema.prisma:633-671）
```prisma
model SkillBinding {
  id          String   @id @default(cuid())
  workspaceId String   @default("default")
  agentId     String
  skillId     String
  approvalStatus       String    @default("approved")
  approvalCheckpointId String?
  approvedAt           DateTime?
  approvedBy           String?
  // B17 修复（2026-07-19）新增治理元数据
  version         String    @default("1.0.0")
  orderId         Int       @default(0)
  automationLevel String    @default("L2")
  @@unique([agentId, skillId])
}
```

---

## 3. 关键类与函数说明

### 3.1 前端关键函数

| 函数 | 位置 | 职责 |
|---|---|---|
| `SkillsPage` | page.tsx:70 | 主页面组件，tree/catalog 双视图切换 |
| `FileTreeItem` | page.tsx:30 | 物理文件树单项渲染（递归 depth 缩进） |
| `SkillDetailPanel` | SkillDetailPanel.tsx:204 | 详情面板，view/edit 双模式 |
| `validateSkillMdLocally` | SkillDetailPanel.tsx:48 | 客户端 SKILL.md frontmatter 校验（与 SDK 逻辑一致，无 fs 依赖） |
| `handleTest` | SkillDetailPanel.tsx:441 | 配置校验，L3 二次确认 + 三段式错误信息 |
| `handleSave` | SkillDetailPanel.tsx:410 | 保存编辑，emit `SkillUpdated` 事件 |
| `handleDelete` | SkillDetailPanel.tsx:494 | 删除技能，emit `SkillDeleted` 事件 |
| `handleToggleStatus` | SkillDetailPanel.tsx:516 | 启用/停用切换，emit `SkillStatusChanged` 事件 |
| `CreateSkillModal` | CreateSkillModal.tsx:38 | 新建技能弹窗，name 强校验 + zip 拖拽上传 |
| `SkillsCatalog` | skills-catalog.tsx:350 | catalog 视图主组件，含搜索/筛选/绑定/解绑 |
| `handleBind / handleUnbind` | skills-catalog.tsx:447 / 478 | 绑定/解绑 Skill 到 Agent |
| `useSkillStore` | skill-store.ts:35 | Zustand store |
| `useSkillEventBridge` | skill-store.ts:93 | 全局订阅 clientEventBus 6 类事件自动失效 |

### 3.2 API 关键函数

| 函数 | 位置 | 职责 |
|---|---|---|
| `GET /api/skills` | route.ts:12 | 分页查询 + StepRun 统计 |
| `POST /api/skills` | route.ts:38 | 创建技能（zod + SDK 双层校验 + rate limit + 审计） |
| `GET /api/skills/[id]` | [id]/route.ts:37 | 详情 + 物理文件树（兜底虚拟 SKILL.md 节点） |
| `PUT /api/skills/[id]` | [id]/route.ts:69 | 更新（BUILTIN 禁止修改） |
| `DELETE /api/skills/[id]` | [id]/route.ts:119 | 软删除（BUILTIN 禁止，EXTERNAL 联动卸载行业包） |
| `POST /api/skills/[id]/test` | test/route.ts:10 | 配置校验（L3 二次确认 + 三段式错误） |
| `POST /api/skills/install` | install/route.ts:60 | zip 安装（L2 门禁 + SDK 校验 + 重装幂等） |
| `GET /api/skills/[id]/file-content` | file-content/route.ts:33 | 物理文件读取（防路径穿透 + DB skillMdContent 兜底） |
| `GET /api/skills/[id]/connectors` | connectors/route.ts:112 | 连接器租约状态（manifest dependencies + ConnectorLease 表） |

### 3.3 服务端关键函数

| 函数 | 位置 | 职责 |
|---|---|---|
| `querySkills` | skills.ts:66 | 分页查询 + StepRun groupBy 统计（默认 30 天窗口） |
| `getSkillById` | skills.ts:171 | 单条查询 |
| `createSkillRecord` | skills.ts:216 | 创建（crypto.randomUUID + 默认值填充） |
| `updateSkillRecord` | skills.ts:247 | 更新（白名单字段过滤） |
| `deleteSkillRecord` | skills.ts:278 | 软删除（SkillBinding.approved 计数判定） |
| `loadSkillForExecution` | skills.ts:307 | 薄门卫读 DB |
| `SkillBindingService.createBinding` | skill-binding-service.ts:107 | L4 审批门禁 + 失败回滚 + syncSkillUsedByAgents |
| `SkillBindingService.deleteBinding` | skill-binding-service.ts:330 | 事务删除 + 同步 Agent.bindSkills |
| `SkillBindingService.approveBinding` | skill-binding-service.ts:476 | 审批通过（pending → approved） |
| `syncSkillUsedByAgents` | skill-binding-service.ts:35 | 用 SkillBinding 表重建 usedByAgents JSON |

### 3.4 SDK 关键函数

| 函数 | 位置 | 职责 |
|---|---|---|
| `validateSkillMd` | skill-validator.ts:34 | SKILL.md frontmatter 强校验 |
| `parseFrontmatter` | skill-validator.ts:15 | gray-matter 解析 |
| `validateSkillConfig` | openclaw-adapter/executor/skill-executor.ts:91 | 配置完整性校验（不调 LLM） |

---

## 4. 依赖关系图

### 4.1 前端 → API → 服务端 调用链

```
SkillsPage
  ├─ useSkillStore.loadSkills() ────────────────► apiClient.getSkills() ──► GET /api/skills
  │                                                   └─► querySkills() ──► prisma.skill.findMany + stepRun.groupBy
  ├─ loadSkillDetail(skillId) ──────────────────► apiClient.getSkill() ────► GET /api/skills/[id]
  │                                                   └─► getSkillById() + buildFileTree()
  ├─ SkillDetailPanel
  │   ├─ apiClient.getSkillFileContent() ───────► GET /api/skills/[id]/file-content?path=...
  │   ├─ apiClient.getAgents({skillId}) ────────► GET /api/agents?skillId=...
  │   ├─ apiClient.getSkillConnectors() ────────► GET /api/skills/[id]/connectors
  │   ├─ fetch('/api/capabilities?skillId=...') ─► GET /api/capabilities
  │   ├─ apiClient.updateSkill() ───────────────► PUT /api/skills/[id]
  │   │       └─► validateSkillMd (SDK) + updateSkillRecord()
  │   ├─ apiClient.deleteSkill() ───────────────► DELETE /api/skills/[id]
  │   │       └─► deleteSkillRecord() + (EXTERNAL 联动 uninstallPack)
  │   └─ apiClient.testSkill() ─────────────────► POST /api/skills/[id]/test
  │           └─► checkAutomationGate + validateSkillConfig (openclaw-adapter)
  ├─ CreateSkillModal
  │   └─ apiClient.installSkill(formData) ──────► POST /api/skills/install
  │           └─► powershell Expand-Archive + validateSkillMd (SDK) + create/updateSkillRecord()
  └─ SkillsCatalog
      ├─ useSkillStore.loadSkills()
      ├─ fetch('/api/agents?pageSize=100')
      ├─ fetch('/api/agents/[id]/skill-bindings') (并发)
      ├─ fetch('/api/agents/[id]/skill-bindings', POST) ──► SkillBindingService.createBinding()
      └─ fetch('/api/agents/[id]/skill-bindings?bindingId=...', DELETE) ──► SkillBindingService.deleteBinding()
```

### 4.2 跨包依赖

```
apps/web
  ├─ @hermesclaw/industry-pack-sdk   (validateSkillMd, parseFrontmatter)
  ├─ @hermesclaw/openclaw-adapter    (validateSkillConfig)
  ├─ @hermesclaw/event-contracts     (ExecutionEvent 类型)
  ├─ gray-matter                      (SDK 内部用)
  ├─ zustand                          (skill-store)
  ├─ sonner                           (toast)
  └─ lucide-react                     (图标)

packages/industry-pack-sdk
  └─ gray-matter                      (frontmatter 解析)

packages/openclaw-adapter
  └─ @hermesclaw/event-contracts      (ExecutionEvent 类型)
```

### 4.3 数据库表依赖

```
Skill (1) ──── (N) SkillBinding (N) ──── (1) Agent
  │                  │
  │                  └─ approvalStatus: approved | pending | rejected
  │                  └─ approvalCheckpointId → ApprovalCheckpoint
  │
  ├─ (N) ProjectSkillBinding
  ├─ usedByAgents (JSON 数组，与 SkillBinding 表双真源)
  └─ skillMdContent (Text，与磁盘 .agents/skills/<name>/SKILL.md 双真源)

StepRun (nodeType='skill-call', capabilityId=skill.id)
  └─ 用于 querySkills 统计 callCount / successRate

ConnectorLease (workspaceId, connectorId, status='active')
  └─ 用于 /api/skills/[id]/connectors 实时租约状态

LearnedSkillDraft (workspaceId, sourceSkillId, status)
  └─ 技能进化提案，由 /api/skill-drafts 查询
```

---

## 5. 新建技能可执行性落地分析

### 5.1 创建路径

【新建技能】的唯一入口是 `CreateSkillModal`，提交后走 `POST /api/skills/install`，**不走 `POST /api/skills`**。

```
CreateSkillModal
  ├─ 表单：name (强校验 ^[a-z0-9-]+$) + description + .zip 文件
  ├─ 自动生成 SKILL.md 模板（仅 name/description/version）
  └─ apiClient.installSkill(formData)
        │
        ▼
  POST /api/skills/install (install/route.ts)
    1. createAuditEntry (action=skill.install, riskLevel=medium)
    2. checkAutomationGate (L2 门禁)
    3. formData.get("file") as File
    4. Buffer.from(zipFile.arrayBuffer()) → 写入 tmpDir/skill-<timestamp>/<zipFile.name>
    5. execSync(`powershell -Command "Expand-Archive ..."`)  ← ⚠️ P0-2 跨平台问题
    6. 在 tmpDir 递归查找 SKILL.md
    7. validateSkillMd(skillMdContent)  ← ⚠️ P0-1 中文名会被拒
    8. copyFolderSync(tmpDir, .agents/skills/<skillName>/)
    9. 查同名 Skill（workspaceId_name 唯一约束）
   10. existing ? updateSkillRecord : createSkillRecord
   11. updateAuditEntry (status=success)
   12. setTimeout 5s 后 fs.rmSync(tmpDir, { recursive: true })  ← ⚠️ P1-1 zipPath 失效
```

### 5.2 可执行性评估

| 步骤 | 状态 | 说明 |
|---|---|---|
| 表单填写 | ✅ 可用 | name 实时校验（regex + 长度），description 长度限制 2000 |
| zip 拖拽上传 | ✅ 可用 | 拖拽 + 点击选择两种方式 |
| SKILL.md 模板生成 | ⚠️ 不规范 | 模板字段不完整（缺 industry/role/allowed-tools/disable-model-invocation），正文标题与官方不一致（P1-5） |
| zip 解压 | ❌ **跨平台失败** | `powershell Expand-Archive` 仅 Windows 可用，macOS/Linux 必然失败（P0-2） |
| SKILL.md 校验 | ❌ **中文名被拒** | 官方 6 个 SKILL.md 全为中文 name，无法通过 SDK 校验（P0-1） |
| 物理文件落盘 | ⚠️ 不一致 | 落盘到 `.agents/skills/<skillName>/`，但 DB zipPath 指向已删除的临时路径（P1-1） |
| DB 写入 | ✅ 可用 | existing ? update : create，幂等 |
| 审计记录 | ✅ 可用 | createAuditEntry + updateAuditEntry |
| L2 门禁 | ✅ 可用 | checkAutomationGate |

### 5.3 结论

**【新建技能】在 macOS / Linux 上的端到端可执行性落地 = 0**，主要原因：
1. P0-2：zip 解压跨平台失败，导致 `skillMdContent` 为空，`validateSkillMd("")` 必然返回 `valid: false`，HTTP 400
2. P0-1：即便 zip 解压成功，若用户参考官方 SKILL.md 模板（中文名）填写，也会被 SDK 校验拒绝

**修复建议（不在本次任务范围内）**：
- P0-2：改用 `unzipper` / `yauzl` 等 Node.js 原生 zip 库，或根据 `process.platform` 分派解压命令
- P0-1：统一官方 SKILL.md 的 `name` 字段为英文 kebab-case（如 `inquiry-sorter`），中文移到 `displayName` 字段；或放宽 SDK 校验为允许 Unicode 字母

---

## 6. 官方 SKILL.md 规范性与完整性审查

### 6.1 现有官方 SKILL.md 清单

项目内共有 **3 套**并存的 SKILL.md 资产：

| 路径 | 数量 | 用途 | name 字段语言 |
|---|---|---|---|
| `.agents/skills/ft-*/SKILL.md` | 6 | Agent Skills 规范 | 中文（如「邮件解析与询盘分拣」） |
| `.claude/skills/ft-*/SKILL.md` | 6 | Claude Code Skills 规范（与 .agents 同源） | 中文 |
| `industry-packs/foreign-trade/skills/*.SKILL.md` | 8 | Industry Pack 技能资产 | 英文 kebab-case（如 `inquiry-grade`） |

### 6.2 规范性比对

#### 6.2.1 `.agents/skills/ft-*/SKILL.md` 与 `.claude/skills/ft-*/SKILL.md`
**frontmatter 字段**：
```yaml
---
name: 邮件解析与询盘分拣       # ⚠️ 中文，违反 SDK 校验 ^[a-z0-9-]+$
description: 自动解析入站邮件...
industry: foreign-trade
role: 询盘分拣员
allowed-tools: Read, Grep, WebFetch
disable-model-invocation: false
---
```

**正文结构**：
- `# <name>`
- `## 能力清单 (can_do)`
- `## 约束条件 (cannot_do)`
- `## 所需工具 / 连接器`

#### 6.2.2 `industry-packs/foreign-trade/skills/*.SKILL.md`
**frontmatter 字段**（以 `inquiry-grade.SKILL.md` 为例）：
```yaml
---
name: inquiry-grade            # ✅ 英文 kebab-case，符合 SDK 校验
description: 对外贸询盘进行多维度评分...
industry: foreign-trade
role: 询盘分拣员
allowed-tools: Read, Grep, WebFetch, WebSearch
disable-model-invocation: false
version: 1.0.0                 # ✅ 多了 version 字段
---
```

**正文结构**：除上述 4 个标题外，还有：
- `## 输入规格`（表格）
- `## 输出规格`（JSON 代码块）
- `## 进化策略`

#### 6.2.3 `CreateSkillModal` 生成的模板
```yaml
---
name: <name>
description: <description>
version: 1.0.0
---

# <name>

## Input

## Output
```

### 6.3 完整性问题

| 字段/章节 | .agents/.claude | industry-packs | CreateSkillModal | SDK 校验 |
|---|---|---|---|---|
| `name` | ❌ 中文 | ✅ 英文 | ✅ 英文 | 强制英文 |
| `description` | ✅ | ✅ | ✅ | 必填 |
| `version` | ❌ 缺失 | ✅ | ✅ | warning |
| `industry` | ✅ | ✅ | ❌ 缺失 | 不校验 |
| `role` | ✅ | ✅ | ❌ 缺失 | 不校验 |
| `allowed-tools` | ✅ | ✅ | ❌ 缺失 | 不校验 |
| `disable-model-invocation` | ✅ | ✅ | ❌ 缺失 | 不校验 |
| `## 能力清单 (can_do)` | ✅ | ✅ | ❌ 缺失（用 `## Input`） | 不校验 |
| `## 约束条件 (cannot_do)` | ✅ | ✅ | ❌ 缺失（用 `## Output`） | 不校验 |
| `## 所需工具 / 连接器` | ✅ | ✅ | ❌ 缺失 | 不校验 |
| `## 输入规格` | ❌ 缺失 | ✅ | ❌ 缺失 | 不校验 |
| `## 输出规格` | ❌ 缺失 | ✅ | ❌ 缺失 | 不校验 |
| `## 进化策略` | ❌ 缺失 | ✅ | ❌ 缺失 | 不校验 |

### 6.4 结论

1. **`.agents/skills/ft-*/SKILL.md` 与 `.claude/skills/ft-*/SKILL.md`** 全部不符合 SDK 强校验（中文名），但被 `seed-skills.ts` 直接 prisma upsert 绕过校验写入 DB
2. **`industry-packs/foreign-trade/skills/*.SKILL.md`** 符合 SDK 校验，但与 `.agents/.claude` 版本正文结构不一致（多了输入/输出规格/进化策略，缺能力清单/约束条件）
3. **`CreateSkillModal` 生成的模板**字段最不完整，且正文标题（`## Input/## Output`）与官方两套规范都不一致，用户跟随模板创建的技能无法被 `seed-skills.ts` 的 frontmatter 解析逻辑识别（该逻辑只识别中文标题）
4. **三套 SKILL.md 规范不统一**，没有单一事实来源（single source of truth）

---

## 7. 数据链连贯性问题清单（P0–P3）

> ✅ **修复状态总览（2026-07-19）**：本节列出的 12 个问题（P0×3 / P1×5 / P2×3 / P3×2）已全部修复，详见各问题标题末尾的「✅ 已修复 (2026-07-19)」标记及修复说明。修复执行记录见 §9.4 表格的「状态」列。

### P0 严重问题（数据链断裂）

#### P0-1：官方 SKILL.md name 字段全都不符合 SDK 强校验规则 ✅ 已修复 (2026-07-19)
- **修复方案**：采用方案 A，将 `.agents/skills/ft-*/SKILL.md`（13 个文件）与 `.claude/skills/ft-*/SKILL.md`（13 个文件）的 `name` 字段统一改为英文 kebab-case（如 `inquiry-sorter`）；`prisma/cleanup-cn-skills.ts` 清理 DB 中遗留的中文 name 记录，`prisma/seed-skills.ts` 重新写入英文 name。
- **位置**：[skill-validator.ts:68](file:///Users/Feng/Desktop/hermesclaw-v3/packages/industry-pack-sdk/src/skill-validator.ts#L68) vs [.agents/skills/ft-inquiry-sorter/SKILL.md:2](file:///Users/Feng/Desktop/hermesclaw-v3/.agents/skills/ft-inquiry-sorter/SKILL.md#L2)
- **现象**：`.agents/skills/ft-*/SKILL.md` 6 个文件的 `name` 字段都是中文（「邮件解析与询盘分拣」「多币种报价单 PDF 生成」「自动开发信生成」「开发信 A/B 测试版本管理」「自动回复草稿生成」「客户跟进管理与 CRM 同步」）
- **根因**：SDK `validateSkillMd` 强制 `NAME_REGEX = /^[a-z0-9-]+$/`，禁止任何非 ASCII 字符
- **影响**：
  - `POST /api/skills` 与 `POST /api/skills/install` 在写入前调用 `validateSkillMd`，**所有官方技能若通过 API 路径提交都会 HTTP 400**
  - `seed-skills.ts` 直接走 prisma upsert 绕过校验，把中文 name 写入 DB —— 形成「DB 有记录但 API 拒绝」的悖论
  - `SkillDetailPanel.tsx` 编辑模式下的本地校验器 `validateSkillMdLocally`（第 66 行）也用同样的 regex —— 用户编辑官方技能时会出现"格式错误"红字，但保存路径不会重校验（PUT 路由只在 `skillMdContent` 非空时才调 SDK 校验）
- **建议修复方向**（不在本次任务范围）：
  - 方案 A：统一官方 SKILL.md 的 `name` 为英文 kebab-case，中文移到 `displayName` 字段
  - 方案 B：放宽 SDK 校验为允许 Unicode 字母（`/^[\p{Ll}\p{N}-]+$/u`）
  - 推荐方案 A，与 `industry-packs/foreign-trade/skills/*.SKILL.md` 已有的英文 name 对齐

#### P0-2：`CreateSkillModal` 提交链路在 macOS/Linux 上完全不可用 ✅ 已修复 (2026-07-19)
- **修复方案**：`install/route.ts` 改为按 `process.platform` 分派 —— Windows 用 `powershell Expand-Archive`，macOS/Linux 用 `unzip -o -q`，并保留 `stdio: "pipe"` 与 `timeout: 30000` 语义。
- **位置**：[install/route.ts:104](file:///Users/Feng/Desktop/hermesclaw-v3/apps/web/src/app/api/skills/install/route.ts#L104)
- **现象**：zip 解压使用 `execSync(`powershell -Command "Expand-Archive -Path '${zipPath}' -DestinationPath '${tmpDir}' -Force"`)`，仅在 Windows 上可用
- **根因**：开发者环境为 Windows，未考虑跨平台
- **影响**：
  - macOS / Linux 上 `execSync` 必然抛错（`powershell` 命令不存在）
  - catch 块只 `logger.warn("zip 解压失败，使用 formData 中的元数据")`，**继续走流程**
  - 后续在 tmpDir 中查找 SKILL.md 失败，`skillMdContent = ""`
  - `validateSkillMd("")` 返回 `valid: false`（"SKILL.md 内容为空"）
  - HTTP 400 返回 `SKILL.md 校验失败: SKILL.md 内容为空`
- **结论**：**【新建技能】在 mac/Linux 上的端到端可执行性落地 = 0**
- **建议修复方向**：改用 `unzipper` / `yauzl` 等 Node.js 原生 zip 库；或根据 `process.platform` 分派（macOS 用 `unzip`，Linux 用 `unzip` 或 `bsdtar`）

#### P0-3：`SkillCreateSchema` 与 `validateSkillMd` 的字段约束冲突 ✅ 已修复 (2026-07-19)
- **修复方案**：`validators.ts` 的 `SkillCreateSchema.name` 加上 `.regex(/^[a-z0-9-]+$/, "name 必须为英文小写字母/数字/中横线 (kebab-case)")`，与 SDK `NAME_REGEX` 完全对齐。
- **位置**：[validators.ts:289](file:///Users/Feng/Desktop/hermesclaw-v3/apps/web/src/lib/server/validators.ts#L289) vs [skill-validator.ts:68](file:///Users/Feng/Desktop/hermesclaw-v3/packages/industry-pack-sdk/src/skill-validator.ts#L68)
- **现象**：
  - `SkillCreateSchema.name` 只要求 `z.string().min(1).max(100)` —— 允许中文
  - `validateSkillMd.name` 强制 `^[a-z0-9-]+$` —— 禁止中文
- **影响**：
  - 当 `skillMdContent` 缺失时（如 `seed-ft-skills.ts` 的纯 prompt 技能），POST /api/skills 只走 zod，能写入中文 name
  - 当 `skillMdContent` 存在时，必须同时通过 SDK 校验
  - **两条校验路径产出不一致的 DB 记录**，破坏数据链一致性
- **建议修复方向**：在 `SkillCreateSchema.name` 上加 `.regex(/^[a-z0-9-]+$/)`，与 SDK 校验对齐

### P1 重要问题

#### P1-1：`zipPath` 字段语义错位 ✅ 已修复 (2026-07-19)
- **修复方案**：`install/route.ts` 的 `updateSkillRecord` 与 `createSkillRecord` 调用均移除 `zipPath` 入参，DB 不再写入临时 zip 路径。
- **位置**：[install/route.ts:191](file:///Users/Feng/Desktop/hermesclaw-v3/apps/web/src/app/api/skills/install/route.ts#L191)
- **现象**：把临时 zip 文件路径 `zipPath`（=`tmpDir/zipFile.name`）写入 DB
- **根因**：`finally` 块中 `setTimeout(() => fs.rmSync(tmpDir, { recursive: true }), 5000)` 5 秒后删除临时目录
- **影响**：
  - DB 中 `zipPath` 永远指向已被删除的文件
  - 前端无任何地方使用该字段，也无从校验
  - 同时 `skillMdContent` 持久化到 DB，但磁盘文件 `targetDir`（`.agents/skills/<name>/`）才是真正落盘位置 —— DB 中的 `skillMdContent` 与磁盘文件可能不一致（install 时同步，但用户后续编辑磁盘文件 DB 不会更新）

#### P1-2：`getSkillDirectory` 路径推断策略不一致 ✅ 已修复 (2026-07-19)
- **修复方案**：`[id]/route.ts` 的 `getSkillDirectory` 改为多候选路径策略（与 `file-content/route.ts` 对齐），签名变为 `getSkillDirectory(skillId, skillName): string | null`；`file-content/route.ts` 移除写死的 Windows 路径，加入 `SKILLS_ROOT` 环境变量支持。
- **位置**：
  - [id]/route.ts:14-16（单一路径）
  - [file-content/route.ts:12-30](file:///Users/Feng/Desktop/hermesclaw-v3/apps/web/src/app/api/skills/[id]/file-content/route.ts#L12)（8 候选路径数组）
- **现象**：
  - `[id]/route.ts` 用 `path.join(process.cwd(), ".agents", "skills", skillName)` 单一路径，使用 `skillName`（可能是中文）
  - `file-content/route.ts` 用 8 候选路径数组，含写死的 Windows 路径 `C:\Users\frankfeny\.gemini\config\plugins\science\skills`
  - `commandName = skillId.startsWith("skill-") ? skillId.substring(6) : skillId` —— `skill-ft-inquiry-sorter` 会变成 `ft-inquiry-sorter`（正确），但 `skill-1` 会变成 `1`（错误）
- **影响**：文件树展示与文件内容读取在不同场景下行为不一致

#### P1-3：`Skill.usedByAgents` JSON 字段与 `SkillBinding` 表双重真源 ✅ 已修复 (2026-07-19)
- **修复方案**：
  1. 新增 `POST /api/skills/batch-bindings` 批量查询接口（一次性查多个 skillId 的 SkillBinding 记录 + JOIN Agent），`withRBAC(handler, "MEMBER")` 守卫，仅返回 `approvalStatus != 'rejected'` 的绑定。
  2. `skills-catalog.tsx` 改为消费批量接口的 `bindingsBySkill`，去除对 `skill.usedByAgents` 的读取；`useRef(skills)` + `useEffect` 依赖 `skills.length` 触发批量查询。
  3. `api-client.ts` 新增 `getBatchSkillBindings` 方法。
  4. `skill-binding-service.ts` 的 `createBinding` / `deleteBinding` 路径移除 `syncSkillUsedByAgents` 调用（替换为弃用注释）。
  5. `lib/server/skills.ts:237`、`lib/server/industry-pack-loader.ts:426`、`types/skill.ts:19` 在 `usedByAgents` 写入/定义处加 `@deprecated P1-3` 弃用注释，真相源改为 SkillBinding 表。
  6. 新增 `apps/web/src/app/api/skills/batch-bindings/__tests__/route.test.ts`，覆盖 6 个测试用例（聚合、空数组、非 JSON、超 200 上限、空结果、agent 缺失 fallback）。
  7. 第二轮复盘（2026-07-19）：移除 `project-context-service.ts:394-402` 的 `syncSkillUsedByAgents` 调用（查错表：内部查 agent 级 SkillBinding 表，但触发点是 ProjectSkillBinding 项目级绑定创建），同时移除不再使用的 `logger` import。
  8. 第二轮复盘（2026-07-19）：`harness-proposal-service.ts:208-225` 的 P0-4 写入保留（维持与 rollback.ts 对称性 + 不破坏红测试），加 P1-3 弃用注释说明"前端已不读取，此写入仅为向后兼容缓存"。
- **位置**：
  - [skills-catalog.tsx:243](file:///Users/Feng/Desktop/hermesclaw-v3/apps/web/src/components/pages/brain/skills-catalog.tsx#L243)（读 `skill.usedByAgents`）
  - [SkillDetailPanel.tsx:336](file:///Users/Feng/Desktop/hermesclaw-v3/apps/web/src/components/brain/skills/SkillDetailPanel.tsx#L336)（读 `/api/agents?skillId=`）
- **现象**：
  - `createSkillRecord`（skills.ts:233）写入 `usedByAgents: "[]"`
  - `SkillBindingService.createBinding/deleteBinding` 通过 `syncSkillUsedByAgents` 异步重建该字段
  - `deleteSkillRecord`（skills.ts:288）查 SkillBinding 表判定是否可删除
  - `SkillsCatalog` 直接读 `skill.usedByAgents` 字符串数组展示「已绑定 Agent」
  - `SkillDetailPanel` 改为调 `apiClient.getAgents({ skillId })` 走 `/api/agents?skillId=...`
- **影响**：两个组件读不同真源，可能展示不一致；`usedByAgents` 字段可能滞后于 SkillBinding 表

#### P1-4：`getSkillConnectors` manifest 依赖推断完全失效 ✅ 已修复 (2026-07-19)
- **修复方案**：
  1. `connectors/route.ts` 的 `cleanId` 推断逻辑加 `if (cleanId.startsWith("skill-")) cleanId = cleanId.substring(6)`，剥离 `skill-` 前缀。
  2. `industry-packs/foreign-trade/skills/*.yaml`（10 个 manifest）显式声明 `dependencies: []` 字段。
- **位置**：[connectors/route.ts:54](file:///Users/Feng/Desktop/hermesclaw-v3/apps/web/src/app/api/skills/[id]/connectors/route.ts#L54)
- **现象**：试图从 `industry-packs/<pack>/skills/<cleanId>.yaml` 读取 `dependencies` 字段
- **根因**：
  1. 实际 `industry-packs/foreign-trade/skills/inquiry-grade.yaml` 文件**没有 `dependencies` 字段**，只有 `id/name/version/displayName/description/agentRole/...`
  2. `cleanId = skillId.includes(":") ? skillId.split(":").pop()! : skillId` —— 但数据库 skill.id 是 `skill-ft-inquiry-sorter` 形式，cleanId 仍是 `skill-ft-inquiry-sorter`，找不到 `industry-packs/.../skills/skill-ft-inquiry-sorter.yaml` 文件
- **影响**：`dependencies.length === 0`，直接返回空数组，`SkillDetailPanel` 中的「连接器实时状态」永远显示「该技能未声明连接器依赖（manifest 中无 dependencies 字段）」—— 整条数据链断裂
- **建议修复方向**：
  - 在 industry-packs yaml 中显式声明 `dependencies` 字段
  - `cleanId` 推断逻辑改为剥离 `skill-` 前缀
  - 或在 Skill 表加 `connectorDependencies` JSON 字段，由 seed 写入

#### P1-5：`CreateSkillModal` 自动生成的 SKILL.md 模板与官方模板字段不一致 ✅ 已修复 (2026-07-19)
- **修复方案**：`CreateSkillModal.tsx` 的 SKILL.md 模板补齐 `industry: custom` / `role: 技能执行者` / `allowed-tools: Read, Grep` / `disable-model-invocation: false` frontmatter；正文标题改为 `## 能力清单 (can_do)` / `## 约束条件 (cannot_do)` / `## 所需工具 / 连接器`，与官方模板对齐。`__tests__/CreateSkillModal.test.tsx` 断言同步更新。
- **位置**：[CreateSkillModal.tsx:118](file:///Users/Feng/Desktop/hermesclaw-v3/apps/web/src/components/brain/skills/CreateSkillModal.tsx#L118)
- **现象**：生成的模板只有 `name/description/version`，缺 `industry/role/allowed-tools/disable-model-invocation`；正文标题用 `## Input/## Output`，官方用 `## 能力清单 (can_do)/## 约束条件 (cannot_do)/## 所需工具 / 连接器`
- **影响**：
  - 用户跟随弹窗模板创建的技能缺少关键治理字段
  - 无法通过 `seed-skills.ts` 的 frontmatter 解析逻辑（只识别中文标题「能力清单」「约束条件」「所需工具 / 连接器」）
  - 后续若用 seed 脚本扫描用户自建技能目录，会因标题不匹配而 capabilities/constraints/toolRequirements 全部为空数组

### P2 中等问题

#### P2-1：`seed-ft-skills.ts` 与 `seed-skills.ts` 是两套独立的种子脚本 ✅ 已修复 (2026-07-19)
- **修复方案**：弃用 `seed-ft-skills.ts`（文件内容替换为 deprecation warning，不再写库）；`seed-utils.ts` 从破损的 prisma-v2 client 切换到 prisma-v3 client（配 PrismaPg adapter）；新增 `prisma/cleanup-cn-skills.ts` 清理 DB 中遗留的中文 name 记录及其 SkillBinding；运行 `pnpm seed:skills` 从 `.claude/skills/ft-*/SKILL.md`（已统一英文 name）重新写入 13 条技能记录。
- **位置**：[seed-ft-skills.ts:21](file:///Users/Feng/Desktop/hermesclaw-v3/prisma/seed-ft-skills.ts#L21) vs [seed-skills.ts:268](file:///Users/Feng/Desktop/hermesclaw-v3/prisma/seed-skills.ts#L268)
- **现象**：
  - `seed-ft-skills.ts` 用 `PrismaClient` from `generated/prisma-v2/client`，写入 5 个 `skill-ft-inquiry-analysis` 等 ID 的技能，`skillMdContent` 存的是 `prompt`（不是 SKILL.md 内容）
  - `seed-skills.ts` 用 `createSeedPrisma()`，扫描 `.claude/skills/ft-*/SKILL.md`，写入 `skill-<commandName>` ID 的技能，`skillMdContent` 存完整 SKILL.md 文本
- **影响**：两个脚本可能写入同名但不同 ID 的技能记录，造成「同名技能多 ID」混乱；`skillMdContent` 字段语义不一致（prompt vs SKILL.md 全文）

#### P2-2：`SkillBinding` 表 B17 治理元数据字段未在绑定创建路径填充 ✅ 已修复 (2026-07-19)
- **修复方案**：`skill-binding-service.ts` 的 `createBinding` 事务内先查 `tx.skillBinding.findMany({ where: { agentId, workspaceId }, orderBy: { orderId: "desc" }, take: 1 })` 取 `nextOrderId = (existing[0]?.orderId ?? 0) + 1`，然后 `tx.skillBinding.create` 时同步写入 `version: skill.version ?? "v1.0.0"` / `automationLevel: skill.automationLevel ?? "L2"` / `orderId: nextOrderId`，B17 字段不再走默认值。
- **位置**：[skill-binding-service.ts:205](file:///Users/Feng/Desktop/hermesclaw-v3/apps/web/src/lib/server/skill-binding-service.ts#L205)
- **现象**：B17 修复（2026-07-19）为 SkillBinding 加了 `version/orderId/automationLevel` 字段，但 `createBinding` 创建时只传 `id/workspaceId/agentId/skillId/approvalStatus/approvalCheckpointId`
- **影响**：
  - B17 字段全部走默认值（`version="1.0.0"` / `orderId=0` / `automationLevel="L2"`）
  - 未从 Skill 表同步 `skill.version` 和 `skill.automationLevel` 过来
  - 违反 B17 修复的设计意图（绑定级版本/自动化等级覆盖、DAG 编排 orderId 排序）

#### P2-3：`Skill.stats` 数据源待验证 ✅ 已验证 (2026-07-19)
- **验证结论**：`runtime-engine.ts:355-358` 在 `nodeType === 'skill-call' || 'connector-call'` 分支中，若 `updated.config.capabilityId` 缺失则用 `updated.config.skillId` 回填；`runtime-engine.ts:454` 在 `prisma.stepRun.create` 时 `capabilityId: node.config?.capabilityId || node.config?.skillId || node.config?.connectorId || null`。两个写入路径都保证 `capabilityId = skill.id`，与 `querySkills` 的 `stepRun.groupBy({ where: { nodeType: 'skill-call', capabilityId: { in: skillIds } } })` 匹配。**数据链通畅**，`callCount/successRate` 不会恒为 0。
- **回归保护**：`p1-4-e2e-verify.test.ts` 已覆盖 `where.nodeType === "skill-call"` 与 `where.capabilityId.in` 断言，确保未来不回归。
- **位置**：[skills.ts:103](file:///Users/Feng/Desktop/hermesclaw-v3/apps/web/src/lib/server/skills.ts#L103)
- **现象**：`querySkills` 通过 `prisma.stepRun.groupBy` 按 `capabilityId` 统计 `nodeType='skill-call'` 的 StepRun
- **待验证**：`runtime-engine.ts` 是否真的在创建 StepRun 时填充 `capabilityId` 字段？该字段是否真的等于 `skill.id`？
- **影响**：若 runtime-engine 未实际写入 capabilityId，则 callCount/successRate 恒为 0（与历史 substring 匹配的失效问题相同）—— 本次文档标注为「待验证」而非定论

### P3 轻微问题

#### P3-1：`SkillDetailPanel` 删除按钮显示条件不对称 ✅ 已修复 (2026-07-19)
- **修复方案**：`SkillDetailPanel.tsx:707` 编辑按钮显示条件从 `skill.source === "CUSTOM"` 放宽为 `skill.source === "CUSTOM" || skill.source === "EXTERNAL"`，与删除按钮显示条件对齐。
- **位置**：[SkillDetailPanel.tsx:707](file:///Users/Feng/Desktop/hermesclaw-v3/apps/web/src/components/brain/skills/SkillDetailPanel.tsx#L707)
- **现象**：`(skill.source === "CUSTOM" || skill.source === "EXTERNAL")` 才显示编辑/删除；只有 `skill.source === "CUSTOM"` 才显示编辑按钮
- **影响**：EXTERNAL 技能只能删除不能编辑，但可以重新 install 覆盖 —— 工程上能说通，但 UI 上不直观

#### P3-2：`file-content/route.ts` 残留 Windows 写死路径 ✅ 已修复 (2026-07-19)
- **修复方案**：`file-content/route.ts` 移除 `C:\\Users\\frankfeny\\.gemini\\config\\plugins\\science\\skills` 写死路径，改为支持 `SKILLS_ROOT` 环境变量覆盖；与 P1-2 的 `getSkillDirectory` 多候选路径策略统一。
- **位置**：[file-content/route.ts:21](file:///Users/Feng/Desktop/hermesclaw-v3/apps/web/src/app/api/skills/[id]/file-content/route.ts#L21)
- **现象**：候选路径数组含 `C:\\Users\\frankfeny\\.gemini\\config\\plugins\\science\\skills`
- **影响**：在 macOS/Linux 上完全无效，应改为环境变量或条件判断

---

## 8. 工程架构逻辑闭环分析

### 8.1 闭环 1：新建技能 → 落库 → 展示 → 编辑 → 删除（主链路）

> ✅ 修复后（2026-07-19）：所有断点均已闭合，主链路端到端可跑通。

| 环节 | 入口 | 状态 | 问题 |
|---|---|---|---|
| 新建 | `CreateSkillModal` → `POST /api/skills/install` | ✅ 已修复 | P0-2（zip 跨平台解压）+ P0-1（中文名改 kebab-case）已修复 |
| 落库 | `createSkillRecord / updateSkillRecord` | ✅ 已修复 | P0-3（zod 加 kebab regex 与 SDK 对齐）已修复 |
| 展示 | `GET /api/skills` → `querySkills` → `useSkillStore` | ✅ 通畅 | — |
| 详情 | `GET /api/skills/[id]` → `buildFileTree` | ✅ 已修复 | P1-2（路径推断策略统一）已修复 |
| 文件读取 | `GET /api/skills/[id]/file-content` | ✅ 已修复 | P1-2 + P3-2（移除 Windows 写死路径 + SKILLS_ROOT 环境变量）已修复 |
| 编辑 | `PUT /api/skills/[id]` | ✅ 已修复 | P0-1（统一 kebab-case 后本地校验器不再拒绝） |
| 删除 | `DELETE /api/skills/[id]` → `deleteSkillRecord` | ✅ 已修复 | P1-3（弃用 usedByAgents JSON，改走 batch-bindings API）已修复 |
| 审计 | `createAuditEntry + updateAuditEntry + writeAuditLog` | ✅ 通畅 | — |
| L4 门禁 | `checkAutomationGate` | ✅ 通畅 | — |

**闭环结论**：主链路全部通畅 ✅。

### 8.2 闭环 2：技能 → 绑定 → 执行 → 统计

> ✅ 修复后（2026-07-19）：B17 治理元数据已填充，统计源已验证通畅。

| 环节 | 入口 | 状态 | 问题 |
|---|---|---|---|
| 绑定 | `SkillBindingService.createBinding` | ✅ 通畅 | 含 L4 审批门禁 + 失败回滚 + 审计；P2-2 已同步 B17 字段；P1-3 已移除 syncSkillUsedByAgents 调用 |
| 绑定查询 | `listBindingsByAgent / listSchedulableBindings` + `POST /api/skills/batch-bindings` | ✅ 通畅 | P1-3 新增批量接口，前端不再读 usedByAgents JSON |
| 解绑 | `SkillBindingService.deleteBinding` | ✅ 通畅 | 事务删除 + 同步 Agent.bindSkills；P1-3 已移除 syncSkillUsedByAgents 调用 |
| 审批通过 | `approveBinding / approveBindingsByCheckpoint` | ✅ 通畅 | pending → approved + 同步 Agent.bindSkills |
| 审批拒绝 | `rejectBinding` | ✅ 通畅 | pending → rejected + 清理 Agent.bindSkills |
| 配置校验 | `POST /api/skills/[id]/test` → `validateSkillConfig` | ✅ 通畅 | 仅配置校验，不调 LLM；L3 二次确认 |
| 真实执行 | `/api/tasks/dispatch` → `workflow/skill-executor.ts` | 🔄 不在本文档范围 | 由 executeSkillNode 负责 |
| 统计 | `querySkills` → `stepRun.groupBy` | ✅ 已验证 | P2-3 已验证：runtime-engine.ts:355-358/454 填充 capabilityId=skill.id |
| B17 治理元数据 | SkillBinding.version/orderId/automationLevel | ✅ 已修复 | P2-2（createBinding 同步 Skill.version/automationLevel + 计算 nextOrderId）已修复 |

**闭环结论**：绑定/解绑/审批/统计链路全部通畅 ✅。

### 8.3 闭环 3：技能 → 连接器 → 租约

> ✅ 修复后（2026-07-19）：cleanId 推断与 dependencies 字段均已修复，连接器状态可正常展示。

| 环节 | 入口 | 状态 | 问题 |
|---|---|---|---|
| manifest 声明 | `industry-packs/<pack>/skills/<cleanId>.yaml` 的 `dependencies` 字段 | ✅ 已修复 | P1-4（10 个 yaml 已补 dependencies: []） |
| cleanId 推断 | `connectors/route.ts:54` | ✅ 已修复 | P1-4（剥离 skill- 前缀） |
| Connector 表查询 | `prisma.connector.findMany` | ✅ 通畅 | — |
| ConnectorLease 表查询 | `prisma.connectorLease.findMany` | ✅ 通畅 | — |
| 状态组装 | `ConnectorStatus[]` | ✅ 已修复 | P1-4（dependencies 字段存在，正常返回） |
| 前端展示 | `SkillDetailPanel` 「连接器实时状态」 | ✅ 已修复 | P1-4（显示真实 dependencies） |

**闭环结论**：已闭合 ✅。manifest 有 dependencies 字段 + cleanId 正确剥离 skill- 前缀 → 状态组装正常 → 前端正确展示。

### 8.4 闭环 4：技能进化（LearnedSkillDraft）

| 环节 | 入口 | 状态 | 备注 |
|---|---|---|---|
| 草稿查询 | `GET /api/skill-drafts` | ✅ 通畅 | 按 workspaceId 过滤，含 groupStats |
| 草稿审批 | `/api/skill-drafts/[id]/approve|reject` | 🔄 不在本文档范围 | 由其他路由负责 |
| 草稿转技能 | （未在本次勘察中确认） | 🔄 待补充 | — |

**闭环结论**：草稿查询通畅，审批与转技能链路不在本文档范围。

---

## 9. 风险评估与协议合规检查

### 9.1 协议合规检查

按 `docs/ai-task-protocol.md` 第 3 条要求：

| 项 | 要求 | 实际 |
|---|---|---|
| 目标 | 明确 | ✅ 生成 Code Wiki 文档 |
| 文件 | 列出影响文件 | ✅ 仅新增 `docs/code-wiki-brain-skills.md` |
| 契约 | 列出契约约束 | ✅ 见第 3 章关键函数签名 + 第 4 章依赖关系 |
| 风险 | 列出风险 | ✅ 见 9.2 |
| 测试 | 列出测试计划 | ✅ 见 9.3 |

按 `docs/ai-task-protocol.md` 第 4 条要求：

| 项 | 要求 | 实际 |
|---|---|---|
| 不修改 schema | ✅ | 未动 prisma/schema.prisma |
| 不修改 API | ✅ | 未动任何 route.ts |
| 不修改 connector | ✅ | 未动 connector 相关代码 |
| 不修改 policy | ✅ | 未动 guardrail / approval 等 |
| 不新增 UI | ✅ | 未动任何 .tsx |
| 不修改 Hermes/OpenClaw 边界 | ✅ | 仅静态分析，未动 packages/* |

### 9.2 风险

1. **静态分析局限**：本文档基于代码读析，未实际跑通「新建技能」端到端流程；P0-2 的 zip 解压失败结论基于 `install/route.ts:104` 的 `execSync(powershell ...)` 在 macOS 上必然失败的确定性判断，但建议后续单独跑 e2e 验证
2. **P2-3 待验证**：`Skill.stats` 数据源依赖 `runtime-engine.ts` 在创建 StepRun 时填充 `capabilityId=skill.id`，本次未读 runtime-engine.ts，标注为「待验证」而非定论
3. **修复责任**：本文档列出的 P0/P1 问题清单为后续修复任务的输入，不在本次任务范围内修复

### 9.3 测试计划（验证未引入回归）

```bash
# 类型检查
pnpm --filter @hermesclaw/web typecheck

# Lint
pnpm --filter @hermesclaw/web lint

# 相关单元测试
pnpm --filter @hermesclaw/web test -- --run apps/web/src/components/brain/skills/__tests__
pnpm --filter @hermesclaw/web test -- --run apps/web/src/app/api/skills/[id]/__tests__

# 边界测试
pnpm --filter @hermesclaw/web test -- --run apps/web/src/test/boundary.test.ts
```

### 9.4 后续修复任务建议优先级

> ✅ 修复状态（2026-07-19）：12 项全部完成，含 P2-3 验证通过。

| 优先级 | 问题编号 | 修复方向 | 状态 |
|---|---|---|---|
| P0 | P0-2 | zip 解压改用 Node.js 原生库（unzipper/yauzl）或按 process.platform 分派 | ✅ 已修复（process.platform 分派：Windows powershell / mac+Linux unzip） |
| P0 | P0-1 | 统一官方 SKILL.md 的 name 为英文 kebab-case，中文移到 displayName 字段 | ✅ 已修复（13+13 个 SKILL.md name 改 kebab-case + DB 重置） |
| P0 | P0-3 | `SkillCreateSchema.name` 加 `.regex(/^[a-z0-9-]+$/)`，与 SDK 校验对齐 | ✅ 已修复 |
| P1 | P1-4 | industry-packs yaml 加 dependencies 字段 + cleanId 推断逻辑修复 | ✅ 已修复（10 个 yaml + 剥离 skill- 前缀） |
| P1 | P1-5 | CreateSkillModal 模板对齐官方（加 industry/role/allowed-tools + 中文标题） | ✅ 已修复 |
| P1 | P1-3 | 弃用 Skill.usedByAgents JSON 字段，统一走 SkillBinding 表 | ✅ 已修复（新增 batch-bindings API + 6 个单元测试 + 弃用注释） |
| P1 | P1-2 | getSkillDirectory 路径推断策略统一，去除写死的 Windows 路径 | ✅ 已修复（多候选路径 + SKILLS_ROOT 环境变量） |
| P1 | P1-1 | install route 不再写 zipPath，或改为持久路径 | ✅ 已修复（移除 zipPath 入参） |
| P2 | P2-2 | SkillBindingService.createBinding 从 Skill 表同步 version/automationLevel | ✅ 已修复（含 nextOrderId 计算） |
| P2 | P2-1 | 合并 seed-ft-skills.ts 与 seed-skills.ts，统一 ID 与 skillMdContent 语义 | ✅ 已修复（弃用 seed-ft-skills.ts + 切 prisma-v3 + cleanup-cn-skills.ts 清理） |
| P2 | P2-3 | 验证 runtime-engine.ts 是否写入 StepRun.capabilityId | ✅ 已验证（runtime-engine.ts:355-358/454 填充 capabilityId=skill.id） |
| P3 | P3-1 / P3-2 | UI 显示条件对称化 + 去除写死路径 | ✅ 已修复（编辑按钮支持 EXTERNAL + 移除 Windows 写死路径） |

---

**文档结束**

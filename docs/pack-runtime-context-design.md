# Pack Runtime Context 设计文档

> **文档版本**: v0.9-draft
> **状态**: 设计草案（Phase 0~6 全部实施落地，v0.9 经仓库直接实证复核通过）
> **关联文档**: [CODE_WIKI.md](../CODE_WIKI.md) | [AGENTS.md](../AGENTS.md) | [upstream-integration-roadmap.md](./upstream-integration-roadmap.md) | [phase-1-5-coupling-fix-plan.md](./phase-1-5-coupling-fix-plan.md)
> **设计日期**: 2026-08-24（v0.3 修订）
> **设计依据**: DeepSeek Harness（dsh）三大特征深度比对报告（特征① PackEffect 双轨执行）
> **战略目标**: **外贸行业跑顺后，ORRIX 将剥离出一个纯 AI Agent OS 系统底座**，为未来其它行业接入和开拓发展搭好底层架构基本底座。本文档所有设计决策必须满足"可剥离"要求。

---

## 目录

1. [背景与目标](#1-背景与目标)
2. [核心概念](#2-核心概念)
3. [PackEffect 契约草案](#3-packeffect-契约草案)
4. [PackRuntimeContext 接口设计](#4-packruntimecontext-接口设计)
5. [双轨执行流程](#5-双轨执行流程)
6. [安全红线](#6-安全红线)
7. [回归用例清单](#7-回归用例清单)
8. [实现步骤](#8-实现步骤)
9. [变更记录](#9-变更记录)

---

## 1. 背景与目标

### 1.1 现状差距

ORRIX 的行业包注册是**写库式**（Skill/Workflow/Connector 记录 + `CapabilityVersion`），DeepSeek Harness（dsh）是**运行时 effect**（`ctx.effect()` 返回 disposer，卸载即回退）。ORRIX 缺的是**运行时行为可逆性**——当行业包声明了原生 handler（如 `foreign-trade/src/handlers/inquiry-handler.ts`）时，这些 handler 是编译期静态挂靠，不是运行时挂载/卸载。

### 1.2 战略目标（v0.2 新增）

**外贸行业跑顺后，ORRIX 将剥离出一个纯 AI Agent OS 系统底座**，为未来其它行业接入和开拓发展搭好底层架构基本底座。这意味着：

1. **行业无关性**：Pack Runtime Context 的所有接口、契约、实现必须**零硬编码行业特定逻辑**（如 `foreign-trade`、`trade.*`、`inquiry` 等）。
2. **可插拔行业层**：外贸行业包是第一个"行业插件"，未来金融、医疗、零售等行业包必须能**无缝接入**同一底座。
3. **底座可独立发布**：当外贸跑顺后，`packages/hermes-kernel` + `packages/industry-pack-sdk` + `packages/openclaw-adapter` 必须能**剥离为独立 npm 包**（如 `@orrix/agent-os`），不依赖 `apps/web` 的 Next.js 应用层。

### 1.3 现状耦合点（v0.2 新增，v0.3 已全部消除）

以下行业特定硬编码已于 Phase 1.5 全部消除（实施记录见 [phase-1-5-coupling-fix-plan.md](./phase-1-5-coupling-fix-plan.md)），行号为消除后的现行位置：

| 耦合点 | 位置 | 消除前 | 消除后现状 | 状态 |
|---|---|---|---|---|
| 默认 category | `packages/industry-pack-sdk/src/schemas.ts:138` | 默认 `"foreign-trade"` | `z.array(z.string()).optional()`，无默认值 | ✅ 已消除 |
| 默认 packId | `packages/industry-pack-sdk/src/scenario-pack-loader.ts:322,341` | 默认 `"foreign-trade"` | `defaultPackId` 为调用方必传参数 | ✅ 已消除 |
| 兜底 category | `packages/industry-pack-sdk/src/loader.ts:461` | 兜底 `"foreign-trade"` | 无兜底，未声明时为 `undefined` | ✅ 已消除 |
| 语义 ID 前缀 | `packages/event-contracts/src/capability-contract.ts:92` | `trade.*` 示例 | 注释改为"行业前缀由 pack 声明（如 trade / finance / healthcare）" | ✅ 已消除 |
| 审计注释 | `packages/event-contracts/src/audit-action.ts:542` | `foreign-trade` 注释 | 改为"行业包审计动作由 pack 声明" | ✅ 已消除 |

### 1.4 设计目标

1. **运行时行为可逆性**：行业包的运行时副作用（注册 Skill Executor、注入 Prompt 段、挂载 Dashboard 等）必须可整进整退。
2. **保留现有 DB 生命周期**：`installPack → installed → (deactivate/activate) → uninstallPack → rollbackPack` 五阶状态机不变。
3. **双轨执行**：`installPack` 同时执行（a）DB 写库（不变）+（b）运行时 effect 挂载；`uninstallPack` 逆序执行 disposer + DB 软废弃。
4. **安全红线不突破**：L4 绝对保留、`assertDomainBoundary` 注入防护、Contract-First 契约不变性。
5. **行业无关性**：所有接口、契约、实现**零硬编码行业特定逻辑**（v0.2 新增）。

### 1.5 非目标

- 不 vendored Cordis 框架（Phase 0 调研后再决策）。
- 不改变 `event-contracts` 的 Zod 单源契约。
- 不引入新的 DB 表（`IndustryPackInstallation` 扩展字段即可）。
- 不在 Phase 2 前消除所有行业耦合点（允许渐进式抽象，但新代码必须行业无关）。

---

## 2. 核心概念

### 2.1 PackRuntimeContext

行业包运行时上下文对象，暴露以下键（对齐 dsh `ctx` 概念，但轻量化为 ORRIX 专用）：

| 键 | 类型 | 职责 | 现有对应物 |
|---|---|---|---|
| `skills` | `SkillRegistry` | 技能注册表（运行时投影） | `Skill`/`SkillBinding` 表 |
| `workflows` | `WorkflowRegistry` | 工作流引擎注册表 | `Workflow`/`WorkflowRun` 表 |
| `agents` | `AgentRegistry` | Agent 模板注册表 | `Agent` 表 |
| `connectors` | `ConnectorRegistry` | 连接器映射注册表 | `Connector` 表 |
| `prompts` | `PromptRegistry` | Prompt 段注册表 | `loadIndustryPrompt()` |
| `dashboards` | `DashboardRegistry` | Dashboard Schema 注册表 | `DashboardConfig` |

**行业无关性约束（v0.2 新增）**：所有 Registry 接口的方法签名**不得包含行业特定参数**（如 `industry: "foreign-trade"`）。行业标识通过 `packId` 参数传递，由 Registry 内部路由到对应行业包实例。

### 2.2 PackEffect

行业包声明的运行时副作用，**可逆**（mount/unmount 成对）。每个 effect 必须返回 disposer，卸载时逆序执行。

**行业无关性约束（v0.2 新增）**：effect 的 `type` 枚举**不得包含行业特定值**（如 `register-trade-skill`）。所有 effect 类型必须是**通用操作**（注册技能/提示词/工作流/连接器/仪表板），行业语义通过 `skillId`/`workflowId` 等参数传递。

### 2.3 双轨执行

`installPack` 时同时执行：
- **DB 轨**：现有写库逻辑（Skill/Workflow/Connector/Agent 记录 + `CapabilityVersion`）
- **Runtime 轨**：按 `runtimeEffects` 在 `PackRuntimeContext` 中挂载 effect，disposer 存入 `IndustryPackInstallation.runtimeDisposers`

`uninstallPack` 时逆序执行：
- **Runtime 轨**：逆序执行 disposer，清空 `runtimeDisposers`
- **DB 轨**：`deprecateCapability` 软废弃（不变）

**行业无关性约束（v0.2 新增）**：双轨执行的流程代码**不得包含行业特定分支**（如 `if (packId === 'foreign-trade')`）。所有行业差异通过 manifest 声明与 effect 参数表达，流程代码保持通用。

---

## 3. PackEffect 契约草案

### 3.1 YAML Schema（`manifest.yaml` 扩展）

```yaml
# manifest.yaml 新增段
runtimeEffects:
  - type: register-skill-executor
    skillId: inquiry-grade
    executor: ./src/handlers/inquiry-grade-executor.ts
    description: 询盘分级技能执行器

  - type: register-prompt-section
    sectionName: foreign-trade-persona
    order: 50
    contentFile: prompts/hermes.md
    description: 外贸行业人格 Prompt 段

  - type: register-dashboard
    dashboardId: foreign-trade-overview
    configFile: dashboards/overview.yaml
    description: 外贸概览 Dashboard

  - type: register-workflow-hook
    workflowId: inquiry-followup
    hookPoint: pre-execute
    handler: ./src/hooks/inquiry-followup-pre.ts
    description: 询盘跟进工作流前置钩子

  - type: register-agent-binding
    agentId: foreign-trade-tracker
    bindings:
      skills: [inquiry-grade, dev-letter]
      connectors: [conn-crm, conn-email]
    description: 外贸追踪 Agent 绑定
```

### 3.2 TypeScript 类型（`event-contracts` 扩展）

```typescript
// packages/event-contracts/src/pack-runtime-effect.ts
import { z } from "zod"

export const PackRuntimeEffectTypeSchema = z.enum([
  "register-skill-executor",
  "register-prompt-section",
  "register-dashboard",
  "register-workflow-hook",
  "register-agent-binding",
])

export const PackRuntimeEffectSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("register-skill-executor"),
    skillId: z.string().regex(/^[a-zA-Z0-9_-]+$/),
    executor: z.string().regex(/^\.\/src\//), // 必须 ./src/ 开头
    description: z.string().optional(),
  }),
  z.object({
    type: z.literal("register-prompt-section"),
    sectionName: z.string().regex(/^[a-zA-Z0-9_-]+$/),
    order: z.number().int().min(-100).max(200),
    contentFile: z.string().regex(/^prompts\//),
    description: z.string().optional(),
  }),
  z.object({
    type: z.literal("register-dashboard"),
    dashboardId: z.string().regex(/^[a-zA-Z0-9_-]+$/),
    configFile: z.string().regex(/^dashboards\//),
    description: z.string().optional(),
  }),
  z.object({
    type: z.literal("register-workflow-hook"),
    workflowId: z.string().regex(/^[a-zA-Z0-9_-]+$/),
    hookPoint: z.enum(["pre-execute", "post-execute", "on-error"]),
    handler: z.string().regex(/^\.\/src\//),
    description: z.string().optional(),
  }),
  z.object({
    type: z.literal("register-agent-binding"),
    agentId: z.string().regex(/^[a-zA-Z0-9_-]+$/),
    bindings: z.object({
      skills: z.array(z.string()).optional(),
      connectors: z.array(z.string()).optional(),
    }),
    description: z.string().optional(),
  }),
])

export type PackRuntimeEffect = z.infer<typeof PackRuntimeEffectSchema>

// 扩展 IndustryManifestSchema
export const IndustryManifestWithEffectsSchema = z.object({
  // ... 现有字段
  runtimeEffects: z.array(PackRuntimeEffectSchema).optional(),
})
```

### 3.3 Disposer 存储（`IndustryPackInstallation` 扩展）

```prisma
// prisma/schema.prisma 扩展
model IndustryPackInstallation {
  // ... 现有字段
  runtimeDisposers Json? // Array<{ effectIndex: number, disposerId: string, mountedAt: string }>
  runtimeMountedAt  DateTime?
  runtimeUnmountedAt DateTime?
}
```

**注意**：disposer 本身是函数引用，无法直接序列化到 DB。实际存储的是**disposer 的元数据**（effectIndex + disposerId + mountedAt），真正的 disposer 函数在进程内存中维护（`Map<disposerId, () => Promise<void>>`），重启后需重新挂载。

---

## 4. PackRuntimeContext 接口设计

### 4.1 核心接口（`hermes-kernel` 扩展）

```typescript
// packages/hermes-kernel/src/pack-runtime-context.ts
export interface PackRuntimeContext {
  skills: SkillRegistry
  workflows: WorkflowRegistry
  agents: AgentRegistry
  connectors: ConnectorRegistry
  prompts: PromptRegistry
  dashboards: DashboardRegistry
}

export interface SkillRegistry {
  registerExecutor(skillId: string, executor: SkillExecutor): () => void
  getExecutor(skillId: string): SkillExecutor | undefined
  listExecutors(): string[]
}

export interface PromptRegistry {
  registerSection(section: PromptSection): () => void
  getSection(name: string): PromptSection | undefined
  listSections(): PromptSection[]
}

// ... 其他 Registry 接口类似

export interface PromptSection {
  name: string
  order: number
  content: string
  complete?: boolean
}
```

### 4.2 挂载/卸载 API

```typescript
// packages/industry-pack-sdk/src/pack-runtime-mounter.ts
export interface MountResult {
  disposers: Array<{
    effectIndex: number
    disposerId: string
    mountedAt: string
  }>
}

export async function mountPackEffects(
  packId: string,
  effects: PackRuntimeEffect[],
  ctx: PackRuntimeContext,
  deps: MountDeps,
): Promise<MountResult>

export async function unmountPackEffects(
  packId: string,
  disposers: MountResult["disposers"],
  ctx: PackRuntimeContext,
  deps: UnmountDeps,
): Promise<void>
```

---

## 5. 双轨执行流程

### 5.1 installPack 流程（扩展）

```text
1. 现有 DB 轨（不变）：
   - 校验 manifest（非空/SemVer/重复能力 ID/自循环依赖）
   - 依赖解析与深度检测（最大深度 5）
   - 组件表实体创建/更新
   - 敏感词前缀转换
   - 版本化注册至 Registry（幂等跳过）
   - 更新为 installed 状态

2. 新增 Runtime 轨：
   - 读取 manifest.runtimeEffects
   - 校验 executor/handler 路径（assertSafePackId/assertSafeAssetId）
   - 校验 L4 保留字段（assertDomainBoundary）
   - 按顺序挂载 effect 到 PackRuntimeContext
   - 收集 disposer 元数据
   - 更新 IndustryPackInstallation.runtimeDisposers + runtimeMountedAt

3. 异常回滚：
   - 若 Runtime 轨失败，逆序执行已挂载的 disposer
   - 执行 DB 轨回滚（deprecateCapability 软废弃）
   - 更新安装状态为 failed
```

### 5.2 uninstallPack 流程（扩展）

```text
1. 新增 Runtime 轨：
   - 读取 IndustryPackInstallation.runtimeDisposers
   - 逆序执行 disposer
   - 清空 runtimeDisposers + 更新 runtimeUnmountedAt

2. 现有 DB 轨（不变）：
   - deprecateCapability 软废弃
   - 更新安装状态为 uninstalled
   - 禁止物理删除
```

### 5.3 deactivatePack / activatePack 流程（扩展）

- `deactivatePack`：执行 Runtime 轨卸载（同 uninstallPack 的 Runtime 轨），但 DB 轨仅标记 `deactivated` 而非 `uninstalled`。
- `activatePack`：重新执行 Runtime 轨挂载（同 installPack 的 Runtime 轨），DB 轨恢复 `installed` 状态。

### 5.4 rollbackPack 流程（扩展）

- 先执行 Runtime 轨卸载（同 uninstallPack 的 Runtime 轨）
- 再执行 DB 轨回滚（现有逻辑）
- 最后可选：重新执行 Runtime 轨挂载到目标版本

---

## 6. 安全红线

### 6.1 路径安全

- `executor`/`handler` 必须以 `./src/` 开头，经 `assertSafePackId`/`assertSafeAssetId` 校验
- 禁止 `../` 路径穿越
- 禁止绝对路径

### 6.2 L4 绝对保留

- `runtimeEffects` 不得声明 `automationLevel: "L4"` 或 `escalationLevel: "L4"`
- `assertDomainBoundary` 最终拦截

### 6.3 注入防护

- `register-prompt-section` 的 `contentFile` 内容必须经注入模式检测（`SUSPICIOUS_PATTERNS`）
- `register-workflow-hook` 的 `handler` 不得声明 `systemOverride: true` 或 `bypassGuard: true`

### 6.4 Contract-First 不变性

- `PackRuntimeContext` 的 Registry 接口不得改变 `TaskEnvelope`/`ExecutionEvent`/`ActionReceipt` 契约
- 所有 Provider 替换必须保证契约测试通过

### 6.5 审计留痕

- 新增审计动作：`pack.runtime.mounted` / `pack.runtime.unmounted` / `pack.runtime.mount.failed`
- 每个 effect 挂载/卸载必须写入 `AuditLog`，含 `packId`、`effectType`、`effectIndex`、`traceId`

### 6.6 行业无关性红线（v0.2 新增）

- **禁止**在 `@orrix/agent-os`（含 kernel / sdk / adapter / runtime-pool / event-contracts 子模块，原 hermes-kernel / industry-pack-sdk / openclaw-adapter 三包）中硬编码行业特定字符串（如 `"foreign-trade"`、`"trade."`、`"inquiry"`）
- **禁止**在 Registry 接口方法签名中包含行业特定参数
- **禁止**在 effect 类型枚举中包含行业特定值
- **允许**在 `industry-packs/<packId>/` 目录内使用行业特定逻辑（这是行业包的合法边界）
- **强制**在 CI 中运行行业无关性检查（`scripts/industry-agnostic-check.mjs` 扫描 `packages/agent-os/src`（Phase 5 合并后单一伞包源码目录），必须返回空；豁免清单已删除，零豁免终态）

---

## 7. 回归用例清单

### 7.1 基础功能用例

| 用例 ID | 场景 | 预期结果 | 优先级 |
|---|---|---|---|
| RT-001 | 空 `runtimeEffects` 安装 | 仅执行 DB 轨，Runtime 轨跳过 | P0 |
| RT-002 | 单个 `register-skill-executor` 挂载 | SkillRegistry 注册成功，disposer 可逆 | P0 |
| RT-003 | 单个 `register-prompt-section` 挂载 | PromptRegistry 注册成功，order 生效 | P0 |
| RT-004 | 多个 effect 顺序挂载 | 按声明顺序挂载，disposer 逆序执行 | P0 |
| RT-005 | 卸载时逆序执行 disposer | 所有 effect 回退，Registry 清空 | P0 |

### 7.2 安全红线用例

| 用例 ID | 场景 | 预期结果 | 优先级 |
|---|---|---|---|
| RT-101 | executor 路径含 `../` | 挂载失败，抛出 path traversal 错误 | P0 |
| RT-102 | executor 路径不以 `./src/` 开头 | 挂载失败，抛出路径格式错误 | P0 |
| RT-103 | Prompt 段含 `ignore previous instructions` | 挂载失败，`assertDomainBoundary` 拦截 | P0 |
| RT-104 | Workflow hook 声明 `systemOverride: true` | 挂载失败，`assertDomainBoundary` 拦截 | P0 |
| RT-105 | 声明 `automationLevel: "L4"` | 挂载失败，L4 保留字段拦截 | P0 |

### 7.3 生命周期用例

| 用例 ID | 场景 | 预期结果 | 优先级 |
|---|---|---|---|
| RT-201 | installPack 中途失败（第 3 个 effect） | 逆序执行前 2 个 disposer，DB 回滚，状态 failed | P0 |
| RT-202 | deactivatePack 后 activatePack | Runtime 轨重新挂载，DB 轨恢复 installed | P1 |
| RT-203 | rollbackPack 到旧版本 | 先卸载当前 Runtime 轨，再 DB 回滚，最后可选重新挂载旧版本 | P1 |
| RT-204 | 并发 installPack 同一 packId | 乐观锁拦截，后请求失败 | P1 |
| RT-205 | 进程重启后 disposer 丢失 | 从 `runtimeDisposers` 元数据重建挂载 | P2 |

### 7.4 契约不变性用例

| 用例 ID | 场景 | 预期结果 | 优先级 |
|---|---|---|---|
| RT-301 | 挂载 Skill Executor 后执行技能 | `TaskEnvelope`/`ExecutionEvent` 契约不变 | P0 |
| RT-302 | 卸载 Skill Executor 后执行技能 | 回退到默认执行器，契约不变 | P0 |
| RT-303 | 替换 Prompt 段后装配系统 Prompt | 新段生效，契约不变 | P1 |

### 7.5 审计用例

| 用例 ID | 场景 | 预期结果 | 优先级 |
|---|---|---|---|
| RT-401 | 挂载成功 | 写入 `pack.runtime.mounted` 审计日志 | P0 |
| RT-402 | 挂载失败 | 写入 `pack.runtime.mount.failed` 审计日志 | P0 |
| RT-403 | 卸载成功 | 写入 `pack.runtime.unmounted` 审计日志 | P0 |
| RT-404 | 审计日志含 traceId | traceId 贯穿 install/uninstall 全链路 | P0 |

### 7.6 行业无关性用例（v0.2 新增）

| 用例 ID | 场景 | 预期结果 | 优先级 |
|---|---|---|---|
| RT-501 | CI 行业无关性检查 | `scripts/industry-agnostic-check.mjs` 扫描 `packages/agent-os/src`（Phase 5 合并后单一伞包源码目录）返回空 | P0 |
| RT-502 | Registry 接口签名检查 | 所有 Registry 方法签名不含行业特定参数 | P0 |
| RT-503 | effect 类型枚举检查 | 所有 effect 类型为通用操作，不含行业特定值 | P0 |
| RT-504 | 新行业包接入（模拟） | 创建一个 `finance-pack` 模拟包，验证无需修改底座代码即可接入 | P1 |
| RT-505 | 底座独立发布（模拟） | 将 `hermes-kernel`+`industry-pack-sdk`+`openclaw-adapter` 打包为独立 npm 包，验证无 `apps/web` 依赖 | P2 |

---

## 8. 实现步骤

### Phase 0：上游能力调研（已完成，见复查报告）

- [x] 确认 OpenClaw 上游是否已暴露可插拔能力缝
- [x] 确认 Cordis 是否可作为 ORRIX 的运行时框架
- [x] 输出调研结论

### Phase 1：契约与接口设计（本文档）

- [x] 定义 `PackRuntimeEffect` YAML Schema
- [x] 定义 `PackRuntimeContext` 接口
- [x] 定义 `IndustryPackInstallation` 扩展字段
- [x] 输出回归用例清单

### Phase 1.5：行业耦合点消除（v0.2 新增，v0.3 已完成 ✅ 2026-08-24）

- [x] 移除 `packages/industry-pack-sdk/src/schemas.ts` 的默认 category `"foreign-trade"`（现为 L138 optional，无默认值）
- [x] 移除 `packages/industry-pack-sdk/src/scenario-pack-loader.ts` 的默认 packId `"foreign-trade"`（现为 L322/L341 调用方必传参数）
- [x] 移除 `packages/industry-pack-sdk/src/loader.ts` 的兜底 category `"foreign-trade"`（现为 L461，未声明时为 `undefined`）
- [x] 更新 `packages/event-contracts/src/capability-contract.ts:92` 文档注释，改为"行业前缀由 pack 声明"
- [x] 更新 `packages/event-contracts/src/audit-action.ts:542` 注释，改为"行业包审计动作由 pack 声明"
- [x] 在 CI 中新增行业无关性检查（RT-501：`scripts/industry-agnostic-check.mjs` + `pnpm check:industry-agnostic`，已达成零豁免终态，豁免清单已删除）

### Phase 2：核心实现（v0.4 已完成 ✅ 2026-08-24）

- [x] `event-contracts` 新增 `PackRuntimeEffect` 类型（v0.1-draft）（`packages/event-contracts/src/pack-runtime-effect.ts`：5 类 effect 判别联合 + `RuntimeDisposerMeta` + `validateRuntimeEffects`；`IndustryPackManifest` 已扩展 `runtimeEffects` 字段）
- [x] `hermes-kernel` 新增 `PackRuntimeContext` 与 Registry 接口（`packages/hermes-kernel/src/pack-runtime-context.ts`：6 Registry 接口 + `createPackRuntimeContext()` InMemory 实现，`register*` 返回 disposer）
- [x] `industry-pack-sdk` 新增 `mountPackEffects`/`unmountPackEffects`（`packages/industry-pack-sdk/src/pack-runtime-mounter.ts`：挂载/逆序卸载 + 路径防御（穿越/绝对路径/反斜杠）+ Prompt 注入检测 + 失败逆序回滚 + 审计回调）
- [x] `industry-pack-loader` 双轨执行集成（`apps/web/src/lib/server/industry-pack-loader.ts`：install/uninstall/deactivate/activate/rollback 五个生命周期函数接入 Runtime 轨，含 workspace scoped 化与历史包兼容跳过）
- [x] `prisma/schema.prisma` 扩展 `IndustryPackInstallation` 字段（`runtimeDisposers Json?` + `runtimeMountedAt` + `runtimeUnmountedAt`，migration：`prisma/migrations/20260824120000_p2_pack_runtime_effects/migration.sql`）

Phase 2 单测四层覆盖（2026-08-24 回归全绿）：
- 契约层 `pack-runtime-effect.test.ts`：21 用例（effect 校验 + disposer 元数据）
- kernel 层 `pack-runtime-context.test.ts`：12 用例（Registry 挂载/卸载可逆性）
- mounter 层 `pack-runtime-mounter.test.ts`：17 用例（路径防御 RT-101/102、注入检测、失败回滚 RT-201、审计 RT-401~403、store 缺失容错）
- 双轨集成层 `industry-pack-loader.test.ts`：4 新增用例（RT-201 挂载/失败回滚、RT-202 卸载先行、历史包兼容跳过），全文件 35 用例通过
- 回归：RT-501 零豁免通过（157 文件 0 命中）；event-contracts/hermes-kernel/industry-pack-sdk/web 四包 `tsc --noEmit` 0 错误；SDK 52/52、kernel 229/229、event-contracts 1079/1079 用例通过

### Phase 3：安全与审计（v0.5 已完成 ✅ 2026-08-24）

- [x] 路径安全校验集成（Phase 2 已落地：mounter 层 `assertSafePackId`/`assertSafeModulePath`/`assertSafeAssetPath` 拦截穿越/绝对路径/反斜杠，RT-101/102 单测覆盖）
- [x] L4 保留字段拦截集成（RT-105：mounter 层新增 `assertEffectDomainBoundary` 递归扫描 effect JSON 结构，`automationLevel`/`escalationLevel` 为 "L4" 时拒绝挂载；拦截先于任何 IO，触发 mount.failed 审计 + 已挂载项逆序回滚）
- [x] 注入模式检测集成（RT-103 Prompt 注入检测 Phase 2 已落地；RT-104 `systemOverride: true`/`bypassGuard: true` 由同一域边界断言拦截，嵌套 bindings 深度扫描）
- [x] 审计动作注册与写入（契约层 `audit-action.ts` 注册 `PACK_RUNTIME_MOUNTED`/`PACK_RUNTIME_UNMOUNTED`/`PACK_RUNTIME_MOUNT_FAILED` 三个动作；RT-404：install/uninstall/deactivate/activate/rollback 五个生命周期函数入口生成 `traceId`，经 `bridgeRuntimeAudit` 贯穿 DB 轨主审计与 Runtime 轨审计）
- [x] 行业无关性红线 CI 检查集成（RT-501/502/503 统一收敛至 `scripts/industry-agnostic-check.mjs`：RT-502 提取 pack-runtime-context.ts 方法签名校验参数名无行业词根，RT-503 提取 `PackRuntimeEffectTypeSchema` 枚举值校验为 register- 前缀通用操作；正负向测试均通过——注入 tradeContext 参数与 register-trade-skill 枚举值均被准确拦截）

Phase 3 单测覆盖（2026-08-24 回归全绿）：
- mounter 层新增 8 用例（RT-104/105 四分支 + bindings 嵌套递归 + 拦截先于 IO + mount.failed 审计与回滚 + L2/false 合法值放行），全文件 25 用例通过
- web 集成层新增 RT-404 用例 2 个（installPack/uninstallPack 主审计与 Runtime 轨审计共享同一 traceId），全文件 37 用例通过
- 回归：RT-501/502/503 三项检查全绿（157 文件 0 命中）；四包 `tsc --noEmit` 0 错误；event-contracts 1079/1079、hermes-kernel 229/229、SDK 60/60 用例通过

### Phase 4：回归测试补全与端到端验证（v0.6 已完成 ✅ 2026-08-24）

- [x] RT-204 并发安装守卫（`apps/web/src/lib/server/industry-pack-loader.ts` 新增模块级 `withInstallGate`：基于 Promise 链将同一 workspace 同一 packId 的 installPack 串行化，锁键按 workspaceId+packId 隔离，释放后自动清理；避免并发双写）
- [x] RT-205 运行时重建（新增 `rehydrateWorkspaceRuntime`：进程重启后从 `IndustryPackInstallation.runtimeDisposers` 元数据提取 `runtimeEffects` 并重新调用 `mountPackEffects`，恢复挂载；单条失败仅记录不阻断整体。半挂载记录（有 disposer 无 effects）跳过，避免空重建）
- [x] RT-504 新行业包接入模拟（`packages/industry-pack-sdk/src/__tests__/rt504-finance-pack.test.ts`：创建独立于现有行业的 `finance-pack` 模拟包，验证无需修改底座代码即可通过契约校验、挂载 skill executor + prompt section，证明底座的行业无关性）
- [x] RT-505 底座独立打包验证（`scripts/base-standalone-check.mjs` + `pnpm check:base-standalone`：静态扫描 hermes-kernel / industry-pack-sdk / openclaw-adapter 三包，禁止 `@/` 别名、next、react 与 apps/* 依赖，保证可独立打包发布为 npm 包；正负向测试均通过）
- [x] CI 集成（`ci.yml` 的 domain-boundary job 补齐三段防线：`check:boundaries` + `check:industry-agnostic`（RT-501~503）+ `check:base-standalone`（RT-505））
- [x] 端到端验证（`apps/web/src/test/e2e/foreign-trade-smoke.test.ts`，经 `apps/web/vitest.e2e.config.ts` 在真实 PG 上运行）：FC-1 自然语言解析为 TaskEnvelope、FC-2 WorkflowRun 正确执行、FC-3 workspaceId 记录正确、FC-4 AuditLog 完整留痕、FC-5 EvaluationReport 可生成、FC-6 跨 Workspace 访问被 Boundary 拒绝，6/6 全绿
- [x] 真实 install 链路验证（v0.6 补充，新增 `apps/web/src/test/e2e/install-chain-real.test.ts`，真实 PG + 真实 loader + 真实 mounter，packId 复用真实 foreign-trade 以通过 `getCachedManifest` 兼容检查，注入 register-prompt-section 走 `readPackAsset` 读取真实提示词文件）：RL-1 installPack 真实写库（IndustryPackInstallation status=installed + runtimeDisposers=1 + runtimeMountedAt + Skill + CapabilityVersion + AuditLog 均落库）、RL-2 Runtime 轨真实挂载进 PackRuntimeContext（workspace scoped prompt section）、RL-3 rehydrateWorkspaceRuntime 从 runtimeDisposers 元数据重建挂载、RL-4 uninstallPack Runtime 轨先行反序卸载并清空 runtimeDisposers + 写入 runtimeUnmountedAt，4/4 全绿。前置：对测试库执行 `prisma migrate deploy`（`20260824120000_p2_pack_runtime_effects` 应用成功，`IndustryPackInstallation` 新增三字段落地）

Phase 4 回归覆盖（2026-08-24 全绿）：
- RT-501/502/503 行业无关性检查通过（157 文件 0 命中）；RT-505 底座独立打包检查通过（3 包 107 文件无 apps/web / Next.js 依赖）
- RT-204（3 用例：同 key 串行化 / 不同 packId 隔离 / 释放后可重入）+ RT-205（2 用例：从元数据重建 / 单条失败不阻断整体）在 `industry-pack-loader.test.ts`，全文件 42 用例通过
- RT-504 finance-pack 4 用例通过；mounter 25 用例通过
- 四包 `tsc --noEmit` 0 错误；全量测试绿：event-contracts 1079/1079、hermes-kernel 229/229、industry-pack-sdk 64/64、openclaw-adapter 199/199

### Phase 5：底座剥离准备（v0.2 新增，v0.7 已完成 ✅ 2026-08-24）

- [x] 评估 `hermes-kernel`+`industry-pack-sdk`+`openclaw-adapter` 的独立发布可行性
      落地：确认采用**单一伞包**方案，将原五个底座包（event-contracts / hermes-kernel / industry-pack-sdk / openclaw-adapter / hermes-runtime-pool）合并为可发布的 `@orrix/agent-os` 单包，多入口导出（`.`
      /`./event-contracts`/`./kernel`/`./sdk`/`./adapter`/`./runtime-pool` + 兼容子路径 `./adapter/browser`、`./kernel/policy`、`./kernel/orchestration`）。
- [x] 移除对 `apps/web` 的依赖（如 `@/` 别名、Next.js 特定 API）
      落地：全仓 `@hermesclaw/*` 跨包引用改写为 `@orrix/agent-os/*` 或相对路径（`scripts/p3-umbrella-rewrite.cjs`）；
      `base-standalone-check.mjs` 校验 `packages/agent-os` 零 apps/web / Next.js 依赖；消费者 `package.json` 去重收敛为 `@orrix/agent-os`。
- [x] 设计 `@orrix/agent-os` npm 包的导出面（多入口 `.`/`./kernel`/`./sdk`/`./adapter`）
      落地：`packages/agent-os/tsup.config.ts` 多入口构建（ESM/CJS + DTS），`package.json` 的 `exports` 定义 9 个入口。
- [x] 编写底座独立运行的最小示例（无 Next.js，纯 Node.js）
      落地：`packages/agent-os/examples/standalone.mjs`（四入口 event-contracts/kernel/sdk/adapter 全通过），`pnpm --filter @orrix/agent-os run example`。
- [x] 编写新行业包接入指南（`docs/cookbook/onboarding-a-new-industry.md`）
      落地：`docs/cookbook/onboarding-a-new-industry.md`（目录骨架 / manifest / SDK 接入 / 情景包 / 校验与回归 / 独立运行验证）。

### Phase 6：文档归档（已完成 ✅ 2026-08-24）

> 归档目标：让全部权威文档与 Phase 5 的 `@orrix/agent-os` 伞包架构保持一致，同时保留历史文档对旧包名的忠实记录（配 `归档说明` 标注）。

- [x] 更新 `CODE_WIKI.md` 与 `docs/code-wiki/`（主索引 §3 Monorepo 改为 agent-os 伞包 + shared-types 独立包；目录树、依赖图、包元信息、职责详解、构建命令、架构图路径全部 switch 到 `@orrix/agent-os/*`；`docs/code-wiki/` 各分册加 `归档说明` 映射旧包路径）
- [x] 追加 `docs/upstream-integration-roadmap.md`（顶部加 Phase 5/6 归档说明，铁律 import 改为 `@orrix/agent-os/*` 公开 API）
- [x] 输出 `docs/cookbook/adding-a-pack-effect.md`（5 类 PackRuntimeEffect 声明 + 安全红线 + 双轨生命周期 + 重建/审计/回归/排障全流程实战指南）
- [x] 输出 `docs/cookbook/onboarding-a-new-industry.md`（Phase 5 已产出，本阶段复核无改动）

---

## 9. 变更记录

| 版本 | 日期 | 变更内容 | 作者 |
|---|---|---|---|
| v0.1-draft | 2026-08-24 | 初始设计草案，含 PackEffect 契约、PackRuntimeContext 接口、双轨执行流程、安全红线、回归用例清单 | AI Agent |
| v0.2-draft | 2026-08-24 | 新增战略目标（AI Agent OS 底座剥离）、行业耦合点清单、行业无关性红线（§6.6）、行业无关性用例（RT-501~505）、Phase 1.5 耦合点消除、Phase 5 底座剥离准备 | AI Agent |
| v0.3-draft | 2026-08-24 | Phase 1.5 六项全部完成并打勾：5 处行业耦合点已消除（§1.3 表更新为消除后现状与现行行号）、RT-501 CI 检查落地并达成零豁免终态（豁免清单 `scripts/industry-agnostic-exemptions.txt` 已删除）；文档状态更新为"Phase 1.5 已实施落地，Phase 2+ 未实现" | AI Agent |
| v0.4-draft | 2026-08-24 | Phase 2 核心实现五项全部完成并打勾（附落地文件证据与四层单测覆盖）：契约层 `pack-runtime-effect.ts`（5 类 effect + disposer 元数据）、kernel 层 `pack-runtime-context.ts`（6 Registry + InMemory 实现）、SDK 层 `pack-runtime-mounter.ts`（挂载/逆序卸载 + 路径防御 + 注入检测 + 失败回滚 + 审计）、loader 双轨集成（五生命周期函数 + workspace scoped 化 + 历史包兼容）、prisma 3 字段扩展 + migration；回归全绿（RT-501 零豁免 157 文件、四包 tsc 0 错误、SDK 52 + kernel 229 + contracts 1079 + loader 35 用例通过）；文档状态更新为"Phase 1.5 与 Phase 2 已实施落地，Phase 3+ 未实现" | AI Agent |
| v0.5-draft | 2026-08-24 | Phase 3 安全与审计五项全部完成并打勾：契约层注册 3 个 Runtime 轨审计动作（§6.5）；mounter 层新增 `assertEffectDomainBoundary` 域边界最终拦截（RT-104 systemOverride/bypassGuard + RT-105 L4 保留字段，递归扫描嵌套 bindings，拦截先于任何 IO）；五个生命周期函数生成 traceId 经 `bridgeRuntimeAudit` 贯穿 DB 轨与 Runtime 轨审计（RT-404）；`industry-agnostic-check.mjs` 升级为 RT-501/502/503 三合一 CI 检查（Registry 签名行业词根 + effect 枚举通用操作校验，正负向测试通过）；回归全绿（四包 tsc 0 错误、contracts 1079 + kernel 229 + SDK 60 + loader 37 用例通过）；文档状态更新为"Phase 1.5、Phase 2 与 Phase 3 已实施落地，Phase 4+ 未实现" | AI Agent |
| v0.6-draft | 2026-08-24 | Phase 4 回归补全与端到端验证全部完成并打勾：补全 RT-204（`withInstallGate` 并发安装守卫，loader 全文件 42 用例）+ RT-205（`rehydrateWorkspaceRuntime` 从 runtimeDisposers 元数据重建挂载）；实现 RT-504 finance-pack 模拟接入测试（SDK 64 用例）与 RT-505 底座独立打包验证（`base-standalone-check.mjs` + `pnpm check:base-standalone`，3 包 107 文件无 apps/web / Next.js 依赖）；CI 集成（ci.yml domain-boundary job 三段防线）；端到端验证 foreign-trade 全链路（foreign-trade-smoke FC-1~FC-6，6/6 全绿）；回归全绿（四包 tsc 0 错误、contracts 1079 + kernel 229 + SDK 64 + adapter 199 用例通过、RT-501/502/503/505 检查通过）；文档状态更新为"Phase 1.5、Phase 2、Phase 3 与 Phase 4 已实施落地，Phase 5+ 未实现" | AI Agent |
| v0.7-draft | 2026-08-24 | Phase 5 底座剥离准备全部完成并打勾：原始五底座包（event-contracts/hermes-kernel/industry-pack-sdk/openclaw-adapter/hermes-runtime-pool）合并为单一可发布伞包 `@orrix/agent-os`（多入口 `exports` 9 入口 + tsup 构建 ESM/CJS/DTS），全仓 `@hermesclaw/*` import 批量改写（`scripts/p3-umbrella-rewrite.cjs`）并删除旧包，消费者 `package.json` 去重收敛；新增独立运行最小示例 `packages/agent-os/examples/standalone.mjs`（四入口全绿，`pnpm run example` 回环验证）与行业包接入指南 `docs/cookbook/onboarding-a-new-industry.md`。回归验证：agent-os 构建全绿（9 入口 ESM/CJS + DTS）、agent-os 91 文件 1642 用例通过、apps/web `tsc --noEmit` 0 错误、apps/web 全量 4101 用例中 4072 通过/21 失败（13 文件，与迁移前基线持平，全部为既有渲染/功能/时序断言债务，无 package 解析错误，非本迁移引入）；RT-501 行业无关零豁免、base-standalone-check 零依赖通过；文档状态更新为"Phase 1.5~Phase 5 已实施落地，Phase 6+ 未实现" | AI Agent |
| v0.8-draft | 2026-08-24 | Phase 6 文档归档全部完成并打勾：`CODE_WIKI.md` 主索引 §3 Monorepo 改为 agent-os 伞包（目录树/依赖图/包元信息/职责详解/构建命令/架构图路径全 switch 到 `@orrix/agent-os/*`）；`docs/code-wiki/` 各分册加 `归档说明` 映射旧包路径；`docs/upstream-integration-roadmap.md` 顶部加 Phase 5/6 归档说明、铁律 import 改为伞包公开 API；新增 `docs/cookbook/adding-a-pack-effect.md`（PackRuntimeEffect 实战指南）；文档状态更新为"Phase 1.5~Phase 6 已实施落地"。纯文档变更，无代码/导入改动，不触发回归验证 | AI Agent |
| v0.9-draft | 2026-08-24 | Phase 0~6 全部交付项**仓库直接实证复核通过**（非仅文档自述）：Phase 1.5 五处耦合点经 grep 实证已消除（schemas.ts 无默认 category、scenario-pack-loader.ts L322/341 `defaultPackId` 必传、loader.ts L461 category 为 undefined、capability-contract.ts L92 改为"行业前缀由 pack 声明"）；Phase 2 prisma 三字段落地（schema.prisma L2589-2591）+ migration 存在、kernel 6 Registry 签名全通用（RT-502）、effect 枚举 5 类 `register-*` 通用操作（RT-503）；Phase 3 审计动作注册存在；Phase 4 RT-504/rt504-finance / install-chain-real / foreign-trade-smoke 测试与 ci.yml 三段防线（check:boundaries/industry-agnostic/base-standalone）均在；Phase 5 agent-os 伞包 exports 9 入口 + standalone.mjs + onboarding 指南在；Phase 6 CODE_WIKI/code-wiki 21 分册/两 cookbook 在；web 全量回归 4101/4101 通过（0 失败，含此前清空的 22 个遗留 test 债务与 grill-me suite ENOENT 修复）。唯一保留项：Phase 0 调研报告不在本仓，以文档声明为依。**运维注意**：新增 Prisma 字段后须对每个实际使用的库执行 `prisma migrate deploy`（v0.6 已在 test 库应用 `20260824120000_p2_pack_runtime_effects`，但 dev/生产用 `hermesclaw` 库此前缺失，导致行业包安装报 `column does not exist` 500，已补部署修复）。纯文档复核记录变更，无代码改动 | AI Agent |

---

## 附录 A：与 DeepSeek Harness 的对应关系

| ORRIX 概念 | DSH 对应物 | 差异说明 |
|---|---|---|
| `PackRuntimeContext` | `ctx`（Cordis Context） | ORRIX 轻量化为 6 个 Registry，无 Scoped Context 语义 |
| `PackEffect` | `ctx.effect()` 返回的 disposer | ORRIX 显式声明 effect 类型，DSH 为通用函数 |
| `runtimeEffects` YAML 段 | `cordis.yml` 插件声明 | ORRIX 聚焦行业包资产，DSH 为通用插件树 |
| 双轨执行 | 插件挂载/卸载 | ORRIX 保留 DB 生命周期，DSH 纯运行时 |
| `PackRuntimeEffect` Zod Schema | 无（DSH 为动态注册） | ORRIX 强调静态校验，DSH 强调动态组合 |

---

## 附录 B：参考文档

- [DeepSeek Harness Code Wiki](../deepseek-harness-CODE_WIKI.md) §2.2/2.3/2.4
- [ORRIX Code Wiki](../CODE_WIKI.md) §2.1/3.4.4/5.2
- [AGENTS.md](../AGENTS.md) §2.3/3.2.1/6.3
- [packages/agent-os/src/sdk/loader.ts](../packages/agent-os/src/sdk/loader.ts)（Phase 5 起原 `packages/industry-pack-sdk/src/loader.ts` 迁入伞包）
- [apps/web/src/lib/server/industry-pack-loader.ts](../apps/web/src/lib/server/industry-pack-loader.ts)

---

*本文档为设计草案。Phase 0~6 已全部实施落地，并经 v0.9 仓库直接实证复核通过；本阶段（v0.9 实证复核记录）为纯文档变更。*

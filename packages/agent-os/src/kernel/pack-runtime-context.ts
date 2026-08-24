/**
 * PackRuntimeContext —— 行业包运行时上下文（Phase 2 核心实现）
 *
 * 设计文档：docs/pack-runtime-context-design.md §4（v0.3-draft）
 *
 * 行业无关性约束（设计文档 §2.1/§6.6）：
 * - 所有 Registry 接口的方法签名不得包含行业特定参数（如 industry: "<行业ID>"）；
 * - 行业标识由调用方（SDK mounter）通过 packId 维度自行管理，本上下文只提供通用注册面；
 * - 本文件零行业硬编码（RT-501 扫描范围）。
 *
 * 默认实现 createPackRuntimeContext() 为进程内 InMemory Registry：
 * register* 返回 disposer（卸载即回退），与 SDK mountPackEffects 的挂载协议对齐。
 */

import type { RuntimeDisposerMeta } from "../event-contracts"

/** 技能执行器：行业包 src/ 模块导出的可调用执行函数（通用签名，行业语义由 skillId 携带）。 */
export type SkillExecutor = (input: unknown) => Promise<unknown>

/** Prompt 段（设计文档 §4.1）：装配系统 Prompt 时按 order 排序注入。 */
export interface PromptSection {
  name: string
  order: number
  content: string
  /** 是否为完整段（流水线渲染提示用，缺省 false）。 */
  complete?: boolean
}

/** 工作流钩子位（通用枚举，与 PackRuntimeEffect 契约的 hookPoint 对齐）。 */
export type WorkflowHookPoint = "pre-execute" | "post-execute" | "on-error"

/** 工作流钩子处理函数（行业包 src/ 模块导出）。 */
export type WorkflowHookHandler = (payload: unknown) => Promise<unknown>

export interface WorkflowHookEntry {
  hookPoint: WorkflowHookPoint
  handler: WorkflowHookHandler
}

/** Agent 绑定声明（skills/connectors 为行业包内资产 ID 列表）。 */
export interface AgentBinding {
  skills: string[]
  connectors: string[]
}

/** 技能注册表：运行时投影（DB 轨的 Skill/SkillBinding 表不变，此处为 Runtime 轨挂载面）。 */
export interface SkillRegistry {
  registerExecutor(skillId: string, executor: SkillExecutor): () => void
  getExecutor(skillId: string): SkillExecutor | undefined
  listExecutors(): string[]
}

/** Prompt 段注册表：同名段重复注册为覆盖（重新挂载语义）。 */
export interface PromptRegistry {
  registerSection(section: PromptSection): () => void
  getSection(name: string): PromptSection | undefined
  listSections(): PromptSection[]
}

/** 工作流注册表：按 workflowId 聚合钩子，同工作流可挂多个钩子。 */
export interface WorkflowRegistry {
  registerHook(workflowId: string, hookPoint: WorkflowHookPoint, handler: WorkflowHookHandler): () => void
  getHooks(workflowId: string): WorkflowHookEntry[]
  listHookedWorkflows(): string[]
}

/** Agent 注册表：绑定声明挂载/卸载。 */
export interface AgentRegistry {
  registerBinding(agentId: string, bindings: { skills?: string[]; connectors?: string[] }): () => void
  getBinding(agentId: string): AgentBinding | undefined
  listBoundAgents(): string[]
}

/** 连接器注册表：通用映射挂载面（当前 effect 枚举未含 connector 类型，预留对称注册面）。 */
export interface ConnectorRegistry {
  registerMapping(connectorId: string, mapping: Record<string, unknown>): () => void
  getMapping(connectorId: string): Record<string, unknown> | undefined
  listMappings(): string[]
}

/** Dashboard 注册表：schema 为解析后的 Dashboard 配置对象（来源 dashboards/*.yaml）。 */
export interface DashboardRegistry {
  registerSchema(dashboardId: string, schema: unknown): () => void
  getSchema(dashboardId: string): unknown
  listSchemas(): string[]
}

/** PackRuntimeContext（设计文档 §2.1/§4.1）：行业包运行时挂载的六个 Registry。 */
export interface PackRuntimeContext {
  skills: SkillRegistry
  workflows: WorkflowRegistry
  agents: AgentRegistry
  connectors: ConnectorRegistry
  prompts: PromptRegistry
  dashboards: DashboardRegistry
}

/**
 * 创建进程内 InMemory PackRuntimeContext。
 *
 * 每个 register* 调用返回 disposer：调用即从 Registry 移除该挂载（可整进整退）。
 * SDK mountPackEffects 会把 disposer 收纳进 disposerStore 并按 manifest 声明序逆序回退。
 */
export function createPackRuntimeContext(): PackRuntimeContext {
  const skillExecutors = new Map<string, SkillExecutor>()
  const promptSections = new Map<string, PromptSection>()
  const workflowHooks = new Map<string, WorkflowHookEntry[]>()
  const agentBindings = new Map<string, AgentBinding>()
  const connectorMappings = new Map<string, Record<string, unknown>>()
  const dashboardSchemas = new Map<string, unknown>()

  const skills: SkillRegistry = {
    registerExecutor(skillId, executor) {
      skillExecutors.set(skillId, executor)
      return () => {
        skillExecutors.delete(skillId)
      }
    },
    getExecutor: (skillId) => skillExecutors.get(skillId),
    listExecutors: () => Array.from(skillExecutors.keys()),
  }

  const prompts: PromptRegistry = {
    registerSection(section) {
      promptSections.set(section.name, section)
      return () => {
        promptSections.delete(section.name)
      }
    },
    getSection: (name) => promptSections.get(name),
    listSections: () =>
      Array.from(promptSections.values()).sort((a, b) => a.order - b.order),
  }

  const workflows: WorkflowRegistry = {
    registerHook(workflowId, hookPoint, handler) {
      const existing = workflowHooks.get(workflowId) ?? []
      const entry: WorkflowHookEntry = { hookPoint, handler }
      workflowHooks.set(workflowId, [...existing, entry])
      return () => {
        const entries = workflowHooks.get(workflowId)
        if (!entries) return
        const remaining = entries.filter(
          (e) => !(e.hookPoint === entry.hookPoint && e.handler === entry.handler),
        )
        if (remaining.length === 0) workflowHooks.delete(workflowId)
        else workflowHooks.set(workflowId, remaining)
      }
    },
    getHooks: (workflowId) => workflowHooks.get(workflowId) ?? [],
    listHookedWorkflows: () => Array.from(workflowHooks.keys()),
  }

  const agents: AgentRegistry = {
    registerBinding(agentId, bindings) {
      agentBindings.set(agentId, {
        skills: bindings.skills ?? [],
        connectors: bindings.connectors ?? [],
      })
      return () => {
        agentBindings.delete(agentId)
      }
    },
    getBinding: (agentId) => agentBindings.get(agentId),
    listBoundAgents: () => Array.from(agentBindings.keys()),
  }

  const connectors: ConnectorRegistry = {
    registerMapping(connectorId, mapping) {
      connectorMappings.set(connectorId, mapping)
      return () => {
        connectorMappings.delete(connectorId)
      }
    },
    getMapping: (connectorId) => connectorMappings.get(connectorId),
    listMappings: () => Array.from(connectorMappings.keys()),
  }

  const dashboards: DashboardRegistry = {
    registerSchema(dashboardId, schema) {
      dashboardSchemas.set(dashboardId, schema)
      return () => {
        dashboardSchemas.delete(dashboardId)
      }
    },
    getSchema: (dashboardId) => dashboardSchemas.get(dashboardId),
    listSchemas: () => Array.from(dashboardSchemas.keys()),
  }

  return { skills, workflows, agents, connectors, prompts, dashboards }
}

/** 供 loader 双轨执行引用的 disposer 元数据类型（契约层 RuntimeDisposerMeta 的 re-export 便捷别名）。 */
export type { RuntimeDisposerMeta }

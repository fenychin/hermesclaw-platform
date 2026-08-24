import { z } from "zod"

/**
 * PackRuntimeEffect 契约 —— 行业包运行时副作用声明（Phase 2 核心实现）
 *
 * 设计文档：docs/pack-runtime-context-design.md §3（v0.3-draft）
 * 契约版本：0.1.0（v0.1-draft，Phase 2 首版）
 *
 * 行业无关性约束（设计文档 §2.2/§6.6）：
 * - effect 的 type 枚举不得包含行业特定值（如 register-trade-skill），
 *   所有 effect 类型必须是通用操作，行业语义通过 skillId/workflowId 等参数传递；
 * - 行业标识通过 packId 由调用方传入，本契约零行业硬编码。
 *
 * 安全约束（设计文档 §6.1，格式层）：
 * - executor/handler 必须以 ./src/ 开头（包内 src 目录相对路径）；
 * - contentFile 必须以 prompts/ 开头，configFile 必须以 dashboards/ 开头；
 * - 路径穿越（../）与绝对路径的运行时拦截由 SDK mounter 层负责（RT-101/RT-102）。
 */
export const PACK_RUNTIME_EFFECT_VERSION = "0.1.0"

/** effect 类型枚举：仅通用操作，禁止行业特定值（设计文档 §2.2）。 */
export const PackRuntimeEffectTypeSchema = z.enum([
  "register-skill-executor",
  "register-prompt-section",
  "register-dashboard",
  "register-workflow-hook",
  "register-agent-binding",
])
export type PackRuntimeEffectType = z.infer<typeof PackRuntimeEffectTypeSchema>

/** 注册技能执行器：skillId 必须包内可解析，executor 必须指向包内 src/ 模块。 */
export const RegisterSkillExecutorEffectSchema = z.object({
  type: z.literal("register-skill-executor"),
  skillId: z.string().regex(/^[a-zA-Z0-9_-]+$/),
  executor: z.string().regex(/^\.\/src\//),
  description: z.string().optional(),
})

/** 注册 Prompt 段：order ∈ [-100, 200]，contentFile 必须位于包内 prompts/ 目录。 */
export const RegisterPromptSectionEffectSchema = z.object({
  type: z.literal("register-prompt-section"),
  sectionName: z.string().regex(/^[a-zA-Z0-9_-]+$/),
  order: z.number().int().min(-100).max(200),
  contentFile: z.string().regex(/^prompts\//),
  description: z.string().optional(),
})

/** 注册 Dashboard：configFile 必须位于包内 dashboards/ 目录。 */
export const RegisterDashboardEffectSchema = z.object({
  type: z.literal("register-dashboard"),
  dashboardId: z.string().regex(/^[a-zA-Z0-9_-]+$/),
  configFile: z.string().regex(/^dashboards\//),
  description: z.string().optional(),
})

/** 注册工作流钩子：hookPoint 为通用钩子位，handler 必须指向包内 src/ 模块。 */
export const RegisterWorkflowHookEffectSchema = z.object({
  type: z.literal("register-workflow-hook"),
  workflowId: z.string().regex(/^[a-zA-Z0-9_-]+$/),
  hookPoint: z.enum(["pre-execute", "post-execute", "on-error"]),
  handler: z.string().regex(/^\.\/src\//),
  description: z.string().optional(),
})

/** 注册 Agent 绑定：纯数据声明，skills/connectors 为包内资产 ID 列表。 */
export const RegisterAgentBindingEffectSchema = z.object({
  type: z.literal("register-agent-binding"),
  agentId: z.string().regex(/^[a-zA-Z0-9_-]+$/),
  bindings: z.object({
    skills: z.array(z.string()).optional(),
    connectors: z.array(z.string()).optional(),
  }),
  description: z.string().optional(),
})

/** PackRuntimeEffect 判别联合（设计文档 §3.2 原样落地）。 */
export const PackRuntimeEffectSchema = z.discriminatedUnion("type", [
  RegisterSkillExecutorEffectSchema,
  RegisterPromptSectionEffectSchema,
  RegisterDashboardEffectSchema,
  RegisterWorkflowHookEffectSchema,
  RegisterAgentBindingEffectSchema,
])

export type RegisterSkillExecutorEffect = z.infer<typeof RegisterSkillExecutorEffectSchema>
export type RegisterPromptSectionEffect = z.infer<typeof RegisterPromptSectionEffectSchema>
export type RegisterDashboardEffect = z.infer<typeof RegisterDashboardEffectSchema>
export type RegisterWorkflowHookEffect = z.infer<typeof RegisterWorkflowHookEffectSchema>
export type RegisterAgentBindingEffect = z.infer<typeof RegisterAgentBindingEffectSchema>
export type PackRuntimeEffect = z.infer<typeof PackRuntimeEffectSchema>

/**
 * Disposer 元数据（设计文档 §3.3）。
 *
 * disposer 本身是函数引用，无法序列化到 DB：IndustryPackInstallation.runtimeDisposers
 * 存储本元数据数组，真正的 disposer 函数在进程内存中维护
 * （SDK mounter 的 disposerStore），进程重启后需按元数据重建挂载（RT-205，Phase 4）。
 */
export const RuntimeDisposerMetaSchema = z.object({
  /** effect 在 manifest.runtimeEffects 中的声明序号（卸载时按其逆序执行）。 */
  effectIndex: z.number().int().nonnegative(),
  /** 进程内 disposer 存储键（随机 ID，卸载时反查函数引用）。 */
  disposerId: z.string().min(1),
  /** 挂载时间（ISO-8601）。 */
  mountedAt: z.string().min(1),
})
export type RuntimeDisposerMeta = z.infer<typeof RuntimeDisposerMetaSchema>

/** 校验 runtimeEffects 声明数组，返回错误消息列表（空数组 = 全部合法）。 */
export function validateRuntimeEffects(effects: unknown): string[] {
  if (effects === undefined || effects === null) return []
  if (!Array.isArray(effects)) return ["runtimeEffects must be an array when present"]
  const errors: string[] = []
  effects.forEach((effect, idx) => {
    const parsed = PackRuntimeEffectSchema.safeParse(effect)
    if (!parsed.success) {
      const detail = parsed.error.issues
        .map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`)
        .join("; ")
      errors.push(`runtimeEffects[${idx}] invalid: ${detail}`)
    }
  })
  return errors
}

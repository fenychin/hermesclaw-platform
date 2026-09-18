import { z } from "zod"

/**
 * M3-A 脚本与分镜 Zod 契约（Prompt 4 执行正文第 1/2 条）。
 *
 * Storyboard 仍以 Json 整表存储在 VideoScript.storyboard（沿用 M2-B
 * editStoryboard 整表替换模式，不新建平行表）；本模块定义行内结构、
 * 旧行 normalize 与时长预算纯函数。旧行（workflow 域
 * {shotId, order, prompt, durationSec, emotion?}）读取时 normalize 成
 * M3-A 行结构，approvalStatus 一律回落 pending（旧行无审批语义）。
 */

/** 镜头类型（M3-A 冻结词表：钩子/产品特写/场景演示/口播/细节/行动号召） */
export const SHOT_TYPE_KEYS = [
  "hook",
  "product_closeup",
  "scene_demo",
  "talking_head",
  "detail",
  "cta",
] as const

export type ShotType = (typeof SHOT_TYPE_KEYS)[number]

/** 产品可见性 */
export const PRODUCT_VISIBILITY_KEYS = ["full", "partial", "hidden"] as const

export type ProductVisibility = (typeof PRODUCT_VISIBILITY_KEYS)[number]

/** 逐镜头审批状态（注入 6：单镜头 approvalStatus 与整体审批门双轨） */
export const SHOT_APPROVAL_STATUS_KEYS = [
  "pending",
  "approved",
  "rejected",
  "changes_requested",
] as const

export type ShotApprovalStatus = (typeof SHOT_APPROVAL_STATUS_KEYS)[number]

/** 安全区（竖版短视频默认全出血，UI 元素避开系统栏） */
export const SAFE_AREA_KEYS = ["standard", "vertical_full_bleed"] as const

export type SafeArea = (typeof SAFE_AREA_KEYS)[number]

export const storyboardShotSchema = z.object({
  shotId: z.string().trim().min(1, "shotId 不能为空").max(64),
  sequence: z.number().int().min(1, "sequence 从 1 开始").max(99),
  durationSec: z
    .number()
    .int("时长必须为整数秒")
    .min(1, "单镜头时长必须 ≥1 秒")
    .max(60, "单镜头时长不得超过 60 秒"),
  shotType: z.enum(SHOT_TYPE_KEYS, "镜头类型必须是冻结词表内值"),
  visualDescription: z.string().trim().min(1, "画面描述不能为空").max(500),
  productVisibility: z.enum(PRODUCT_VISIBILITY_KEYS, "产品可见性必须是冻结词表内值"),
  dialogue: z.string().max(500).default(""),
  caption: z.string().max(300).default(""),
  audioInstruction: z.string().max(300).default(""),
  /** 生成提示词：由 Prompt Compiler 产出或人工修订，P5 GenerationJob 直接消费 */
  generationPrompt: z.string().max(1000).default(""),
  safeArea: z.enum(SAFE_AREA_KEYS, "安全区必须是冻结词表内值").default("standard"),
  assetReferences: z
    .array(z.string().trim().min(1))
    .max(10, "单镜头素材引用不得超过 10 条")
    .default([]),
  approvalStatus: z.enum(SHOT_APPROVAL_STATUS_KEYS, "审批状态必须是冻结词表内值").default("pending"),
})

export type StoryboardShot = z.infer<typeof storyboardShotSchema>

/** Json 整表 schema（editStoryboard 整表替换的统一入口） */
export const storyboardRowsSchema = z
  .array(storyboardShotSchema)
  .min(1, "分镜表至少包含一个镜头")
  .max(60, "分镜表不得超过 60 个镜头")

/** legacy workflow 域行结构（growth pack 基线：{shotId, order, prompt, durationSec, emotion?}） */
const legacyShotRowSchema = z.object({
  shotId: z.string().trim().min(1),
  order: z.number().int().min(1),
  prompt: z.string().trim().min(1),
  durationSec: z.number().int().min(1).max(60),
  emotion: z.string().optional(),
})

/**
 * 旧行 normalize：M3-A 行直接通过；legacy 行映射
 * order→sequence / prompt→visualDescription / emotion→audioInstruction，
 * 审批态回落 pending、镜头类型回落 scene_demo、可见性回落 full。
 * 两版均不匹配时返回 null（服务层过滤并留痕）。
 */
export function normalizeStoryboardRow(row: unknown): StoryboardShot | null {
  const modern = storyboardShotSchema.safeParse(row)
  if (modern.success) return modern.data
  const legacy = legacyShotRowSchema.safeParse(row)
  if (!legacy.success) return null
  return storyboardShotSchema.parse({
    shotId: legacy.data.shotId,
    sequence: legacy.data.order,
    durationSec: legacy.data.durationSec,
    shotType: "scene_demo",
    visualDescription: legacy.data.prompt,
    productVisibility: "full",
    audioInstruction: legacy.data.emotion ?? "",
  })
}

/** 整表 normalize（过滤非法行，保持 sequence 原序） */
export function normalizeStoryboardRows(rows: unknown): StoryboardShot[] {
  if (!Array.isArray(rows)) return []
  const out: StoryboardShot[] = []
  for (const row of rows) {
    const normalized = normalizeStoryboardRow(row)
    if (normalized) out.push(normalized)
  }
  return out
}

/** 镜头时长总和（验收：sum = targetDurationSec ±10%） */
export function storyboardDurationSec(shots: Array<{ durationSec: number }>): number {
  return shots.reduce((sum, shot) => sum + shot.durationSec, 0)
}

/** 时长预算校验（默认容差 ±10%；1e-9 浮点容差防边界误报） */
export function isDurationWithinBudget(
  shots: Array<{ durationSec: number }>,
  targetDurationSec: number,
  tolerance = 0.1,
): boolean {
  const total = storyboardDurationSec(shots)
  const lower = targetDurationSec * (1 - tolerance)
  const upper = targetDurationSec * (1 + tolerance)
  return total >= lower - 1e-9 && total <= upper + 1e-9
}

/**
 * 脚本生成 Provider 的输入（Prompt 4 执行正文第 3 条）：
 * 输入 BrandKit/Product/CreativeBrief（+可选 Template Contract 与参考解析摘要）。
 * reference 用最小结构（structural typing），单向兼容 reference-analysis 模块输出。
 */
export interface ScriptProviderInput {
  brief: {
    id: string
    briefNo: number
    creativeAngle: string
    hook: string | null
    keyMessage: string | null
    proof: string | null
    cta: string | null
  }
  campaign: { name: string; targetAudience?: string | null }
  brandKit: { name: string; toneOfVoice?: string | null; languageRules?: string[] }
  product: {
    name: string
    sellingPoints?: string[]
    useCases?: string[]
    cta?: string | null
    priceRange?: string | null
  }
  /** 模板合同（M2-A parseTemplateContract 解析后透传）；null 时 generationPrompt 留空 */
  template: {
    id: string
    name: string
    contract: import("./template-contract").TemplateContract
  } | null
  reference?: {
    hookType: string
    narrativeStructure: string
    ctaPattern: string
  } | null
  /** 脚本语言（BCP-47，如 zh-CN / en-US） */
  language: string
  /** 目标时长（秒）：镜头时长拆分基准 */
  targetDurationSec: number
  /** 合规避让词（BrandKit.disallowedTerms 透传，Provider 必须在输出中剔除） */
  avoidTerms?: string[]
}

/** 脚本草案（Provider 输出；storyboard 各镜头 approvalStatus 恒为 pending） */
export interface ScriptDraft {
  title: string
  language: string
  /** 口播全文（逐镜段落，与 captions 一一对应） */
  voiceover: string
  /** 屏幕字幕（与口播段落对应） */
  captions: string[]
  publishCopy: string
  tags: string[]
  cta: string
  targetDurationSec: number
  storyboard: StoryboardShot[]
  providerNote: string
}

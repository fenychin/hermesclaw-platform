/**
 * 营销工作室 Auto-Pilot 服务（P11 门面改版 · 减法核心）
 *
 * 设计原则（用户裁决 2026-09-18）：
 * - 用户只留关键决策环节：① 入口选择（模板复刻 / 病毒广告改编 / 产品链接视频）
 *   ② 对话框「生成」键 ③ 对话框「导出」键；
 * - 其余环节全部由服务端 Agent 自动决策（R1 合规：编排全在服务端）：
 *   Campaign 参数派生 / 3 Brief 自动选优 / 脚本自动生成 /
 *   generationPrompt 自动填充 / 镜头自动批准；
 * - 审批红线不放松（R4）：「生成」= 脚本整体审批（走既有 ApprovalCheckpoint 链，
 *   自审允许，与 M3-A E2E 同语义）+ 全镜头入队；「导出」= 产物逐个下载（权限化端点）
 *   或发布包提审（PUBLISH_REVIEW 异人审批，M4 A5 红线，前端组合既有 API）。
 *
 * 三种入口模式：
 * - mode="template"（批次一，图5）：一键复刻模板 —— 模板 × 产品；
 * - mode="viral"（批次二，图3）：病毒广告改编 —— 粘贴爆款广告（同款噱头与能量）× 自己的产品；
 * - mode="product_link"（批次二，图4）：产品链接一键视频 —— 只需产品链接，
 *   Agent 按 productUrl 匹配既有产品（未命中自动创建轻量产品），
 *   产出 TikTok/Reels/Shorts 竖版视频素材。
 */
import { z } from "zod"
import { prisma } from "@/lib/prisma"
import { AppException } from "@/lib/server/exceptions"
import { AuditAction } from "@orrix/agent-os/event-contracts"
import { recordContentFactoryAudit } from "./audit"
import { createCampaign, transitionCampaign } from "./campaign-service"
import { generateBriefs, type GenerateBriefsResult } from "./strategy-service"
import { decideBriefViaApproval } from "./brief-approval-service"
import { createProduct } from "./product-service"
import {
  decideShot,
  generateScript,
  updateStoryboard,
  decideScriptViaApproval,
  assertScriptGeneratable,
  type GenerateScriptResult,
} from "./script-factory-service"
import { enqueueGenerationJob } from "./generation-orchestrator"
import { normalizeStoryboardRows, type StoryboardShot } from "./script-contract"
import {
  buildReplicationPrompt,
  orderReferencesForShot,
  REPLICATION_PROMPT_MARKER,
  resolveStudioGenerationHarness,
  stripReplicationMarker,
} from "./studio-generation-harness"
import { resolveProductImageAssetIds } from "./studio-references"
import {
  DEFAULT_STUDIO_IMAGE_MODEL_ID,
  DEFAULT_STUDIO_VIDEO_MODEL_ID,
  isKnownStudioModelId,
  isStudioImageModelId,
  isStudioVideoModelId,
  STUDIO_RESOLUTIONS,
} from "@/lib/studio-models"

// ─── 输入契约 ────────────────────────────────────────────────

const aspectRatioSchema = z.enum(["9:16", "1:1", "16:9", "3:4", "4:3"])
const resolutionSchema = z.enum(STUDIO_RESOLUTIONS)

/** 批次一（图5）：一键复刻模板 */
export const studioTemplateRunInputSchema = z.object({
  mode: z.literal("template"),
  templateId: z.string().trim().min(1, "templateId 不能为空"),
  productId: z.string().trim().min(1, "productId 不能为空（更换产品为必需项）"),
  /** 替换头像（可选，图5）：仅接受已声明授权的素材，未声明授权静默忽略 */
  avatarAssetId: z.string().trim().min(1).optional(),
  /** 请描述您的编辑（可选，图5）：作为意图说明注入策略与参考解析 */
  description: z.string().trim().max(500).optional(),
  /** 比例（Command Bar pill）：透传 providerOptions，供真实 Provider 使用 */
  aspectRatio: aspectRatioSchema.optional(),
  /** 出图模型（Command Bar 模型选择器）：必须在 STUDIO_IMAGE_MODELS 目录内（run-create 校验，进 providerOptions 留痕） */
  modelId: z.string().trim().max(80).optional(),
  /** 出图数量（Command Bar 数量选择器 1-4）：生成阶段按每镜头 N 变体入队 */
  imageCount: z.number().int().min(1).max(4).optional(),
  /** 分辨率质量档（1K/2K/4K）：进 providerOptions 供真实 Provider 使用 */
  resolution: resolutionSchema.optional(),
  /** 风格（Command Bar 风格选择器，素材库 styles 目录名）：进 providerOptions 留痕 */
  styleName: z.string().trim().max(120).optional(),
  /** 单条成片时长（秒，Command Bar 时长选择器）：进 providerOptions 供真实 Provider 使用 */
  durationSec: z.number().int().min(5).max(60).optional(),
})

/** 批次二（图3）：病毒广告改编 —— 粘贴爆款广告 + 选择自己的产品 */
export const studioViralRunInputSchema = z.object({
  mode: z.literal("viral"),
  productId: z.string().trim().min(1, "productId 不能为空"),
  /** 病毒广告素材：summary 进策略热点摘要与脚本参考解析（复刻防御由 analyzeReference 承接） */
  viralAd: z.object({
    title: z.string().trim().max(200).optional(),
    summary: z.string().trim().min(1, "请粘贴病毒式广告的内容").max(2000),
    transcript: z.string().trim().max(5000).optional(),
  }),
  description: z.string().trim().max(500).optional(),
  aspectRatio: aspectRatioSchema.optional(),
  /** 视频模型（Command Bar 视频模型选择器）：必须在视频目录内 */
  modelId: z.string().trim().max(80).optional(),
})

/** 直生成模式（Command Bar「开始」键）：prompt + 模型/风格/分辨率/数量直出图/视频，无脚本链路 */
export const studioPromptRunInputSchema = z.object({
  mode: z.literal("prompt"),
  /** 创作描述（必填）：作为生成 prompt 主干 */
  description: z.string().trim().min(1, "请先描述你想创作的内容").max(500),
  /** 媒介形态：image=图像 tab / video=视频 tab */
  jobType: z.enum(["image", "video"]),
  /** 模型：image → 图像目录 / video → 视频目录 */
  modelId: z.string().trim().max(80).optional(),
  /** 数量（1-4）：image=张数 / video=条数 */
  imageCount: z.number().int().min(1).max(4).optional(),
  /** 分辨率质量档（1K/2K/4K） */
  resolution: resolutionSchema.optional(),
  /** 风格（素材库 styles 目录名）：注入 prompt 与 providerOptions */
  styleName: z.string().trim().max(120).optional(),
  /** 视频单条时长（秒） */
  durationSec: z.number().int().min(5).max(60).optional(),
  aspectRatio: aspectRatioSchema.optional(),
})

/** 批次二（图4）：产品链接一键视频 —— 只需产品链接（TikTok/Reels/Shorts） */
export const studioProductLinkRunInputSchema = z.object({
  mode: z.literal("product_link"),
  productUrl: z.string().trim().url("请输入有效的产品链接").max(2048),
  description: z.string().trim().max(500).optional(),
  aspectRatio: aspectRatioSchema.optional(),
  /** 视频模型（Command Bar 视频模型选择器）：必须在视频目录内 */
  modelId: z.string().trim().max(80).optional(),
  /** 单条成片时长（秒，Command Bar 时长选择器） */
  durationSec: z.number().int().min(5).max(60).optional(),
})

export const studioRunCreateSchema = z.discriminatedUnion("mode", [
  studioTemplateRunInputSchema,
  studioViralRunInputSchema,
  studioProductLinkRunInputSchema,
  studioPromptRunInputSchema,
])

export type StudioTemplateRunInput = z.infer<typeof studioTemplateRunInputSchema>
export type StudioViralRunInput = z.infer<typeof studioViralRunInputSchema>
export type StudioProductLinkRunInput = z.infer<typeof studioProductLinkRunInputSchema>
export type StudioPromptRunInput = z.infer<typeof studioPromptRunInputSchema>
export type StudioRunCreateInput = z.infer<typeof studioRunCreateSchema>

export const studioGenerateSchema = z.object({
  scriptId: z.string().trim().min(1),
  /** 出图模型（可选）：必须在 STUDIO_IMAGE_MODELS 目录内 */
  modelId: z.string().trim().max(80).optional(),
  /** 每镜头出图数量（可选，1-4） */
  imageCount: z.number().int().min(1).max(4).optional(),
  /** 分辨率质量档（可选，1K/2K/4K） */
  resolution: resolutionSchema.optional(),
  /** 风格（可选） */
  styleName: z.string().trim().max(120).optional(),
  /** 单条成片时长（可选，秒） */
  durationSec: z.number().int().min(5).max(60).optional(),
  /** 画面比例（可选）：providerOptions 留痕，Provider 按 aspectRatio→size 映射出图尺寸 */
  aspectRatio: aspectRatioSchema.optional(),
})

// ─── 生成 jobType 派生（Agent 决策） ─────────────────────────

const CATEGORY_JOB_TYPE: Record<string, "image" | "video"> = {
  product_shot: "image",
  ad_image: "image",
  ugc_video: "video",
  founder_ip: "video",
}

/** 询盘获客类模板 → lead_generation，其余 → awareness（Agent 决策，可被后续 LLM 化） */
function deriveBusinessGoal(templateCode: string): "lead_generation" | "awareness" {
  return templateCode.includes("inquiry") ? "lead_generation" : "awareness"
}

// ─── 共享决策与管线（三种模式复用） ─────────────────────────

/** 共享：产品 + BrandKit 解析与派生字段 */
async function resolveProductContext(workspaceId: string, productId: string) {
  const product = await prisma.product.findFirst({
    where: { id: productId, workspaceId },
  })
  if (!product) {
    throw new AppException("PRODUCT_NOT_FOUND", `产品不存在或无权访问：${productId}`, 404)
  }
  if (product.archivedAt) {
    throw new AppException("PRODUCT_ARCHIVED", `产品已归档：${product.id}`, 409)
  }
  const brandKit = await prisma.brandKit.findFirst({
    where: { id: product.brandKitId, workspaceId },
  })
  if (!brandKit) {
    throw new AppException("BRANDKIT_NOT_FOUND", `产品所属 BrandKit 不存在：${product.brandKitId}`, 404)
  }
  if (brandKit.archivedAt) {
    throw new AppException("BRANDKIT_ARCHIVED", `BrandKit 已归档：${brandKit.id}`, 409)
  }
  return {
    product,
    brandKit,
    sellingPoints: Array.isArray(product.sellingPoints) ? (product.sellingPoints as string[]) : [],
    locale: brandKit.defaultLocale ?? "zh-CN",
    targetAudience:
      (Array.isArray(product.targetUsers) ? (product.targetUsers as string[]) : []).join("、") ||
      null,
  }
}

/** 共享（批次二）：无模板场景下行业包 Agent 决策 —— 取首个 active 行业包 */
async function resolveDefaultIndustryPack() {
  const pack = await prisma.industryPack.findFirst({
    where: { status: "active" },
    orderBy: { createdAt: "asc" },
  })
  if (!pack) {
    throw new AppException("INDUSTRY_PACK_MISSING", "系统未配置可用行业包，无法派生战役", 400)
  }
  return pack
}

/** 共享：策略结果守卫（合规拦截 / 空草案），返回 Agent 选中的首个合规草案 */
function pickChosenBrief(briefResult: GenerateBriefsResult, campaignId: string) {
  if (briefResult.status === "failed") {
    throw new AppException(
      "STUDIO_STRATEGY_BLOCKED",
      "创意角度生成被品牌合规拦截（禁用词/敏感主张），请调整产品卖点或品牌禁用词配置",
      400,
      { campaignId, compliance: briefResult.compliance ?? null },
    )
  }
  const chosen = briefResult.briefs[0]
  if (!chosen) {
    throw new AppException("STUDIO_STRATEGY_EMPTY", "策略提供者未产出可用草案", 500, {
      campaignId,
    })
  }
  return chosen
}

/** 共享：脚本结果守卫（合规拦截留痕） */
function assertScriptGenerated(
  scriptResult: GenerateScriptResult,
  context: { campaignId: string; briefId: string },
) {
  if (scriptResult.status === "failed") {
    throw new AppException(
      "STUDIO_SCRIPT_BLOCKED",
      "脚本生成被合规链拦截（禁用词/禁用主张），已留痕",
      400,
      { ...context, compliance: scriptResult.compliance },
    )
  }
  return scriptResult.script
}

/**
 * generationPrompt 自动填充（Agent 决策核心）：
 * mockScriptProvider 产出 generationPrompt 恒空串（M3-A 已知行为，原需人工补齐）。
 * Auto-Pilot 以确定性组装替代人工：场景定位 + 产品卖点 + Brief 创意要素 + 镜头视觉描述。
 * 组装素材（brief/product 字段）已全部通过既有合规链，组合不引入新风险面。
 */
function composeGenerationPrompt(params: {
  /** 场景定位标签：模板名 / 病毒广告改编 / 产品链接视频 */
  sceneLabel: string
  productName: string
  sellingPoints: string[]
  hook: string
  keyMessage: string
  cta: string
  toneOfVoice: string | null
  locale: string
  shot: StoryboardShot
  aspectRatio?: string
}): string {
  const parts = [
    `${params.sceneLabel} 营销素材`,
    `产品：${params.productName}`,
    params.sellingPoints.length > 0
      ? `核心卖点：${params.sellingPoints.slice(0, 3).join("；")}`
      : null,
    `钩子：${params.hook}`,
    `关键信息：${params.keyMessage}`,
    `行动号召：${params.cta}`,
    params.toneOfVoice ? `品牌语调：${params.toneOfVoice}` : null,
    `语言：${params.locale}`,
    params.aspectRatio ? `画面比例：${params.aspectRatio}` : null,
    `镜头 ${shotLabel(params.shot)}（${params.shot.durationSec}s）：${params.shot.visualDescription}`,
    params.shot.dialogue ? `口播：${params.shot.dialogue}` : null,
  ]
  return parts.filter((item): item is string => item !== null).join("；")
}

function shotLabel(shot: StoryboardShot): string {
  return `#${shot.sequence} ${shot.shotType}`
}

type StudioScriptRow = GenerateScriptResult["script"]

/**
 * 共享：脚本后处理管线（Prompt 空镜头填充 → 参考图盖章 → 镜头自动批准 → 生成探针）。
 * 原则：整体审批保留给「生成」键，此处只做 Agent 侧自动决策，不抛 blockers。
 *
 * 参考图盖章（图生图闭环核心）：referenceContext 提供角色原料（封面/产品图/头像），
 * 每镜头按 harness.referenceStrategy 的角色序展开（talking_head 头像优先、
 * product_closeup 不带头像…）写入分镜契约既有字段 assetReferences，生成入队由
 * orchestrator 统一反查解析。replication=true（模板复刻）时 prompt 重写为
 * 角色索引化复刻指令（100% 复刻语义，幂等可重写）。
 */
async function finalizeScriptForGeneration(params: {
  workspaceId: string
  actorId: string
  script: StudioScriptRow
  sceneLabel: string
  productName: string
  sellingPoints: string[]
  chosen: { hook: string | null; keyMessage: string | null; cta: string | null }
  toneOfVoice: string | null
  locale: string
  aspectRatio?: string
  /** 复刻上下文：参考图角色原料（存在任一素材即盖章） */
  referenceContext?: {
    coverAssetId?: string | null
    productAssetIds: string[]
    avatarAssetId?: string | null
  }
  /** 模板复刻模式：prompt 重写为角色索引化复刻指令 */
  replication?: boolean
}): Promise<{
  script: StudioScriptRow
  shots: StoryboardShot[]
  needsFill: boolean
  generatable: boolean
  blockers: Array<{ code: string; message: string; details?: unknown }>
}> {
  const shots = normalizeStoryboardRows(params.script.storyboard)
  const referenceContext = params.referenceContext
  const hasReferences = Boolean(
    referenceContext &&
      (referenceContext.coverAssetId ||
        (referenceContext.productAssetIds?.length ?? 0) > 0 ||
        referenceContext.avatarAssetId),
  )
  const harness = resolveStudioGenerationHarness()
  const needsFill = shots.some((shot) => shot.generationPrompt.trim().length === 0)

  // 期望态：每镜头按角色序展开参考图 + （复刻模式）角色索引化指令 prompt
  const desired = shots.map((shot) => {
    const ordered = hasReferences
      ? orderReferencesForShot(
          harness.referenceStrategy.orderByShotType[shot.shotType] ??
            harness.referenceStrategy.defaultOrder,
          {
            cover: referenceContext?.coverAssetId ?? null,
            products: referenceContext?.productAssetIds ?? [],
            avatar: referenceContext?.avatarAssetId ?? null,
          },
          harness.referenceStrategy.maxReferencesPerShot,
        )
      : { ids: shot.assetReferences, roles: [] as Array<"cover" | "product" | "avatar"> }
    const base = stripReplicationMarker(
      shot.generationPrompt.trim().length > 0
        ? shot.generationPrompt
        : composeGenerationPrompt({
            sceneLabel: params.sceneLabel,
            productName: params.productName,
            sellingPoints: params.sellingPoints,
            hook: params.chosen.hook ?? "",
            keyMessage: params.chosen.keyMessage ?? "",
            cta: params.chosen.cta ?? "",
            toneOfVoice: params.toneOfVoice,
            locale: params.locale,
            shot,
            aspectRatio: params.aspectRatio,
          }),
    )
    const generationPrompt =
      params.replication && ordered.roles.length > 0
        ? `${REPLICATION_PROMPT_MARKER}\n${buildReplicationPrompt({
            directive: harness.replication.directive,
            roles: ordered.roles,
            productName: params.productName,
            aspectRatio: params.aspectRatio,
            shotDescription: base,
          })}`
        : base
    return {
      assetReferences: hasReferences ? ordered.ids : shot.assetReferences,
      generationPrompt,
    }
  })

  const needsStamp =
    hasReferences &&
    shots.some(
      (shot, index) =>
        shot.assetReferences.join("\u0000") !== desired[index].assetReferences.join("\u0000") ||
        shot.generationPrompt !== desired[index].generationPrompt,
    )
  let currentScript = params.script
  if (needsFill || needsStamp) {
    const filled: StoryboardShot[] = shots.map((shot, index) => ({
      ...shot,
      generationPrompt: desired[index].generationPrompt,
      assetReferences: desired[index].assetReferences,
    }))
    currentScript = await updateStoryboard(params.workspaceId, params.script.id, params.actorId, filled)
  }

  const currentShots = normalizeStoryboardRows(currentScript.storyboard)
  for (const shot of currentShots) {
    if (shot.approvalStatus !== "approved") {
      await decideShot(params.workspaceId, currentScript.id, shot.shotId, params.actorId, {
        decision: "approved",
        reason: "营销工作室 Auto-Pilot 自动批准（整体审批由生成键承担）",
      })
    }
  }

  let generatable = true
  const blockers: Array<{ code: string; message: string; details?: unknown }> = []
  try {
    await assertScriptGeneratable(params.workspaceId, currentScript)
  } catch (error) {
    // R4 两键语义：脚本整体审批保留给「生成」键——auto-pilot 收尾时脚本必然处于
    // draft（等待用户「生成」键审批），这是正常前置态而非编排阻断，从探针剔除；
    // 生成键内部先 decideScriptViaApproval 再复检六层门禁。draft 之外的真实阻断
    //（镜头未批准/时长超预算等）照常上报。直接入队路径的 draft 硬门禁不受影响。
    const draftPending =
      error instanceof AppException &&
      error.errorCode === "SCRIPT_NOT_GENERATABLE" &&
      (error.details as { scriptStatus?: string } | undefined)?.scriptStatus === "draft"
    if (!draftPending) {
      generatable = false
      if (error instanceof AppException) {
        blockers.push({ code: error.errorCode, message: error.message, details: error.details })
      } else {
        blockers.push({ code: "STUDIO_UNKNOWN_BLOCKER", message: String(error) })
      }
    }
  }

  return { script: currentScript, shots: currentShots, needsFill, generatable, blockers }
}

function toAlternativeBriefs(briefs: GenerateBriefsResult["briefs"]) {
  return briefs.slice(1).map((brief) => ({
    id: brief.id,
    briefNo: brief.briefNo,
    creativeAngle: brief.creativeAngle,
    hook: brief.hook ?? "",
  }))
}

// ─── Run 快照契约 ────────────────────────────────────────────

export interface StudioRunResult {
  campaignId: string
  campaignStatus: string
  briefId: string
  briefAngle: string
  scriptId: string
  scriptStatus: string
  shotCount: number
  generatable: boolean
  blockers: Array<{ code: string; message: string; details?: unknown }>
  /** 备选角度（Agent 未选中的其余 brief，供对话框内一键换角度） */
  alternativeBriefs: Array<{ id: string; briefNo: number; creativeAngle: string; hook: string }>
  /**
   * 复刻上下文回显（「调整重现」闭环）：结果面板产物不满意时，
   * 前端带此上下文重开复刻弹窗（预填产品/头像/描述），原地再跑一次。
   */
  runContext?: StudioTemplateRunContext
  /**
   * 直生成（prompt 模式）任务清单：无脚本链路，统一结果对话框按 jobIds
   * 轮询任务状态（模板/病毒/链接模式留空，走 scriptId 轮询）
   */
  jobs?: Array<{ id: string; status: string }>
  /**
   * 媒介形态（生成前成本预估选单价用）：template 按模板类别派生；
   * viral / product_link 恒 video；prompt = 入参 jobType
   */
  jobType?: "image" | "video"
}

export interface StudioTemplateRunContext {
  mode: "template"
  templateId: string
  productId: string
  avatarAssetId?: string
  description?: string
}

// ─── 模式一：一键复刻模板（批次一，图5） ─────────────────────

export async function createStudioTemplateRun(
  workspaceId: string,
  actorId: string,
  input: StudioTemplateRunInput,
): Promise<StudioRunResult> {
  // 1. 解析模板与产品（Agent 决策的原料）
  const template = await prisma.creativeTemplate.findFirst({
    where: { id: input.templateId, workspaceId },
  })
  if (!template) {
    throw new AppException("TEMPLATE_NOT_FOUND", `模板不存在或无权访问：${input.templateId}`, 404)
  }
  if (template.status !== "published") {
    throw new AppException("TEMPLATE_NOT_PUBLISHED", `模板必须是 published 状态：${template.id}`, 400)
  }

  const { product, brandKit, sellingPoints, locale, targetAudience } = await resolveProductContext(
    workspaceId,
    input.productId,
  )

  // 替换头像（可选）：仅接受已声明授权素材，否则忽略（可选项不阻断主链路）
  let avatarAssetId: string | undefined
  if (input.avatarAssetId) {
    const avatar = await prisma.asset.findFirst({
      where: { id: input.avatarAssetId, workspaceId },
    })
    if (avatar && !avatar.archivedAt && avatar.licenseStatus === "declared") {
      avatarAssetId = avatar.id
    }
  }

  // 模型（Command Bar 模型选择器，可选）：图像/视频模板分别落在双目录内，未知名拒绝（防自由字符串）
  if (input.modelId && !isKnownStudioModelId(input.modelId)) {
    throw new AppException("INVALID_MODEL", `未知出图模型：${input.modelId}`, 400)
  }

  const channels = Array.isArray(template.channels) ? (template.channels as string[]) : []

  // 图生图参考图原料（复刻闭环核心）：封面 = 构图母版，产品图 = 替换主体，头像 = 人物形象；
  // 逐镜头角色排序（talking_head 头像优先等）与复刻指令 prompt 由 finalize 按 harness 执行
  const referenceContext = {
    coverAssetId: template.coverAssetId ?? null,
    productAssetIds: await resolveProductImageAssetIds(workspaceId, product.id),
    avatarAssetId: avatarAssetId ?? null,
  }

  // 2. Campaign 参数全自动派生（替代用户 8 字段表单）
  const campaign = await createCampaign(workspaceId, {
    brandKitId: brandKit.id,
    industryPackId: template.industryPackId,
    name: `${template.name} · ${product.name}`,
    businessGoal: deriveBusinessGoal(template.code),
    productIds: [product.id],
    ...(targetAudience ? { targetAudience } : {}),
    ...(channels.length > 0 ? { channels } : {}),
    locale,
  })
  await transitionCampaign(workspaceId, campaign.id, "PLANNED", actorId)

  // 3. 策略编排：3 角度生成 → Agent 自动选优（第一个合规草案）
  const briefResult = await generateBriefs(workspaceId, campaign.id, actorId, {
    templateId: template.id,
    hotSummary: input.description ?? undefined,
  })
  const chosen = pickChosenBrief(briefResult, campaign.id)
  await decideBriefViaApproval(workspaceId, chosen.id, actorId, "approved", "营销工作室 Auto-Pilot 自动选优")
  await transitionCampaign(workspaceId, campaign.id, "IN_PRODUCTION", actorId)

  // 4. 脚本生成（含参考解析：用户描述作为参考摘要，复刻防御由 analyzeReference 承接）
  const scriptResult = await generateScript(workspaceId, chosen.id, actorId, {
    templateId: template.id,
    productId: product.id,
    ...(input.description
      ? { referenceInput: { title: "", summary: input.description, transcript: "" } }
      : {}),
  })
  const script = assertScriptGenerated(scriptResult, { campaignId: campaign.id, briefId: chosen.id })

  // 5-7. 共享管线：Prompt 填充 → 参考图盖章 + 复刻指令重写 → 镜头自动批准 → 生成探针
  const finalize = await finalizeScriptForGeneration({
    workspaceId,
    actorId,
    script,
    sceneLabel: `${template.name} 场景`,
    productName: product.name,
    sellingPoints,
    chosen,
    toneOfVoice: brandKit.toneOfVoice,
    locale,
    aspectRatio: input.aspectRatio,
    referenceContext,
    replication: true,
  })

  // 盖章后的实际参考图（分镜反查单源，审计与 runContext 消费用）
  const stampedReferenceIds = Array.from(
    new Set(finalize.shots.flatMap((shot) => shot.assetReferences ?? [])),
  )

  // 8. 编排事件审计（R3 专属枚举）
  await recordContentFactoryAudit({
    workspaceId,
    actorId,
    action: AuditAction.GROWTH_STUDIO_RUN_CREATE,
    entityType: "script",
    entityId: finalize.script.id,
    keyInput: {
      mode: input.mode,
      templateId: template.id,
      templateVersion: template.version,
      productId: product.id,
      avatarAssetId: avatarAssetId ?? null,
      description: input.description ?? null,
      aspectRatio: input.aspectRatio ?? null,
      modelId: input.modelId ?? null,
      imageCount: input.imageCount ?? null,
      referenceAssetIds: stampedReferenceIds,
    },
    metadata: {
      campaignId: campaign.id,
      briefId: chosen.id,
      scriptId: finalize.script.id,
      shotCount: finalize.shots.length,
      generatable: finalize.generatable,
      autoFilledPrompts: finalize.needsFill,
      referenceAssetIds: stampedReferenceIds,
    },
    riskLevel: "low",
    detail: `营销工作室一键复刻：${template.name} × ${product.name}（${finalize.shots.length} 镜头 · ${stampedReferenceIds.length} 张参考图，${finalize.generatable ? "可生成" : "存在阻断"}）`,
  })

  return {
    campaignId: campaign.id,
    campaignStatus: "IN_PRODUCTION",
    briefId: chosen.id,
    briefAngle: chosen.creativeAngle,
    scriptId: finalize.script.id,
    scriptStatus: finalize.script.status ?? "draft",
    shotCount: finalize.shots.length,
    generatable: finalize.generatable,
    blockers: finalize.blockers,
    alternativeBriefs: toAlternativeBriefs(briefResult.briefs),
    runContext: {
      mode: "template",
      templateId: template.id,
      productId: product.id,
      ...(avatarAssetId ? { avatarAssetId } : {}),
      ...(input.description ? { description: input.description } : {}),
    },
    jobType: CATEGORY_JOB_TYPE[template.category] ?? "image",
  }
}

// ─── 模式二：病毒广告改编（批次二，图3） ─────────────────────

export async function createStudioViralRun(
  workspaceId: string,
  actorId: string,
  input: StudioViralRunInput,
): Promise<StudioRunResult> {
  const { product, brandKit, sellingPoints, locale, targetAudience } = await resolveProductContext(
    workspaceId,
    input.productId,
  )  // 视频模型（可选）：必须在视频模型目录内
  if (input.modelId && !isStudioVideoModelId(input.modelId)) {
    throw new AppException("INVALID_MODEL", `未知视频模型：${input.modelId}`, 400)
  }



  // Agent 决策：无模板场景 → 首个 active 行业包 + 短视频渠道口径（TikTok/Reels/Shorts）
  const pack = await resolveDefaultIndustryPack()
  const campaign = await createCampaign(workspaceId, {
    brandKitId: brandKit.id,
    industryPackId: pack.id,
    name: `病毒广告改编 · ${product.name}`,
    businessGoal: "awareness",
    productIds: [product.id],
    ...(targetAudience ? { targetAudience } : {}),
    channels: ["tiktok", "instagram", "youtube"],
    locale,
  })
  await transitionCampaign(workspaceId, campaign.id, "PLANNED", actorId)

  // 策略编排：粘贴的病毒广告作为热点摘要（同款噱头与能量），用户描述作补充
  const hotSummary = [
    input.viralAd.title ? `参考广告：${input.viralAd.title}` : null,
    input.viralAd.summary,
    input.description,
  ]
    .filter((item): item is string => typeof item === "string" && item.length > 0)
    .join("\n")
  const briefResult = await generateBriefs(workspaceId, campaign.id, actorId, {
    hotSummary: hotSummary.slice(0, 2000),
  })
  const chosen = pickChosenBrief(briefResult, campaign.id)
  await decideBriefViaApproval(workspaceId, chosen.id, actorId, "approved", "营销工作室 Auto-Pilot 自动选优")
  await transitionCampaign(workspaceId, campaign.id, "IN_PRODUCTION", actorId)

  // 脚本生成：病毒广告作为参考输入（analyzeReference 承接复刻防御：借结构不复刻原文）
  const scriptResult = await generateScript(workspaceId, chosen.id, actorId, {
    productId: product.id,
    referenceInput: {
      title: input.viralAd.title ?? "",
      summary: input.viralAd.summary,
      transcript: input.viralAd.transcript ?? "",
    },
  })
  const script = assertScriptGenerated(scriptResult, { campaignId: campaign.id, briefId: chosen.id })

  const finalize = await finalizeScriptForGeneration({
    workspaceId,
    actorId,
    script,
    sceneLabel: "病毒广告改编 · 同款节奏",
    productName: product.name,
    sellingPoints,
    chosen,
    toneOfVoice: brandKit.toneOfVoice,
    locale,
    aspectRatio: input.aspectRatio ?? "9:16",
    // 图生图参考：产品图作为视觉主体（无模板封面 → 无复刻指令重写，保留创意 prompt）
    referenceContext: {
      coverAssetId: null,
      productAssetIds: await resolveProductImageAssetIds(workspaceId, product.id),
      avatarAssetId: null,
    },
    replication: false,
  })

  await recordContentFactoryAudit({
    workspaceId,
    actorId,
    action: AuditAction.GROWTH_STUDIO_RUN_CREATE,
    entityType: "script",
    entityId: finalize.script.id,
    keyInput: {
      mode: input.mode,
      productId: product.id,
      viralAdTitle: input.viralAd.title ?? null,
      viralAdSummaryLength: input.viralAd.summary.length,
      description: input.description ?? null,
      aspectRatio: input.aspectRatio ?? null,
    },
    metadata: {
      campaignId: campaign.id,
      briefId: chosen.id,
      scriptId: finalize.script.id,
      shotCount: finalize.shots.length,
      generatable: finalize.generatable,
      autoFilledPrompts: finalize.needsFill,
    },
    riskLevel: "low",
    detail: `营销工作室病毒广告改编：${product.name}（${finalize.shots.length} 镜头，${finalize.generatable ? "可生成" : "存在阻断"}）`,
  })

  return {
    campaignId: campaign.id,
    campaignStatus: "IN_PRODUCTION",
    briefId: chosen.id,
    briefAngle: chosen.creativeAngle,
    scriptId: finalize.script.id,
    scriptStatus: finalize.script.status ?? "draft",
    shotCount: finalize.shots.length,
    generatable: finalize.generatable,
    blockers: finalize.blockers,
    alternativeBriefs: toAlternativeBriefs(briefResult.briefs),
    jobType: "video",
  }
}

// ─── 模式三：产品链接一键视频（批次二，图4） ─────────────────

/** Agent 决策（图4）：从产品链接派生可读名称（路径 slug 优先，回退域名） */
function deriveProductNameFromUrl(rawUrl: string): string {
  try {
    const url = new URL(rawUrl)
    const slug = url.pathname
      .split("/")
      .filter((segment) => segment.length > 0 && !/^\d+$/.test(segment))
      .pop()
    const name = (slug ?? "")
      .replace(/\.(html?|php|aspx?)$/i, "")
      .replace(/[-_]+/g, " ")
      .replace(/\s+/g, " ")
      .trim()
    if (name.length >= 2) {
      return name.slice(0, 80)
    }
    return url.hostname.replace(/^www\./, "")
  } catch {
    return rawUrl.slice(0, 80)
  }
}

export async function createStudioProductLinkRun(
  workspaceId: string,
  actorId: string,
  input: StudioProductLinkRunInput,
): Promise<StudioRunResult> {
  // 1. Agent 决策：链接 → 产品。按 productUrl 精确匹配既有产品，未命中自动创建轻量产品
  let product = await prisma.product.findFirst({
    where: { workspaceId, productUrl: input.productUrl, archivedAt: null },
    orderBy: { updatedAt: "desc" },
  })
  let autoCreatedProduct = false
  if (!product) {
    const brandKit = await prisma.brandKit.findFirst({
      where: { workspaceId, archivedAt: null },
      orderBy: { updatedAt: "desc" },
    })
    if (!brandKit) {
      throw new AppException(
        "STUDIO_NO_BRANDKIT",
        "工作区暂无可用 BrandKit：请先在品牌资产中创建 BrandKit，或改用「复刻模板」入口选择产品",
        400,
      )
    }
    product = await createProduct(workspaceId, {
      brandKitId: brandKit.id,
      name: deriveProductNameFromUrl(input.productUrl),
      productUrl: input.productUrl,
    })
    autoCreatedProduct = true
  }

  const { brandKit, sellingPoints, locale, targetAudience } = await resolveProductContext(
    workspaceId,
    product.id,
  )  // 视频模型（可选）：必须在视频模型目录内
  if (input.modelId && !isStudioVideoModelId(input.modelId)) {
    throw new AppException("INVALID_MODEL", `未知视频模型：${input.modelId}`, 400)
  }



  // 2. Campaign 参数全自动派生（TikTok/Reels/Shorts 竖版视频口径）
  const pack = await resolveDefaultIndustryPack()
  const campaign = await createCampaign(workspaceId, {
    brandKitId: brandKit.id,
    industryPackId: pack.id,
    name: `产品链接视频 · ${product.name}`,
    businessGoal: "awareness",
    productIds: [product.id],
    ...(targetAudience ? { targetAudience } : {}),
    channels: ["tiktok", "instagram", "youtube"],
    locale,
  })
  await transitionCampaign(workspaceId, campaign.id, "PLANNED", actorId)

  // 3. 策略编排：用户描述作为补充意图（无描述则纯由产品上下文派生）
  const briefResult = await generateBriefs(workspaceId, campaign.id, actorId, {
    hotSummary: input.description ?? undefined,
  })
  const chosen = pickChosenBrief(briefResult, campaign.id)
  await decideBriefViaApproval(workspaceId, chosen.id, actorId, "approved", "营销工作室 Auto-Pilot 自动选优")
  await transitionCampaign(workspaceId, campaign.id, "IN_PRODUCTION", actorId)

  // 4. 脚本生成（用户描述作为参考摘要，复刻防御由 analyzeReference 承接）
  const scriptResult = await generateScript(workspaceId, chosen.id, actorId, {
    productId: product.id,
    ...(input.description
      ? { referenceInput: { title: "", summary: input.description, transcript: "" } }
      : {}),
  })
  const script = assertScriptGenerated(scriptResult, { campaignId: campaign.id, briefId: chosen.id })

  const finalize = await finalizeScriptForGeneration({
    workspaceId,
    actorId,
    script,
    sceneLabel: "产品链接一键视频 · TikTok/Reels/Shorts",
    productName: product.name,
    sellingPoints,
    chosen,
    toneOfVoice: brandKit.toneOfVoice,
    locale,
    aspectRatio: input.aspectRatio ?? "9:16",
    // 图生视频参考：产品图作为视觉主体（产品链接视频为图生视频主链路）
    referenceContext: {
      coverAssetId: null,
      productAssetIds: await resolveProductImageAssetIds(workspaceId, product.id),
      avatarAssetId: null,
    },
    replication: false,
  })

  await recordContentFactoryAudit({
    workspaceId,
    actorId,
    action: AuditAction.GROWTH_STUDIO_RUN_CREATE,
    entityType: "script",
    entityId: finalize.script.id,
    keyInput: {
      mode: input.mode,
      productUrl: input.productUrl,
      productId: product.id,
      autoCreatedProduct,
      description: input.description ?? null,
      aspectRatio: input.aspectRatio ?? null,
    },
    metadata: {
      campaignId: campaign.id,
      briefId: chosen.id,
      scriptId: finalize.script.id,
      shotCount: finalize.shots.length,
      generatable: finalize.generatable,
      autoFilledPrompts: finalize.needsFill,
    },
    riskLevel: "low",
    detail: `营销工作室产品链接视频：${product.name}（${finalize.shots.length} 镜头，${finalize.generatable ? "可生成" : "存在阻断"}）`,
  })

  return {
    campaignId: campaign.id,
    campaignStatus: "IN_PRODUCTION",
    briefId: chosen.id,
    briefAngle: chosen.creativeAngle,
    scriptId: finalize.script.id,
    scriptStatus: finalize.script.status ?? "draft",
    shotCount: finalize.shots.length,
    generatable: finalize.generatable,
    blockers: finalize.blockers,
    alternativeBriefs: toAlternativeBriefs(briefResult.briefs),
    jobType: "video",
  }
}

// ─── 直生成模式（Command Bar「开始」键：prompt + 参数直出图/视频） ───

/**
 * R4 语义：prompt 模式无脚本链路，「开始」点击即用户显式生成指令（等效生成键审批）。
 * 直接入队 N 个任务（image=N 张 / video=N 条），providerOptions 记录
 * { model, resolution, style, durationSec }，输出经 provider → media-storage → Asset 归档。
 * 幂等键 = 输入参数稳定哈希：双击重放不重复扣费，参数变化生成新任务。
 */
export async function createStudioPromptRun(
  workspaceId: string,
  actorId: string,
  input: StudioPromptRunInput,
): Promise<StudioRunResult> {
  const jobType: "image" | "video" = input.jobType
  const isVideo = jobType === "video"

  // 模型校验：按媒介形态分别落入图像/视频目录；缺省用目录默认模型
  let modelId = input.modelId
  if (modelId && !isKnownStudioModelId(modelId)) {
    throw new AppException("INVALID_MODEL", `未知生成模型：${modelId}`, 400)
  }
  if (!modelId) {
    modelId = isVideo ? DEFAULT_STUDIO_VIDEO_MODEL_ID : DEFAULT_STUDIO_IMAGE_MODEL_ID
  }
  if (isVideo && !isStudioVideoModelId(modelId)) {
    throw new AppException("INVALID_MODEL", `视频任务需要视频模型：${modelId}`, 400)
  }
  if (!isVideo && modelId && !isStudioImageModelId(modelId)) {
    throw new AppException("INVALID_MODEL", `图像任务需要图像模型：${modelId}`, 400)
  }

  const count = Math.max(1, Math.min(4, input.imageCount ?? 1))
  const styleLine = input.styleName ? `
[风格] ${input.styleName}` : ""
  const ratioLine = input.aspectRatio ? `
画面比例：${input.aspectRatio}` : ""
  const promptText = `${input.description}${styleLine}${ratioLine}`

  // 参数稳定哈希 → 幂等键（R1：重复点击重放，不重复扣费）
  const { createHash } = await import("node:crypto")
  const paramDigest = createHash("sha1")
    .update(
      JSON.stringify({
        k: "studio-prompt",
        a: actorId,
        d: input.description,
        j: jobType,
        m: modelId,
        c: count,
        r: input.resolution ?? "",
        s: input.styleName ?? "",
        du: input.durationSec ?? 0,
        ar: input.aspectRatio ?? "",
      }),
    )
    .digest("hex")
    .slice(0, 16)

  const providerOptions: Record<string, unknown> = {
    model: modelId,
    ...(input.resolution ? { resolution: input.resolution } : {}),
    ...(input.styleName ? { style: input.styleName } : {}),
    ...(isVideo && input.durationSec ? { durationSec: input.durationSec } : {}),
    ...(input.aspectRatio ? { aspectRatio: input.aspectRatio } : {}),
  }

  const jobs: Array<{ id: string; status: string; idempotencyKey: string }> = []
  for (let variant = 1; variant <= count; variant++) {
    const { job } = await enqueueGenerationJob(workspaceId, actorId, {
      jobType,
      prompt: promptText,
      idempotencyKey: `studio:prompt:${paramDigest}:${variant}`,
      ...(providerOptions ? { providerOptions } : {}),
    })
    jobs.push({ id: job.id, status: job.status, idempotencyKey: job.idempotencyKey })
  }

  await recordContentFactoryAudit({
    workspaceId,
    actorId,
    action: AuditAction.GROWTH_STUDIO_RUN_CREATE,
    entityType: "generation_job",
    entityId: jobs[0]?.id ?? "prompt-run",
    keyInput: {
      mode: input.mode,
      jobType,
      modelId,
      count,
      resolution: input.resolution ?? null,
      styleName: input.styleName ?? null,
      durationSec: input.durationSec ?? null,
      aspectRatio: input.aspectRatio ?? null,
      description: input.description,
    },
    metadata: { jobs: jobs.map((job) => ({ id: job.id, idempotencyKey: job.idempotencyKey })) },
    riskLevel: "low",
    detail: `营销工作室直生成：${jobType} × ${count}（model=${modelId}，幂等键 studio:prompt:${paramDigest}:*）`,
  })

  return {
    campaignId: "",
    campaignStatus: "",
    briefId: "",
    briefAngle: "营销工作室直生成",
    scriptId: "",
    scriptStatus: "approved",
    shotCount: jobs.length,
    generatable: true,
    blockers: [],
    alternativeBriefs: [],
    jobs: jobs.map((job) => ({ id: job.id, status: job.status })),
    jobType,
  }
}

// ─── 模式分发 ────────────────────────────────────────────────

/** 三种入口共享同一 run 快照契约与两键审批红线 */
export async function createStudioRun(
  workspaceId: string,
  actorId: string,
  input: StudioRunCreateInput,
): Promise<StudioRunResult> {
  switch (input.mode) {
    case "template":
      return createStudioTemplateRun(workspaceId, actorId, input)
    case "viral":
      return createStudioViralRun(workspaceId, actorId, input)
    case "product_link":
      return createStudioProductLinkRun(workspaceId, actorId, input)
    case "prompt":
      return createStudioPromptRun(workspaceId, actorId, input)
  }
}

// ─── 关键决策②：「生成」= 脚本整体审批 + 全镜头入队 ────────────

export interface StudioGenerateResult {
  scriptId: string
  jobType: string
  jobs: Array<{
    id: string
    shotId: string
    status: string
    idempotencyKey: string
  }>
}

export async function studioGenerate(
  workspaceId: string,
  actorId: string,
  scriptId: string,
  options?: { modelId?: string; imageCount?: number; resolution?: string; styleName?: string; durationSec?: number; aspectRatio?: string },
): Promise<StudioGenerateResult> {
  const script = await prisma.videoScript.findFirst({
    where: { id: scriptId, workspaceId, status: { not: null } },
  })
  if (!script) {
    throw new AppException("SCRIPT_NOT_FOUND", `脚本不存在或无权访问：${scriptId}`, 404)
  }

  // 整体审批（draft 才需要；重复点击幂等）
  if (script.status === "draft") {
    await decideScriptViaApproval(workspaceId, scriptId, actorId, "approved", "营销工作室「生成」键审批")
  }

  // 六层门禁（失败抛结构化 400/409/404，含 blockers details）
  const fresh = await prisma.videoScript.findFirst({ where: { id: scriptId, workspaceId } })
  if (!fresh) {
    throw new AppException("SCRIPT_NOT_FOUND", `脚本不存在：${scriptId}`, 404)
  }
  await assertScriptGeneratable(workspaceId, fresh)

  // jobType 派生：有模板按模板类别；无模板（病毒改编/产品链接）默认视频（图3/图4 均为短视频链路）
  // 模板复刻保真真相源：模板自身 aspectRatio / durationSec 优先于 Command Bar 透传值
  let jobType: "image" | "video" = "video"
  let effectiveAspectRatio: string | null | undefined = options?.aspectRatio ?? null
  let effectiveDurationSec: number | null | undefined = options?.durationSec ?? null
  if (fresh.templateId) {
    const template = await prisma.creativeTemplate.findFirst({
      where: { id: fresh.templateId, workspaceId },
      select: { category: true, aspectRatio: true, durationSec: true },
    })
    if (template) {
      jobType = CATEGORY_JOB_TYPE[template.category] ?? "image"
      const templateRatio = aspectRatioSchema.safeParse(template.aspectRatio ?? "")
      if (templateRatio.success) effectiveAspectRatio = templateRatio.data
      if (template.durationSec != null && template.durationSec > 0) {
        effectiveDurationSec = template.durationSec
      }
    }
  }

  // 出图模型 / 每镜头数量（Command Bar 选择器透传；modelId 必须在目录内，防自由字符串）
  const imageCount = Math.max(1, Math.min(4, options?.imageCount ?? 1))
  const modelId =
    options?.modelId && isKnownStudioModelId(options.modelId) ? options.modelId : undefined
  const providerOptions =
    modelId || options?.resolution || options?.styleName || effectiveDurationSec || effectiveAspectRatio
      ? {
          ...(modelId ? { model: modelId } : {}),
          ...(options?.resolution ? { resolution: options.resolution } : {}),
          ...(options?.styleName ? { style: options.styleName } : {}),
          ...(effectiveDurationSec ? { durationSec: effectiveDurationSec } : {}),
          ...(effectiveAspectRatio ? { aspectRatio: effectiveAspectRatio } : {}),
        }
      : undefined

  // 全镜头入队（幂等键：首变体 studio:{scriptId}:{shotId}，N 变体 :v2..:vN；
  // 重复点击重放不重复扣费；providerOptions.model 进 inputSnapshot 不可变留痕；
  // 参考图由 orchestrator 从分镜 assetReferences 单点自动解析，此处不重复传递）
  const shots = normalizeStoryboardRows(fresh.storyboard)
  const referenceAssetIds = Array.from(
    new Set(shots.flatMap((shot) => shot.assetReferences ?? [])),
  )
  const jobs: StudioGenerateResult["jobs"] = []
  for (const shot of shots) {
    for (let variant = 1; variant <= imageCount; variant++) {
      const variantKey = variant === 1 ? "" : `:v${variant}`
      const { job } = await enqueueGenerationJob(workspaceId, actorId, {
        jobType,
        scriptId,
        shotId: shot.shotId,
        prompt: shot.generationPrompt,
        campaignId: fresh.campaignId ?? undefined,
        templateId: fresh.templateId ?? undefined,
        idempotencyKey: `studio:${scriptId}:${shot.shotId}${variantKey}`,
        ...(providerOptions ? { providerOptions } : {}),
      })
      jobs.push({
        id: job.id,
        shotId: shot.shotId,
        status: job.status,
        idempotencyKey: job.idempotencyKey,
      })
    }
  }

  await recordContentFactoryAudit({
    workspaceId,
    actorId,
    action: AuditAction.GROWTH_STUDIO_GENERATE,
    entityType: "script",
    entityId: scriptId,
    keyInput: {
      scriptId,
      jobType,
      shotCount: shots.length,
      imageCount,
      modelId: modelId ?? null,
      resolution: options?.resolution ?? null,
      styleName: options?.styleName ?? null,
      durationSec: effectiveDurationSec ?? null,
      aspectRatio: effectiveAspectRatio ?? null,
      referenceAssetIds,
    },
    metadata: {
      jobType,
      jobs: jobs.map((job) => ({ id: job.id, shotId: job.shotId })),
      referenceAssetIds,
    },
    riskLevel: "medium",
    detail: `营销工作室一键生成：${shots.length} 镜头 × ${imageCount} 变体入队（jobType=${jobType}${modelId ? `，model=${modelId}` : ""}，参考图 ${referenceAssetIds.length} 张，含脚本整体审批）`,
  })

  return { scriptId, jobType, jobs }
}

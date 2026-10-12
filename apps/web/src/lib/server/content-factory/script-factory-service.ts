import { z } from "zod"
import { Prisma } from "@/generated/prisma-v3/client"
import { prisma } from "@/lib/prisma"
import { AppException } from "@/lib/server/exceptions"
import { ApprovalTriggerReason } from "@orrix/agent-os/event-contracts"
import {
  ApprovalAlreadyDecidedError,
  ApprovalExpiredError,
  ApprovalNotFoundError,
  createApprovalCheckpoint,
  decideApprovalCheckpoint,
} from "../approval"
import { loadGrowthContent } from "../growth/pack-modules"
import { recordContentFactoryAudit } from "./audit"
import { assertAssetUsable } from "./asset-service"
import { pickBrandKitLanguageRules } from "./brand-service"
import { checkBrandCompliance } from "./brand-compliance"
import { getCampaign } from "./campaign-service"
import { CAMPAIGN_STATUSES } from "./campaign-state"
import { getBrief } from "./brief-service"
import {
  isDurationWithinBudget,
  normalizeStoryboardRows,
  storyboardDurationSec,
  storyboardRowsSchema,
  type ScriptDraft,
  type ScriptProviderInput,
  type StoryboardShot,
} from "./script-contract"
import { mockScriptProvider, type ScriptProvider } from "./script-provider"
import {
  analyzeReference,
  referenceAnalysisInputSchema,
  type ReferenceAnalysis,
  type ReferenceAnalysisInput,
} from "./reference-analysis"
import { parseTemplateContract, type TemplateContract } from "./template-contract"

/**
 * M3-A 脚本工厂服务（Prompt 4 执行正文第 1/2/3/6 条 + 注入 4/5/6）。
 *
 * 域边界：VideoScript 同表承载 workflow 域（personaProfileId 必填、status 为 null）
 * 与 content-factory 域（personaProfileId=""、status 四态 draft/approved/rejected/failed）
 * 两类数据；本服务全部读写以 status 非 null 过滤实现域隔离，不迁移 workflow 域数据。
 *
 * 门禁分层（注入 4）：
 * - 编辑层：draft-only + Campaign 归档冻结（对齐 brief-service）
 * - 合规层：生成时重试一次 + failed 留痕（对齐 generateBriefs）；人工编辑命中即 400 拒绝
 * - 生成门禁：assertScriptGeneratable（P5 Job Orchestrator 唯一前置断言）——
 *   整体 approved + 全镜头 approved + 时长 ±10% + generationPrompt 非空 + 素材授权 + 合规最后防线
 */

/** Script 裁决审批点有效期：7 天（对齐 Brief 裁决门禁） */
export const SCRIPT_DECISION_CHECKPOINT_EXPIRY_MS = 7 * 24 * 60 * 60 * 1000

/** Script 裁决门禁当前生效的策略快照版本 */
export const SCRIPT_DECISION_POLICY_SNAPSHOT_VERSION = "growth-content-factory-v1"

/** 同一 Script 幂等复用同一审批点：acp-script-{scriptId} */
export function buildScriptDecisionCheckpointId(scriptId: string): string {
  return `acp-script-${scriptId}`
}

/** Script 生成默认目标时长（秒）：主流竖版短视频口径 */
const DEFAULT_TARGET_DURATION_SEC = 30

/** 生产期窗口起点：Campaign 9 态中 IN_PRODUCTION 及之后可生成 Script（M2-B §6 交接），ARCHIVED 终态除外 */
const PRODUCTION_WINDOW_START_INDEX = CAMPAIGN_STATUSES.indexOf("IN_PRODUCTION")

function isInProductionWindow(status: string): boolean {
  const index = (CAMPAIGN_STATUSES as readonly string[]).indexOf(status)
  return index >= PRODUCTION_WINDOW_START_INDEX && status !== "ARCHIVED"
}

export const generateScriptInputSchema = z.object({
  productId: z.string().min(1).optional(),
  templateId: z.string().min(1).optional(),
  language: z.string().trim().min(2, "language 至少 2 字符").max(12).optional(),
  targetDurationSec: z.number().int("目标时长必须为整数秒").min(5, "目标时长 ≥5 秒").max(300, "目标时长 ≤300 秒").optional(),
  /** 生成前参考解析输入（可选）：传入即先 analyzeReference 再透传 Provider，快照随脚本落库 */
  referenceInput: referenceAnalysisInputSchema.optional(),
})

export type GenerateScriptInput = z.infer<typeof generateScriptInputSchema>

export const updateScriptInputSchema = z
  .object({
    title: z.string().trim().min(1, "标题不能为空").max(200).optional(),
    voiceover: z.string().max(5000, "口播全文不得超过 5000 字").optional(),
    captions: z.array(z.string().max(500, "单条字幕不得超过 500 字")).max(60, "字幕不得超过 60 条").optional(),
    publishCopy: z.string().max(2000, "发布文案不得超过 2000 字").optional(),
    tags: z.array(z.string().trim().min(1).max(50)).max(20, "标签不得超过 20 个").optional(),
    cta: z.string().trim().min(1, "CTA 不能为空").max(200).optional(),
    language: z.string().trim().min(2).max(12).optional(),
    targetDurationSec: z.number().int().min(5).max(300).optional(),
  })
  .refine((data) => Object.keys(data).length > 0, {
    message: "PATCH 必须至少提供一个待更新字段",
  })

export type UpdateScriptInput = z.infer<typeof updateScriptInputSchema>

export const decideShotInputSchema = z.object({
  decision: z.enum(["approved", "rejected", "changes_requested"]),
  reason: z.string().max(500, "裁决理由不得超过 500 字").optional(),
})

export type DecideShotInput = z.infer<typeof decideShotInputSchema>

/** 合规链结果（checkBrandCompliance + checkProhibitedClaims 汇总） */
export interface ScriptComplianceRecord {
  blocked: boolean
  /** 命中的 BrandKit.disallowedTerms */
  matched: string[]
  /** 命中的 BrandKit.sensitiveClaims */
  matchedSensitiveClaims: string[]
  /** 命中的行业禁用主张（growth-content.ts PROHIBITED_CLAIMS） */
  prohibitedMatched: string[]
  attempt: number
}

export interface GenerateScriptResult {
  status: "generated" | "failed"
  script: Awaited<ReturnType<typeof prisma.videoScript.create>>
  /** 失败时的最终合规结果（成功路径 compliance.blocked=false） */
  compliance?: ScriptComplianceRecord
}

async function getScriptRow(workspaceId: string, id: string) {
  const row = await prisma.videoScript.findFirst({
    where: { id, workspaceId, status: { not: null } },
  })
  if (!row) {
    throw new AppException(
      "SCRIPT_NOT_FOUND",
      `VideoScript 不存在或无权访问（仅内容工厂域脚本可访问）：${id}`,
      404,
    )
  }
  return row
}

/** 域隔离读取：status 为 null 的 workflow 域旧脚本一律 404（不迁移、不可经内容工厂 API 触达） */
export async function getScript(workspaceId: string, id: string) {
  return getScriptRow(workspaceId, id)
}

export async function listScripts(
  workspaceId: string,
  options: { campaignId?: string; briefId?: string; status?: string } = {},
) {
  const where: Record<string, unknown> = { workspaceId, status: { not: null } }
  if (options.campaignId) where.campaignId = options.campaignId
  if (options.briefId) where.briefId = options.briefId
  if (options.status) where.status = options.status
  return prisma.videoScript.findMany({ where, orderBy: { createdAt: "desc" } })
}

/** 编辑态门禁：仅 content-factory 域 draft 可写（failed 为合规留痕，对齐 Brief failed 语义） */
function assertScriptEditable(script: { status: string | null }) {
  if (script.status !== "draft") {
    throw new AppException(
      "SCRIPT_NOT_EDITABLE",
      `VideoScript 当前状态 ${script.status} 不可编辑（仅 draft 可编辑）`,
      409,
    )
  }
}

/** Campaign 归档冻结（对齐 updateBrief：所属 Campaign 已归档时禁止一切写操作） */
async function assertCampaignWritable(workspaceId: string, campaignId: string | null) {
  if (!campaignId) return
  const campaign = await prisma.campaign.findFirst({ where: { id: campaignId, workspaceId } })
  if (!campaign) {
    throw new AppException("CAMPAIGN_NOT_FOUND", `所属 Campaign 不存在或无权访问：${campaignId}`, 404)
  }
  if (campaign.status === "ARCHIVED") {
    throw new AppException("CAMPAIGN_ARCHIVED", `所属 Campaign 已归档，禁止编辑 Script：${campaign.id}`, 409)
  }
}

/** 脚本文本合规面：标题/口播/字幕/发布文案/CTA + 分镜五文本字段（注入 5：全量文本过合规链） */
function draftTextBlob(draft: ScriptDraft): string {
  return [
    draft.title,
    draft.voiceover,
    ...draft.captions,
    draft.publishCopy,
    draft.cta,
    ...draft.storyboard.flatMap((shot) => [
      shot.visualDescription,
      shot.dialogue,
      shot.caption,
      shot.audioInstruction,
      shot.generationPrompt,
    ]),
  ].join("\n")
}

function storedScriptTextBlob(script: {
  title?: string | null
  voiceover?: string | null
  captions?: unknown
  publishCopy?: string | null
  cta?: string | null
  storyboard?: unknown
}): string {
  const captions = Array.isArray(script.captions)
    ? script.captions.filter((item): item is string => typeof item === "string")
    : []
  const shotTexts = normalizeStoryboardRows(script.storyboard).flatMap((shot) => [
    shot.visualDescription,
    shot.dialogue,
    shot.caption,
    shot.audioInstruction,
    shot.generationPrompt,
  ])
  return [
    script.title,
    script.voiceover,
    ...captions,
    script.publishCopy,
    script.cta,
    ...shotTexts,
  ]
    .filter((item): item is string => typeof item === "string" && item.trim().length > 0)
    .join("\n")
}

/**
 * 合规校验链（注入 5）：checkBrandCompliance（品牌禁用词/敏感主张）
 * → checkProhibitedClaims（行业禁用主张，industry-pack 动态加载）。
 * GrowthPackUnavailableError 透传（路由层 503 降级）。
 */
async function runComplianceChain(
  text: string,
  brandKit: { disallowedTerms?: unknown; sensitiveClaims?: unknown },
): Promise<Omit<ScriptComplianceRecord, "attempt">> {
  const brand = checkBrandCompliance(text, brandKit)
  const content = await loadGrowthContent()
  const prohibited = content.checkProhibitedClaims(text) as { blocked: boolean; matched: string[] }
  return {
    blocked: brand.blocked || prohibited.blocked,
    matched: brand.matched,
    matchedSensitiveClaims: brand.matchedSensitiveClaims,
    prohibitedMatched: prohibited.matched,
  }
}

/** 镜头素材引用全检（注入 5）：不存在 404、归档/授权未声明/授权拒绝一律 400 */
async function assertShotAssetsUsable(workspaceId: string, shots: StoryboardShot[]): Promise<void> {
  const assetIds = [...new Set(shots.flatMap((shot) => shot.assetReferences))]
  if (assetIds.length === 0) return
  const assets = await prisma.asset.findMany({ where: { id: { in: assetIds }, workspaceId } })
  const found = new Map(assets.map((asset) => [asset.id, asset]))
  const missing = assetIds.filter((id) => !found.has(id))
  if (missing.length > 0) {
    throw new AppException(
      "ASSET_NOT_FOUND",
      `分镜引用素材不存在或无权访问：${missing.join(", ")}`,
      404,
    )
  }
  for (const asset of assets) {
    await assertAssetUsable(asset)
  }
}

/**
 * 从已批准 Brief 生成脚本草案（Prompt 4 执行正文第 3 条）。
 *
 * 门禁：Brief 必须 approved（M2-B §6 交接）+ Campaign 处于生产期窗口
 * （IN_PRODUCTION 及之后、ARCHIVED 除外）。Provider 可注入（默认
 * mockScriptProvider，P9-1 替换为 LLM 真实版）。
 *
 * 合规链：命中 → 重试一次 → 仍命中则 status="failed" + reviewNotes 留痕 + 审计
 * （对齐 generateBriefs 行为）。追溯链版本快照入审计 metadata
 * （inputBriefVersion/inputBrandKitVersion/inputProductVersion/templateVersion）。
 */
export async function generateScript(
  workspaceId: string,
  briefId: string,
  actorId: string,
  input: GenerateScriptInput = {},
  provider: ScriptProvider = mockScriptProvider,
): Promise<GenerateScriptResult> {
  const brief = await getBrief(workspaceId, briefId)
  if (brief.status !== "approved") {
    throw new AppException(
      "BRIEF_NOT_APPROVED",
      `CreativeBrief 当前状态 ${brief.status}，仅 approved Brief 可生成 Script`,
      409,
    )
  }

  const campaign = await getCampaign(workspaceId, brief.campaignId)
  if (!isInProductionWindow(campaign.status)) {
    throw new AppException(
      "CAMPAIGN_NOT_IN_PRODUCTION",
      `Campaign 当前状态 ${campaign.status} 不允许生成 Script（须 IN_PRODUCTION 及之后，ARCHIVED 除外）`,
      400,
    )
  }

  const brandKit = await prisma.brandKit.findFirst({
    where: { id: campaign.brandKitId, workspaceId },
  })
  if (!brandKit) {
    throw new AppException("BRANDKIT_NOT_FOUND", `BrandKit 不存在或无权访问：${campaign.brandKitId}`, 404)
  }
  if (brandKit.archivedAt) {
    throw new AppException("BRANDKIT_ARCHIVED", `BrandKit 已归档，禁止生成 Script：${brandKit.id}`, 409)
  }

  const productIds = Array.isArray(campaign.productIds) ? (campaign.productIds as string[]) : []
  const productId = input.productId ?? productIds[0]
  if (!productId) {
    throw new AppException("PRODUCT_REQUIRED", `Campaign 未关联 Product，无法生成 Script：${campaign.id}`, 400)
  }
  const product = await prisma.product.findFirst({ where: { id: productId, workspaceId } })
  if (!product) {
    throw new AppException("PRODUCT_NOT_FOUND", `Product 不存在或无权访问：${productId}`, 404)
  }

  let templateRow: { id: string; name: string; version: number; outputContract: unknown } | null = null
  let templateContract: TemplateContract | null = null
  if (input.templateId) {
    const row = await prisma.creativeTemplate.findFirst({
      where: { id: input.templateId, workspaceId },
    })
    if (!row) {
      throw new AppException("TEMPLATE_NOT_FOUND", `Template 不存在或无权访问：${input.templateId}`, 404)
    }
    if (row.status !== "published") {
      throw new AppException(
        "TEMPLATE_NOT_PUBLISHED",
        `Template 必须是 published 状态才能生成 Script：${input.templateId}`,
        400,
      )
    }
    try {
      templateContract = parseTemplateContract({
        requiredSlots: row.requiredSlots,
        optionalSlots: row.optionalSlots,
        outputContract: row.outputContract,
        policy: row.policy,
      })
    } catch {
      throw new AppException(
        "TEMPLATE_CONTRACT_INVALID",
        `Template outputContract 解析失败（不符合模板合同 schema）：${row.id}`,
        400,
      )
    }
    templateRow = { id: row.id, name: row.name, version: row.version, outputContract: row.outputContract }
  }

  // 生成前参考解析（可选）：复刻请求防御内置于 analyzeReference（命中即 400）
  let analysis: ReferenceAnalysis | null = null
  if (input.referenceInput) {
    analysis = analyzeReference(input.referenceInput)
  }

  const language = input.language ?? campaign.locale ?? "zh-CN"
  const targetDurationSec = input.targetDurationSec ?? DEFAULT_TARGET_DURATION_SEC

  const providerInput: ScriptProviderInput = {
    brief: {
      id: brief.id,
      briefNo: brief.briefNo,
      creativeAngle: brief.creativeAngle,
      hook: brief.hook,
      keyMessage: brief.keyMessage,
      proof: brief.proof,
      cta: brief.cta,
    },
    campaign: { name: campaign.name, targetAudience: campaign.targetAudience },
    brandKit: {
      name: brandKit.name,
      toneOfVoice: brandKit.toneOfVoice,
      languageRules: pickBrandKitLanguageRules(brandKit.multiLanguageRules, language),
    },
    product: {
      name: product.name,
      sellingPoints: Array.isArray(product.sellingPoints) ? (product.sellingPoints as string[]) : [],
      useCases: Array.isArray(product.useCases) ? (product.useCases as string[]) : [],
      cta: product.cta,
      priceRange: product.priceRange,
    },
    template: templateRow && templateContract ? { id: templateRow.id, name: templateRow.name, contract: templateContract } : null,
    reference: analysis
      ? { hookType: analysis.hookType, narrativeStructure: analysis.narrativeStructure, ctaPattern: analysis.ctaPattern }
      : null,
    language,
    targetDurationSec,
    avoidTerms: Array.isArray(brandKit.disallowedTerms) ? (brandKit.disallowedTerms as string[]) : [],
  }

  let draft = provider.generateDraft(providerInput)
  let compliance = await runComplianceChain(draftTextBlob(draft), brandKit)
  let retried = false
  if (compliance.blocked) {
    retried = true
    draft = provider.generateDraft(providerInput)
    compliance = await runComplianceChain(draftTextBlob(draft), brandKit)
  }
  const stillBlocked = compliance.blocked
  const attempt = retried ? 2 : 1

  const complianceRecord: ScriptComplianceRecord = { ...compliance, attempt }
  const row = await prisma.videoScript.create({
    data: {
      id: `script-${crypto.randomUUID()}`,
      workspaceId,
      workflowRunId: null,
      // content-factory 域空串占位（workflow 域 personaProfileId 必填，以 status/campaignId 判别域）
      personaProfileId: "",
      storyboard: draft.storyboard as unknown as Prisma.InputJsonValue,
      cta: draft.cta,
      // 平台变体由 P5/P6 产出，M3-A 空对象占位；evidenceRefs 追溯链走审计 metadata
      platformVariants: {} as unknown as Prisma.InputJsonValue,
      evidenceRefs: [] as unknown as Prisma.InputJsonValue,
      version: "1",
      campaignId: brief.campaignId,
      briefId: brief.id,
      templateId: templateRow?.id ?? null,
      productId: product.id,
      brandKitId: brandKit.id,
      language: draft.language,
      title: draft.title,
      voiceover: draft.voiceover,
      captions: draft.captions as unknown as Prisma.InputJsonValue,
      publishCopy: draft.publishCopy,
      tags: draft.tags as unknown as Prisma.InputJsonValue,
      reviewNotes: stillBlocked ? JSON.stringify(complianceRecord) : null,
      status: stillBlocked ? "failed" : "draft",
      targetDurationSec: draft.targetDurationSec,
      scriptProvider: provider.name,
      scriptProviderVersion: provider.providerVersion,
      referenceAnalysisSnapshot: analysis
        ? (analysis as unknown as Prisma.InputJsonValue)
        : Prisma.JsonNull,
    },
  })

  await recordContentFactoryAudit({
    workspaceId,
    actorId,
    action: "growth.script.generate",
    entityType: "script",
    entityId: row.id,
    keyInput: {
      briefId: brief.id,
      campaignId: brief.campaignId,
      productId: product.id,
      templateId: templateRow?.id ?? null,
      provider: `${provider.name}@${provider.providerVersion}`,
    },
    metadata: {
      status: stillBlocked ? "failed" : "generated",
      attempt,
      retried,
      inputBriefVersion: brief.version,
      inputBrandKitVersion: brandKit.version,
      inputProductVersion: product.version,
      templateVersion: templateRow?.version ?? null,
      language,
      targetDurationSec,
      shotCount: draft.storyboard.length,
      referenceAnalyzed: Boolean(analysis),
      blocked: stillBlocked
        ? {
            matched: compliance.matched,
            matchedSensitiveClaims: compliance.matchedSensitiveClaims,
            prohibitedMatched: compliance.prohibitedMatched,
          }
        : null,
    },
    riskLevel: stillBlocked ? "medium" : "low",
    detail: stillBlocked
      ? `Script 生成被合规链拦截（重试 ${attempt - 1} 次后仍命中禁用词/禁用主张），已按 failed 留痕`
      : `Brief #${brief.briefNo} 生成 Script 草案（provider=${provider.name}@${provider.providerVersion}，${draft.storyboard.length} 镜头 / ${targetDurationSec}s）`,
  })

  return {
    status: stillBlocked ? "failed" : "generated",
    script: row,
    compliance: complianceRecord,
  }
}

/**
 * 人工编辑脚本字段（Prompt 4 执行正文第 1 条）。
 * draft-only + Campaign 归档冻结；变更文本重跑合规链，命中即 400 拒绝
 * （编辑是面向发布文案的最后一道人工防线，不留 failed 痕迹、直接拒绝）。
 */
export async function updateScript(
  workspaceId: string,
  scriptId: string,
  actorId: string,
  input: UpdateScriptInput,
) {
  const existing = await getScript(workspaceId, scriptId)
  assertScriptEditable(existing)
  await assertCampaignWritable(workspaceId, existing.campaignId)

  const changedText = [
    input.title,
    input.voiceover,
    ...(input.captions ?? []),
    input.publishCopy,
    input.cta,
  ]
    .filter((item): item is string => typeof item === "string" && item.trim().length > 0)
    .join("\n")
  if (changedText.trim().length > 0) {
    const brandKit = existing.brandKitId
      ? await prisma.brandKit.findFirst({ where: { id: existing.brandKitId, workspaceId } })
      : null
    if (brandKit) {
      const compliance = await runComplianceChain(changedText, brandKit)
      if (compliance.blocked) {
        throw new AppException(
          "SCRIPT_COMPLIANCE_BLOCKED",
          `编辑内容命中禁用词/禁用主张（${[...compliance.matched, ...compliance.matchedSensitiveClaims, ...compliance.prohibitedMatched].join("、")}），已拒绝保存`,
          400,
          compliance,
        )
      }
    }
  }

  const data: Record<string, unknown> = { version: String(Number(existing.version) + 1) }
  if (input.title !== undefined) data.title = input.title
  if (input.voiceover !== undefined) data.voiceover = input.voiceover
  if (input.captions !== undefined) data.captions = input.captions
  if (input.publishCopy !== undefined) data.publishCopy = input.publishCopy
  if (input.tags !== undefined) data.tags = input.tags
  if (input.cta !== undefined) data.cta = input.cta
  if (input.language !== undefined) data.language = input.language
  if (input.targetDurationSec !== undefined) data.targetDurationSec = input.targetDurationSec

  const updated = await prisma.videoScript.update({ where: { id: scriptId }, data })

  const fields = Object.keys(data).filter((key) => key !== "version")
  await recordContentFactoryAudit({
    workspaceId,
    actorId,
    action: "growth.script.update",
    entityType: "script",
    entityId: scriptId,
    keyInput: { scriptId, fields },
    metadata: { fields, version: updated.version },
    riskLevel: "low",
    detail: `Script 人工编辑：${fields.join("、")}（v${updated.version}）`,
  })

  return updated
}

/**
 * 分镜整表替换（沿用 editStoryboard 整表替换模式，注入 1）。
 * draft-only；服务端按数组顺序重排 sequence；shot-new-* 前缀新镜头重写为确定性 ID；
 * assetReferences 全检（assertAssetUsable）。时长预算不在编辑期强制——
 * 编辑自由、生成门禁（assertScriptGeneratable）强制 ±10%。
 */
export async function updateStoryboard(
  workspaceId: string,
  scriptId: string,
  actorId: string,
  rows: StoryboardShot[],
) {
  const existing = await getScript(workspaceId, scriptId)
  assertScriptEditable(existing)
  await assertCampaignWritable(workspaceId, existing.campaignId)

  const parsed = storyboardRowsSchema.parse(rows)
  const normalized: StoryboardShot[] = parsed.map((row, index) => ({
    ...row,
    shotId: row.shotId.startsWith("shot-new-") ? `shot-${crypto.randomUUID().slice(0, 8)}` : row.shotId,
    sequence: index + 1,
  }))

  await assertShotAssetsUsable(workspaceId, normalized)

  const updated = await prisma.videoScript.update({
    where: { id: scriptId },
    data: {
      storyboard: normalized as unknown as Prisma.InputJsonValue,
      version: String(Number(existing.version) + 1),
    },
  })

  await recordContentFactoryAudit({
    workspaceId,
    actorId,
    action: "growth.storyboard.update",
    entityType: "script",
    entityId: scriptId,
    keyInput: { scriptId, shotIds: normalized.map((shot) => shot.shotId) },
    metadata: {
      shotCount: normalized.length,
      totalDurationSec: storyboardDurationSec(normalized),
      targetDurationSec: existing.targetDurationSec,
      version: updated.version,
    },
    riskLevel: "low",
    detail: `Storyboard 整表替换：${normalized.length} 镜头 / 合计 ${storyboardDurationSec(normalized)}s（v${updated.version}）`,
  })

  return updated
}

/**
 * 单镜头裁决（注入 6：逐镜头 approvalStatus 双轨）。
 * draft 期自由裁决（重复裁决以最后一次为准）；整体批准后脚本锁定不可再裁决。
 * reason 仅入审计 metadata（镜头行无理由字段）。
 */
export async function decideShot(
  workspaceId: string,
  scriptId: string,
  shotId: string,
  actorId: string,
  input: DecideShotInput,
) {
  const existing = await getScript(workspaceId, scriptId)
  assertScriptEditable(existing)
  await assertCampaignWritable(workspaceId, existing.campaignId)

  const shots = normalizeStoryboardRows(existing.storyboard)
  const target = shots.find((shot) => shot.shotId === shotId)
  if (!target) {
    throw new AppException(
      "STORYBOARD_SHOT_NOT_FOUND",
      `分镜镜头不存在：${shotId}（script ${scriptId} 共 ${shots.length} 镜头）`,
      404,
    )
  }
  const previousStatus = target.approvalStatus
  const updatedShots = shots.map((shot) =>
    shot.shotId === shotId ? { ...shot, approvalStatus: input.decision } : shot,
  )

  const updated = await prisma.videoScript.update({
    where: { id: scriptId },
    data: {
      storyboard: updatedShots as unknown as Prisma.InputJsonValue,
      version: String(Number(existing.version) + 1),
    },
  })

  await recordContentFactoryAudit({
    workspaceId,
    actorId,
    action: "growth.storyboard.approve",
    entityType: "script",
    entityId: scriptId,
    keyInput: { scriptId, shotId, decision: input.decision },
    metadata: {
      shotId,
      decision: input.decision,
      reason: input.reason ?? null,
      previousStatus,
      version: updated.version,
    },
    riskLevel: "low",
    detail: `镜头 ${shotId} 裁决：${previousStatus} -> ${input.decision}${input.reason ? `（${input.reason}）` : ""}`,
  })

  return updated
}

/**
 * 裁决结果落库（注入 4/6：整体审批门）。draft → approved/rejected + version 递增；
 * 同向幂等（重复落决视为成功）、异向 409。rejected 时 reason 落 reviewNotes。
 * 业务状态落库审计（growth.script.approve）与审批流审计（APPROVAL_GRANTED/REJECTED）
 * 分属不同 targetType，互不重复。
 */
export async function applyScriptDecision(
  workspaceId: string,
  scriptId: string,
  actorId: string,
  decision: "approved" | "rejected",
  reason?: string,
) {
  const script = await getScript(workspaceId, scriptId)
  if (script.status !== "draft") {
    if (script.status === decision) {
      return script
    }
    throw new AppException(
      "SCRIPT_ALREADY_DECIDED",
      `VideoScript 已裁决为 ${script.status}，不可重复裁决`,
      409,
    )
  }

  const updated = await prisma.videoScript.update({
    where: { id: scriptId },
    data: {
      status: decision,
      version: String(Number(script.version) + 1),
      ...(decision === "rejected" && reason ? { reviewNotes: reason } : {}),
    },
  })

  await recordContentFactoryAudit({
    workspaceId,
    actorId,
    action: "growth.script.approve",
    entityType: "script",
    entityId: scriptId,
    keyInput: { scriptId, decision },
    metadata: { decision, reason: reason ?? null, previousStatus: script.status },
    riskLevel: "medium",
    detail: `Script 整体${decision === "approved" ? "批准" : "驳回"}：${script.status} -> ${decision}`,
  })

  return updated
}

/**
 * Prompt 4 注入 4：为脚本整体裁决创建人工审批点（targetKind=script）。
 * 复用 BRIEF_DECISION_REVIEW（不在 AI 自动审批白名单 → 必然 pending）；
 * checkpointId 固定 acp-script-{scriptId}；仅 draft 可发起（已裁决 409）。
 * targetKind=script 不触发 syncBriefDecisionByApproval（该联动硬编码 targetKind=brief），
 * 裁决落库由 applyScriptDecision 补偿兜底。
 */
export async function createScriptDecisionCheckpoint(
  workspaceId: string,
  scriptId: string,
  actorId: string,
) {
  const script = await getScript(workspaceId, scriptId)
  if (script.status !== "draft") {
    throw new AppException(
      "SCRIPT_ALREADY_DECIDED",
      `VideoScript 当前状态 ${script.status}，无需再次发起裁决`,
      409,
    )
  }

  const shots = normalizeStoryboardRows(script.storyboard)
  return createApprovalCheckpoint({
    checkpointId: buildScriptDecisionCheckpointId(scriptId),
    workspaceId,
    taskId: null,
    workflowRunId: null,
    proposalId: null,
    triggerReason: ApprovalTriggerReason.BRIEF_DECISION_REVIEW,
    riskLevel: "medium",
    automationLevel: "L2",
    actionSummary: `内容工厂脚本整体审批：${script.title ?? scriptId}（${shots.length} 镜头 / ${script.targetDurationSec ?? "?"}s）`,
    inputSnapshot: {
      targetKind: "script",
      scriptId: script.id,
      campaignId: script.campaignId,
      briefId: script.briefId,
      shotCount: shots.length,
    },
    policySnapshotVersion: SCRIPT_DECISION_POLICY_SNAPSHOT_VERSION,
    expiresAt: new Date(Date.now() + SCRIPT_DECISION_CHECKPOINT_EXPIRY_MS),
    creator: actorId,
  })
}

/** 审批流异常 → AppException 统一映射（409 已决 / 409 过期；其余透传） */
function mapScriptDecisionError(err: unknown, scriptId: string): never {
  if (err instanceof ApprovalAlreadyDecidedError) {
    throw new AppException(
      "SCRIPT_ALREADY_DECIDED",
      `VideoScript 已裁决，不可重复裁决：${scriptId}`,
      409,
    )
  }
  if (err instanceof ApprovalExpiredError) {
    throw new AppException(
      "SCRIPT_APPROVAL_EXPIRED",
      `VideoScript 裁决审批点已过期：${scriptId}`,
      409,
    )
  }
  throw err
}

/** 落决一次；审批点缺失时按 acp-script-{scriptId} 幂等补建后重试（ensure-then-decide） */
async function decideScriptWithEnsure(
  workspaceId: string,
  scriptId: string,
  actorId: string,
  checkpointId: string,
  decision: "approved" | "rejected",
  reason?: string,
) {
  try {
    return await decideApprovalCheckpoint(checkpointId, decision, actorId, reason)
  } catch (err) {
    if (!(err instanceof ApprovalNotFoundError)) {
      mapScriptDecisionError(err, scriptId)
    }
    await createScriptDecisionCheckpoint(workspaceId, scriptId, actorId)
    try {
      return await decideApprovalCheckpoint(checkpointId, decision, actorId, reason)
    } catch (retryErr) {
      mapScriptDecisionError(retryErr, scriptId)
    }
  }
}

/**
 * 人类对脚本审批点落决（approved=整体批准 / rejected=驳回）。
 * ensure-then-decide：审批点缺失时幂等补建后重试落决，支持编辑完成后直接裁决的
 * 用户旅程；落决成功后 applyScriptDecision 补偿兜底（同向幂等）。
 */
export async function decideScriptViaApproval(
  workspaceId: string,
  scriptId: string,
  actorId: string,
  decision: "approved" | "rejected",
  reason?: string,
) {
  await getScript(workspaceId, scriptId)
  const checkpointId = buildScriptDecisionCheckpointId(scriptId)
  const checkpoint = await decideScriptWithEnsure(
    workspaceId,
    scriptId,
    actorId,
    checkpointId,
    decision,
    reason,
  )

  if (checkpoint.decision === decision) {
    try {
      await applyScriptDecision(workspaceId, scriptId, actorId, decision, reason)
    } catch {
      // 并发同向裁决等冲突：同向幂等语义下视为成功
    }
  }

  return checkpoint
}

/**
 * P5 Job Orchestrator 唯一前置断言（Prompt 4 注入 4 门禁固化）：
 * 未通过 Storyboard 审批不得创建 GenerationJob。
 *
 * 断言链：整体 approved → 全镜头 approved（逐镜头 approvalStatus）
 * → 时长 ±10% 预算 → generationPrompt 非空 → assetReferences 全检
 * → 合规最后防线（品牌禁用词 + 行业禁用主张）。
 */
export async function assertScriptGeneratable(
  workspaceId: string,
  script: {
    id: string
    status: string | null
    storyboard: unknown
    targetDurationSec: number | null
    title?: string | null
    voiceover?: string | null
    captions?: unknown
    publishCopy?: string | null
    cta?: string | null
    brandKitId?: string | null
  },
): Promise<void> {
  if (script.status !== "approved") {
    throw new AppException(
      "SCRIPT_NOT_GENERATABLE",
      `脚本当前状态 ${script.status ?? "unknown"}，整体批准后方可创建 GenerationJob`,
      409,
      { scriptId: script.id, scriptStatus: script.status },
    )
  }

  const shots = normalizeStoryboardRows(script.storyboard)
  const pendingShotIds = shots
    .filter((shot) => shot.approvalStatus !== "approved")
    .map((shot) => `${shot.shotId}(${shot.approvalStatus})`)
  if (pendingShotIds.length > 0) {
    throw new AppException(
      "SCRIPT_NOT_GENERATABLE",
      `${pendingShotIds.length} 个镜头未批准，全部镜头 APPROVED 后方可创建 GenerationJob`,
      409,
      { scriptId: script.id, pendingShotIds },
    )
  }

  if (script.targetDurationSec != null && !isDurationWithinBudget(shots, script.targetDurationSec)) {
    throw new AppException(
      "STORYBOARD_DURATION_BUDGET_EXCEEDED",
      `分镜时长合计 ${storyboardDurationSec(shots)}s 超出目标时长 ${script.targetDurationSec}s 的 ±10% 预算`,
      400,
      {
        scriptId: script.id,
        totalDurationSec: storyboardDurationSec(shots),
        targetDurationSec: script.targetDurationSec,
      },
    )
  }

  const emptyPromptShotIds = shots
    .filter((shot) => shot.generationPrompt.trim().length === 0)
    .map((shot) => shot.shotId)
  if (emptyPromptShotIds.length > 0) {
    throw new AppException(
      "SCRIPT_NOT_GENERATABLE",
      `${emptyPromptShotIds.length} 个镜头 generationPrompt 为空，无法创建 GenerationJob`,
      409,
      { scriptId: script.id, emptyPromptShotIds },
    )
  }

  await assertShotAssetsUsable(workspaceId, shots)

  const text = storedScriptTextBlob(script)
  if (text.trim().length > 0) {
    const brandKit = script.brandKitId
      ? await prisma.brandKit.findFirst({ where: { id: script.brandKitId, workspaceId } })
      : null
    if (brandKit) {
      const compliance = await runComplianceChain(text, brandKit)
      if (compliance.blocked) {
        throw new AppException(
          "SCRIPT_COMPLIANCE_BLOCKED",
          `脚本文本命中禁用词/禁用主张（${[...compliance.matched, ...compliance.matchedSensitiveClaims, ...compliance.prohibitedMatched].join("、")}），禁止创建 GenerationJob`,
          400,
          compliance,
        )
      }
    }
  }
}

/**
 * 参考内容解析落库（Prompt 4 执行正文第 4 条 + 注入 2）。
 * 输入仅限用户填写的结构化摘要/字幕文本；复刻请求防御内置（命中 400）；
 * 输出快照（含非空 adaptationConstraints）落 VideoScript.referenceAnalysisSnapshot。
 */
export async function analyzeAndStoreReference(
  workspaceId: string,
  scriptId: string,
  actorId: string,
  input: ReferenceAnalysisInput,
) {
  const script = await getScript(workspaceId, scriptId)
  assertScriptEditable(script)

  referenceAnalysisInputSchema.parse(input)
  const analysis = analyzeReference(input)

  const updated = await prisma.videoScript.update({
    where: { id: scriptId },
    data: {
      referenceAnalysisSnapshot: analysis as unknown as Prisma.InputJsonValue,
      version: String(Number(script.version) + 1),
    },
  })

  await recordContentFactoryAudit({
    workspaceId,
    actorId,
    action: "growth.reference.analyze",
    entityType: "script",
    entityId: scriptId,
    keyInput: { scriptId, sourceFingerprint: analysis.sourceFingerprint },
    metadata: {
      hookType: analysis.hookType,
      narrativeStructure: analysis.narrativeStructure,
      shotRhythm: analysis.shotRhythm,
      ctaPattern: analysis.ctaPattern,
      analyzerVersion: analysis.analyzerVersion,
      adaptationConstraintsCount: analysis.adaptationConstraints.length,
      sourceFingerprint: analysis.sourceFingerprint,
    },
    riskLevel: "low",
    detail: `参考内容解析落库（fingerprint=${analysis.sourceFingerprint}，防复刻约束 ${analysis.adaptationConstraints.length} 条）`,
  })

  return { script: updated, analysis }
}

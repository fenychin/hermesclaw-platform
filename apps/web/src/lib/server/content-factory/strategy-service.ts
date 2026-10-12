import { z } from "zod"
import type { Prisma } from "@/generated/prisma-v3/client"
import { prisma } from "@/lib/prisma"
import { AppException } from "@/lib/server/exceptions"
import { checkBrandCompliance, type BrandComplianceResult } from "./brand-compliance"
import { getCampaign } from "./campaign-service"
import { recordContentFactoryAudit } from "./audit"
import {
  mockStrategyProvider,
  type StrategyDraft,
  type StrategyProvider,
} from "./strategy-provider"

/** 允许生成 Brief 的战役状态：DRAFT / PLANNED（IN_PRODUCTION 起为生产期，不再回填草案） */
const GENERATABLE_STATUSES = ["DRAFT", "PLANNED"] as const

/** 策略草案数量硬约束（Prompt 3：输出 3 个结构化 CreativeBrief 草案） */
const REQUIRED_DRAFT_COUNT = 3

export const generateBriefsInputSchema = z.object({
  templateId: z.string().min(1).optional(),
  hotSummary: z.string().max(2000).optional(),
})

export type GenerateBriefsInput = z.infer<typeof generateBriefsInputSchema>

export interface GenerateBriefsResult {
  status: "generated" | "failed"
  briefs: Awaited<ReturnType<typeof prisma.creativeBrief.create>>[]
  /** 失败时的最终合规结果（成功路径逐草案结果在 brief.complianceResult） */
  compliance?: BrandComplianceResult
}

interface BriefComplianceRecord {
  blocked: boolean
  matched: string[]
  matchedSensitiveClaims: string[]
  attempt: number
}

function draftTextBlob(draft: StrategyDraft): string {
  return [
    draft.objective,
    draft.targetAudience,
    draft.creativeAngle,
    draft.hook,
    draft.keyMessage,
    draft.proof,
    draft.cta,
    draft.riskNotes,
    JSON.stringify(draft.channelSpec),
  ].join("\n")
}

function checkDraft(
  draft: StrategyDraft,
  brandKit: { disallowedTerms?: unknown; sensitiveClaims?: unknown },
): BrandComplianceResult {
  return checkBrandCompliance(draftTextBlob(draft), brandKit)
}

function toStrategyProducts(
  products: { id: string; name: string; sellingPoints: unknown; targetUsers: unknown; useCases: unknown; cta: string | null; priceRange: string | null }[],
) {
  return products.map((product) => ({
    id: product.id,
    name: product.name,
    sellingPoints: Array.isArray(product.sellingPoints) ? (product.sellingPoints as string[]) : [],
    targetUsers: Array.isArray(product.targetUsers) ? (product.targetUsers as string[]) : [],
    useCases: Array.isArray(product.useCases) ? (product.useCases as string[]) : [],
    cta: product.cta,
    priceRange: product.priceRange,
  }))
}

/**
 * 一键生成 3 个创意角度草案（Prompt 3 执行正文第 3/5 条 + 注入 3/5）：
 * 追溯链四版本快照落库（inputProductVersion 取关联商品最高版本，保守上界）；
 * 合规拦截链：命中禁用词/敏感主张 → 重试一次 → 仍命中则 status=failed 留痕 + 审计；
 * Provider 可注入（默认 mockStrategyProvider，P9-1 替换为 LLM 真实版）。
 */
export async function generateBriefs(
  workspaceId: string,
  campaignId: string,
  actorId: string,
  input: GenerateBriefsInput = {},
  provider: StrategyProvider = mockStrategyProvider,
): Promise<GenerateBriefsResult> {
  const campaign = await getCampaign(workspaceId, campaignId)

  if (!(GENERATABLE_STATUSES as readonly string[]).includes(campaign.status)) {
    throw new AppException(
      "CAMPAIGN_NOT_GENERATABLE",
      `Campaign 当前状态 ${campaign.status} 不允许生成 Brief（仅 DRAFT/PLANNED 可生成）`,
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
    throw new AppException("BRANDKIT_ARCHIVED", `BrandKit 已归档，禁止生成 Brief：${brandKit.id}`, 409)
  }

  const productIds = Array.isArray(campaign.productIds) ? (campaign.productIds as string[]) : []
  const products = await prisma.product.findMany({
    where: { id: { in: productIds }, workspaceId },
  })
  const foundIds = new Set(products.map((product) => product.id))
  const missing = productIds.filter((id) => !foundIds.has(id))
  if (missing.length > 0) {
    throw new AppException("PRODUCT_NOT_FOUND", `关联 Product 不存在或无权访问：${missing.join(", ")}`, 404)
  }

  let template: { id: string; version: number } | null = null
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
        `Template 必须是 published 状态才能挂载 Brief：${input.templateId}`,
        400,
      )
    }
    template = { id: row.id, version: row.version }
  }

  const strategyInput = {
    campaign: {
      name: campaign.name,
      businessGoal: campaign.businessGoal,
      targetAudience: campaign.targetAudience,
      channels: Array.isArray(campaign.channels) ? (campaign.channels as string[]) : [],
      locale: campaign.locale,
      deadline: campaign.deadline,
    },
    brandKit: { name: brandKit.name, toneOfVoice: brandKit.toneOfVoice },
    products: toStrategyProducts(products),
    hotSummary: input.hotSummary ?? null,
    avoidTerms: Array.isArray(brandKit.disallowedTerms)
      ? (brandKit.disallowedTerms as string[])
      : [],
  }

  let drafts = provider.generateDrafts(strategyInput)
  if (drafts.length !== REQUIRED_DRAFT_COUNT) {
    throw new AppException(
      "STRATEGY_PROVIDER_INVALID",
      `策略提供者必须返回 ${REQUIRED_DRAFT_COUNT} 个草案，实际返回 ${drafts.length} 个`,
      500,
    )
  }

  let blockedResults = drafts.map((draft) => checkDraft(draft, brandKit))
  let retried = false
  if (blockedResults.some((result) => result.blocked)) {
    retried = true
    drafts = provider.generateDrafts(strategyInput)
    if (drafts.length !== REQUIRED_DRAFT_COUNT) {
      throw new AppException(
        "STRATEGY_PROVIDER_INVALID",
        `策略提供者必须返回 ${REQUIRED_DRAFT_COUNT} 个草案，实际返回 ${drafts.length} 个`,
        500,
      )
    }
    blockedResults = drafts.map((draft) => checkDraft(draft, brandKit))
  }

  const stillBlocked = blockedResults.some((result) => result.blocked)
  const status = stillBlocked ? "failed" : "draft"
  const attempt = retried ? 2 : 1

  const existingCount = await prisma.creativeBrief.count({ where: { campaignId } })

  const briefs = []
  for (let index = 0; index < drafts.length; index += 1) {
    const draft = drafts[index]
    const compliance = blockedResults[index]
    const complianceResult: BriefComplianceRecord = {
      blocked: compliance.blocked,
      matched: compliance.matched,
      matchedSensitiveClaims: compliance.matchedSensitiveClaims,
      attempt,
    }
    const strategyOutput = {
      objective: draft.objective,
      targetAudience: draft.targetAudience,
      recommendedTemplateId: draft.recommendedTemplateId,
      recommendedTemplateNote: draft.recommendedTemplateNote,
      hotSummary: input.hotSummary ?? null,
      provider: provider.name,
      providerVersion: provider.providerVersion,
    }
    const row = await prisma.creativeBrief.create({
      data: {
        workspaceId,
        campaignId,
        templateId: template?.id ?? null,
        briefNo: existingCount + index + 1,
        creativeAngle: draft.creativeAngle,
        hook: draft.hook,
        keyMessage: draft.keyMessage,
        proof: draft.proof,
        cta: draft.cta,
        riskNotes: draft.riskNotes,
        channelSpec: draft.channelSpec as unknown as Prisma.InputJsonValue,
        strategyOutput: strategyOutput as unknown as Prisma.InputJsonValue,
        strategyProvider: provider.name,
        strategyProviderVersion: provider.providerVersion,
        inputProductVersion: products.reduce((max, product) => Math.max(max, product.version), 0),
        inputBrandKitVersion: brandKit.version,
        templateVersion: template?.version ?? null,
        status,
        complianceResult: complianceResult as unknown as Prisma.InputJsonValue,
        createdBy: actorId,
      },
    })
    briefs.push(row)
  }

  await recordContentFactoryAudit({
    workspaceId,
    actorId,
    action: "growth.brief.generate",
    entityType: "campaign",
    entityId: campaignId,
    keyInput: {
      campaignId,
      provider: `${provider.name}@${provider.providerVersion}`,
      templateId: template?.id ?? null,
    },
    metadata: {
      status: stillBlocked ? "failed" : "generated",
      attempt,
      retried,
      briefIds: briefs.map((brief) => brief.id),
      blocked: blockedResults
        .map((result) => ({ matched: result.matched, matchedSensitiveClaims: result.matchedSensitiveClaims }))
        .filter((entry) => entry.matched.length > 0 || entry.matchedSensitiveClaims.length > 0),
    },
    riskLevel: stillBlocked ? "medium" : "low",
    detail: stillBlocked
      ? `Brief 生成被品牌合规拦截（重试 ${attempt - 1} 次后仍命中禁用词），${briefs.length} 条草案已按 failed 留痕`
      : `Campaign 生成 ${briefs.length} 条创意角度草案（provider=${provider.name}@${provider.providerVersion}${retried ? "，含 1 次合规重试" : ""}）`,
  })

  const firstBlocked = blockedResults.find((result) => result.blocked)
  return {
    status: stillBlocked ? "failed" : "generated",
    briefs,
    compliance: firstBlocked,
  }
}

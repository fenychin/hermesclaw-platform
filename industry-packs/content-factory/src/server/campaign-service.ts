import { z } from "zod"
import type { Prisma } from "../../generated/prisma/client"
import { prisma } from "./host"
import { AppException } from "./shared/exceptions"
import { templateChannelsSchema } from "./template-contract"
import { assertTransition, CAMPAIGN_STATUSES, type CampaignStatus } from "./campaign-state"
import { recordContentFactoryAudit } from "./audit"

/** businessGoal 四值白名单（Prompt 3 执行正文第 1 条） */
export const BUSINESS_GOALS = [
  "awareness",
  "lead_generation",
  "conversion",
  "retention",
] as const

export type BusinessGoal = (typeof BUSINESS_GOALS)[number]

/** Campaign 上下文字段共享校验（collection/detail 路由 + 前端表单复用） */
export const campaignContextSchema = z.object({
  name: z.string().trim().min(1, "Campaign 名称不能为空").max(200).optional(),
  description: z.string().max(2000).optional(),
  businessGoal: z.enum(BUSINESS_GOALS).optional(),
  targetAudience: z.string().max(500).optional(),
  channels: templateChannelsSchema.optional(),
  locale: z.string().max(32).optional(),
  budgetRange: z.string().max(120).optional(),
  deadline: z.coerce.date().optional(),
  productIds: z
    .array(z.string().min(1))
    .min(1, "至少选择一个 Product：Campaign 必须关联一个或多个商品")
    .max(50)
    .optional(),
})

export const createCampaignSchema = campaignContextSchema.extend({
  brandKitId: z.string().min(1, "brandKitId 不能为空：Campaign 必须绑定 BrandKit"),
  industryPackId: z.string().min(1, "industryPackId 不能为空：Campaign 必须归属行业包"),
  name: z.string().trim().min(1, "Campaign 名称不能为空").max(200),
  businessGoal: z.enum(BUSINESS_GOALS),
  productIds: z
    .array(z.string().min(1))
    .min(1, "至少选择一个 Product：Campaign 必须关联一个或多个商品")
    .max(50),
})

export const updateCampaignSchema = campaignContextSchema.refine(
  (data) => Object.keys(data).length > 0,
  { message: "PATCH 必须至少提供一个待更新字段" },
)

export const transitionCampaignSchema = z.object({
  toStatus: z.enum(CAMPAIGN_STATUSES, "toStatus 必须是 9 态状态机词表内值"),
})

export interface CreateCampaignInput {
  brandKitId: string
  industryPackId: string
  name: string
  businessGoal: BusinessGoal
  productIds: string[]
  description?: string
  targetAudience?: string
  channels?: string[]
  locale?: string
  budgetRange?: string
  deadline?: Date
}

export interface UpdateCampaignInput {
  name?: string
  description?: string
  businessGoal?: BusinessGoal
  targetAudience?: string
  channels?: string[]
  locale?: string
  budgetRange?: string
  deadline?: Date
  productIds?: string[]
}

/** productIds 服务层校验：同 workspace 存在且未归档（JSON 数组无 FK，此处是唯一防线） */
async function assertProductsUsable(workspaceId: string, productIds: string[]) {
  const rows = (await prisma.product.findMany({
    where: { id: { in: productIds }, workspaceId },
    select: { id: true, archivedAt: true },
  })) as Array<{ id: string; archivedAt: Date | null }>
  const found = new Map(rows.map((row) => [row.id, row]))
  const missing = productIds.filter((id) => !found.has(id))
  if (missing.length > 0) {
    throw new AppException(
      "PRODUCT_NOT_FOUND",
      `Product 不存在或无权访问：${missing.join(", ")}`,
      404,
    )
  }
  const archived = productIds.filter((id) => found.get(id)?.archivedAt)
  if (archived.length > 0) {
    throw new AppException("PRODUCT_ARCHIVED", `Product 已归档，禁止挂载：${archived.join(", ")}`, 409)
  }
}

function toChannelJson(channels?: string[]): Prisma.InputJsonValue | undefined {
  return channels === undefined ? undefined : (channels as Prisma.InputJsonValue)
}

export async function listCampaigns(
  workspaceId: string,
  options: { status?: string; includeArchived?: boolean } = {},
) {
  const where: Record<string, unknown> = options.includeArchived
    ? { workspaceId }
    : { workspaceId, status: { not: "ARCHIVED" } }
  if (options.status) where.status = options.status
  return prisma.campaign.findMany({
    where,
    orderBy: { createdAt: "desc" },
  })
}

export async function getCampaign(workspaceId: string, id: string) {
  const row = await prisma.campaign.findFirst({ where: { id, workspaceId } })
  if (!row) {
    throw new AppException("CAMPAIGN_NOT_FOUND", `Campaign 不存在或无权访问：${id}`, 404)
  }
  return row
}

export async function createCampaign(workspaceId: string, input: CreateCampaignInput) {
  const name = input.name?.trim()
  if (!name) {
    throw new AppException("CAMPAIGN_NAME_REQUIRED", "Campaign 名称不能为空", 400)
  }

  const brandKit = await prisma.brandKit.findFirst({
    where: { id: input.brandKitId, workspaceId },
  })
  if (!brandKit) {
    throw new AppException(
      "BRANDKIT_NOT_FOUND",
      `BrandKit 不存在或无权访问：${input.brandKitId}`,
      404,
    )
  }
  if (brandKit.archivedAt) {
    throw new AppException(
      "BRANDKIT_ARCHIVED",
      `BrandKit 已归档，禁止创建战役：${input.brandKitId}`,
      409,
    )
  }

  const pack = await prisma.industryPack.findUnique({ where: { id: input.industryPackId } })
  if (!pack || pack.status !== "active") {
    throw new AppException(
      "INDUSTRY_PACK_INVALID",
      `行业包不存在或已归档：${input.industryPackId}`,
      400,
    )
  }

  await assertProductsUsable(workspaceId, input.productIds)

  return prisma.campaign.create({
    data: {
      workspaceId,
      brandKitId: input.brandKitId,
      industryPackId: input.industryPackId,
      name,
      description: input.description,
      businessGoal: input.businessGoal,
      targetAudience: input.targetAudience,
      channels: (toChannelJson(input.channels) ?? []) as Prisma.InputJsonValue,
      locale: input.locale,
      budgetRange: input.budgetRange,
      deadline: input.deadline,
      productIds: input.productIds as Prisma.InputJsonValue,
      status: "DRAFT",
    },
  })
}

export async function updateCampaign(
  workspaceId: string,
  id: string,
  input: UpdateCampaignInput,
) {
  const existing = await prisma.campaign.findFirst({ where: { id, workspaceId } })
  if (!existing) {
    throw new AppException("CAMPAIGN_NOT_FOUND", `Campaign 不存在或无权访问：${id}`, 404)
  }
  if (existing.status === "ARCHIVED") {
    throw new AppException("CAMPAIGN_ARCHIVED", `Campaign 已归档，禁止编辑：${id}`, 409)
  }

  if (input.productIds !== undefined) {
    await assertProductsUsable(workspaceId, input.productIds)
  }

  const data: Record<string, unknown> = { version: { increment: 1 } }
  if (input.name !== undefined) data.name = input.name.trim()
  if (input.description !== undefined) data.description = input.description
  if (input.businessGoal !== undefined) data.businessGoal = input.businessGoal
  if (input.targetAudience !== undefined) data.targetAudience = input.targetAudience
  if (input.channels !== undefined) data.channels = input.channels
  if (input.locale !== undefined) data.locale = input.locale
  if (input.budgetRange !== undefined) data.budgetRange = input.budgetRange
  if (input.deadline !== undefined) data.deadline = input.deadline
  if (input.productIds !== undefined) data.productIds = input.productIds

  return prisma.campaign.update({ where: { id }, data })
}

/**
 * Campaign 状态跃迁（9 态状态机唯一写入口，R1：前端只读状态）。
 * 非法跳转：400 + 审计留痕（验收增补：9×9 非法对全 400+审计）；
 * 合法跳转：update + 审计（GROWTH_CAMPAIGN_UPDATE，keyInput 记录 from/to）。
 * ARCHIVED 跃迁成功时写入 archivedAt 时间戳。
 */
export async function transitionCampaign(
  workspaceId: string,
  id: string,
  toStatus: CampaignStatus,
  actorId: string,
) {
  const existing = await prisma.campaign.findFirst({ where: { id, workspaceId } })
  if (!existing) {
    throw new AppException("CAMPAIGN_NOT_FOUND", `Campaign 不存在或无权访问：${id}`, 404)
  }

  const from = existing.status
  try {
    assertTransition(from, toStatus)
  } catch (error) {
    await recordContentFactoryAudit({
      workspaceId,
      actorId,
      action: "growth.campaign.update",
      entityType: "campaign",
      entityId: id,
      keyInput: { campaignId: id, from, to: toStatus },
      metadata: { rejected: true, from, to: toStatus },
      riskLevel: "medium",
      detail: `Campaign 状态非法跳转被拒绝：${from} -> ${toStatus}`,
    })
    throw error
  }

  const data: Record<string, unknown> = { status: toStatus, version: { increment: 1 } }
  if (toStatus === "ARCHIVED") data.archivedAt = new Date()

  const updated = await prisma.campaign.update({ where: { id }, data })

  await recordContentFactoryAudit({
    workspaceId,
    actorId,
    action: "growth.campaign.update",
    entityType: "campaign",
    entityId: id,
    keyInput: { campaignId: id, from, to: toStatus },
    metadata: { from, to: toStatus },
    riskLevel: "low",
    detail: `Campaign 状态跃迁：${from} -> ${toStatus}`,
  })

  return updated
}

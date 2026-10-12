import { z } from "zod"
import { prisma } from "@/lib/prisma"
import { AppException } from "@/lib/server/exceptions"

/** Asset 授权状态枚举：declared（已声明授权）/ undecided（未声明）/ rejected（已拒绝） */
export const LICENSE_STATUSES = ["declared", "undecided", "rejected"] as const
export type LicenseStatus = (typeof LICENSE_STATUSES)[number]

/** Asset 上下文字段共享校验（collection/detail 路由 + 前端表单复用） */
export const assetContextSchema = z.object({
  fileType: z.string().max(120).optional(),
  fileSize: z.number().int().nonnegative().optional(),
  fileUrl: z.string().max(2048).optional(),
  purpose: z.string().max(200).optional(),
  source: z.string().max(200).optional(),
  licenseStatus: z.enum(LICENSE_STATUSES).optional(),
  licenseNote: z.string().max(1000).optional(),
  brandKitId: z.string().min(1).optional(),
  productId: z.string().min(1).optional(),
})

export const createAssetSchema = assetContextSchema.extend({
  fileName: z.string().trim().min(1, "Asset 文件名不能为空").max(255),
})

export const updateAssetSchema = assetContextSchema
  .extend({
    /** 改名（素材中心 CRUD「改」）：可选，提供即更新 */
    fileName: z.string().trim().min(1, "Asset 文件名不能为空").max(255).optional(),
  })
  .refine(
    (data) => Object.keys(data).length > 0,
    { message: "PATCH 必须至少提供一个待更新字段" },
  )

export interface AssetContextInput {
  fileType?: string
  fileSize?: number
  fileUrl?: string
  purpose?: string
  source?: string
  licenseStatus?: LicenseStatus
  licenseNote?: string
  brandKitId?: string
  productId?: string
}

export type CreateAssetInput = { fileName: string } & AssetContextInput
export type UpdateAssetInput = AssetContextInput & { fileName?: string }

/**
 * 无授权硬门禁（P4/P5 校验链输入）：
 * 已归档 / undecided / rejected 的 Asset 一律 400，生产任务禁止引用。
 */
export interface AssetUsabilityInput {
  id?: string
  licenseStatus: string
  archivedAt: Date | null
}

export async function assertAssetUsable(asset: AssetUsabilityInput): Promise<void> {
  const idSuffix = asset.id ? `：${asset.id}` : ""
  if (asset.archivedAt) {
    throw new AppException("ASSET_ARCHIVED", `Asset 已归档，禁止用于生产任务${idSuffix}`, 400)
  }
  if (asset.licenseStatus === "undecided") {
    throw new AppException(
      "ASSET_LICENSE_UNDECLARED",
      `Asset 未声明授权状态，禁止用于生产任务${idSuffix}`,
      400,
    )
  }
  if (asset.licenseStatus === "rejected") {
    throw new AppException(
      "ASSET_LICENSE_REJECTED",
      `Asset 授权已被拒绝，禁止用于生产任务${idSuffix}`,
      400,
    )
  }
}

async function assertLinkTargets(workspaceId: string, input: AssetContextInput) {
  if (input.brandKitId) {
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
        `BrandKit 已归档，禁止关联资产：${input.brandKitId}`,
        409,
      )
    }
  }
  if (input.productId) {
    const product = await prisma.product.findFirst({
      where: { id: input.productId, workspaceId },
    })
    if (!product) {
      throw new AppException(
        "PRODUCT_NOT_FOUND",
        `Product 不存在或无权访问：${input.productId}`,
        404,
      )
    }
    if (product.archivedAt) {
      throw new AppException(
        "PRODUCT_ARCHIVED",
        `Product 已归档，禁止关联资产：${input.productId}`,
        409,
      )
    }
  }
}

export async function listAssets(
  workspaceId: string,
  options: { brandKitId?: string; productId?: string; includeArchived?: boolean } = {},
) {
  const where: Record<string, unknown> = options.includeArchived
    ? { workspaceId }
    : { workspaceId, archivedAt: null }
  if (options.brandKitId) where.brandKitId = options.brandKitId
  if (options.productId) where.productId = options.productId
  return prisma.asset.findMany({
    where,
    orderBy: { createdAt: "desc" },
  })
}

export async function getAsset(workspaceId: string, id: string) {
  const row = await prisma.asset.findFirst({ where: { id, workspaceId } })
  if (!row) {
    throw new AppException("ASSET_NOT_FOUND", `Asset 不存在或无权访问：${id}`, 404)
  }
  return row
}

export async function createAsset(workspaceId: string, input: CreateAssetInput) {
  const fileName = input.fileName?.trim()
  if (!fileName) {
    throw new AppException("ASSET_FILENAME_REQUIRED", "Asset 文件名不能为空", 400)
  }
  if (input.licenseStatus && !LICENSE_STATUSES.includes(input.licenseStatus)) {
    throw new AppException(
      "ASSET_LICENSE_INVALID",
      `licenseStatus 必须是 declared/undecided/rejected 之一：${String(input.licenseStatus)}`,
      400,
    )
  }

  // 数据规则：关联品牌/产品必须真实存在且未归档（服务层前置校验，DB 层由 FK RESTRICT 兜底）
  await assertLinkTargets(workspaceId, input)

  return prisma.asset.create({
    data: {
      workspaceId,
      fileName,
      fileType: input.fileType,
      fileSize: input.fileSize,
      fileUrl: input.fileUrl,
      purpose: input.purpose,
      source: input.source,
      licenseStatus: input.licenseStatus ?? "undecided",
      licenseNote: input.licenseNote,
      brandKitId: input.brandKitId ?? null,
      productId: input.productId ?? null,
    },
  })
}

export async function updateAsset(workspaceId: string, id: string, input: UpdateAssetInput) {
  if (input.licenseStatus && !LICENSE_STATUSES.includes(input.licenseStatus)) {
    throw new AppException(
      "ASSET_LICENSE_INVALID",
      `licenseStatus 必须是 declared/undecided/rejected 之一：${String(input.licenseStatus)}`,
      400,
    )
  }

  await assertLinkTargets(workspaceId, input)

  const existing = await prisma.asset.findFirst({ where: { id, workspaceId } })
  if (!existing) {
    throw new AppException("ASSET_NOT_FOUND", `Asset 不存在或无权访问：${id}`, 404)
  }
  if (existing.archivedAt) {
    throw new AppException("ASSET_ARCHIVED", `Asset 已归档，禁止编辑：${id}`, 409)
  }

  const data: Record<string, unknown> = { version: { increment: 1 } }
  if (input.fileName !== undefined) data.fileName = input.fileName
  if (input.fileType !== undefined) data.fileType = input.fileType
  if (input.fileSize !== undefined) data.fileSize = input.fileSize
  if (input.fileUrl !== undefined) data.fileUrl = input.fileUrl
  if (input.purpose !== undefined) data.purpose = input.purpose
  if (input.source !== undefined) data.source = input.source
  if (input.licenseStatus !== undefined) data.licenseStatus = input.licenseStatus
  if (input.licenseNote !== undefined) data.licenseNote = input.licenseNote
  if (input.brandKitId !== undefined) data.brandKitId = input.brandKitId
  if (input.productId !== undefined) data.productId = input.productId

  return prisma.asset.update({ where: { id }, data })
}

export async function archiveAsset(workspaceId: string, id: string) {
  const existing = await prisma.asset.findFirst({ where: { id, workspaceId } })
  if (!existing) {
    throw new AppException("ASSET_NOT_FOUND", `Asset 不存在或无权访问：${id}`, 404)
  }
  if (existing.archivedAt) {
    return existing
  }
  return prisma.asset.update({ where: { id }, data: { archivedAt: new Date() } })
}

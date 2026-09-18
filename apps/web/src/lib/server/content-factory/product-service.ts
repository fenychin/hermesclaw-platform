import { z } from "zod"
import type { Prisma } from "@/generated/prisma-v3/client"
import { prisma } from "@/lib/prisma"
import { AppException } from "@/lib/server/exceptions"

/** Product 上下文字段共享校验（collection/detail 路由 + 前端表单复用） */
export const productContextSchema = z.object({
  name: z.string().max(200).optional(),
  sku: z.string().max(120).optional(),
  category: z.string().max(120).optional(),
  productUrl: z.string().max(2048).optional(),
  priceRange: z.string().max(120).optional(),
  sellingPoints: z.array(z.string().min(1)).max(50).optional(),
  targetUsers: z.array(z.string().min(1)).max(50).optional(),
  useCases: z.array(z.string().min(1)).max(50).optional(),
  cta: z.string().max(500).optional(),
  regionLanguage: z.string().max(64).optional(),
})

export const createProductSchema = productContextSchema.extend({
  brandKitId: z.string().min(1, "brandKitId 不能为空：Product 必须挂在 BrandKit 下"),
  name: z.string().trim().min(1, "Product 名称不能为空").max(200),
})

export const updateProductSchema = productContextSchema.refine(
  (data) => Object.keys(data).length > 0,
  { message: "PATCH 必须至少提供一个待更新字段" },
)

export interface ProductContextInput {
  name?: string
  sku?: string
  category?: string
  productUrl?: string
  priceRange?: string
  sellingPoints?: string[]
  targetUsers?: string[]
  useCases?: string[]
  cta?: string
  regionLanguage?: string
}

export type CreateProductInput = { brandKitId: string; name: string } & ProductContextInput
export type UpdateProductInput = ProductContextInput

export async function listProducts(
  workspaceId: string,
  options: { brandKitId?: string; includeArchived?: boolean } = {},
) {
  const where: Record<string, unknown> = options.includeArchived
    ? { workspaceId }
    : { workspaceId, archivedAt: null }
  if (options.brandKitId) where.brandKitId = options.brandKitId
  return prisma.product.findMany({
    where,
    orderBy: { createdAt: "desc" },
  })
}

export async function getProduct(workspaceId: string, id: string) {
  const row = await prisma.product.findFirst({ where: { id, workspaceId } })
  if (!row) {
    throw new AppException("PRODUCT_NOT_FOUND", `Product 不存在或无权访问：${id}`, 404)
  }
  return row
}

export async function createProduct(workspaceId: string, input: CreateProductInput) {
  const name = input.name?.trim()
  if (!name) {
    throw new AppException("PRODUCT_NAME_REQUIRED", "Product 名称不能为空", 400)
  }

  // 数据规则：Product 不能脱离 BrandKit 存在（服务层前置校验，DB 层由 FK RESTRICT 兜底）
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
      `BrandKit 已归档，禁止挂载商品：${input.brandKitId}`,
      409,
    )
  }

  return prisma.product.create({
    data: {
      workspaceId,
      brandKitId: input.brandKitId,
      name,
      sku: input.sku,
      category: input.category,
      productUrl: input.productUrl,
      priceRange: input.priceRange,
      sellingPoints: (input.sellingPoints ?? []) as Prisma.InputJsonValue,
      targetUsers: (input.targetUsers ?? []) as Prisma.InputJsonValue,
      useCases: (input.useCases ?? []) as Prisma.InputJsonValue,
      cta: input.cta,
      regionLanguage: input.regionLanguage,
    },
  })
}

export async function updateProduct(
  workspaceId: string,
  id: string,
  input: UpdateProductInput,
) {
  const existing = await prisma.product.findFirst({ where: { id, workspaceId } })
  if (!existing) {
    throw new AppException("PRODUCT_NOT_FOUND", `Product 不存在或无权访问：${id}`, 404)
  }
  if (existing.archivedAt) {
    throw new AppException("PRODUCT_ARCHIVED", `Product 已归档，禁止编辑：${id}`, 409)
  }

  const data: Record<string, unknown> = { version: { increment: 1 } }
  if (input.name !== undefined) data.name = input.name.trim()
  if (input.sku !== undefined) data.sku = input.sku
  if (input.category !== undefined) data.category = input.category
  if (input.productUrl !== undefined) data.productUrl = input.productUrl
  if (input.priceRange !== undefined) data.priceRange = input.priceRange
  if (input.sellingPoints !== undefined) data.sellingPoints = input.sellingPoints
  if (input.targetUsers !== undefined) data.targetUsers = input.targetUsers
  if (input.useCases !== undefined) data.useCases = input.useCases
  if (input.cta !== undefined) data.cta = input.cta
  if (input.regionLanguage !== undefined) data.regionLanguage = input.regionLanguage

  return prisma.product.update({ where: { id }, data })
}

export async function archiveProduct(workspaceId: string, id: string) {
  const existing = await prisma.product.findFirst({ where: { id, workspaceId } })
  if (!existing) {
    throw new AppException("PRODUCT_NOT_FOUND", `Product 不存在或无权访问：${id}`, 404)
  }
  if (existing.archivedAt) {
    return existing
  }
  return prisma.product.update({ where: { id }, data: { archivedAt: new Date() } })
}

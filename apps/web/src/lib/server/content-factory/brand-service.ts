import { z } from "zod"
import type { Prisma } from "@/generated/prisma-v3/client"
import { prisma } from "@/lib/prisma"
import { AppException } from "@/lib/server/exceptions"

/** M6 多语言规则（Prompt 8 注入②）：按 locale 键控的文案规则清单；prompt-compiler 按 campaign.locale 取用 */
export const brandMultiLanguageRulesSchema = z.record(
  z.string().trim().min(1).max(16),
  z.array(z.string().trim().min(1).max(500)).min(1).max(50),
)

/** BrandKit 上下文字段共享校验（collection/detail 路由 + 前端表单复用） */
export const brandKitContextSchema = z.object({
  name: z.string().max(120).optional(),
  description: z.string().max(2000).optional(),
  targetMarkets: z.array(z.string().min(1)).max(50).optional(),
  toneOfVoice: z.string().max(2000).optional(),
  primaryColor: z.string().max(32).optional(),
  secondaryColor: z.string().max(32).optional(),
  logoUrl: z.string().max(2048).optional(),
  disallowedTerms: z.array(z.string().min(1)).max(200).optional(),
  sensitiveClaims: z.array(z.string().min(1)).max(200).optional(),
  complianceNotes: z.string().max(4000).optional(),
  defaultLocale: z.string().max(16).optional(),
  multiLanguageRules: brandMultiLanguageRulesSchema.optional(),
  subtitleStyle: z.record(z.string(), z.unknown()).optional(),
  watermark: z.string().max(2048).nullable().optional(),
  intro: z.string().max(2000).nullable().optional(),
  outro: z.string().max(2000).nullable().optional(),
})

export const createBrandKitSchema = brandKitContextSchema.extend({
  name: z.string().trim().min(1, "BrandKit 名称不能为空").max(120),
})

export const updateBrandKitSchema = brandKitContextSchema.refine(
  (data) => Object.keys(data).length > 0,
  { message: "PATCH 必须至少提供一个待更新字段" },
)

export interface BrandKitContextInput {
  name?: string
  description?: string
  targetMarkets?: string[]
  toneOfVoice?: string
  primaryColor?: string
  secondaryColor?: string
  logoUrl?: string
  disallowedTerms?: string[]
  sensitiveClaims?: string[]
  complianceNotes?: string
  defaultLocale?: string
  multiLanguageRules?: Record<string, string[]>
  subtitleStyle?: Record<string, unknown>
  watermark?: string | null
  intro?: string | null
  outro?: string | null
}

export type CreateBrandKitInput = { name: string } & BrandKitContextInput
export type UpdateBrandKitInput = BrandKitContextInput

/**
 * M6 locale 贯通（Prompt 8 注入②）：从 BrandKit.multiLanguageRules（JSON，unknown）
 * 按 locale 精确键选取文案规则清单；键不存在或形态不符一律返回空数组（不强造规则）。
 */
export function pickBrandKitLanguageRules(multiLanguageRules: unknown, locale: string): string[] {
  if (!multiLanguageRules || typeof multiLanguageRules !== "object" || Array.isArray(multiLanguageRules)) {
    return []
  }
  const rules = (multiLanguageRules as Record<string, unknown>)[locale]
  if (!Array.isArray(rules)) return []
  return rules
    .filter((rule): rule is string => typeof rule === "string" && rule.trim().length > 0)
    .map((rule) => rule.trim())
}

export async function listBrandKits(
  workspaceId: string,
  options: { includeArchived?: boolean } = {},
) {
  return prisma.brandKit.findMany({
    where: options.includeArchived ? { workspaceId } : { workspaceId, archivedAt: null },
    orderBy: { createdAt: "desc" },
  })
}

export async function getBrandKit(workspaceId: string, id: string) {
  const row = await prisma.brandKit.findFirst({ where: { id, workspaceId } })
  if (!row) {
    throw new AppException("BRANDKIT_NOT_FOUND", `BrandKit 不存在或无权访问：${id}`, 404)
  }
  return row
}

export async function createBrandKit(workspaceId: string, input: CreateBrandKitInput) {
  const name = input.name?.trim()
  if (!name) {
    throw new AppException("BRANDKIT_NAME_REQUIRED", "BrandKit 名称不能为空", 400)
  }
  return prisma.brandKit.create({
    data: {
      workspaceId,
      name,
      description: input.description,
      targetMarkets: input.targetMarkets,
      toneOfVoice: input.toneOfVoice,
      primaryColor: input.primaryColor,
      secondaryColor: input.secondaryColor,
      logoUrl: input.logoUrl,
      disallowedTerms: input.disallowedTerms,
      sensitiveClaims: input.sensitiveClaims,
      complianceNotes: input.complianceNotes,
      defaultLocale: input.defaultLocale,
      multiLanguageRules: input.multiLanguageRules as Prisma.InputJsonValue | undefined,
      subtitleStyle: (input.subtitleStyle ?? {}) as Prisma.InputJsonValue,
      watermark: input.watermark,
      intro: input.intro,
      outro: input.outro,
    },
  })
}

export async function updateBrandKit(
  workspaceId: string,
  id: string,
  input: UpdateBrandKitInput,
) {
  const existing = await prisma.brandKit.findFirst({ where: { id, workspaceId } })
  if (!existing) {
    throw new AppException("BRANDKIT_NOT_FOUND", `BrandKit 不存在或无权访问：${id}`, 404)
  }
  if (existing.archivedAt) {
    throw new AppException("BRANDKIT_ARCHIVED", `BrandKit 已归档，禁止编辑：${id}`, 409)
  }

  const data: Record<string, unknown> = { version: { increment: 1 } }
  if (input.name !== undefined) data.name = input.name.trim()
  if (input.description !== undefined) data.description = input.description
  if (input.targetMarkets !== undefined) data.targetMarkets = input.targetMarkets
  if (input.toneOfVoice !== undefined) data.toneOfVoice = input.toneOfVoice
  if (input.primaryColor !== undefined) data.primaryColor = input.primaryColor
  if (input.secondaryColor !== undefined) data.secondaryColor = input.secondaryColor
  if (input.logoUrl !== undefined) data.logoUrl = input.logoUrl
  if (input.disallowedTerms !== undefined) data.disallowedTerms = input.disallowedTerms
  if (input.sensitiveClaims !== undefined) data.sensitiveClaims = input.sensitiveClaims
  if (input.complianceNotes !== undefined) data.complianceNotes = input.complianceNotes
  if (input.defaultLocale !== undefined) data.defaultLocale = input.defaultLocale
  if (input.multiLanguageRules !== undefined) data.multiLanguageRules = input.multiLanguageRules
  if (input.subtitleStyle !== undefined) data.subtitleStyle = input.subtitleStyle
  if (input.watermark !== undefined) data.watermark = input.watermark
  if (input.intro !== undefined) data.intro = input.intro
  if (input.outro !== undefined) data.outro = input.outro

  return prisma.brandKit.update({ where: { id }, data })
}

export async function archiveBrandKit(workspaceId: string, id: string) {
  const existing = await prisma.brandKit.findFirst({ where: { id, workspaceId } })
  if (!existing) {
    throw new AppException("BRANDKIT_NOT_FOUND", `BrandKit 不存在或无权访问：${id}`, 404)
  }
  if (existing.archivedAt) {
    return existing
  }
  return prisma.brandKit.update({ where: { id }, data: { archivedAt: new Date() } })
}

/**
 * M2-A 创意模板服务层。
 *
 * 模式对齐 brand-service.ts：AppException httpStatus / workspaceId 隔离 / archivedAt 软删 / version increment。
 * 数据规则（spec Prompt 2）：requiredSlots/optionalSlots/outputContract/policy 为结构化合同，
 * 入库前经 template-contract.ts Zod 校验（非法拒绝入库，不允许自由文本 Prompt）；
 * 状态机 draft -> published -> archived：仅 draft 可编辑，发布前合同终校验，published 后内容不可修改。
 */
import { z } from "zod"
import type { Prisma } from "@/generated/prisma-v3/client"
import { prisma } from "@/lib/prisma"
import { AppException } from "@/lib/server/exceptions"
import {
  TEMPLATE_CATEGORY_KEYS,
  templateChannelsSchema,
  templateContractFieldsSchema,
  templateContractSchema,
  type TemplateContract,
  type TemplateSlot,
} from "./template-contract"
import { getProduct } from "./product-service"
import { assertAssetUsable } from "./asset-service"

/** 模板核心字段共享校验（collection/detail 路由 + 前端表单复用；合同交叉校验在服务层兜底） */
export const templateCoreInputSchema = z.object({
  industryPackId: z.string().trim().min(1, "行业包不能为空"),
  code: z.string().regex(/^[a-z0-9][a-z0-9-]*$/, "模板 code 只允许小写字母、数字与连字符"),
  name: z.string().trim().min(1, "模板名称不能为空").max(120),
  category: z.enum(TEMPLATE_CATEGORY_KEYS, "模板类别必须是 ugc_video/product_shot/ad_image/founder_ip"),
  objective: z.string().max(500).optional(),
  channels: templateChannelsSchema.optional(),
  aspectRatio: z.string().trim().max(16).optional(),
  durationSec: z.number().int().positive().max(600).optional(),
  coverAssetId: z.string().trim().min(1).nullable().optional(),
  contract: templateContractFieldsSchema,
})

export const createTemplateSchema = templateCoreInputSchema

export const updateTemplateSchema = templateCoreInputSchema
  .partial()
  .extend({ expectedVersion: z.number().int().positive().optional() })
  .refine((data) => Object.keys(data).length > 0, {
    message: "PATCH 必须至少提供一个待更新字段",
  })

export type CreateTemplateInput = z.infer<typeof createTemplateSchema>
export type UpdateTemplateInput = z.infer<typeof updateTemplateSchema>

export interface ListTemplatesOptions {
  includeArchived?: boolean
  category?: string
  packId?: string
  channel?: string
  status?: string
}

/** 合同解析：非法即 400（spec 必测「必填槽位缺失」入口） */
function parseContractOrThrow(input: unknown): TemplateContract {
  const parsed = templateContractSchema.safeParse(input)
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((issue) => `${issue.path.join(".") || "<root>"}: ${issue.message}`)
      .join("; ")
    throw new AppException("TEMPLATE_CONTRACT_INVALID", `模板合同校验失败：${issues}`, 400)
  }
  return parsed.data
}

/** 渠道词表校验：词表外渠道 400（spec 必测「非法渠道」入口） */
function validateChannelsOrThrow(channels: unknown): string[] {
  const parsed = templateChannelsSchema.safeParse(channels)
  if (!parsed.success) {
    throw new AppException(
      "TEMPLATE_CHANNELS_INVALID",
      `渠道校验失败：${parsed.error.issues.map((i) => i.message).join("; ")}`,
      400,
    )
  }
  return parsed.data
}

/** 封面 Asset 门禁：workspace 隔离 + 无授权硬门禁（spec 必测「无授权 Asset」入口） */
async function assertCoverAsset(workspaceId: string, coverAssetId: string): Promise<void> {
  const asset = await prisma.asset.findFirst({ where: { id: coverAssetId, workspaceId } })
  if (!asset) {
    throw new AppException("ASSET_NOT_FOUND", `封面 Asset 不存在或无权访问：${coverAssetId}`, 404)
  }
  await assertAssetUsable({ id: asset.id, licenseStatus: asset.licenseStatus, archivedAt: asset.archivedAt })
}

export async function listTemplates(workspaceId: string, options: ListTemplatesOptions = {}) {
  const where: Record<string, unknown> = { workspaceId }
  if (!options.includeArchived) where.archivedAt = null
  if (options.category) where.category = options.category
  if (options.packId) where.industryPackId = options.packId
  if (options.status) where.status = options.status
  if (options.channel) where.channels = { array_contains: options.channel }

  return prisma.creativeTemplate.findMany({
    where: where as Prisma.CreativeTemplateWhereInput,
    orderBy: { createdAt: "desc" },
  })
}

/** 浏览页 Pack 维度筛选供数：只返回 active 行（归档包不出现），全 workspace 共享系统行 */
export async function listIndustryPacks() {
  return prisma.industryPack.findMany({
    where: { status: "active" },
    orderBy: { createdAt: "asc" },
  })
}

export async function getTemplate(workspaceId: string, id: string) {
  const row = await prisma.creativeTemplate.findFirst({ where: { id, workspaceId } })
  if (!row) {
    throw new AppException("TEMPLATE_NOT_FOUND", `模板不存在或无权访问：${id}`, 404)
  }
  return row
}

export async function createTemplate(workspaceId: string, input: CreateTemplateInput) {
  const pack = await prisma.industryPack.findFirst({
    where: { id: input.industryPackId, status: "active" },
  })
  if (!pack) {
    throw new AppException("INDUSTRY_PACK_INVALID", `行业包不存在或已归档：${input.industryPackId}`, 400)
  }

  const dup = await prisma.creativeTemplate.findFirst({ where: { workspaceId, code: input.code } })
  if (dup) {
    throw new AppException("TEMPLATE_CODE_CONFLICT", `模板 code 已存在：${input.code}`, 409)
  }

  if (input.coverAssetId) {
    await assertCoverAsset(workspaceId, input.coverAssetId)
  }

  const contract = parseContractOrThrow(input.contract)
  const channels = validateChannelsOrThrow(input.channels ?? [])

  return prisma.creativeTemplate.create({
    data: {
      workspaceId,
      industryPackId: input.industryPackId,
      code: input.code,
      name: input.name,
      category: input.category,
      objective: input.objective,
      channels: channels as Prisma.InputJsonValue,
      aspectRatio: input.aspectRatio,
      durationSec: input.durationSec,
      coverAssetId: input.coverAssetId ?? null,
      requiredSlots: contract.requiredSlots as Prisma.InputJsonValue,
      optionalSlots: contract.optionalSlots as Prisma.InputJsonValue,
      outputContract: contract.outputContract as Prisma.InputJsonValue,
      policy: contract.policy as Prisma.InputJsonValue,
      status: "draft",
      version: 1,
    },
  })
}

export async function updateTemplate(workspaceId: string, id: string, input: UpdateTemplateInput) {
  const existing = await prisma.creativeTemplate.findFirst({ where: { id, workspaceId } })
  if (!existing) {
    throw new AppException("TEMPLATE_NOT_FOUND", `模板不存在或无权访问：${id}`, 404)
  }
  if (existing.archivedAt) {
    throw new AppException("TEMPLATE_ARCHIVED", `模板已归档，禁止编辑：${id}`, 409)
  }
  if (existing.status !== "draft") {
    throw new AppException(
      "TEMPLATE_LOCKED",
      `模板已发布，内容不可修改（如需变更请复制为新 draft）：${id}`,
      409,
    )
  }
  if (input.expectedVersion !== undefined && input.expectedVersion !== existing.version) {
    throw new AppException(
      "TEMPLATE_VERSION_CONFLICT",
      `模板版本冲突：当前版本 ${existing.version}，请求基于 ${input.expectedVersion}`,
      409,
    )
  }

  const data: Record<string, unknown> = { version: { increment: 1 } }
  if (input.industryPackId !== undefined) {
    const pack = await prisma.industryPack.findFirst({
      where: { id: input.industryPackId, status: "active" },
    })
    if (!pack) {
      throw new AppException("INDUSTRY_PACK_INVALID", `行业包不存在或已归档：${input.industryPackId}`, 400)
    }
    data.industryPackId = input.industryPackId
  }
  if (input.code !== undefined) data.code = input.code
  if (input.name !== undefined) data.name = input.name
  if (input.category !== undefined) data.category = input.category
  if (input.objective !== undefined) data.objective = input.objective
  if (input.channels !== undefined) data.channels = validateChannelsOrThrow(input.channels)
  if (input.aspectRatio !== undefined) data.aspectRatio = input.aspectRatio
  if (input.durationSec !== undefined) data.durationSec = input.durationSec
  if (input.coverAssetId !== undefined) {
    if (input.coverAssetId === null) {
      data.coverAssetId = null
    } else {
      await assertCoverAsset(workspaceId, input.coverAssetId)
      data.coverAssetId = input.coverAssetId
    }
  }
  if (input.contract !== undefined) {
    const contract = parseContractOrThrow(input.contract)
    data.requiredSlots = contract.requiredSlots as Prisma.InputJsonValue
    data.optionalSlots = contract.optionalSlots as Prisma.InputJsonValue
    data.outputContract = contract.outputContract as Prisma.InputJsonValue
    data.policy = contract.policy as Prisma.InputJsonValue
  }

  return prisma.creativeTemplate.update({ where: { id }, data })
}

/**
 * 发布：draft -> published。
 * 发布前对库内合同 JSON 做终校验（防外部篡改绕过服务层写入），
 * 版本随发布递增（spec：发布必须保留版本与审计记录）。
 */
export async function publishTemplate(workspaceId: string, id: string, expectedVersion?: number) {
  const existing = await prisma.creativeTemplate.findFirst({ where: { id, workspaceId } })
  if (!existing) {
    throw new AppException("TEMPLATE_NOT_FOUND", `模板不存在或无权访问：${id}`, 404)
  }
  if (existing.archivedAt) {
    throw new AppException("TEMPLATE_ARCHIVED", `模板已归档，禁止发布：${id}`, 409)
  }
  if (expectedVersion !== undefined && expectedVersion !== existing.version) {
    throw new AppException(
      "TEMPLATE_VERSION_CONFLICT",
      `模板版本冲突：当前版本 ${existing.version}，请求基于 ${expectedVersion}`,
      409,
    )
  }
  if (existing.status === "published") {
    throw new AppException("TEMPLATE_ALREADY_PUBLISHED", `模板已是发布状态：${id}`, 409)
  }

  parseContractOrThrow({
    requiredSlots: existing.requiredSlots,
    optionalSlots: existing.optionalSlots,
    outputContract: existing.outputContract,
    policy: existing.policy,
  })

  return prisma.creativeTemplate.update({
    where: { id },
    data: { status: "published", version: { increment: 1 } },
  })
}

/** 归档：软删除（写 archivedAt），幂等；归档行保留全部版本历史与审计链 */
export async function archiveTemplate(workspaceId: string, id: string) {
  const existing = await prisma.creativeTemplate.findFirst({ where: { id, workspaceId } })
  if (!existing) {
    throw new AppException("TEMPLATE_NOT_FOUND", `模板不存在或无权访问：${id}`, 404)
  }
  if (existing.archivedAt) {
    return existing
  }
  return prisma.creativeTemplate.update({ where: { id }, data: { archivedAt: new Date() } })
}

/** 合同无副作用校验（validate API / 前端表单实时提示用）：不落库、不抛错 */
export function validateTemplateContract(input: unknown): {
  valid: boolean
  issues: string[]
  contract?: TemplateContract
} {
  const parsed = templateContractSchema.safeParse(input)
  if (parsed.success) {
    return { valid: true, issues: [], contract: parsed.data }
  }
  return {
    valid: false,
    issues: parsed.error.issues.map(
      (issue) => `${issue.path.join(".") || "<root>"}: ${issue.message}`,
    ),
  }
}

/** 绑定校验的单槽位评估结果（UI 缺失槽位提示渲染用） */
export interface TemplateBindingSlot {
  key: string
  label: string
  status: "satisfied" | "missing" | "manual"
  source: "product" | "brandKit" | "manual"
  required: boolean
  reason?: string
}

/** 防御式解析 Json 列：可能被外部写成任意值（字符串/非字符串元素），按「无数据」处理而非抛错 */
function toTrimmedStringList(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value.filter((item): item is string => typeof item === "string" && item.trim().length > 0)
}

function trimmedText(value: unknown): string {
  return typeof value === "string" ? value.trim() : ""
}

/**
 * m2-8 槽位绑定校验（无副作用只读）：模板 × Product × BrandKit → 逐槽位满足性报告。
 *
 * 查询链短路顺序：模板（404/409/400）→ Product（404/409）→ BrandKit（404/409）→ 素材；
 * 自动槽缺失分档——required 缺失进 missingRequired（ready=false），
 * optional 缺失进 missingOptional（不影响 ready）；manual 槽由生成阶段人工补齐，永不阻塞。
 * 库内合同 JSON 与 publishTemplate 同一道防篡改门禁（parseContractOrThrow）。
 */
export async function validateTemplateBinding(workspaceId: string, templateId: string, productId: string) {
  const template = await getTemplate(workspaceId, templateId)
  if (template.archivedAt) {
    throw new AppException("TEMPLATE_ARCHIVED", `模板已归档，禁止校验：${templateId}`, 409)
  }
  const contract = parseContractOrThrow({
    requiredSlots: template.requiredSlots,
    optionalSlots: template.optionalSlots,
    outputContract: template.outputContract,
    policy: template.policy,
  })

  const productRow = await getProduct(workspaceId, productId)
  if (productRow.archivedAt) {
    throw new AppException("PRODUCT_ARCHIVED", `Product 已归档，禁止绑定校验：${productId}`, 409)
  }

  const brandKitRow = await prisma.brandKit.findFirst({
    where: { id: productRow.brandKitId, workspaceId },
  })
  if (!brandKitRow) {
    throw new AppException(
      "BRANDKIT_NOT_FOUND",
      `BrandKit 不存在或无权访问：${productRow.brandKitId}`,
      404,
    )
  }
  if (brandKitRow.archivedAt) {
    throw new AppException(
      "BRANDKIT_ARCHIVED",
      `BrandKit 已归档，禁止绑定校验：${productRow.brandKitId}`,
      409,
    )
  }

  const licensedAsset = await prisma.asset.findFirst({
    where: { workspaceId, productId, archivedAt: null, licenseStatus: "declared" },
  })

  const autoSources: Record<string, { source: "product" | "brandKit"; reason: string | null }> = {
    product_asset: {
      source: "product",
      reason: licensedAsset
        ? null
        : "未找到已授权素材（需挂在该 Product 下、未归档、licenseStatus=declared）",
    },
    product_benefit: {
      source: "product",
      reason: toTrimmedStringList(productRow.sellingPoints).length > 0 ? null : "Product.sellingPoints 为空",
    },
    target_audience: {
      source: "product",
      reason: toTrimmedStringList(productRow.targetUsers).length > 0 ? null : "Product.targetUsers 为空",
    },
    cta: { source: "product", reason: trimmedText(productRow.cta) ? null : "Product.cta 为空" },
    brand_voice: {
      source: "brandKit",
      reason: trimmedText(brandKitRow.toneOfVoice) ? null : "BrandKit.toneOfVoice 为空",
    },
    locale: {
      source: "brandKit",
      reason: trimmedText(brandKitRow.defaultLocale) ? null : "BrandKit.defaultLocale 为空",
    },
  }

  const slots: TemplateBindingSlot[] = []
  const missingRequired: string[] = []
  const missingOptional: string[] = []

  const evaluateSlot = (slot: TemplateSlot, required: boolean): void => {
    const auto = autoSources[slot.key]
    if (!auto) {
      slots.push({ key: slot.key, label: slot.label, status: "manual", source: "manual", required })
      return
    }
    if (auto.reason === null) {
      slots.push({ key: slot.key, label: slot.label, status: "satisfied", source: auto.source, required })
      return
    }
    slots.push({
      key: slot.key,
      label: slot.label,
      status: "missing",
      source: auto.source,
      required,
      reason: auto.reason,
    })
    if (required) missingRequired.push(slot.key)
    else missingOptional.push(slot.key)
  }

  for (const slot of contract.requiredSlots) {
    evaluateSlot(slot, true)
  }
  for (const slot of contract.optionalSlots) {
    evaluateSlot(slot, false)
  }

  return {
    template,
    product: { id: productRow.id, name: productRow.name, brandKitId: productRow.brandKitId },
    brandKit: { id: brandKitRow.id, name: brandKitRow.name },
    slots,
    missingRequired,
    missingOptional,
    ready: missingRequired.length === 0,
  }
}

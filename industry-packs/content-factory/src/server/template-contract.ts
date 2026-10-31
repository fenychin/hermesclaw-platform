import { z } from "zod"

/**
 * M2-A 模板合同 Zod 契约。
 *
 * 模板从「视觉封面」升级为「可执行创意合同」：requiredSlots / optionalSlots /
 * outputContract / policy 必须是结构化 JSON/YAML，禁止只存自由文本 Prompt。
 * 组织方式对齐 industry-packs/foreign-trade/src/growth-schemas.ts。
 */

/** Slot 九字段（spec Prompt 2 §3，集合冻结，扩展走 schema 版本演进） */
export const TEMPLATE_SLOT_KEYS = [
  "product_asset",
  "product_benefit",
  "target_audience",
  "hook",
  "cta",
  "brand_voice",
  "locale",
  "persona",
  "reference_style",
] as const

export type TemplateSlotKey = (typeof TEMPLATE_SLOT_KEYS)[number]

/** 模板类别（spec Prompt 2 §2） */
export const TEMPLATE_CATEGORY_KEYS = ["ugc_video", "product_shot", "ad_image", "founder_ip"] as const

export type TemplateCategory = (typeof TEMPLATE_CATEGORY_KEYS)[number]

/**
 * 模板投放渠道词表（M2-A，spec 必测「非法渠道」）：
 * B2B 平台（alibaba / made-in-china / website）、社交内容（linkedin / tiktok / instagram / youtube）、
 * 效果广告（meta_ads / google_ads）、独立站（shopify）。
 * 冻结为枚举校验，词表外渠道拒绝入库；扩展走 schema 版本演进。
 */
export const TEMPLATE_CHANNEL_KEYS = [
  "alibaba",
  "made-in-china",
  "website",
  "linkedin",
  "tiktok",
  "instagram",
  "youtube",
  "meta_ads",
  "google_ads",
  "shopify",
] as const

export type TemplateChannelKey = (typeof TEMPLATE_CHANNEL_KEYS)[number]

export const templateChannelsSchema = z
  .array(z.enum(TEMPLATE_CHANNEL_KEYS, "渠道必须是词表内值（如 alibaba/tiktok/meta_ads），禁止自由文本渠道"))
  .max(10)

/** 槽位定义：出现在 requiredSlots / optionalSlots 数组中的条目 */
export const templateSlotSchema = z.object({
  key: z.enum(TEMPLATE_SLOT_KEYS, "槽位 key 必须是九字段之一，禁止自由文本 Prompt 槽位"),
  label: z.string().trim().min(1, "槽位 label 不能为空").max(120),
  description: z.string().max(500).optional(),
})

export type TemplateSlot = z.infer<typeof templateSlotSchema>

/** 输出规格：交付物清单 + 可选分辨率 / 字幕要求 */
export const templateOutputContractSchema = z.object({
  deliverables: z
    .array(z.string().trim().min(1).max(64))
    .min(1, "输出规格：至少声明一种交付物（如 video_mp4 / image_jpg）")
    .max(10),
  resolution: z.string().trim().max(32).optional(),
  subtitle: z.enum(["none", "optional", "required"]).optional(),
})

export type TemplateOutputContract = z.infer<typeof templateOutputContractSchema>

/**
 * M6 外贸合规基线（spec Prompt 8 正文①）：禁止虚构声明类型清单。
 * additive 可选块——缺省不校验（向后兼容 M2-A 既有模板）；
 * 一旦声明，prohibitedFabrications 至少 1 项。
 */
export const templateComplianceSchema = z.object({
  prohibitedFabrications: z
    .array(z.string().trim().min(1, "禁止虚构项不能为空字符串").max(120))
    .min(1, "合规基线：prohibitedFabrications 至少声明一项禁止虚构的声明类型")
    .max(10),
  notes: z.string().max(2000).optional(),
})

export type TemplateCompliance = z.infer<typeof templateComplianceSchema>

/**
 * 合规 policy 三基线（spec Prompt 2 限制第 4 条，与 R4 对齐）：
 * ①版权——不复刻参考内容画面/人物/品牌/音乐；②品牌露出规则；③人工审批。
 * M6 追加可选第 4 基线：compliance（禁止虚构声明清单，spec Prompt 8 正文①）。
 */
export const templatePolicySchema = z.object({
  copyright: z.object({
    noReferenceReplication: z.literal(true, "版权基线：noReferenceReplication 必须为 true，不可关闭"),
    notes: z.string().max(2000).optional(),
  }),
  brandPresence: z
    .record(z.string().min(1).max(64), z.boolean())
    .refine((rules) => Object.keys(rules).length >= 1, {
      message: "品牌露出基线：至少声明一条品牌露出规则（如 product_logo_visible）",
    }),
  humanReviewRequired: z.literal(true, "人工审批基线：humanReviewRequired 必须为 true（与 R4 对齐）"),
  compliance: templateComplianceSchema.optional(),
})

export type TemplatePolicy = z.infer<typeof templatePolicySchema>

/** 合同四列字段 schema（无交叉校验，供 templatePackFileSchema 等上层复用 shape） */
export const templateContractFieldsSchema = z.object({
  requiredSlots: z
    .array(templateSlotSchema)
    .min(1, "模板合同：至少声明一个必填槽位（requiredSlots 不能为空）")
    .max(12),
  optionalSlots: z.array(templateSlotSchema).max(12).default([]),
  outputContract: templateOutputContractSchema,
  policy: templatePolicySchema,
})

/** 槽位交叉校验：required 内 key 唯一、required 与 optional 不重叠 */
export function refineSlotCrossValidity<
  T extends { requiredSlots: { key: TemplateSlotKey }[]; optionalSlots: { key: TemplateSlotKey }[] },
>(data: T, ctx: { addIssue: (issue: { code: "custom"; message: string }) => void }): void {
  const seen = new Set<TemplateSlotKey>()
  for (const slot of data.requiredSlots) {
    if (seen.has(slot.key)) {
      ctx.addIssue({
        code: "custom",
        message: `requiredSlots 内槽位 key 重复：${slot.key}`,
      })
    }
    seen.add(slot.key)
  }
  for (const slot of data.optionalSlots) {
    if (seen.has(slot.key)) {
      ctx.addIssue({
        code: "custom",
        message: `槽位 ${slot.key} 不能同时出现在 requiredSlots 与 optionalSlots`,
      })
    }
  }
}

/** 模板合同聚合：四个 JSON 列（requiredSlots/optionalSlots/outputContract/policy）的联合校验 */
export const templateContractSchema = templateContractFieldsSchema.superRefine((data, ctx) => {
  refineSlotCrossValidity(data, ctx)
})

export type TemplateContract = z.infer<typeof templateContractSchema>

/** 模板合同 JSON 列（Prisma Json 透传前）的统一解析入口：非法模板拒绝入库 */
export function parseTemplateContract(input: unknown): TemplateContract {
  return templateContractSchema.parse(input)
}

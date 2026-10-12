// @vitest-environment node
import { describe, it, expect } from "vitest"
import {
  TEMPLATE_SLOT_KEYS,
  TEMPLATE_CATEGORY_KEYS,
  templateContractSchema,
} from "../template-contract"

const VALID_CONTRACT = {
  requiredSlots: [
    { key: "product_asset", label: "产品素材" },
    { key: "hook", label: "开场钩子" },
  ],
  optionalSlots: [{ key: "reference_style", label: "参考风格" }],
  outputContract: {
    deliverables: ["video_mp4"],
    resolution: "1080x1920",
    subtitle: "required",
  },
  policy: {
    copyright: { noReferenceReplication: true },
    brandPresence: { product_logo_visible: true },
    humanReviewRequired: true,
  },
}

describe("templateContractSchema（M2-A 模板合同 Zod 契约）", () => {
  describe("契约冻结", () => {
    it("Slot 九字段集合与顺序冻结（product_asset/persona/reference_style 等九项）", () => {
      expect(TEMPLATE_SLOT_KEYS).toEqual([
        "product_asset",
        "product_benefit",
        "target_audience",
        "hook",
        "cta",
        "brand_voice",
        "locale",
        "persona",
        "reference_style",
      ])
    })

    it("模板类别四值冻结（spec Prompt 2 §2）", () => {
      expect(TEMPLATE_CATEGORY_KEYS).toEqual(["ugc_video", "product_shot", "ad_image", "founder_ip"])
    })
  })

  describe("完整合同往返", () => {
    it("最小合法合同通过，optionalSlots 省略时兜底为空数组", () => {
      const { requiredSlots, outputContract, policy } = VALID_CONTRACT
      const parsed = templateContractSchema.parse({
        requiredSlots,
        outputContract,
        policy,
      })

      expect(parsed.optionalSlots).toEqual([])
      expect(parsed.requiredSlots).toHaveLength(2)
      expect(parsed.policy.humanReviewRequired).toBe(true)
    })

    it("九字段全部声明为必填槽位时通过（完整覆盖用例）", () => {
      const parsed = templateContractSchema.parse({
        requiredSlots: TEMPLATE_SLOT_KEYS.map((key) => ({
          key,
          label: `槽位-${key}`,
          description: `${key} 的填写说明`,
        })),
        optionalSlots: [],
        outputContract: { deliverables: ["video_mp4", "image_jpg"] },
        policy: VALID_CONTRACT.policy,
      })

      expect(parsed.requiredSlots).toHaveLength(9)
    })
  })

  describe("空/缺失拒绝", () => {
    it("requiredSlots 为空数组必须拒绝（模板没有必填槽位就没有合同意义）", () => {
      const result = templateContractSchema.safeParse({
        ...VALID_CONTRACT,
        requiredSlots: [],
      })
      expect(result.success).toBe(false)
    })

    it("缺 outputContract 必须拒绝（输出规格不可省略）", () => {
      const { outputContract: _omit, ...rest } = VALID_CONTRACT
      expect(templateContractSchema.safeParse(rest).success).toBe(false)
    })

    it("缺 policy 必须拒绝（合规三基线不可省略）", () => {
      const { policy: _omit, ...rest } = VALID_CONTRACT
      expect(templateContractSchema.safeParse(rest).success).toBe(false)
    })

    it("outputContract.deliverables 为空必须拒绝（至少声明一种交付物）", () => {
      const result = templateContractSchema.safeParse({
        ...VALID_CONTRACT,
        outputContract: { deliverables: [] },
      })
      expect(result.success).toBe(false)
    })
  })

  describe("policy 三基线强制（与 R4 对齐）", () => {
    it("缺 copyright 基线必须拒绝", () => {
      const result = templateContractSchema.safeParse({
        ...VALID_CONTRACT,
        policy: {
          brandPresence: { product_logo_visible: true },
          humanReviewRequired: true,
        },
      })
      expect(result.success).toBe(false)
    })

    it("noReferenceReplication=false 必须拒绝（版权基线不可关闭）", () => {
      const result = templateContractSchema.safeParse({
        ...VALID_CONTRACT,
        policy: {
          ...VALID_CONTRACT.policy,
          copyright: { noReferenceReplication: false },
        },
      })
      expect(result.success).toBe(false)
    })

    it("brandPresence 为空对象必须拒绝（至少声明一条品牌露出规则）", () => {
      const result = templateContractSchema.safeParse({
        ...VALID_CONTRACT,
        policy: {
          ...VALID_CONTRACT.policy,
          brandPresence: {},
        },
      })
      expect(result.success).toBe(false)
    })

    it("humanReviewRequired=false 必须拒绝（人工审批基线不可关闭）", () => {
      const result = templateContractSchema.safeParse({
        ...VALID_CONTRACT,
        policy: {
          ...VALID_CONTRACT.policy,
          humanReviewRequired: false,
        },
      })
      expect(result.success).toBe(false)
    })
  })

  describe("非法槽位类型", () => {
    it("key 不在九字段集合必须拒绝（禁止自由文本 Prompt 槽位）", () => {
      const result = templateContractSchema.safeParse({
        ...VALID_CONTRACT,
        requiredSlots: [{ key: "free_text_prompt", label: "自由 Prompt" }],
      })
      expect(result.success).toBe(false)
    })

    it("required 与 optional 同 key 重叠必须拒绝", () => {
      const result = templateContractSchema.safeParse({
        ...VALID_CONTRACT,
        optionalSlots: [{ key: "hook", label: "开场钩子" }],
      })
      expect(result.success).toBe(false)
    })

    it("requiredSlots 内重复 key 必须拒绝", () => {
      const result = templateContractSchema.safeParse({
        ...VALID_CONTRACT,
        requiredSlots: [
          { key: "hook", label: "开场钩子" },
          { key: "hook", label: "第二个钩子" },
        ],
      })
      expect(result.success).toBe(false)
    })

    it("槽位 label 为空必须拒绝", () => {
      const result = templateContractSchema.safeParse({
        ...VALID_CONTRACT,
        requiredSlots: [{ key: "hook", label: "  " }],
      })
      expect(result.success).toBe(false)
    })
  })

  describe("policy.compliance 外贸合规五禁基线（M6 additive 可选块，Prompt 8 正文①）", () => {
    const COMPLIANCE_BASELINE = {
      prohibitedFabrications: [
        "认证资质（ISO/CE/FDA 等未持有的认证）",
        "客户案例与合作伙伴背书",
        "产能数据",
        "物流时效承诺",
        "产品功效与检测数据",
      ],
      notes: "外贸合规五禁：具体数据必须来自事实槽位或 BrandKit.complianceNotes。",
    }

    it("合法五禁块 parse 通过且字段往返保真", () => {
      const parsed = templateContractSchema.parse({
        ...VALID_CONTRACT,
        policy: { ...VALID_CONTRACT.policy, compliance: COMPLIANCE_BASELINE },
      })
      expect(parsed.policy.compliance).toEqual(COMPLIANCE_BASELINE)
    })

    it("无 compliance 块的既有合同仍通过（additive 向后兼容，缺省不校验）", () => {
      const parsed = templateContractSchema.parse(VALID_CONTRACT)
      expect(parsed.policy.compliance).toBeUndefined()
    })

    it("prohibitedFabrications 为空数组必须拒绝（至少声明一项禁止虚构类型）", () => {
      const result = templateContractSchema.safeParse({
        ...VALID_CONTRACT,
        policy: {
          ...VALID_CONTRACT.policy,
          compliance: { ...COMPLIANCE_BASELINE, prohibitedFabrications: [] },
        },
      })
      expect(result.success).toBe(false)
    })

    it("prohibitedFabrications 超 10 项必须拒绝", () => {
      const result = templateContractSchema.safeParse({
        ...VALID_CONTRACT,
        policy: {
          ...VALID_CONTRACT.policy,
          compliance: {
            prohibitedFabrications: Array.from({ length: 11 }, (_, i) => `禁止虚构项-${i + 1}`),
          },
        },
      })
      expect(result.success).toBe(false)
    })

    it("prohibitedFabrications 含空白项必须拒绝", () => {
      const result = templateContractSchema.safeParse({
        ...VALID_CONTRACT,
        policy: {
          ...VALID_CONTRACT.policy,
          compliance: { ...COMPLIANCE_BASELINE, prohibitedFabrications: ["认证资质", "   "] },
        },
      })
      expect(result.success).toBe(false)
    })

    it("notes 超 2000 字符必须拒绝", () => {
      const result = templateContractSchema.safeParse({
        ...VALID_CONTRACT,
        policy: {
          ...VALID_CONTRACT.policy,
          compliance: { ...COMPLIANCE_BASELINE, notes: "x".repeat(2001) },
        },
      })
      expect(result.success).toBe(false)
    })
  })
})

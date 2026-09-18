// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from "vitest"
import { prisma } from "@/lib/prisma"
import {
  createTemplate,
  updateTemplate,
  publishTemplate,
  archiveTemplate,
  listTemplates,
  getTemplate,
  listIndustryPacks,
  validateTemplateBinding,
} from "../template-service"
import { AppException } from "@/lib/server/exceptions"

vi.mock("@/lib/prisma", () => ({
  prisma: {
    industryPack: { findFirst: vi.fn(), findMany: vi.fn() },
    creativeTemplate: {
      findFirst: vi.fn(),
      findMany: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
    },
    asset: { findFirst: vi.fn() },
    product: { findFirst: vi.fn() },
    brandKit: { findFirst: vi.fn() },
  },
}))

const industryPack = vi.mocked(prisma.industryPack, true)
const creativeTemplate = vi.mocked(prisma.creativeTemplate, true)
const asset = vi.mocked(prisma.asset, true)
const product = vi.mocked(prisma.product, true)
const brandKit = vi.mocked(prisma.brandKit, true)

const PACK_ROW = {
  id: "pack-1",
  code: "foreign-trade",
  name: "外贸增长包",
  description: null,
  targetIndustry: "foreign-trade",
  status: "active",
  version: "1.0.0",
  createdAt: new Date("2026-09-16T00:00:00Z"),
  updatedAt: new Date("2026-09-16T00:00:00Z"),
}

const VALID_CONTRACT = {
  requiredSlots: [
    { key: "product_asset", label: "产品素材" },
    { key: "hook", label: "开场钩子" },
  ],
  optionalSlots: [{ key: "reference_style", label: "参考风格" }],
  outputContract: { deliverables: ["video_mp4"], resolution: "1080x1920" },
  policy: {
    copyright: { noReferenceReplication: true, notes: "禁止复刻参考素材" },
    brandPresence: { product_logo_visible: true },
    humanReviewRequired: true,
  },
}

const CREATE_INPUT = {
  industryPackId: "pack-1",
  code: "ws-ugc-hook-01",
  name: "工作区自定义 UGC 模板",
  category: "ugc_video",
  channels: ["tiktok", "instagram"],
  contract: VALID_CONTRACT,
}

const DRAFT_ROW = {
  id: "ct-1",
  workspaceId: "ws-test-123",
  industryPackId: "pack-1",
  code: "ws-ugc-hook-01",
  name: "工作区自定义 UGC 模板",
  category: "ugc_video",
  objective: null,
  channels: ["tiktok", "instagram"],
  aspectRatio: null,
  durationSec: null,
  coverAssetId: null,
  requiredSlots: VALID_CONTRACT.requiredSlots,
  optionalSlots: VALID_CONTRACT.optionalSlots,
  outputContract: VALID_CONTRACT.outputContract,
  policy: VALID_CONTRACT.policy,
  version: 1,
  status: "draft",
  isSystemTemplate: false,
  archivedAt: null,
  createdAt: new Date("2026-09-16T00:00:00Z"),
  updatedAt: new Date("2026-09-16T00:00:00Z"),
}

const ASSET_ROW = {
  id: "as-1",
  workspaceId: "ws-test-123",
  fileName: "cover.png",
  licenseStatus: "declared",
  archivedAt: null,
}

const PRODUCT_ROW = {
  id: "prod-1",
  workspaceId: "ws-test-123",
  brandKitId: "bk-1",
  name: "便携咖啡机",
  sellingPoints: ["3 秒出热水", "一键自清洗"],
  targetUsers: ["差旅办公人群"],
  cta: "点击下单立减 50 元",
  archivedAt: null,
}

const BRANDKIT_ROW = {
  id: "bk-1",
  workspaceId: "ws-test-123",
  name: "Orrix 外贸品牌包",
  toneOfVoice: "专业、可信、克制",
  defaultLocale: "en-US",
  archivedAt: null,
}

/** 绑定校验专用模板行：7 个必填（6 自动源 + 1 manual）+ 1 可选 manual */
const BINDING_TEMPLATE_ROW = {
  ...DRAFT_ROW,
  requiredSlots: [
    { key: "product_asset", label: "产品素材" },
    { key: "product_benefit", label: "产品卖点" },
    { key: "target_audience", label: "目标人群" },
    { key: "cta", label: "行动号召" },
    { key: "brand_voice", label: "品牌语调" },
    { key: "locale", label: "语言市场" },
    { key: "hook", label: "开场钩子" },
  ],
  optionalSlots: [{ key: "reference_style", label: "参考风格" }],
}

describe("template-service（M2-A 创意模板服务层）", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    industryPack.findFirst.mockResolvedValue(PACK_ROW as never)
    creativeTemplate.findFirst.mockResolvedValue(null as never)
    asset.findFirst.mockResolvedValue(ASSET_ROW as never)
    product.findFirst.mockResolvedValue(PRODUCT_ROW as never)
    brandKit.findFirst.mockResolvedValue(BRANDKIT_ROW as never)
  })

  describe("createTemplate", () => {
    it("合法创建：合同四列结构化落库，status=draft、version=1、workspaceId 绑定", async () => {
      creativeTemplate.findFirst.mockResolvedValue(null)
      creativeTemplate.create.mockResolvedValue(DRAFT_ROW as never)

      const row = await createTemplate("ws-test-123", CREATE_INPUT)

      expect(creativeTemplate.create).toHaveBeenCalledTimes(1)
      const data = creativeTemplate.create.mock.calls[0][0].data
      expect(data.workspaceId).toBe("ws-test-123")
      expect(data.industryPackId).toBe("pack-1")
      expect(data.status).toBe("draft")
      expect(data.version).toBe(1)
      expect(data.requiredSlots).toEqual(VALID_CONTRACT.requiredSlots)
      expect(data.optionalSlots).toEqual(VALID_CONTRACT.optionalSlots)
      expect(data.outputContract).toEqual(VALID_CONTRACT.outputContract)
      expect(data.policy).toEqual(VALID_CONTRACT.policy)
      expect(data.channels).toEqual(["tiktok", "instagram"])
      expect(row).toEqual(DRAFT_ROW)
    })

    it("必填槽位缺失（requiredSlots 空数组）→ 400，拒绝入库", async () => {
      await expect(
        createTemplate("ws-test-123", {
          ...CREATE_INPUT,
          contract: { ...VALID_CONTRACT, requiredSlots: [] },
        }),
      ).rejects.toMatchObject({ httpStatus: 400 })
      expect(creativeTemplate.create).not.toHaveBeenCalled()
    })

    it("非法槽位 key（自由文本 Prompt 槽位）→ 400", async () => {
      await expect(
        createTemplate("ws-test-123", {
          ...CREATE_INPUT,
          contract: {
            ...VALID_CONTRACT,
            requiredSlots: [{ key: "自定义提示词" as never, label: "自由槽位" }],
          },
        }),
      ).rejects.toMatchObject({ httpStatus: 400 })
      expect(creativeTemplate.create).not.toHaveBeenCalled()
    })

    it("非法渠道（词表外 wechat_moments）→ 400，拒绝入库", async () => {
      await expect(
        createTemplate("ws-test-123", {
          ...CREATE_INPUT,
          channels: ["tiktok", "wechat_moments"],
        }),
      ).rejects.toMatchObject({ httpStatus: 400 })
      expect(creativeTemplate.create).not.toHaveBeenCalled()
    })

    it("行业包不存在 → 400", async () => {
      industryPack.findFirst.mockResolvedValue(null)

      await expect(createTemplate("ws-test-123", CREATE_INPUT)).rejects.toMatchObject({
        httpStatus: 400,
      })
      expect(creativeTemplate.create).not.toHaveBeenCalled()
    })

    it("行业包已归档（status=archived）→ 400（where status=active 对 archived 行无命中）", async () => {
      industryPack.findFirst.mockResolvedValue(null)

      await expect(createTemplate("ws-test-123", CREATE_INPUT)).rejects.toMatchObject({
        httpStatus: 400,
      })
    })

    it("同 workspace 下 code 重复 → 409", async () => {
      creativeTemplate.findFirst.mockResolvedValue(DRAFT_ROW as never)

      await expect(createTemplate("ws-test-123", CREATE_INPUT)).rejects.toMatchObject({
        httpStatus: 409,
      })
      expect(creativeTemplate.create).not.toHaveBeenCalled()
    })

    it("coverAssetId 资产不存在（跨 workspace 不可见）→ 404", async () => {
      asset.findFirst.mockResolvedValue(null)

      await expect(
        createTemplate("ws-test-123", { ...CREATE_INPUT, coverAssetId: "as-404" }),
      ).rejects.toMatchObject({ httpStatus: 404 })
      expect(creativeTemplate.create).not.toHaveBeenCalled()
    })

    it("coverAssetId 无授权（licenseStatus=undecided）→ 400，拒绝入库", async () => {
      asset.findFirst.mockResolvedValue({ ...ASSET_ROW, licenseStatus: "undecided" } as never)

      await expect(
        createTemplate("ws-test-123", { ...CREATE_INPUT, coverAssetId: "as-1" }),
      ).rejects.toMatchObject({ httpStatus: 400 })
      expect(creativeTemplate.create).not.toHaveBeenCalled()
    })

    it("coverAssetId 已归档 → 400，拒绝入库", async () => {
      asset.findFirst.mockResolvedValue({ ...ASSET_ROW, archivedAt: new Date() } as never)

      await expect(
        createTemplate("ws-test-123", { ...CREATE_INPUT, coverAssetId: "as-1" }),
      ).rejects.toMatchObject({ httpStatus: 400 })
      expect(creativeTemplate.create).not.toHaveBeenCalled()
    })

    it("coverAssetId 授权合法（declared）→ 通过校验并落库", async () => {
      creativeTemplate.findFirst.mockResolvedValue(null)
      asset.findFirst.mockResolvedValue(ASSET_ROW as never)
      creativeTemplate.create.mockResolvedValue(DRAFT_ROW as never)

      await createTemplate("ws-test-123", { ...CREATE_INPUT, coverAssetId: "as-1" })

      const data = creativeTemplate.create.mock.calls[0][0].data
      expect(data.coverAssetId).toBe("as-1")
    })
  })

  describe("updateTemplate", () => {
    it("draft 更新 + expectedVersion 匹配 → version 乐观递增", async () => {
      creativeTemplate.findFirst.mockResolvedValue(DRAFT_ROW as never)
      creativeTemplate.update.mockResolvedValue({ ...DRAFT_ROW, version: 2, name: "新名字" } as never)

      const row = await updateTemplate("ws-test-123", "ct-1", {
        name: "新名字",
        expectedVersion: 1,
      })

      expect(creativeTemplate.update).toHaveBeenCalledWith({
        where: { id: "ct-1" },
        data: expect.objectContaining({ name: "新名字", version: { increment: 1 } }),
      })
      expect(row.version).toBe(2)
    })

    it("错误模板版本（expectedVersion 不匹配）→ 409 冲突，不产生写操作", async () => {
      creativeTemplate.findFirst.mockResolvedValue(DRAFT_ROW as never)

      await expect(
        updateTemplate("ws-test-123", "ct-1", { name: "x", expectedVersion: 99 }),
      ).rejects.toMatchObject({ httpStatus: 409 })
      expect(creativeTemplate.update).not.toHaveBeenCalled()
    })

    it("published 模板禁止编辑 → 409（published 后内容不可修改）", async () => {
      creativeTemplate.findFirst.mockResolvedValue({ ...DRAFT_ROW, status: "published" } as never)

      await expect(
        updateTemplate("ws-test-123", "ct-1", { name: "x" }),
      ).rejects.toMatchObject({ httpStatus: 409 })
      expect(creativeTemplate.update).not.toHaveBeenCalled()
    })

    it("更新时合同非法（缺槽位）→ 400", async () => {
      creativeTemplate.findFirst.mockResolvedValue(DRAFT_ROW as never)

      await expect(
        updateTemplate("ws-test-123", "ct-1", {
          contract: { ...VALID_CONTRACT, requiredSlots: [] },
        }),
      ).rejects.toMatchObject({ httpStatus: 400 })
      expect(creativeTemplate.update).not.toHaveBeenCalled()
    })

    it("更新时渠道非法 → 400", async () => {
      creativeTemplate.findFirst.mockResolvedValue(DRAFT_ROW as never)

      await expect(
        updateTemplate("ws-test-123", "ct-1", { channels: ["bogus_channel"] }),
      ).rejects.toMatchObject({ httpStatus: 400 })
      expect(creativeTemplate.update).not.toHaveBeenCalled()
    })

    it("不存在或跨 workspace → 404", async () => {
      creativeTemplate.findFirst.mockResolvedValue(null)

      await expect(updateTemplate("ws-test-123", "ct-x", { name: "x" })).rejects.toMatchObject({
        httpStatus: 404,
      })
    })
  })

  describe("publishTemplate（状态机 draft → published）", () => {
    it("draft + 合同终校验通过 → published，版本递增", async () => {
      creativeTemplate.findFirst.mockResolvedValue(DRAFT_ROW as never)
      creativeTemplate.update.mockResolvedValue({ ...DRAFT_ROW, status: "published", version: 2 } as never)

      const row = await publishTemplate("ws-test-123", "ct-1")

      expect(creativeTemplate.update).toHaveBeenCalledWith({
        where: { id: "ct-1" },
        data: { status: "published", version: { increment: 1 } },
      })
      expect(row.status).toBe("published")
    })

    it("错误模板版本（expectedVersion 不匹配）→ 409", async () => {
      creativeTemplate.findFirst.mockResolvedValue(DRAFT_ROW as never)

      await expect(publishTemplate("ws-test-123", "ct-1", 99)).rejects.toMatchObject({
        httpStatus: 409,
      })
      expect(creativeTemplate.update).not.toHaveBeenCalled()
    })

    it("重复发布（已 published）→ 409", async () => {
      creativeTemplate.findFirst.mockResolvedValue({ ...DRAFT_ROW, status: "published" } as never)

      await expect(publishTemplate("ws-test-123", "ct-1")).rejects.toMatchObject({
        httpStatus: 409,
      })
      expect(creativeTemplate.update).not.toHaveBeenCalled()
    })

    it("发布前合同终校验：库内 JSON 被篡改（requiredSlots 清空）→ 400 拒绝发布", async () => {
      creativeTemplate.findFirst.mockResolvedValue({
        ...DRAFT_ROW,
        requiredSlots: [],
      } as never)

      await expect(publishTemplate("ws-test-123", "ct-1")).rejects.toMatchObject({
        httpStatus: 400,
      })
      expect(creativeTemplate.update).not.toHaveBeenCalled()
    })

    it("已归档模板禁止发布 → 409", async () => {
      creativeTemplate.findFirst.mockResolvedValue({ ...DRAFT_ROW, archivedAt: new Date() } as never)

      await expect(publishTemplate("ws-test-123", "ct-1")).rejects.toMatchObject({
        httpStatus: 409,
      })
    })
  })

  describe("archiveTemplate（软删除）", () => {
    it("归档 = 写 archivedAt，绝不物理删除", async () => {
      creativeTemplate.findFirst.mockResolvedValue(DRAFT_ROW as never)
      creativeTemplate.update.mockResolvedValue({ ...DRAFT_ROW, archivedAt: new Date() } as never)

      await archiveTemplate("ws-test-123", "ct-1")

      expect(creativeTemplate.update).toHaveBeenCalledWith({
        where: { id: "ct-1" },
        data: { archivedAt: expect.any(Date) },
      })
      expect(creativeTemplate.delete).not.toHaveBeenCalled()
    })

    it("重复归档幂等：不产生第二次写操作", async () => {
      const archivedRow = { ...DRAFT_ROW, archivedAt: new Date("2026-09-16T01:00:00Z") }
      creativeTemplate.findFirst.mockResolvedValue(archivedRow as never)

      const row = await archiveTemplate("ws-test-123", "ct-1")

      expect(creativeTemplate.update).not.toHaveBeenCalled()
      expect(row).toEqual(archivedRow)
    })
  })

  describe("listTemplates", () => {
    it("默认只返回未归档行，强制 workspaceId 隔离", async () => {
      creativeTemplate.findMany.mockResolvedValue([DRAFT_ROW] as never)

      await listTemplates("ws-test-123")

      expect(creativeTemplate.findMany).toHaveBeenCalledWith({
        where: { workspaceId: "ws-test-123", archivedAt: null },
        orderBy: { createdAt: "desc" },
      })
    })

    it("渠道筛选走 Json array_contains，类别/Pack/状态组合叠加", async () => {
      creativeTemplate.findMany.mockResolvedValue([] as never)

      await listTemplates("ws-test-123", {
        channel: "tiktok",
        category: "ugc_video",
        packId: "pack-1",
        status: "published",
      })

      expect(creativeTemplate.findMany).toHaveBeenCalledWith({
        where: {
          workspaceId: "ws-test-123",
          archivedAt: null,
          channels: { array_contains: "tiktok" },
          category: "ugc_video",
          industryPackId: "pack-1",
          status: "published",
        },
        orderBy: { createdAt: "desc" },
      })
    })
  })

  describe("getTemplate", () => {
    it("id + workspaceId 双条件隔离，命中透传", async () => {
      creativeTemplate.findFirst.mockResolvedValue(DRAFT_ROW as never)

      const row = await getTemplate("ws-test-123", "ct-1")

      expect(creativeTemplate.findFirst).toHaveBeenCalledWith({
        where: { id: "ct-1", workspaceId: "ws-test-123" },
      })
      expect(row).toEqual(DRAFT_ROW)
    })

    it("跨 workspace 不可见 → 404", async () => {
      creativeTemplate.findFirst.mockResolvedValue(null)

      await expect(getTemplate("ws-other", "ct-1")).rejects.toBeInstanceOf(AppException)
      await expect(getTemplate("ws-other", "ct-1")).rejects.toMatchObject({ httpStatus: 404 })
    })
  })

  describe("listIndustryPacks（浏览页 Pack 维度筛选供数）", () => {
    it("只返回 active 行，按 createdAt 升序，透传完整行", async () => {
      industryPack.findMany.mockResolvedValue([PACK_ROW] as never)

      const rows = await listIndustryPacks()

      expect(industryPack.findMany).toHaveBeenCalledWith({
        where: { status: "active" },
        orderBy: { createdAt: "asc" },
      })
      expect(rows).toEqual([PACK_ROW])
    })
  })

  describe("validateTemplateBinding（m2-8 槽位绑定校验）", () => {
    it("全满足 → ready=true：自动槽 satisfied、manual 槽不阻塞，查询条件逐层正确", async () => {
      creativeTemplate.findFirst.mockResolvedValue(BINDING_TEMPLATE_ROW as never)

      const report = await validateTemplateBinding("ws-test-123", "ct-1", "prod-1")

      expect(creativeTemplate.findFirst).toHaveBeenCalledWith({
        where: { id: "ct-1", workspaceId: "ws-test-123" },
      })
      expect(product.findFirst).toHaveBeenCalledWith({
        where: { id: "prod-1", workspaceId: "ws-test-123" },
      })
      expect(brandKit.findFirst).toHaveBeenCalledWith({
        where: { id: "bk-1", workspaceId: "ws-test-123" },
      })
      expect(asset.findFirst).toHaveBeenCalledWith({
        where: {
          workspaceId: "ws-test-123",
          productId: "prod-1",
          archivedAt: null,
          licenseStatus: "declared",
        },
      })
      expect(report.ready).toBe(true)
      expect(report.missingRequired).toEqual([])
      expect(report.missingOptional).toEqual([])
      expect(report.template).toMatchObject({
        id: "ct-1",
        code: "ws-ugc-hook-01",
        category: "ugc_video",
      })
      expect(report.product).toEqual({ id: "prod-1", name: "便携咖啡机", brandKitId: "bk-1" })
      expect(report.brandKit).toEqual({ id: "bk-1", name: "Orrix 外贸品牌包" })

      const byKey = new Map(report.slots.map((s) => [s.key, s]))
      expect(byKey.get("product_asset")).toMatchObject({
        status: "satisfied",
        source: "product",
        required: true,
      })
      expect(byKey.get("product_benefit")).toMatchObject({
        status: "satisfied",
        source: "product",
        required: true,
      })
      expect(byKey.get("target_audience")).toMatchObject({
        status: "satisfied",
        source: "product",
        required: true,
      })
      expect(byKey.get("cta")).toMatchObject({
        status: "satisfied",
        source: "product",
        required: true,
      })
      expect(byKey.get("brand_voice")).toMatchObject({
        status: "satisfied",
        source: "brandKit",
        required: true,
      })
      expect(byKey.get("locale")).toMatchObject({
        status: "satisfied",
        source: "brandKit",
        required: true,
      })
      expect(byKey.get("hook")).toMatchObject({
        status: "manual",
        source: "manual",
        required: true,
      })
      expect(byKey.get("reference_style")).toMatchObject({
        status: "manual",
        source: "manual",
        required: false,
      })
    })

    it("无已授权素材 → product_asset=missing 进 missingRequired，ready=false", async () => {
      creativeTemplate.findFirst.mockResolvedValue(BINDING_TEMPLATE_ROW as never)
      asset.findFirst.mockResolvedValue(null)

      const report = await validateTemplateBinding("ws-test-123", "ct-1", "prod-1")

      expect(report.missingRequired).toEqual(["product_asset"])
      expect(report.ready).toBe(false)
      const slot = report.slots.find((s) => s.key === "product_asset")
      expect(slot?.status).toBe("missing")
      expect(slot?.reason).toContain("declared")
    })

    it("卖点/目标用户/CTA 为空（含 Json 非数组与纯空白防御解析）→ 三个 product 槽位 missing", async () => {
      creativeTemplate.findFirst.mockResolvedValue(BINDING_TEMPLATE_ROW as never)
      product.findFirst.mockResolvedValue({
        ...PRODUCT_ROW,
        sellingPoints: "not-an-array",
        targetUsers: [],
        cta: "   ",
      } as never)

      const report = await validateTemplateBinding("ws-test-123", "ct-1", "prod-1")

      expect(report.missingRequired).toEqual(["product_benefit", "target_audience", "cta"])
      expect(report.ready).toBe(false)
    })

    it("品牌语调/默认语言为空 → 两个 brandKit 槽位 missing", async () => {
      creativeTemplate.findFirst.mockResolvedValue(BINDING_TEMPLATE_ROW as never)
      brandKit.findFirst.mockResolvedValue({
        ...BRANDKIT_ROW,
        toneOfVoice: null,
        defaultLocale: null,
      } as never)

      const report = await validateTemplateBinding("ws-test-123", "ct-1", "prod-1")

      expect(report.missingRequired).toEqual(["brand_voice", "locale"])
      expect(report.ready).toBe(false)
    })

    it("manual 槽位不阻塞 ready：requiredSlots=[hook] 且业务上下文全空 → ready=true", async () => {
      creativeTemplate.findFirst.mockResolvedValue({
        ...DRAFT_ROW,
        requiredSlots: [{ key: "hook", label: "开场钩子" }],
        optionalSlots: [],
      } as never)
      asset.findFirst.mockResolvedValue(null)
      product.findFirst.mockResolvedValue({
        ...PRODUCT_ROW,
        sellingPoints: [],
        targetUsers: [],
        cta: null,
      } as never)
      brandKit.findFirst.mockResolvedValue({
        ...BRANDKIT_ROW,
        toneOfVoice: null,
        defaultLocale: null,
      } as never)

      const report = await validateTemplateBinding("ws-test-123", "ct-1", "prod-1")

      expect(report.missingRequired).toEqual([])
      expect(report.ready).toBe(true)
      expect(report.slots).toHaveLength(1)
      expect(report.slots[0]).toMatchObject({ key: "hook", status: "manual" })
    })

    it("可选自动槽缺失 → 只进 missingOptional，不影响 ready", async () => {
      creativeTemplate.findFirst.mockResolvedValue({
        ...DRAFT_ROW,
        requiredSlots: [{ key: "hook", label: "开场钩子" }],
        optionalSlots: [
          { key: "product_benefit", label: "产品卖点" },
          { key: "persona", label: "人设" },
        ],
      } as never)
      product.findFirst.mockResolvedValue({ ...PRODUCT_ROW, sellingPoints: [] } as never)

      const report = await validateTemplateBinding("ws-test-123", "ct-1", "prod-1")

      expect(report.missingOptional).toEqual(["product_benefit"])
      expect(report.ready).toBe(true)
      const byKey = new Map(report.slots.map((s) => [s.key, s]))
      expect(byKey.get("product_benefit")?.required).toBe(false)
      expect(byKey.get("persona")?.status).toBe("manual")
    })

    it("模板不存在或跨 workspace → 404，不触发后续绑定查询", async () => {
      await expect(
        validateTemplateBinding("ws-test-123", "ct-x", "prod-1"),
      ).rejects.toMatchObject({ httpStatus: 404 })
      expect(product.findFirst).not.toHaveBeenCalled()
    })

    it("模板已归档 → 409，不触发后续绑定查询", async () => {
      creativeTemplate.findFirst.mockResolvedValue({ ...DRAFT_ROW, archivedAt: new Date() } as never)

      await expect(
        validateTemplateBinding("ws-test-123", "ct-1", "prod-1"),
      ).rejects.toMatchObject({ httpStatus: 409 })
      expect(product.findFirst).not.toHaveBeenCalled()
    })

    it("库内合同 JSON 被篡改（requiredSlots 清空）→ 400，拒绝校验", async () => {
      creativeTemplate.findFirst.mockResolvedValue({ ...DRAFT_ROW, requiredSlots: [] } as never)

      await expect(
        validateTemplateBinding("ws-test-123", "ct-1", "prod-1"),
      ).rejects.toMatchObject({ httpStatus: 400 })
      expect(product.findFirst).not.toHaveBeenCalled()
    })

    it("Product 不存在或跨 workspace → 404", async () => {
      creativeTemplate.findFirst.mockResolvedValue(BINDING_TEMPLATE_ROW as never)
      product.findFirst.mockResolvedValue(null)

      await expect(
        validateTemplateBinding("ws-test-123", "ct-1", "prod-1"),
      ).rejects.toMatchObject({ httpStatus: 404 })
      expect(brandKit.findFirst).not.toHaveBeenCalled()
    })

    it("Product 已归档 → 409", async () => {
      creativeTemplate.findFirst.mockResolvedValue(BINDING_TEMPLATE_ROW as never)
      product.findFirst.mockResolvedValue({ ...PRODUCT_ROW, archivedAt: new Date() } as never)

      await expect(
        validateTemplateBinding("ws-test-123", "ct-1", "prod-1"),
      ).rejects.toMatchObject({ httpStatus: 409 })
    })

    it("BrandKit 缺失（FK RESTRICT 防御兜底）→ 404，不触发素材查询", async () => {
      creativeTemplate.findFirst.mockResolvedValue(BINDING_TEMPLATE_ROW as never)
      brandKit.findFirst.mockResolvedValue(null)

      await expect(
        validateTemplateBinding("ws-test-123", "ct-1", "prod-1"),
      ).rejects.toMatchObject({ httpStatus: 404 })
      expect(asset.findFirst).not.toHaveBeenCalled()
    })

    it("BrandKit 已归档 → 409，不触发素材查询", async () => {
      creativeTemplate.findFirst.mockResolvedValue(BINDING_TEMPLATE_ROW as never)
      brandKit.findFirst.mockResolvedValue({ ...BRANDKIT_ROW, archivedAt: new Date() } as never)

      await expect(
        validateTemplateBinding("ws-test-123", "ct-1", "prod-1"),
      ).rejects.toMatchObject({ httpStatus: 409 })
      expect(asset.findFirst).not.toHaveBeenCalled()
    })
  })
})

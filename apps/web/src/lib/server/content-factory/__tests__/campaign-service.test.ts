// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from "vitest"
import { prisma } from "@/lib/prisma"
import {
  listCampaigns,
  getCampaign,
  createCampaign,
  updateCampaign,
  transitionCampaign,
} from "../campaign-service"
import { recordContentFactoryAudit } from "../audit"
import { AppException } from "@/lib/server/exceptions"

vi.mock("@/lib/prisma", () => ({
  prisma: {
    campaign: {
      findMany: vi.fn(),
      findFirst: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
    },
    brandKit: {
      findFirst: vi.fn(),
    },
    industryPack: {
      findUnique: vi.fn(),
    },
    product: {
      findMany: vi.fn(),
    },
  },
}))

vi.mock("../audit", () => ({
  recordContentFactoryAudit: vi.fn(),
}))

const campaign = vi.mocked(prisma.campaign, true)
const brandKit = vi.mocked(prisma.brandKit, true)
const industryPack = vi.mocked(prisma.industryPack, true)
const product = vi.mocked(prisma.product, true)
const audit = vi.mocked(recordContentFactoryAudit, true)

const CAMPAIGN_ROW = {
  id: "camp-1",
  workspaceId: "ws-test-123",
  brandKitId: "bk-1",
  industryPackId: "pack-1",
  name: "秋季大促",
  description: null,
  businessGoal: "conversion",
  targetAudience: null,
  productIds: ["prod-1"],
  channels: ["short_video"],
  locale: "zh-CN",
  budgetRange: null,
  deadline: null,
  status: "DRAFT",
  version: 1,
  createdBy: null,
  archivedAt: null,
  createdAt: new Date("2026-09-16T00:00:00Z"),
  updatedAt: new Date("2026-09-16T00:00:00Z"),
}

const BRANDKIT_ROW = { id: "bk-1", workspaceId: "ws-test-123", archivedAt: null }
const PACK_ROW = { id: "pack-1", status: "active" }
const PRODUCT_ROWS = [
  { id: "prod-1", archivedAt: null },
  { id: "prod-2", archivedAt: null },
]

function mockCreateDepsHappy() {
  brandKit.findFirst.mockResolvedValue(BRANDKIT_ROW as never)
  industryPack.findUnique.mockResolvedValue(PACK_ROW as never)
  product.findMany.mockResolvedValue(PRODUCT_ROWS as never)
  campaign.create.mockResolvedValue(CAMPAIGN_ROW as never)
}

describe("campaign-service（M2-B 战役服务层）", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  describe("createCampaign", () => {
    it("依赖全命中时创建成功：DRAFT 初态 + productIds 落库 + channels 缺省空数组", async () => {
      mockCreateDepsHappy()

      const row = await createCampaign("ws-test-123", {
        brandKitId: "bk-1",
        industryPackId: "pack-1",
        name: "  秋季大促  ",
        businessGoal: "conversion",
        productIds: ["prod-1"],
      })

      expect(campaign.create).toHaveBeenCalledTimes(1)
      const data = campaign.create.mock.calls[0][0].data
      expect(data.workspaceId).toBe("ws-test-123")
      expect(data.brandKitId).toBe("bk-1")
      expect(data.industryPackId).toBe("pack-1")
      expect(data.name).toBe("秋季大促")
      expect(data.businessGoal).toBe("conversion")
      expect(data.productIds).toEqual(["prod-1"])
      expect(data.channels).toEqual([])
      expect(data.status).toBe("DRAFT")
      expect(row).toEqual(CAMPAIGN_ROW)
    })

    it("name 为空白必须拒绝（400，且不触发任何依赖查询）", async () => {
      await expect(
        createCampaign("ws-test-123", {
          brandKitId: "bk-1",
          industryPackId: "pack-1",
          name: "   ",
          businessGoal: "conversion",
          productIds: ["prod-1"],
        }),
      ).rejects.toMatchObject({
        errorCode: "CAMPAIGN_NAME_REQUIRED",
        httpStatus: 400,
      })
      expect(brandKit.findFirst).not.toHaveBeenCalled()
      expect(campaign.create).not.toHaveBeenCalled()
    })

    it("BrandKit 不存在或跨 workspace：404 BRANDKIT_NOT_FOUND", async () => {
      brandKit.findFirst.mockResolvedValue(null)

      await expect(
        createCampaign("ws-test-123", {
          brandKitId: "bk-x",
          industryPackId: "pack-1",
          name: "秋季大促",
          businessGoal: "conversion",
          productIds: ["prod-1"],
        }),
      ).rejects.toMatchObject({ errorCode: "BRANDKIT_NOT_FOUND", httpStatus: 404 })
      expect(campaign.create).not.toHaveBeenCalled()
    })

    it("BrandKit 已归档：409 BRANDKIT_ARCHIVED", async () => {
      brandKit.findFirst.mockResolvedValue({ ...BRANDKIT_ROW, archivedAt: new Date() } as never)

      await expect(
        createCampaign("ws-test-123", {
          brandKitId: "bk-1",
          industryPackId: "pack-1",
          name: "秋季大促",
          businessGoal: "conversion",
          productIds: ["prod-1"],
        }),
      ).rejects.toMatchObject({ errorCode: "BRANDKIT_ARCHIVED", httpStatus: 409 })
      expect(campaign.create).not.toHaveBeenCalled()
    })

    it("行业包不存在或非 active：400 INDUSTRY_PACK_INVALID", async () => {
      brandKit.findFirst.mockResolvedValue(BRANDKIT_ROW as never)
      industryPack.findUnique.mockResolvedValue({ ...PACK_ROW, status: "archived" } as never)

      await expect(
        createCampaign("ws-test-123", {
          brandKitId: "bk-1",
          industryPackId: "pack-1",
          name: "秋季大促",
          businessGoal: "conversion",
          productIds: ["prod-1"],
        }),
      ).rejects.toBeInstanceOf(AppException)
      await expect(
        createCampaign("ws-test-123", {
          brandKitId: "bk-1",
          industryPackId: "pack-1",
          name: "秋季大促",
          businessGoal: "conversion",
          productIds: ["prod-1"],
        }),
      ).rejects.toMatchObject({ errorCode: "INDUSTRY_PACK_INVALID", httpStatus: 400 })
      expect(campaign.create).not.toHaveBeenCalled()
    })

    it("productIds 含不存在商品：404 PRODUCT_NOT_FOUND（JSON 数组无 FK，服务层是唯一防线）", async () => {
      brandKit.findFirst.mockResolvedValue(BRANDKIT_ROW as never)
      industryPack.findUnique.mockResolvedValue(PACK_ROW as never)
      product.findMany.mockResolvedValue([{ id: "prod-1", archivedAt: null }] as never)

      await expect(
        createCampaign("ws-test-123", {
          brandKitId: "bk-1",
          industryPackId: "pack-1",
          name: "秋季大促",
          businessGoal: "conversion",
          productIds: ["prod-1", "prod-ghost"],
        }),
      ).rejects.toMatchObject({ errorCode: "PRODUCT_NOT_FOUND", httpStatus: 404 })
      expect(campaign.create).not.toHaveBeenCalled()
    })

    it("productIds 含已归档商品：409 PRODUCT_ARCHIVED", async () => {
      brandKit.findFirst.mockResolvedValue(BRANDKIT_ROW as never)
      industryPack.findUnique.mockResolvedValue(PACK_ROW as never)
      product.findMany.mockResolvedValue([{ id: "prod-1", archivedAt: new Date() }] as never)

      await expect(
        createCampaign("ws-test-123", {
          brandKitId: "bk-1",
          industryPackId: "pack-1",
          name: "秋季大促",
          businessGoal: "conversion",
          productIds: ["prod-1"],
        }),
      ).rejects.toMatchObject({ errorCode: "PRODUCT_ARCHIVED", httpStatus: 409 })
      expect(campaign.create).not.toHaveBeenCalled()
    })
  })

  describe("updateCampaign", () => {
    it("活跃行更新：version 乐观递增 + productIds 校验后写入", async () => {
      campaign.findFirst.mockResolvedValue(CAMPAIGN_ROW as never)
      product.findMany.mockResolvedValue(PRODUCT_ROWS as never)
      campaign.update.mockResolvedValue({
        ...CAMPAIGN_ROW,
        name: "双 11 战役",
        version: 2,
      } as never)

      const row = await updateCampaign("ws-test-123", "camp-1", {
        name: "  双 11 战役  ",
        productIds: ["prod-2"],
      })

      expect(campaign.update).toHaveBeenCalledWith({
        where: { id: "camp-1" },
        data: expect.objectContaining({
          name: "双 11 战役",
          productIds: ["prod-2"],
          version: { increment: 1 },
        }),
      })
      expect(row.version).toBe(2)
      expect(product.findMany).toHaveBeenCalledWith({
        where: { id: { in: ["prod-2"] }, workspaceId: "ws-test-123" },
        select: { id: true, archivedAt: true },
      })
    })

    it("已归档行禁止编辑：409 CAMPAIGN_ARCHIVED，不产生写操作", async () => {
      campaign.findFirst.mockResolvedValue({ ...CAMPAIGN_ROW, status: "ARCHIVED" } as never)

      await expect(
        updateCampaign("ws-test-123", "camp-1", { name: "改名" }),
      ).rejects.toMatchObject({ errorCode: "CAMPAIGN_ARCHIVED", httpStatus: 409 })
      expect(campaign.update).not.toHaveBeenCalled()
    })

    it("更新携带不存在 productIds：404 PRODUCT_NOT_FOUND，update 未调用", async () => {
      campaign.findFirst.mockResolvedValue(CAMPAIGN_ROW as never)
      product.findMany.mockResolvedValue([] as never)

      await expect(
        updateCampaign("ws-test-123", "camp-1", { productIds: ["prod-ghost"] }),
      ).rejects.toMatchObject({ errorCode: "PRODUCT_NOT_FOUND", httpStatus: 404 })
      expect(campaign.update).not.toHaveBeenCalled()
    })

    it("不存在或跨 workspace：404", async () => {
      campaign.findFirst.mockResolvedValue(null)

      await expect(updateCampaign("ws-test-123", "camp-x", { name: "x" })).rejects.toMatchObject({
        httpStatus: 404,
      })
    })
  })

  describe("listCampaigns", () => {
    it("默认排除 ARCHIVED 行", async () => {
      campaign.findMany.mockResolvedValue([CAMPAIGN_ROW] as never)

      await listCampaigns("ws-test-123")

      expect(campaign.findMany).toHaveBeenCalledWith({
        where: { workspaceId: "ws-test-123", status: { not: "ARCHIVED" } },
        orderBy: { createdAt: "desc" },
      })
    })

    it("includeArchived=true 时返回全量（含归档）", async () => {
      campaign.findMany.mockResolvedValue([] as never)

      await listCampaigns("ws-test-123", { includeArchived: true })

      expect(campaign.findMany).toHaveBeenCalledWith({
        where: { workspaceId: "ws-test-123" },
        orderBy: { createdAt: "desc" },
      })
    })

    it("显式 status 过滤覆盖默认排除逻辑", async () => {
      campaign.findMany.mockResolvedValue([] as never)

      await listCampaigns("ws-test-123", { status: "DRAFT" })

      expect(campaign.findMany).toHaveBeenCalledWith({
        where: { workspaceId: "ws-test-123", status: "DRAFT" },
        orderBy: { createdAt: "desc" },
      })
    })
  })

  describe("getCampaign", () => {
    it("命中时透传行，查询强制 id + workspaceId 隔离", async () => {
      campaign.findFirst.mockResolvedValue(CAMPAIGN_ROW as never)

      const row = await getCampaign("ws-test-123", "camp-1")

      expect(campaign.findFirst).toHaveBeenCalledWith({
        where: { id: "camp-1", workspaceId: "ws-test-123" },
      })
      expect(row).toEqual(CAMPAIGN_ROW)
    })

    it("跨 workspace 不可见：findFirst 返回 null 时抛 404", async () => {
      campaign.findFirst.mockResolvedValue(null)

      await expect(getCampaign("ws-other", "camp-1")).rejects.toBeInstanceOf(AppException)
      await expect(getCampaign("ws-other", "camp-1")).rejects.toMatchObject({
        errorCode: "CAMPAIGN_NOT_FOUND",
        httpStatus: 404,
      })
    })
  })

  describe("transitionCampaign（9 态状态机唯一写入口）", () => {
    it("合法跃迁 DRAFT -> PLANNED：update + low 风险审计（keyInput 记录 from/to）", async () => {
      campaign.findFirst.mockResolvedValue(CAMPAIGN_ROW as never)
      campaign.update.mockResolvedValue({ ...CAMPAIGN_ROW, status: "PLANNED", version: 2 } as never)

      const row = await transitionCampaign("ws-test-123", "camp-1", "PLANNED", "user-1")

      expect(campaign.update).toHaveBeenCalledWith({
        where: { id: "camp-1" },
        data: { status: "PLANNED", version: { increment: 1 } },
      })
      expect(row.status).toBe("PLANNED")
      expect(audit).toHaveBeenCalledTimes(1)
      expect(audit).toHaveBeenCalledWith(
        expect.objectContaining({
          workspaceId: "ws-test-123",
          actorId: "user-1",
          action: "growth.campaign.update",
          entityType: "campaign",
          entityId: "camp-1",
          keyInput: { campaignId: "camp-1", from: "DRAFT", to: "PLANNED" },
          metadata: { from: "DRAFT", to: "PLANNED" },
          riskLevel: "low",
        }),
      )
    })

    it("REVIEWED -> ARCHIVED 跃迁成功时写入 archivedAt 时间戳", async () => {
      campaign.findFirst.mockResolvedValue({ ...CAMPAIGN_ROW, status: "REVIEWED" } as never)
      campaign.update.mockResolvedValue({
        ...CAMPAIGN_ROW,
        status: "ARCHIVED",
        archivedAt: new Date(),
      } as never)

      await transitionCampaign("ws-test-123", "camp-1", "ARCHIVED", "user-1")

      expect(campaign.update).toHaveBeenCalledWith({
        where: { id: "camp-1" },
        data: expect.objectContaining({
          status: "ARCHIVED",
          version: { increment: 1 },
          archivedAt: expect.any(Date),
        }),
      })
    })

    it("非法跃迁 DRAFT -> PUBLISHED：400 CAMPAIGN_INVALID_TRANSITION + medium 风险拒绝审计 + 零写操作", async () => {
      campaign.findFirst.mockResolvedValue(CAMPAIGN_ROW as never)

      await expect(
        transitionCampaign("ws-test-123", "camp-1", "PUBLISHED", "user-1"),
      ).rejects.toMatchObject({
        errorCode: "CAMPAIGN_INVALID_TRANSITION",
        httpStatus: 400,
        details: { from: "DRAFT", to: "PUBLISHED" },
      })

      expect(campaign.update).not.toHaveBeenCalled()
      expect(audit).toHaveBeenCalledTimes(1)
      expect(audit).toHaveBeenCalledWith(
        expect.objectContaining({
          action: "growth.campaign.update",
          entityId: "camp-1",
          keyInput: { campaignId: "camp-1", from: "DRAFT", to: "PUBLISHED" },
          metadata: { rejected: true, from: "DRAFT", to: "PUBLISHED" },
          riskLevel: "medium",
        }),
      )
    })

    it("目标行不存在：404，不产生任何审计", async () => {
      campaign.findFirst.mockResolvedValue(null)

      await expect(
        transitionCampaign("ws-test-123", "camp-x", "PLANNED", "user-1"),
      ).rejects.toMatchObject({ errorCode: "CAMPAIGN_NOT_FOUND", httpStatus: 404 })
      expect(audit).not.toHaveBeenCalled()
      expect(campaign.update).not.toHaveBeenCalled()
    })
  })
})

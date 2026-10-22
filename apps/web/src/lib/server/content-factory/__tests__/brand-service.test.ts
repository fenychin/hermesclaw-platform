// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from "vitest"
import { prisma } from "@/lib/prisma"
import {
  brandMultiLanguageRulesSchema,
  listBrandKits,
  getBrandKit,
  createBrandKit,
  updateBrandKit,
  archiveBrandKit,
  pickBrandKitLanguageRules,
} from "../brand-service"
import { AppException } from "@/lib/server/exceptions"

vi.mock("@/lib/prisma", () => ({
  prisma: {
    brandKit: {
      findMany: vi.fn(),
      findFirst: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
    },
  },
}))

const brandKit = vi.mocked(prisma.brandKit, true)

const ACTIVE_ROW = {
  id: "bk-1",
  workspaceId: "ws-test-123",
  name: "测试品牌",
  description: "海外美妆品牌",
  targetMarkets: ["US", "DE"],
  toneOfVoice: "professional",
  primaryColor: "#1A73E8",
  secondaryColor: "#F5F5F5",
  logoUrl: "/uploads/logo.png",
  disallowedTerms: ["最便宜", "cheapest"],
  sensitiveClaims: ["治愈"],
  complianceNotes: "不承诺医疗效果",
  defaultLocale: "zh-CN",
  version: 1,
  archivedAt: null,
  subtitleStyle: {},
  watermark: null,
  intro: null,
  outro: null,
  createdAt: new Date("2026-09-16T00:00:00Z"),
  updatedAt: new Date("2026-09-16T00:00:00Z"),
}

describe("brand-service（M1 BrandKit 服务层）", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  describe("createBrandKit", () => {
    it("创建时必须绑定 workspaceId，上下文字段原样落库", async () => {
      brandKit.create.mockResolvedValue(ACTIVE_ROW as never)

      const row = await createBrandKit("ws-test-123", {
        name: "测试品牌",
        description: "海外美妆品牌",
        targetMarkets: ["US", "DE"],
        disallowedTerms: ["最便宜", "cheapest"],
        defaultLocale: "zh-CN",
      })

      expect(brandKit.create).toHaveBeenCalledTimes(1)
      const data = brandKit.create.mock.calls[0][0].data
      expect(data.workspaceId).toBe("ws-test-123")
      expect(data.name).toBe("测试品牌")
      expect(data.description).toBe("海外美妆品牌")
      expect(data.targetMarkets).toEqual(["US", "DE"])
      expect(data.disallowedTerms).toEqual(["最便宜", "cheapest"])
      expect(data.defaultLocale).toBe("zh-CN")
      expect(row).toEqual(ACTIVE_ROW)
    })

    it("未传 subtitleStyle 时必须落库空对象兜底（列 NOT NULL 约束）", async () => {
      brandKit.create.mockResolvedValue(ACTIVE_ROW as never)

      await createBrandKit("ws-test-123", { name: "测试品牌" })

      const data = brandKit.create.mock.calls[0][0].data
      expect(data.subtitleStyle).toEqual({})
    })

    it("name 为空必须拒绝（服务层兜底校验，不信任唯一入口）", async () => {
      await expect(createBrandKit("ws-test-123", { name: "  " })).rejects.toMatchObject({
        httpStatus: 400,
      })
      expect(brandKit.create).not.toHaveBeenCalled()
    })
  })

  describe("listBrandKits", () => {
    it("默认只返回未归档行，且强制 workspaceId 隔离", async () => {
      brandKit.findMany.mockResolvedValue([ACTIVE_ROW] as never)

      await listBrandKits("ws-test-123")

      expect(brandKit.findMany).toHaveBeenCalledWith({
        where: { workspaceId: "ws-test-123", archivedAt: null },
        orderBy: { createdAt: "desc" },
      })
    })

    it("includeArchived=true 时不过滤 archivedAt（审计/管理视图需要）", async () => {
      brandKit.findMany.mockResolvedValue([] as never)

      await listBrandKits("ws-test-123", { includeArchived: true })

      expect(brandKit.findMany).toHaveBeenCalledWith({
        where: { workspaceId: "ws-test-123" },
        orderBy: { createdAt: "desc" },
      })
    })
  })

  describe("getBrandKit", () => {
    it("查询必须同时按 id + workspaceId 隔离，命中时透传行", async () => {
      brandKit.findFirst.mockResolvedValue(ACTIVE_ROW as never)

      const row = await getBrandKit("ws-test-123", "bk-1")

      expect(brandKit.findFirst).toHaveBeenCalledWith({
        where: { id: "bk-1", workspaceId: "ws-test-123" },
      })
      expect(row).toEqual(ACTIVE_ROW)
    })

    it("跨 workspace 不可见：findFirst 返回 null 时抛 404", async () => {
      brandKit.findFirst.mockResolvedValue(null)

      await expect(getBrandKit("ws-other", "bk-1")).rejects.toBeInstanceOf(AppException)
      await expect(getBrandKit("ws-other", "bk-1")).rejects.toMatchObject({ httpStatus: 404 })
    })
  })

  describe("updateBrandKit", () => {
    it("活跃行更新时 version 乐观递增", async () => {
      brandKit.findFirst.mockResolvedValue(ACTIVE_ROW as never)
      brandKit.update.mockResolvedValue({ ...ACTIVE_ROW, version: 2, name: "新名字" } as never)

      const row = await updateBrandKit("ws-test-123", "bk-1", { name: "新名字" })

      expect(brandKit.update).toHaveBeenCalledWith({
        where: { id: "bk-1" },
        data: expect.objectContaining({ name: "新名字", version: { increment: 1 } }),
      })
      expect(row.version).toBe(2)
    })

    it("已归档行禁止编辑（409），不产生任何写操作", async () => {
      brandKit.findFirst.mockResolvedValue({ ...ACTIVE_ROW, archivedAt: new Date() } as never)

      await expect(updateBrandKit("ws-test-123", "bk-1", { name: "新名字" })).rejects.toMatchObject({
        httpStatus: 409,
      })
      expect(brandKit.update).not.toHaveBeenCalled()
    })

    it("不存在或跨 workspace 时抛 404", async () => {
      brandKit.findFirst.mockResolvedValue(null)

      await expect(updateBrandKit("ws-test-123", "bk-x", { name: "x" })).rejects.toMatchObject({
        httpStatus: 404,
      })
    })
  })

  describe("archiveBrandKit（软删除）", () => {
    it("归档 = 写 archivedAt 时间戳，绝不物理删除", async () => {
      brandKit.findFirst.mockResolvedValue(ACTIVE_ROW as never)
      brandKit.update.mockResolvedValue({ ...ACTIVE_ROW, archivedAt: new Date() } as never)

      await archiveBrandKit("ws-test-123", "bk-1")

      expect(brandKit.update).toHaveBeenCalledWith({
        where: { id: "bk-1" },
        data: { archivedAt: expect.any(Date) },
      })
      expect(brandKit.delete).not.toHaveBeenCalled()
    })

    it("重复归档幂等：不产生第二次写操作", async () => {
      const archivedRow = { ...ACTIVE_ROW, archivedAt: new Date("2026-09-16T01:00:00Z") }
      brandKit.findFirst.mockResolvedValue(archivedRow as never)

      const row = await archiveBrandKit("ws-test-123", "bk-1")

      expect(brandKit.update).not.toHaveBeenCalled()
      expect(row).toEqual(archivedRow)
    })
  })

  describe("multiLanguageRules（M6 多语言规则，Prompt 8 注入②）", () => {
    it("create 传入 multiLanguageRules 原样落库", async () => {
      brandKit.create.mockResolvedValue(ACTIVE_ROW as never)

      await createBrandKit("ws-test-123", {
        name: "测试品牌",
        multiLanguageRules: { "en-US": ["Always address buyers as 'you'"], "zh-CN": ["统一使用敬语"] },
      })

      const data = brandKit.create.mock.calls[0][0].data
      expect(data.multiLanguageRules).toEqual({
        "en-US": ["Always address buyers as 'you'"],
        "zh-CN": ["统一使用敬语"],
      })
    })

    it("create 未传 multiLanguageRules 时不写该列（additive 可选）", async () => {
      brandKit.create.mockResolvedValue(ACTIVE_ROW as never)

      await createBrandKit("ws-test-123", { name: "测试品牌" })

      const data = brandKit.create.mock.calls[0][0].data
      expect(data.multiLanguageRules).toBeUndefined()
    })

    it("update 传入 multiLanguageRules 写入并 version 递增", async () => {
      brandKit.findFirst.mockResolvedValue(ACTIVE_ROW as never)
      brandKit.update.mockResolvedValue({ ...ACTIVE_ROW, version: 2 } as never)

      await updateBrandKit("ws-test-123", "bk-1", {
        multiLanguageRules: { "en-US": ["No medical claims"] },
      })

      expect(brandKit.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: "bk-1" },
          data: expect.objectContaining({
            multiLanguageRules: { "en-US": ["No medical claims"] },
            version: { increment: 1 },
          }),
        }),
      )
    })

    it("brandMultiLanguageRulesSchema：合法 locale 键控清单通过", () => {
      expect(
        brandMultiLanguageRulesSchema.safeParse({
          "en-US": ["Always address buyers as 'you'"],
          "zh-CN": ["统一使用敬语"],
        }).success,
      ).toBe(true)
    })

    it("brandMultiLanguageRulesSchema：数组形态（非 locale 键控）必须拒绝", () => {
      expect(brandMultiLanguageRulesSchema.safeParse(["统一使用敬语"]).success).toBe(false)
    })

    it("brandMultiLanguageRulesSchema：空规则清单必须拒绝（每 locale 至少一条）", () => {
      expect(brandMultiLanguageRulesSchema.safeParse({ "en-US": [] }).success).toBe(false)
    })

    describe("pickBrandKitLanguageRules（locale 精确选取）", () => {
      it("精确键命中并剔除空白项", () => {
        expect(
          pickBrandKitLanguageRules(
            { "en-US": ["  Rule A  ", "Rule B", "   "], "zh-CN": ["中文规则"] },
            "en-US",
          ),
        ).toEqual(["Rule A", "Rule B"])
      })

      it("键不存在返回空数组（不强造规则）", () => {
        expect(pickBrandKitLanguageRules({ "zh-CN": ["中文规则"] }, "en-US")).toEqual([])
      })

      it("非对象形态（null/数组/标量）一律返回空数组", () => {
        expect(pickBrandKitLanguageRules(null, "en-US")).toEqual([])
        expect(pickBrandKitLanguageRules(["规则"], "en-US")).toEqual([])
        expect(pickBrandKitLanguageRules("规则", "en-US")).toEqual([])
      })

      it("值非字符串数组时返回空数组", () => {
        expect(pickBrandKitLanguageRules({ "en-US": "Rule A" }, "en-US")).toEqual([])
        expect(pickBrandKitLanguageRules({ "en-US": [1, 2] }, "en-US")).toEqual([])
      })
    })
  })
})

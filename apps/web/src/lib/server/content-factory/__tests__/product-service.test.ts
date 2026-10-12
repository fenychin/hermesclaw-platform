// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from "vitest"
import { prisma } from "@/lib/prisma"
import {
  listProducts,
  getProduct,
  createProduct,
  updateProduct,
  archiveProduct,
} from "../product-service"
import { AppException } from "@/lib/server/exceptions"

vi.mock("@/lib/prisma", () => ({
  prisma: {
    product: {
      findMany: vi.fn(),
      findFirst: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
    },
    brandKit: {
      findFirst: vi.fn(),
    },
  },
}))

const product = vi.mocked(prisma.product, true)
const brandKit = vi.mocked(prisma.brandKit, true)

const ACTIVE_BRANDKIT = {
  id: "bk-1",
  workspaceId: "ws-test-123",
  archivedAt: null,
}

const PRODUCT_ROW = {
  id: "p-1",
  workspaceId: "ws-test-123",
  brandKitId: "bk-1",
  name: "美容仪 Pro",
  sku: "SKU-001",
  category: "美妆器械",
  productUrl: "https://shop.example.com/p/1",
  priceRange: "$199-$299",
  sellingPoints: ["家用射频", "FDA 认证"],
  targetUsers: ["25-40 女性"],
  useCases: ["日常护肤"],
  cta: "立即抢购",
  regionLanguage: "US/en",
  version: 1,
  archivedAt: null,
  createdAt: new Date("2026-09-16T00:00:00Z"),
  updatedAt: new Date("2026-09-16T00:00:00Z"),
}

describe("product-service（M1 Product Card 服务层）", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  describe("createProduct", () => {
    it("创建时必须绑定 workspaceId + brandKitId，商品字段原样落库", async () => {
      brandKit.findFirst.mockResolvedValue(ACTIVE_BRANDKIT as never)
      product.create.mockResolvedValue(PRODUCT_ROW as never)

      const row = await createProduct("ws-test-123", {
        brandKitId: "bk-1",
        name: "美容仪 Pro",
        sku: "SKU-001",
        category: "美妆器械",
        productUrl: "https://shop.example.com/p/1",
        priceRange: "$199-$299",
        sellingPoints: ["家用射频", "FDA 认证"],
        targetUsers: ["25-40 女性"],
        useCases: ["日常护肤"],
        cta: "立即抢购",
        regionLanguage: "US/en",
      })

      expect(product.create).toHaveBeenCalledTimes(1)
      const data = product.create.mock.calls[0][0].data
      expect(data.workspaceId).toBe("ws-test-123")
      expect(data.brandKitId).toBe("bk-1")
      expect(data.name).toBe("美容仪 Pro")
      expect(data.sellingPoints).toEqual(["家用射频", "FDA 认证"])
      expect(data.cta).toBe("立即抢购")
      expect(data.regionLanguage).toBe("US/en")
      expect(row).toEqual(PRODUCT_ROW)
    })

    it("未传数组字段时必须落库空数组兜底（列 NOT NULL DEFAULT '[]'）", async () => {
      brandKit.findFirst.mockResolvedValue(ACTIVE_BRANDKIT as never)
      product.create.mockResolvedValue(PRODUCT_ROW as never)

      await createProduct("ws-test-123", { brandKitId: "bk-1", name: "美容仪 Pro" })

      const data = product.create.mock.calls[0][0].data
      expect(data.sellingPoints).toEqual([])
      expect(data.targetUsers).toEqual([])
      expect(data.useCases).toEqual([])
    })

    it("BrandKit 不存在或跨 workspace → 404，不产生写操作（Product 不能脱离 BrandKit 存在）", async () => {
      brandKit.findFirst.mockResolvedValue(null)

      await expect(
        createProduct("ws-test-123", { brandKitId: "bk-404", name: "孤儿商品" })
      ).rejects.toMatchObject({ httpStatus: 404 })
      expect(product.create).not.toHaveBeenCalled()
    })

    it("BrandKit 已归档 → 409，不允许往归档品牌下挂商品", async () => {
      brandKit.findFirst.mockResolvedValue({ ...ACTIVE_BRANDKIT, archivedAt: new Date() } as never)

      await expect(
        createProduct("ws-test-123", { brandKitId: "bk-1", name: "商品" })
      ).rejects.toMatchObject({ httpStatus: 409 })
      expect(product.create).not.toHaveBeenCalled()
    })

    it("name 为空必须拒绝（服务层兜底校验，不信任唯一入口）", async () => {
      await expect(
        createProduct("ws-test-123", { brandKitId: "bk-1", name: "   " })
      ).rejects.toMatchObject({ httpStatus: 400 })
      expect(brandKit.findFirst).not.toHaveBeenCalled()
      expect(product.create).not.toHaveBeenCalled()
    })
  })

  describe("listProducts", () => {
    it("默认只返回未归档行，且强制 workspaceId 隔离", async () => {
      product.findMany.mockResolvedValue([PRODUCT_ROW] as never)

      await listProducts("ws-test-123")

      expect(product.findMany).toHaveBeenCalledWith({
        where: { workspaceId: "ws-test-123", archivedAt: null },
        orderBy: { createdAt: "desc" },
      })
    })

    it("brandKitId 过滤时 where 必须叠加该条件（BrandKit 下查看关联产品）", async () => {
      product.findMany.mockResolvedValue([] as never)

      await listProducts("ws-test-123", { brandKitId: "bk-1" })

      expect(product.findMany).toHaveBeenCalledWith({
        where: { workspaceId: "ws-test-123", archivedAt: null, brandKitId: "bk-1" },
        orderBy: { createdAt: "desc" },
      })
    })

    it("includeArchived=true 时不过滤 archivedAt（审计/管理视图需要）", async () => {
      product.findMany.mockResolvedValue([] as never)

      await listProducts("ws-test-123", { includeArchived: true, brandKitId: "bk-1" })

      expect(product.findMany).toHaveBeenCalledWith({
        where: { workspaceId: "ws-test-123", brandKitId: "bk-1" },
        orderBy: { createdAt: "desc" },
      })
    })
  })

  describe("getProduct", () => {
    it("查询必须同时按 id + workspaceId 隔离，命中时透传行", async () => {
      product.findFirst.mockResolvedValue(PRODUCT_ROW as never)

      const row = await getProduct("ws-test-123", "p-1")

      expect(product.findFirst).toHaveBeenCalledWith({
        where: { id: "p-1", workspaceId: "ws-test-123" },
      })
      expect(row).toEqual(PRODUCT_ROW)
    })

    it("跨 workspace 不可见：findFirst 返回 null 时抛 404", async () => {
      product.findFirst.mockResolvedValue(null)

      await expect(getProduct("ws-other", "p-1")).rejects.toBeInstanceOf(AppException)
      await expect(getProduct("ws-other", "p-1")).rejects.toMatchObject({ httpStatus: 404 })
    })
  })

  describe("updateProduct", () => {
    it("活跃行更新时 version 乐观递增", async () => {
      product.findFirst.mockResolvedValue(PRODUCT_ROW as never)
      product.update.mockResolvedValue({ ...PRODUCT_ROW, name: "新名字", version: 2 } as never)

      const row = await updateProduct("ws-test-123", "p-1", { name: "新名字" })

      expect(product.update).toHaveBeenCalledWith({
        where: { id: "p-1" },
        data: expect.objectContaining({ name: "新名字", version: { increment: 1 } }),
      })
      expect(row.version).toBe(2)
    })

    it("已归档行禁止编辑（409），不产生任何写操作", async () => {
      product.findFirst.mockResolvedValue({ ...PRODUCT_ROW, archivedAt: new Date() } as never)

      await expect(updateProduct("ws-test-123", "p-1", { name: "新名字" })).rejects.toMatchObject({
        httpStatus: 409,
      })
      expect(product.update).not.toHaveBeenCalled()
    })

    it("不存在或跨 workspace 时抛 404", async () => {
      product.findFirst.mockResolvedValue(null)

      await expect(updateProduct("ws-test-123", "p-x", { name: "x" })).rejects.toMatchObject({
        httpStatus: 404,
      })
    })
  })

  describe("archiveProduct（软删除）", () => {
    it("归档 = 写 archivedAt 时间戳，绝不物理删除", async () => {
      product.findFirst.mockResolvedValue(PRODUCT_ROW as never)
      product.update.mockResolvedValue({ ...PRODUCT_ROW, archivedAt: new Date() } as never)

      await archiveProduct("ws-test-123", "p-1")

      expect(product.update).toHaveBeenCalledWith({
        where: { id: "p-1" },
        data: { archivedAt: expect.any(Date) },
      })
      expect(product.delete).not.toHaveBeenCalled()
    })

    it("重复归档幂等：不产生第二次写操作", async () => {
      const archivedRow = { ...PRODUCT_ROW, archivedAt: new Date("2026-09-16T01:00:00Z") }
      product.findFirst.mockResolvedValue(archivedRow as never)

      const row = await archiveProduct("ws-test-123", "p-1")

      expect(product.update).not.toHaveBeenCalled()
      expect(row).toEqual(archivedRow)
    })
  })
})

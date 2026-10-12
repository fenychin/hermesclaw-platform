// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from "vitest"
import { prisma } from "@/lib/prisma"
import {
  listAssets,
  getAsset,
  createAsset,
  updateAsset,
  archiveAsset,
  assertAssetUsable,
} from "../asset-service"
import { AppException } from "@/lib/server/exceptions"

vi.mock("@/lib/prisma", () => ({
  prisma: {
    asset: {
      findMany: vi.fn(),
      findFirst: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
    },
    brandKit: {
      findFirst: vi.fn(),
    },
    product: {
      findFirst: vi.fn(),
    },
  },
}))

const asset = vi.mocked(prisma.asset, true)
const brandKit = vi.mocked(prisma.brandKit, true)
const product = vi.mocked(prisma.product, true)

const ACTIVE_BRANDKIT = {
  id: "bk-1",
  workspaceId: "ws-test-123",
  archivedAt: null,
}

const ACTIVE_PRODUCT = {
  id: "p-1",
  workspaceId: "ws-test-123",
  brandKitId: "bk-1",
  archivedAt: null,
}

const ASSET_ROW = {
  id: "a-1",
  workspaceId: "ws-test-123",
  brandKitId: "bk-1",
  productId: "p-1",
  fileName: "hero-banner.png",
  fileType: "image/png",
  fileSize: 204800,
  fileUrl: "/uploads/hero-banner.png",
  purpose: "封面主图",
  source: "官方设计包",
  licenseStatus: "declared",
  licenseNote: "内部设计资产，已获授权",
  version: 1,
  archivedAt: null,
  createdAt: new Date("2026-09-16T00:00:00Z"),
  updatedAt: new Date("2026-09-16T00:00:00Z"),
}

describe("createAsset（M1 Asset 服务层）", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it("创建时必须绑定 workspaceId，文件元信息与授权字段原样落库", async () => {
    brandKit.findFirst.mockResolvedValue(ACTIVE_BRANDKIT as never)
    product.findFirst.mockResolvedValue(ACTIVE_PRODUCT as never)
    asset.create.mockResolvedValue(ASSET_ROW as never)

    const row = await createAsset("ws-test-123", {
      fileName: "hero-banner.png",
      fileType: "image/png",
      fileSize: 204800,
      fileUrl: "/uploads/hero-banner.png",
      purpose: "封面主图",
      source: "官方设计包",
      licenseStatus: "declared",
      licenseNote: "内部设计资产，已获授权",
      brandKitId: "bk-1",
      productId: "p-1",
    })

    expect(asset.create).toHaveBeenCalledTimes(1)
    const data = asset.create.mock.calls[0][0].data
    expect(data.workspaceId).toBe("ws-test-123")
    expect(data.fileName).toBe("hero-banner.png")
    expect(data.licenseStatus).toBe("declared")
    expect(data.source).toBe("官方设计包")
    expect(row).toEqual(ASSET_ROW)
  })

  it("licenseStatus 未传时必须显式落库 undecided（未声明授权不可用于生产任务）", async () => {
    asset.create.mockResolvedValue({ ...ASSET_ROW, licenseStatus: "undecided" } as never)

    await createAsset("ws-test-123", { fileName: "draft.png" })

    const data = asset.create.mock.calls[0][0].data
    expect(data.licenseStatus).toBe("undecided")
  })

  it("未提供关联时允许独立存在（Asset 关联可选，区别于 Product 必挂 BrandKit）", async () => {
    asset.create.mockResolvedValue({ ...ASSET_ROW, brandKitId: null, productId: null } as never)

    await createAsset("ws-test-123", { fileName: "draft.png" })

    const data = asset.create.mock.calls[0][0].data
    expect(data.brandKitId).toBeNull()
    expect(data.productId).toBeNull()
  })

  it("关联 BrandKit 不存在或跨 workspace → 404，不产生写操作", async () => {
    brandKit.findFirst.mockResolvedValue(null)

    await expect(
      createAsset("ws-test-123", { fileName: "a.png", brandKitId: "bk-404" })
    ).rejects.toMatchObject({ httpStatus: 404 })
    expect(asset.create).not.toHaveBeenCalled()
  })

  it("关联 BrandKit 已归档 → 409，禁止挂载到归档品牌", async () => {
    brandKit.findFirst.mockResolvedValue({ ...ACTIVE_BRANDKIT, archivedAt: new Date() } as never)

    await expect(
      createAsset("ws-test-123", { fileName: "a.png", brandKitId: "bk-1" })
    ).rejects.toMatchObject({ httpStatus: 409 })
    expect(asset.create).not.toHaveBeenCalled()
  })

  it("关联 Product 不存在 → 404（Asset 不能挂在不存在的商品上）", async () => {
    product.findFirst.mockResolvedValue(null)

    await expect(
      createAsset("ws-test-123", { fileName: "a.png", productId: "p-404" })
    ).rejects.toMatchObject({ httpStatus: 404 })
    expect(asset.create).not.toHaveBeenCalled()
  })

  it("关联 Product 已归档 → 409", async () => {
    product.findFirst.mockResolvedValue({ ...ACTIVE_PRODUCT, archivedAt: new Date() } as never)

    await expect(
      createAsset("ws-test-123", { fileName: "a.png", productId: "p-1" })
    ).rejects.toMatchObject({ httpStatus: 409 })
    expect(asset.create).not.toHaveBeenCalled()
  })

  it("fileName 为空必须拒绝（服务层兜底，不信任唯一入口）", async () => {
    await expect(createAsset("ws-test-123", { fileName: "   " })).rejects.toMatchObject({
      httpStatus: 400,
    })
    expect(brandKit.findFirst).not.toHaveBeenCalled()
    expect(asset.create).not.toHaveBeenCalled()
  })

  it("licenseStatus 非法值必须拒绝（枚举 declared/undecided/rejected）", async () => {
    await expect(
      createAsset("ws-test-123", { fileName: "a.png", licenseStatus: "maybe" as never })
    ).rejects.toMatchObject({ httpStatus: 400 })
    expect(asset.create).not.toHaveBeenCalled()
  })
})

describe("assertAssetUsable（无授权硬门禁，P4/P5 校验链输入）", () => {
  it("licenseStatus=declared → 通过，不抛异常", () => {
    expect(() =>
      assertAssetUsable({ licenseStatus: "declared", archivedAt: null })
    ).not.toThrow()
  })

  it("licenseStatus=undecided → 400 ASSET_LICENSE_UNDECLARED（未声明授权禁止引用）", async () => {
    await expect(
      assertAssetUsable({ licenseStatus: "undecided", archivedAt: null })
    ).rejects.toMatchObject({
      httpStatus: 400,
      errorCode: "ASSET_LICENSE_UNDECLARED",
    })
  })

  it("licenseStatus=rejected → 400 ASSET_LICENSE_REJECTED（授权被拒绝禁止引用）", async () => {
    await expect(
      assertAssetUsable({ licenseStatus: "rejected", archivedAt: null })
    ).rejects.toMatchObject({
      httpStatus: 400,
      errorCode: "ASSET_LICENSE_REJECTED",
    })
  })

  it("已归档资产 → 400 ASSET_ARCHIVED（软删除后不可再引用）", async () => {
    await expect(
      assertAssetUsable({ licenseStatus: "declared", archivedAt: new Date() })
    ).rejects.toMatchObject({
      httpStatus: 400,
      errorCode: "ASSET_ARCHIVED",
    })
  })
})

describe("listAssets", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it("默认只返回未归档行，且强制 workspaceId 隔离", async () => {
    asset.findMany.mockResolvedValue([ASSET_ROW] as never)

    await listAssets("ws-test-123")

    expect(asset.findMany).toHaveBeenCalledWith({
      where: { workspaceId: "ws-test-123", archivedAt: null },
      orderBy: { createdAt: "desc" },
    })
  })

  it("brandKitId + productId 过滤时 where 必须叠加该条件", async () => {
    asset.findMany.mockResolvedValue([] as never)

    await listAssets("ws-test-123", { brandKitId: "bk-1", productId: "p-1" })

    expect(asset.findMany).toHaveBeenCalledWith({
      where: {
        workspaceId: "ws-test-123",
        archivedAt: null,
        brandKitId: "bk-1",
        productId: "p-1",
      },
      orderBy: { createdAt: "desc" },
    })
  })

  it("includeArchived=true 时不过滤 archivedAt", async () => {
    asset.findMany.mockResolvedValue([] as never)

    await listAssets("ws-test-123", { includeArchived: true })

    expect(asset.findMany).toHaveBeenCalledWith({
      where: { workspaceId: "ws-test-123" },
      orderBy: { createdAt: "desc" },
    })
  })
})

describe("getAsset", () => {
  it("查询必须同时按 id + workspaceId 隔离，命中时透传行", async () => {
    vi.clearAllMocks()
    asset.findFirst.mockResolvedValue(ASSET_ROW as never)

    const row = await getAsset("ws-test-123", "a-1")

    expect(asset.findFirst).toHaveBeenCalledWith({
      where: { id: "a-1", workspaceId: "ws-test-123" },
    })
    expect(row).toEqual(ASSET_ROW)
  })

  it("跨 workspace 不可见：findFirst 返回 null 时抛 404", async () => {
    vi.clearAllMocks()
    asset.findFirst.mockResolvedValue(null)

    await expect(getAsset("ws-other", "a-1")).rejects.toBeInstanceOf(AppException)
    await expect(getAsset("ws-other", "a-1")).rejects.toMatchObject({ httpStatus: 404 })
  })
})

describe("updateAsset", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it("活跃行更新时 version 乐观递增（授权声明路径：undecided → declared）", async () => {
    asset.findFirst.mockResolvedValue(ASSET_ROW as never)
    asset.update.mockResolvedValue({ ...ASSET_ROW, licenseStatus: "declared", version: 2 } as never)

    const row = await updateAsset("ws-test-123", "a-1", {
      licenseStatus: "declared",
      licenseNote: "已补充授权凭证",
    })

    expect(asset.update).toHaveBeenCalledWith({
      where: { id: "a-1" },
      data: expect.objectContaining({
        licenseStatus: "declared",
        licenseNote: "已补充授权凭证",
        version: { increment: 1 },
      }),
    })
    expect(row.version).toBe(2)
  })

  it("PATCH 重新关联 BrandKit 时目标不存在 → 404，不产生写操作", async () => {
    brandKit.findFirst.mockResolvedValue(null)

    await expect(
      updateAsset("ws-test-123", "a-1", { brandKitId: "bk-404" })
    ).rejects.toMatchObject({ httpStatus: 404 })
    expect(asset.update).not.toHaveBeenCalled()
  })

  it("PATCH 重新关联 Product 时目标已归档 → 409，不产生写操作", async () => {
    product.findFirst.mockResolvedValue({ ...ACTIVE_PRODUCT, archivedAt: new Date() } as never)

    await expect(updateAsset("ws-test-123", "a-1", { productId: "p-1" })).rejects.toMatchObject({
      httpStatus: 409,
    })
    expect(asset.update).not.toHaveBeenCalled()
  })

  it("已归档行禁止编辑（409），不产生任何写操作", async () => {
    asset.findFirst.mockResolvedValue({ ...ASSET_ROW, archivedAt: new Date() } as never)

    await expect(updateAsset("ws-test-123", "a-1", { purpose: "新用途" })).rejects.toMatchObject({
      httpStatus: 409,
    })
    expect(asset.update).not.toHaveBeenCalled()
  })

  it("不存在或跨 workspace 时抛 404", async () => {
    asset.findFirst.mockResolvedValue(null)

    await expect(updateAsset("ws-test-123", "a-x", { purpose: "x" })).rejects.toMatchObject({
      httpStatus: 404,
    })
  })
})

describe("archiveAsset（软删除）", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it("归档 = 写 archivedAt 时间戳，绝不物理删除", async () => {
    asset.findFirst.mockResolvedValue(ASSET_ROW as never)
    asset.update.mockResolvedValue({ ...ASSET_ROW, archivedAt: new Date() } as never)

    await archiveAsset("ws-test-123", "a-1")

    expect(asset.update).toHaveBeenCalledWith({
      where: { id: "a-1" },
      data: { archivedAt: expect.any(Date) },
    })
    expect(asset.delete).not.toHaveBeenCalled()
  })

  it("重复归档幂等：不产生第二次写操作", async () => {
    const archivedRow = { ...ASSET_ROW, archivedAt: new Date("2026-09-16T01:00:00Z") }
    asset.findFirst.mockResolvedValue(archivedRow as never)

    const row = await archiveAsset("ws-test-123", "a-1")

    expect(asset.update).not.toHaveBeenCalled()
    expect(row).toEqual(archivedRow)
  })
})

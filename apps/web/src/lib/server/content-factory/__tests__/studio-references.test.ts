// @vitest-environment node
/**
 * 营销工作室参考图封送单测（复刻模板图生图闭环）
 *
 * 覆盖：
 * - resolveProductImageAssetIds：产品图解析（prisma 查询参数 + limit）
 * - loadReferenceDataUrls：assetId → data URL（mime 取 fileType）、
 *   单图超限跳过、读取失败跳过不阻断、数量上限、缺 fileUrl 跳过
 * （角色排序已收敛至 studio-generation-harness 的 orderReferencesForShot，见其单测）
 */
import { beforeEach, describe, expect, it, vi } from "vitest"

import { prisma } from "@/lib/prisma"
import {
  loadReferenceDataUrls,
  PRODUCT_IMAGE_LIMIT,
  resolveProductImageAssetIds,
} from "../studio-references"

vi.mock("@/lib/prisma", () => ({
  prisma: { asset: { findMany: vi.fn() } },
}))
vi.mock("../export-service", () => ({
  resolveStorageKey: vi.fn((fileUrl: string) => fileUrl.replace(/^\/uploads\//, "")),
}))
vi.mock("@/lib/server/growth/media-storage", () => ({
  getMediaStorage: vi.fn(() => ({
    provider: "local",
    put: vi.fn(),
    get: vi.fn(async (key: string) => {
      if (key.includes("broken")) throw new Error("EACCES: read failed")
      if (key.includes("big")) return Buffer.alloc(16)
      return Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    }),
  })),
}))

const assetMock = vi.mocked(prisma.asset, true)

beforeEach(() => {
  assetMock.findMany.mockReset()
})

describe("resolveProductImageAssetIds", () => {
  it("按 productId 查询未归档已授权图片，take 限制默认 2", async () => {
    assetMock.findMany.mockResolvedValueOnce([{ id: "asset-p1" }, { id: "asset-p2" }] as never)

    const ids = await resolveProductImageAssetIds("ws-1", "product-1")

    expect(ids).toEqual(["asset-p1", "asset-p2"])
    expect(assetMock.findMany).toHaveBeenCalledWith({
      where: {
        workspaceId: "ws-1",
        productId: "product-1",
        archivedAt: null,
        licenseStatus: "declared",
        fileType: { startsWith: "image/" },
      },
      orderBy: { updatedAt: "desc" },
      take: PRODUCT_IMAGE_LIMIT,
      select: { id: true },
    })
  })
})

describe("loadReferenceDataUrls", () => {
  it("assetId → data URL（mime 取 fileType；purpose 作为 kind）", async () => {
    assetMock.findMany.mockResolvedValueOnce([
      {
        id: "a1",
        fileName: "cover.png",
        fileType: "image/png",
        fileUrl: "/uploads/cover.png",
        purpose: "template_cover",
      },
    ] as never)

    const refs = await loadReferenceDataUrls("ws-1", ["a1"])

    expect(refs).toHaveLength(1)
    expect(refs[0]).toMatchObject({
      assetId: "a1",
      kind: "template_cover",
      dataUrl: expect.stringMatching(/^data:image\/png;base64,/),
    })
    expect(prisma.asset.findMany).toHaveBeenCalledWith({
      where: { workspaceId: "ws-1", id: { in: ["a1"] } },
      select: { id: true, fileName: true, fileType: true, fileUrl: true, purpose: true },
    })
  })

  it("缺 fileUrl / 读取失败 / 空输入 → 跳过或空数组，不抛错", async () => {
    assetMock.findMany.mockResolvedValueOnce([
      { id: "a1", fileName: "x.png", fileType: "image/png", fileUrl: null, purpose: null },
      { id: "a2", fileName: "y.png", fileType: "image/png", fileUrl: "/uploads/broken.png", purpose: null },
      { id: "a3", fileName: "z.png", fileType: "image/png", fileUrl: "/uploads/ok.png", purpose: null },
    ] as never)

    const refs = await loadReferenceDataUrls("ws-1", ["a1", "a2", "a3"])
    expect(refs.map((ref) => ref.assetId)).toEqual(["a3"])

    expect(await loadReferenceDataUrls("ws-1", [])).toEqual([])
    expect(await loadReferenceDataUrls("ws-1", ["", "  "])).toEqual([])
  })

  it("maxBytes 单图超限跳过；maxCount 数量截断", async () => {
    assetMock.findMany.mockResolvedValueOnce([
      { id: "big", fileName: "big.png", fileType: "image/png", fileUrl: "/uploads/big.png", purpose: null },
      { id: "ok", fileName: "ok.png", fileType: "image/png", fileUrl: "/uploads/ok.png", purpose: null },
    ] as never)

    // storage mock：big → 16 bytes，其余 → 8 bytes；maxBytes 8 时 big 超限被跳过
    const refs = await loadReferenceDataUrls("ws-1", ["big", "ok"], { maxBytes: 8 })
    expect(refs.map((ref) => ref.assetId)).toEqual(["ok"])

    assetMock.findMany.mockResolvedValueOnce(
      ["a", "b", "c"].map((id) => ({
        id,
        fileName: `${id}.png`,
        fileType: "image/png",
        fileUrl: `/uploads/${id}.png`,
        purpose: null,
      })),
    )
    const capped = await loadReferenceDataUrls("ws-1", ["a", "b", "c"], { maxCount: 2 })
    expect(capped.map((ref) => ref.assetId)).toEqual(["a", "b"])
  })
})

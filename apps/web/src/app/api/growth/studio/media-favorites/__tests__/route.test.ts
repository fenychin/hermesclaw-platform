// @vitest-environment node
/**
 * 营销工作室媒体收藏 API 单测（studio_media_favorites，与模板收藏同模式）
 *
 * 覆盖：
 * - GET：列表 join assets 回填 fileName；死链（已归档/缺失资产）惰性清理
 * - POST：toggle 语义（收藏 → 取消）；assetId 缺失 400
 */
import { beforeEach, describe, expect, it, vi } from "vitest"

import { prisma } from "@/lib/prisma"

const { GET, POST } = await import("../route")

vi.mock("@/lib/auth", () => ({
  auth: vi.fn(() => Promise.resolve({ user: { email: "member@hermesclaw.ai" } })),
}))

vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

vi.mock("@/lib/workspace", () => ({
  buildWorkspaceContext: vi.fn(() =>
    Promise.resolve({ workspaceId: "ws-test-123", role: "MEMBER", userId: "u-test-123" })
  ),
  hasMinRole: vi.fn(() => true),
}))

vi.mock("@/lib/prisma", () => ({
  prisma: {
    studioMediaFavorite: {
      findMany: vi.fn(),
      findUnique: vi.fn(),
      create: vi.fn(),
      delete: vi.fn(),
      deleteMany: vi.fn(),
    },
    asset: { findMany: vi.fn() },
  },
}))

const favMock = vi.mocked(prisma.studioMediaFavorite, true)
const assetMock = vi.mocked(prisma.asset, true)

function jsonReq(body: unknown): Request {
  return new Request("http://localhost/api/growth/studio/media-favorites", {
    method: "POST",
    body: JSON.stringify(body),
  })
}

beforeEach(() => {
  favMock.findMany.mockReset()
  favMock.findUnique.mockReset()
  favMock.create.mockReset()
  favMock.delete.mockReset()
  favMock.deleteMany.mockReset()
  assetMock.findMany.mockReset()
})

describe("media-favorites GET（列表 + 惰性清死链）", () => {
  it("join assets 回填 fileName；已归档资产行被清理且不返回", async () => {
    favMock.findMany.mockResolvedValueOnce([
      { id: "f1", workspaceId: "ws-test-123", userId: "u-test-123", assetId: "a-live", jobType: "image", createdAt: new Date("2026-09-28T00:00:00Z") },
      { id: "f2", workspaceId: "ws-test-123", userId: "u-test-123", assetId: "a-dead", jobType: "video", createdAt: new Date("2026-09-27T00:00:00Z") },
    ] as never)
    assetMock.findMany.mockResolvedValueOnce([
      { id: "a-live", fileName: "cover.png", fileType: "image/png" },
    ] as never)
    favMock.deleteMany.mockResolvedValueOnce({ count: 1 })

    const res = await GET(new Request("http://localhost/x"))
    const json = (await res.json()) as { data: { favorites: Array<{ assetId: string; fileName: string | null }> } }

    expect(json.data.favorites).toHaveLength(1)
    expect(json.data.favorites[0]).toMatchObject({ assetId: "a-live", fileName: "cover.png" })
    expect(favMock.deleteMany).toHaveBeenCalledWith({
      where: { workspaceId: "ws-test-123", userId: "u-test-123", assetId: { in: ["a-dead"] } },
    })
  })

  it("空收藏直接返回空列表（不触发 join/清理）", async () => {
    favMock.findMany.mockResolvedValueOnce([] as never)
    const res = await GET(new Request("http://localhost/x"))
    const json = (await res.json()) as { data: { favorites: unknown[] } }
    expect(json.data.favorites).toEqual([])
    expect(assetMock.findMany).not.toHaveBeenCalled()
  })
})

describe("media-favorites POST（toggle）", () => {
  it("未收藏 → 创建（favorited: true）", async () => {
    favMock.findUnique.mockResolvedValueOnce(null)
    favMock.create.mockResolvedValueOnce({} as never)

    const res = await POST(jsonReq({ assetId: "a-1", jobType: "video" }))
    const json = (await res.json()) as { data: { favorited: boolean } }

    expect(json.data.favorited).toBe(true)
    expect(favMock.create).toHaveBeenCalledWith({
      data: { workspaceId: "ws-test-123", userId: "u-test-123", assetId: "a-1", jobType: "video" },
    })
  })

  it("已收藏 → 删除（favorited: false）", async () => {
    favMock.findUnique.mockResolvedValueOnce({ id: "f-1" } as never)
    favMock.delete.mockResolvedValueOnce({} as never)

    const res = await POST(jsonReq({ assetId: "a-1" }))
    const json = (await res.json()) as { data: { favorited: boolean } }

    expect(json.data.favorited).toBe(false)
    expect(favMock.delete).toHaveBeenCalledWith({
      where: { workspaceId_userId_assetId: { workspaceId: "ws-test-123", userId: "u-test-123", assetId: "a-1" } },
    })
  })

  it("jobType 白名单外收敛为 image（拒绝自由字符串）", async () => {
    favMock.findUnique.mockResolvedValueOnce(null)
    favMock.create.mockResolvedValueOnce({} as never)

    await POST(jsonReq({ assetId: "a-1", jobType: "arbitrary-model-name" }))
    expect(favMock.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ jobType: "image" }),
    })
  })

  it("assetId 缺失 → 400", async () => {
    const res = await POST(jsonReq({}))
    expect(res.status).toBe(400)
  })
})

// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from "vitest"
import { GET } from "../route"
import { prisma } from "@/lib/prisma"
import { getMediaStorage } from "@/lib/server/growth/media-storage"
import { hasMinRole } from "@/lib/workspace"

vi.mock("@/lib/auth", () => ({
  auth: vi.fn(() => Promise.resolve({ user: { email: "member@hermesclaw.ai" } })),
}))

vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

vi.mock("@/lib/workspace", () => ({
  buildWorkspaceContext: vi.fn(() =>
    Promise.resolve({ workspaceId: "ws-test-123", role: "VIEWER", userId: "u-test-123" })
  ),
  hasMinRole: vi.fn(() => true),
}))

vi.mock("@/lib/prisma", () => ({
  prisma: {
    asset: {
      findFirst: vi.fn(),
    },
  },
}))

vi.mock("@/lib/server/growth/media-storage", () => ({
  getMediaStorage: vi.fn(),
}))

const asset = vi.mocked(prisma.asset, true)
const storageGet = vi.fn()

const ASSET_ROW = {
  id: "a-1",
  workspaceId: "ws-test-123",
  brandKitId: null,
  productId: null,
  fileName: "attempt-1.svg",
  fileType: "image/svg+xml",
  fileSize: 1073,
  fileUrl: "/uploads/generation/ws-playwright/attempt-1.svg",
  purpose: "产物",
  source: "generation",
  licenseStatus: "declared",
  licenseNote: null,
  version: 1,
  archivedAt: null,
  createdAt: new Date("2026-09-18T00:00:00Z"),
  updatedAt: new Date("2026-09-18T00:00:00Z"),
}

function makeRouteContext() {
  return { params: Promise.resolve({ id: "a-1" }) }
}

function makeRequest(): Request {
  return new Request(`http://localhost/api/content-factory/assets/a-1/file`, { method: "GET" })
}

describe("GET /api/content-factory/assets/[id]/file", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(hasMinRole).mockReturnValue(true)
    vi.mocked(getMediaStorage).mockReturnValue({
      provider: "local",
      put: vi.fn(),
      get: storageGet,
    } as never)
  })

  it("产物下载 200：fileUrl 解析为 storage key 回源读取，响应头齐备", async () => {
    asset.findFirst.mockResolvedValue(ASSET_ROW as never)
    storageGet.mockResolvedValue(Buffer.from("<svg/>"))

    const res = await GET(makeRequest(), makeRouteContext())

    expect(res.status).toBe(200)
    expect(res.headers.get("Content-Type")).toBe("image/svg+xml")
    expect(res.headers.get("Content-Length")).toBe("6")
    expect(res.headers.get("Content-Disposition")).toContain("filename*=UTF-8''")
    expect(asset.findFirst).toHaveBeenCalledWith({
      where: { id: "a-1", workspaceId: "ws-test-123" },
    })
    expect(storageGet).toHaveBeenCalledWith("generation/ws-playwright/attempt-1.svg")
  })

  it("fileUrl 缺失 → 404 ASSET_FILE_MISSING，不触发 storage 读取", async () => {
    asset.findFirst.mockResolvedValue({ ...ASSET_ROW, fileUrl: null } as never)

    const res = await GET(makeRequest(), makeRouteContext())
    const body = await res.json()

    expect(res.status).toBe(404)
    expect(body.code).toBe("ASSET_FILE_MISSING")
    expect(storageGet).not.toHaveBeenCalled()
  })

  it("storage 读取失败 → 404 ASSET_FILE_UNREADABLE", async () => {
    asset.findFirst.mockResolvedValue(ASSET_ROW as never)
    storageGet.mockRejectedValue(new Error("ENOENT: no such file"))

    const res = await GET(makeRequest(), makeRouteContext())
    const body = await res.json()

    expect(res.status).toBe(404)
    expect(body.code).toBe("ASSET_FILE_UNREADABLE")
    expect(body.error).toContain("ENOENT")
  })

  it("不存在或跨 workspace → 404 ASSET_NOT_FOUND", async () => {
    asset.findFirst.mockResolvedValue(null)

    const res = await GET(makeRequest(), makeRouteContext())
    const body = await res.json()

    expect(res.status).toBe(404)
    expect(body.code).toBe("ASSET_NOT_FOUND")
    expect(storageGet).not.toHaveBeenCalled()
  })

  it("VIEWER 以下角色 → 403 RBAC_DENIED", async () => {
    vi.mocked(hasMinRole).mockReturnValue(false)

    const res = await GET(makeRequest(), makeRouteContext())
    const body = await res.json()

    expect(res.status).toBe(403)
    expect(body.error).toBe("RBAC_DENIED")
    expect(asset.findFirst).not.toHaveBeenCalled()
  })
})

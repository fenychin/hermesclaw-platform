/**
 * /api/recent 路由回归测试（2026-10-19）
 *
 * 长期红线（生产冒烟 §C 发现的历史缺陷）：
 * - 未登录 GET /api/recent 必须返回 401（UNAUTHORIZED），严禁 500
 *   （历史缺陷：手写 buildWorkspaceContext + 业务 catch 把 UnauthorizedError 吞成
 *   「服务器内部错误」，与 /api/agents 等 withRBAC 路由口径不一致）
 * - 已登录正常返回 200 + ETag 缓存头
 */

import { beforeEach, describe, expect, it, vi } from "vitest"

// ── Mock：workspace 上下文（withRBAC 的鉴权来源）────────────────
const mockBuildWorkspaceContext = vi.fn()

vi.mock("@/lib/workspace", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/workspace")>()
  return {
    ...original,
    buildWorkspaceContext: (...args: unknown[]) => mockBuildWorkspaceContext(...args),
  }
})

const mockGetRecentRecords = vi.fn()

vi.mock("@/lib/server/recent-service", () => ({
  getRecentRecords: (...args: unknown[]) => mockGetRecentRecords(...args),
}))

vi.mock("@/lib/logger", () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() },
}))

import { GET } from "../route"
import { UnauthorizedError } from "@/lib/workspace"

function makeRequest(url = "http://localhost:3000/api/recent"): Request {
  return new Request(url)
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe("GET /api/recent · 鉴权语义", () => {
  it("长期红线：未登录必须 401 UNAUTHORIZED（历史缺陷返回 500）", async () => {
    mockBuildWorkspaceContext.mockRejectedValue(new UnauthorizedError("无会话"))
    const res = await GET(makeRequest())
    expect(res.status).toBe(401)
    const body = await res.json()
    expect(body.success).toBe(false)
    expect(body.error).toBe("UNAUTHORIZED")
  })

  it("workspace 成员关系缺失必须 403（fail-closed，非 500）", async () => {
    mockBuildWorkspaceContext.mockRejectedValue(
      new (await import("@/lib/workspace")).ForbiddenError("非 workspace 成员"),
    )
    const res = await GET(makeRequest())
    expect(res.status).toBe(403)
  })
})

describe("GET /api/recent · 正常链路", () => {
  it("已登录返回 200 + records + ETag 缓存头", async () => {
    mockBuildWorkspaceContext.mockResolvedValue({
      workspaceId: "ws-test",
      userId: "u-test",
      role: "MEMBER",
    })
    mockGetRecentRecords.mockResolvedValue({
      records: [{ id: "c1", type: "conversation", title: "测试对话", timestamp: "2026-10-19T00:00:00Z" }],
    })
    const res = await GET(makeRequest())
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.success).toBe(true)
    expect(body.data.records).toHaveLength(1)
    expect(res.headers.get("ETag")).toContain("1-")
    // 上下文参数正确透传给服务层
    expect(mockGetRecentRecords).toHaveBeenCalledWith(
      "ws-test",
      "all",
      "u-test",
      expect.objectContaining({ searchTerm: undefined }),
    )
  })

  it("If-None-Match 命中 ETag 返回 304", async () => {
    mockBuildWorkspaceContext.mockResolvedValue({
      workspaceId: "ws-test",
      userId: "u-test",
      role: "MEMBER",
    })
    mockGetRecentRecords.mockResolvedValue({ records: [] })
    const first = await GET(makeRequest())
    const etag = first.headers.get("ETag")!
    const cached = new Request("http://localhost:3000/api/recent", {
      headers: { "If-None-Match": etag },
    })
    const second = await GET(cached)
    expect(second.status).toBe(304)
  })
})

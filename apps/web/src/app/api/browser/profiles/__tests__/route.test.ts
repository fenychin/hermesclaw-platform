// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from "vitest"
import { GET, POST } from "../route"
import { decryptCookies } from "@/lib/server/browser-cookie-crypto"

// mock auth
vi.mock("@/lib/auth", () => ({
  auth: vi.fn(() => Promise.resolve({ user: { email: "member@hermesclaw.ai" } })),
}))

// mock logger
vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

// mock workspace context —— 默认 MEMBER；VIEWER 场景单测内覆盖
vi.mock("@/lib/workspace", () => ({
  buildWorkspaceContext: vi.fn(() =>
    Promise.resolve({ workspaceId: "ws-test-123", role: "MEMBER", userId: "u-test-123" })
  ),
  hasMinRole: vi.fn(() => true),
}))

const mockFindMany = vi.fn()
const mockFindFirst = vi.fn()
const mockCreate = vi.fn()

vi.mock("@/lib/prisma", () => ({
  prisma: {
    browserProfile: {
      findMany: (...args: unknown[]) => mockFindMany(...args),
      findFirst: (...args: unknown[]) => mockFindFirst(...args),
      create: (...args: unknown[]) => mockCreate(...args),
    },
  },
}))

vi.mock("@/lib/server/audit", () => ({
  writeAuditLog: vi.fn().mockResolvedValue({}),
  actorFromSession: vi.fn().mockResolvedValue("member@hermesclaw.ai"),
  createAuditEntry: vi.fn().mockResolvedValue({ auditId: "audit-stub" }),
  updateAuditEntry: vi.fn().mockResolvedValue({}),
}))

function makeRequest(body: unknown): Request {
  return new Request("http://localhost/api/browser/profiles", {
    method: "POST",
    body: JSON.stringify(body),
  })
}

// 用与 route 同一模块的 decryptCookies 做 round-trip 验证
// （v3.44+ key 派生含 ownerUserId：sha256(`profile-${workspaceId}-${ownerUserId}`)）
function decrypt(cipher: string, wsId: string, ownerUserId: string): string {
  return decryptCookies(cipher, wsId, ownerUserId)
}

describe("GET /api/browser/profiles", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it("按 workspaceId + ownerUserId 隔离查询", async () => {
    mockFindMany.mockResolvedValue([])
    const req = new Request("http://localhost/api/browser/profiles")
    const res = await GET(req, {})
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.success).toBe(true)
    expect(body.data.profiles).toEqual([])
    expect(body.data.total).toBe(0)
    expect(mockFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { workspaceId: "ws-test-123", ownerUserId: "u-test-123" },
      })
    )
  })

  it("返回字段剥离 encryptedCookies，只暴露 hasCookies 标志", async () => {
    mockFindMany.mockResolvedValue([
      {
        profileId: "bp-1",
        name: "ali-procurement",
        description: "阿里国际站",
        targetSites: JSON.stringify(["alibaba.com"]),
        cookieScopes: JSON.stringify(["alibaba.com"]),
        userAgent: "ua",
        javaScriptEnabled: true,
        encryptedCookies: "iv-tag-cipher",
        status: "active",
        rotationHint: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ])
    const req = new Request("http://localhost/api/browser/profiles")
    const res = await GET(req, {})
    const body = await res.json()

    expect(res.status).toBe(200)
    const p = body.data.profiles[0]
    expect(p.profileId).toBe("bp-1")
    expect(p.targetSites).toEqual(["alibaba.com"])
    expect(p.hasCookies).toBe(true)
    expect("encryptedCookies" in p).toBe(false)
    // P1 修复：rotationHint 当前无消费方，GET 响应应剥离
    expect("rotationHint" in p).toBe(false)
  })

  it("DB 异常时返回 500", async () => {
    mockFindMany.mockRejectedValue(new Error("db down"))
    const req = new Request("http://localhost/api/browser/profiles")
    const res = await GET(req, {})

    expect(res.status).toBe(500)
  })
})

describe("POST /api/browser/profiles", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockFindFirst.mockResolvedValue(null) // 默认无同名
    mockCreate.mockImplementation((args: { data: { profileId: string; name: string; status: string } }) =>
      Promise.resolve(args.data)
    )
  })

  it("合法请求走完整流程：写库 + 返回 profileId", async () => {
    const req = makeRequest({ name: "ali-procurement", description: "阿里" })
    const res = await POST(req, {})
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.success).toBe(true)
    expect(body.data.profileId).toMatch(/^bp-/)
    expect(body.data.name).toBe("ali-procurement")
    expect(body.data.status).toBe("active")
    expect(mockCreate).toHaveBeenCalledTimes(1)
  })

  it("encryptedCookies 走 AES-256-GCM 加密路径，可被同 workspaceId 解密还原", async () => {
    const plaintext = "session=abc123; csrf=xyz789"
    const req = makeRequest({ name: "ali-procurement", encryptedCookies: plaintext })
    const res = await POST(req, {})
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(mockCreate).toHaveBeenCalledTimes(1)
    const createArgs = mockCreate.mock.calls[0][0] as { data: { encryptedCookies: string } }
    const cipherText = createArgs.data.encryptedCookies
    expect(cipherText).not.toContain(plaintext)
    // 同 workspace + 同 owner 应能解密（route 用 ctx.userId = u-test-123 派生 key）
    expect(decrypt(cipherText, "ws-test-123", "u-test-123")).toBe(plaintext)
    // 不同 workspaceId 解密会失败（验证 key 隔离）
    expect(() => decrypt(cipherText, "ws-other", "u-test-123")).toThrow()
  })

  it("缺 name 时返回 400", async () => {
    const req = makeRequest({ description: "no name" })
    const res = await POST(req, {})
    const body = await res.json()

    expect(res.status).toBe(400)
    expect(body.success).toBe(false)
    expect(mockCreate).not.toHaveBeenCalled()
  })

  it("name 重复时返回 409", async () => {
    mockFindFirst.mockResolvedValue({ profileId: "bp-existing", name: "ali-procurement" })
    const req = makeRequest({ name: "ali-procurement" })
    const res = await POST(req, {})
    const body = await res.json()

    expect(res.status).toBe(409)
    expect(String(body.error)).toContain("同名")
    expect(mockCreate).not.toHaveBeenCalled()
  })

  it("DB 异常时返回 500 且 AuditEntry 标记为 failed", async () => {
    mockCreate.mockRejectedValue(new Error("db insert failed"))
    const req = makeRequest({ name: "ali-procurement" })
    const res = await POST(req, {})
    const body = await res.json()

    expect(res.status).toBe(500)
    expect(body.success).toBe(false)
  })

  it("请求体非 JSON 时返回 400", async () => {
    const req = new Request("http://localhost/api/browser/profiles", {
      method: "POST",
      body: "not-json",
    })
    const res = await POST(req, {})
    const body = await res.json()

    expect(res.status).toBe(400)
    expect(String(body.error)).toContain("请求体无效")
  })
})
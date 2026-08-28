/**
 * P2 自助配置改造回归测试：GET/POST/PATCH /api/settings/automation-level
 *
 * 验证点：
 *   1. GET 返回 confirmTokenConfigured 布尔状态（读库哈希，不再读 env）
 *   2. GET 响应绝不下发令牌明文（P0-2 安全回归：明文比对唯一发生在 PATCH 服务端）
 *   3. POST 设置确认短语 → 存 sha256 哈希，返回 configured:true
 *   4. POST 短语过短 (<8) / 非法等级 → 400
 *   5. PATCH L3/L4 未配置哈希 → 503（拒绝高危变更）
 *   6. PATCH L4/L3 token 错误 → 400
 *   7. PATCH L4/L3 token 正确 → 200（需用 sha256 与库哈希比对）
 *   8. PATCH L1/L2 不需 token → 200
 *   9. PATCH 非法等级 → 400
 *   10. 审计上下文快照包含 previousLevel / proposedLevel
 */

// @vitest-environment node

import { describe, it, expect, vi, beforeEach } from "vitest"
import crypto from "crypto"

const sha256 = (value: string) => crypto.createHash("sha256").update(value).digest("hex")

// ===== Mock 声明 =====

const mocks = vi.hoisted(() => ({
  prismaFindUnique: vi.fn(),
  prismaUpdate: vi.fn(),
  createAuditEntry: vi.fn(),
  updateAuditEntry: vi.fn(),
}))

vi.mock("@/lib/prisma", () => ({
  prisma: {
    workspace: {
      findUnique: (...args: any[]) => mocks.prismaFindUnique(...args),
      update: (...args: any[]) => mocks.prismaUpdate(...args),
    },
  },
}))

vi.mock("@/lib/server/audit", () => ({
  createAuditEntry: mocks.createAuditEntry,
  updateAuditEntry: mocks.updateAuditEntry,
}))

vi.mock("@/lib/workspace", () => ({
  buildWorkspaceContext: vi.fn(),
}))

vi.mock("@/lib/api-utils", () => ({
  successResponse: (data: any) => Response.json({ success: true, data }),
  errorResponse: (message: string, status: number) =>
    Response.json({ success: false, error: message }, { status }),
}))

vi.mock("@/lib/server/api-handler", () => ({
  withRBAC: (handler: any) => handler,
}))

// ===== Helper =====

async function loadRoute() {
  vi.resetModules()
  const route = await import("../route")
  return { GET: route.GET, POST: route.POST, PATCH: route.PATCH }
}

function buildRequest(method: string, body?: Record<string, unknown>) {
  return new Request("http://localhost/api/settings/automation-level", {
    method,
    headers: { "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  })
}

const hashes = {
  l3: sha256("L3_CORRECT_PHRASE"),
  l4: sha256("L4_CORRECT_PHRASE"),
}

// ===== 测试用例 =====

describe("GET /api/settings/automation-level", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it("P2：confirmTokenConfigured 读库哈希布尔（L3/L4 均配置）", async () => {
    mocks.prismaFindUnique.mockResolvedValue({ automationLevel: "L2", automationL3ConfirmTokenHash: hashes.l3, automationL4ConfirmTokenHash: hashes.l4 })
    const { GET } = await loadRoute()
    const res = await GET(new Request("http://localhost"), { workspaceId: "ws-1", userId: "u-1", role: "OWNER" })
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.data.confirmTokenConfigured).toEqual({ L3: true, L4: true })
    // P0-2 安全回归：响应不含明文短语与哈希
    const raw = JSON.stringify(body)
    expect(raw).not.toContain("L3_CORRECT_PHRASE")
    expect(raw).not.toContain("L4_CORRECT_PHRASE")
    expect(raw).not.toContain(hashes.l3)
    expect(raw).not.toContain("confirmTokenHints")
  })

  it("P2：部分配置反馈（L3 已配置 / L4 未配置）", async () => {
    mocks.prismaFindUnique.mockResolvedValue({ automationLevel: "L2", automationL3ConfirmTokenHash: hashes.l3, automationL4ConfirmTokenHash: null })
    const { GET } = await loadRoute()
    const res = await GET(new Request("http://localhost"), { workspaceId: "ws-1", userId: "u-1", role: "ADMIN" })
    const body = await res.json()

    expect(body.data.confirmTokenConfigured).toEqual({ L3: true, L4: false })
  })
})

describe("POST /api/settings/automation-level（自助设置确认短语）", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.prismaUpdate.mockImplementation(async ({ data }: any) => data)
    mocks.createAuditEntry.mockResolvedValue({ auditId: "audit-1" })
    mocks.updateAuditEntry.mockResolvedValue(undefined)
  })

  it("P2：设置 L3 短语 → 存 sha256 哈希，返回 configured:true", async () => {
    const { POST } = await loadRoute()
    const res = await POST(buildRequest("POST", { level: "L3", token: "L3_CORRECT_PHRASE" }), { workspaceId: "ws-1", userId: "u-1", role: "OWNER" })
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.data.configured).toBe(true)
    expect(mocks.prismaUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ data: { automationL3ConfirmTokenHash: hashes.l3 } }),
    )
    // 审计动作留痕
    expect(mocks.createAuditEntry).toHaveBeenCalledWith(
      expect.objectContaining({ action: "automation.level.change", riskLevel: "medium" }),
    )
  })

  it("P2：设置 L4 短语 → 存 L4 哈希字段", async () => {
    const { POST } = await loadRoute()
    const res = await POST(buildRequest("POST", { level: "L4", token: "L4_CORRECT_PHRASE" }), { workspaceId: "ws-1", userId: "u-1", role: "OWNER" })
    expect(res.status).toBe(200)
    expect(mocks.prismaUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ data: { automationL4ConfirmTokenHash: hashes.l4 } }),
    )
  })

  it("P2：短语过短（<8）→ 400", async () => {
    const { POST } = await loadRoute()
    const res = await POST(buildRequest("POST", { level: "L3", token: "short" }), { workspaceId: "ws-1", userId: "u-1", role: "OWNER" })
    expect(res.status).toBe(400)
    expect(mocks.prismaUpdate).not.toHaveBeenCalled()
  })

  it("P2：非法等级 → 400", async () => {
    const { POST } = await loadRoute()
    const res = await POST(buildRequest("POST", { level: "L5", token: "LONG_ENOUGH_PHRASE" }), { workspaceId: "ws-1", userId: "u-1", role: "OWNER" })
    expect(res.status).toBe(400)
  })
})

describe("PATCH /api/settings/automation-level", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.prismaFindUnique.mockResolvedValue({ automationLevel: "L2", automationL3ConfirmTokenHash: null, automationL4ConfirmTokenHash: null })
    mocks.prismaUpdate.mockImplementation(async ({ data }: any) => ({ automationLevel: data.automationLevel }))
    mocks.createAuditEntry.mockResolvedValue({ auditId: "audit-1" })
    mocks.updateAuditEntry.mockResolvedValue(undefined)
  })

  it("P2：L1 变更不需 token → 200", async () => {
    const { PATCH } = await loadRoute()
    const res = await PATCH(buildRequest("PATCH", { level: "L1" }), { workspaceId: "ws-1", userId: "u-1", role: "OWNER" })
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.data.automationLevel).toBe("L1")
  })

  it("P2：L2 变更不需 token → 200", async () => {
    const { PATCH } = await loadRoute()
    const res = await PATCH(buildRequest("PATCH", { level: "L2" }), { workspaceId: "ws-1", userId: "u-1", role: "OWNER" })
    expect(res.status).toBe(200)
  })

  it("P2：L4 未配置哈希 → 503（拒绝高危变更）", async () => {
    const { PATCH } = await loadRoute()
    const res = await PATCH(buildRequest("PATCH", { level: "L4", confirmToken: "anything" }), { workspaceId: "ws-1", userId: "u-1", role: "OWNER" })
    const body = await res.json()
    expect(res.status).toBe(503)
    expect(body.error).toBe("L4_TOKEN_NOT_CONFIGURED")
    expect(mocks.prismaUpdate).not.toHaveBeenCalled()
  })

  it("P2：L3 未配置哈希 → 503", async () => {
    const { PATCH } = await loadRoute()
    const res = await PATCH(buildRequest("PATCH", { level: "L3", confirmToken: "anything" }), { workspaceId: "ws-1", userId: "u-1", role: "OWNER" })
    expect(res.status).toBe(503)
    expect(mocks.prismaUpdate).not.toHaveBeenCalled()
  })

  it("P2：L4 token 错误 → 400", async () => {
    mocks.prismaFindUnique.mockResolvedValue({ automationLevel: "L2", automationL3ConfirmTokenHash: null, automationL4ConfirmTokenHash: hashes.l4 })
    const { PATCH } = await loadRoute()
    const res = await PATCH(buildRequest("PATCH", { level: "L4", confirmToken: "WRONG_PHRASE" }), { workspaceId: "ws-1", userId: "u-1", role: "OWNER" })
    const body = await res.json()
    expect(res.status).toBe(400)
    expect(body.error).toBe("L4_TOKEN_INVALID")
    expect(mocks.prismaUpdate).not.toHaveBeenCalled()
  })

  it("P2：L3 token 错误 → 400", async () => {
    mocks.prismaFindUnique.mockResolvedValue({ automationLevel: "L2", automationL3ConfirmTokenHash: hashes.l3, automationL4ConfirmTokenHash: null })
    const { PATCH } = await loadRoute()
    const res = await PATCH(buildRequest("PATCH", { level: "L3", confirmToken: "WRONG" }), { workspaceId: "ws-1", userId: "u-1", role: "OWNER" })
    const body = await res.json()
    expect(res.status).toBe(400)
    expect(body.error).toBe("L3_TOKEN_INVALID")
  })

  it("P2：L4 token 正确 → 200（成功变更）", async () => {
    mocks.prismaFindUnique.mockResolvedValue({ automationLevel: "L2", automationL3ConfirmTokenHash: null, automationL4ConfirmTokenHash: hashes.l4 })
    const { PATCH } = await loadRoute()
    const res = await PATCH(buildRequest("PATCH", { level: "L4", confirmToken: "L4_CORRECT_PHRASE" }), { workspaceId: "ws-1", userId: "u-1", role: "OWNER" })
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.data.automationLevel).toBe("L4")
    expect(mocks.prismaUpdate).toHaveBeenCalledWith(expect.objectContaining({ data: { automationLevel: "L4" } }))
    expect(mocks.createAuditEntry).toHaveBeenCalledWith(expect.objectContaining({ action: "automation.level.change", riskLevel: "high" }))
  })

  it("P2：L3 token 正确 → 200", async () => {
    mocks.prismaFindUnique.mockResolvedValue({ automationLevel: "L2", automationL3ConfirmTokenHash: hashes.l3, automationL4ConfirmTokenHash: null })
    const { PATCH } = await loadRoute()
    const res = await PATCH(buildRequest("PATCH", { level: "L3", confirmToken: "L3_CORRECT_PHRASE" }), { workspaceId: "ws-1", userId: "u-1", role: "OWNER" })
    expect(res.status).toBe(200)
    expect(mocks.createAuditEntry).toHaveBeenCalledWith(expect.objectContaining({ riskLevel: "high" }))
  })

  it("P2：非法等级参数 → 400", async () => {
    const { PATCH } = await loadRoute()
    const res = await PATCH(buildRequest("PATCH", { level: "L5" }), { workspaceId: "ws-1", userId: "u-1", role: "OWNER" })
    const body = await res.json()
    expect(res.status).toBe(400)
    expect(body.error).toMatch(/非法的自动化等级参数/)
  })

  it("P2：审计上下文快照包含 previousLevel 与 proposedLevel", async () => {
    const { PATCH } = await loadRoute()
    mocks.prismaFindUnique.mockResolvedValue({ automationLevel: "L2", automationL3ConfirmTokenHash: null, automationL4ConfirmTokenHash: null })
    await PATCH(buildRequest("PATCH", { level: "L1" }), { workspaceId: "ws-1", userId: "u-1", role: "OWNER" })
    expect(mocks.createAuditEntry).toHaveBeenCalledWith(
      expect.objectContaining({
        contextSnapshot: expect.objectContaining({ previousLevel: "L2", proposedLevel: "L1" }),
      }),
    )
  })
})

/**
 * P2-3 / P0-2 回归测试：GET/PATCH /api/settings/automation-level
 *
 * 验证点：
 *   1. GET 返回 confirmTokenConfigured 布尔状态（是否已配置），对所有可见角色一致
 *   2. GET 响应绝不下发令牌明文（P0-2 安全回归：明文比对唯一发生在 PATCH 服务端）
 *   3. PATCH L4 时 env 未配置 token → 503
 *   4. PATCH L4 时 token 错误 → 400
 *   5. PATCH L4 时 token 正确 → 200（需用 stubEnv 重新加载模块）
 *   6. PATCH L1/L2 不需 token → 200
 *   7. PATCH 非法等级 → 400
 */

// @vitest-environment node

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"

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
  withRBAC: (handler: any, _role: string) => handler,
}))

// ===== Helper：用指定 env 重新加载路由模块 =====

async function loadRouteWithEnv(env: Record<string, string | undefined>) {
  // 临时设置 env
  const originals: Record<string, string | undefined> = {}
  for (const [k, v] of Object.entries(env)) {
    originals[k] = process.env[k]
    if (v === undefined) {
      delete process.env[k]
    } else {
      process.env[k] = v
    }
  }

  // 重置模块缓存以重新读取 env
  vi.resetModules()
  const route = await import("../route")
  const { GET, PATCH } = route

  return {
    GET,
    PATCH,
    restore: () => {
      for (const [k, v] of Object.entries(originals)) {
        if (v === undefined) {
          delete process.env[k]
        } else {
          process.env[k] = v
        }
      }
    },
  }
}

function buildRequest(body?: Record<string, unknown>) {
  return new Request("http://localhost/api/settings/automation-level", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  })
}

// ===== 测试用例 =====

describe("GET /api/settings/automation-level", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.prismaFindUnique.mockResolvedValue({ automationLevel: "L2" })
  })

  it("P0-2：OWNER 获取 confirmTokenConfigured 布尔状态，且响应绝不含令牌明文", async () => {
    const { GET, restore } = await loadRouteWithEnv({
      AUTOMATION_L3_CONFIRM_TOKEN: "L3_SECRET_PHRASE",
      AUTOMATION_L4_CONFIRM_TOKEN: "L4_SECRET_PHRASE",
    })
    try {
      const ctx = { workspaceId: "ws-1", userId: "u-1", role: "OWNER" }
      const res = await GET(new Request("http://localhost"), ctx)
      const body = await res.json()

      expect(res.status).toBe(200)
      expect(body.data.confirmTokenConfigured).toEqual({
        L3: true,
        L4: true,
      })
      // P0-2 安全回归：即使角色是 OWNER，明文短语也绝不能出现在响应中
      const raw = JSON.stringify(body)
      expect(raw).not.toContain("L3_SECRET_PHRASE")
      expect(raw).not.toContain("L4_SECRET_PHRASE")
      expect(raw).not.toContain("confirmTokenHints")
    } finally {
      restore()
    }
  })

  it("P0-2：布尔配置状态非敏感，对所有角色一致（ADMIN）", async () => {
    const { GET, restore } = await loadRouteWithEnv({
      AUTOMATION_L3_CONFIRM_TOKEN: "L3_SECRET_PHRASE",
      AUTOMATION_L4_CONFIRM_TOKEN: "L4_SECRET_PHRASE",
    })
    try {
      const ctx = { workspaceId: "ws-1", userId: "u-1", role: "ADMIN" }
      const res = await GET(new Request("http://localhost"), ctx)
      const body = await res.json()

      expect(res.status).toBe(200)
      expect(body.data.confirmTokenConfigured).toEqual({
        L3: true,
        L4: true,
      })
    } finally {
      restore()
    }
  })

  it("P0-2：VIEWER 同样可获取布尔状态，且正确反映部分配置（L3 已配置 / L4 未配置）", async () => {
    const { GET, restore } = await loadRouteWithEnv({
      AUTOMATION_L3_CONFIRM_TOKEN: "L3_SECRET",
    })
    try {
      const ctx = { workspaceId: "ws-1", userId: "u-1", role: "VIEWER" }
      const res = await GET(new Request("http://localhost"), ctx)
      const body = await res.json()

      expect(body.data.confirmTokenConfigured).toEqual({
        L3: true,
        L4: false,
      })
    } finally {
      restore()
    }
  })
})

describe("PATCH /api/settings/automation-level", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.prismaFindUnique.mockResolvedValue({ automationLevel: "L2" })
    mocks.prismaUpdate.mockImplementation(async ({ data }: any) => ({
      automationLevel: data.automationLevel,
    }))
    mocks.createAuditEntry.mockResolvedValue({ auditId: "audit-1" })
    mocks.updateAuditEntry.mockResolvedValue(undefined)
  })

  it("P2-3：L1 变更不需 token → 200", async () => {
    const { PATCH, restore } = await loadRouteWithEnv({})
    try {
      const ctx = { workspaceId: "ws-1", userId: "u-1", role: "OWNER" }
      const res = await PATCH(buildRequest({ level: "L1" }), ctx)
      const body = await res.json()

      expect(res.status).toBe(200)
      expect(body.data.automationLevel).toBe("L1")
    } finally {
      restore()
    }
  })

  it("P2-3：L2 变更不需 token → 200", async () => {
    const { PATCH, restore } = await loadRouteWithEnv({})
    try {
      const ctx = { workspaceId: "ws-1", userId: "u-1", role: "OWNER" }
      const res = await PATCH(buildRequest({ level: "L2" }), ctx)

      expect(res.status).toBe(200)
    } finally {
      restore()
    }
  })

  it("P2-3：L4 env 未配置 token → 503（拒绝高危变更）", async () => {
    const { PATCH, restore } = await loadRouteWithEnv({
      AUTOMATION_L4_CONFIRM_TOKEN: undefined,
    })
    try {
      const ctx = { workspaceId: "ws-1", userId: "u-1", role: "OWNER" }
      const res = await PATCH(buildRequest({ level: "L4", confirmToken: "anything" }), ctx)
      const body = await res.json()

      expect(res.status).toBe(503)
      expect(body.error).toBe("L4_TOKEN_NOT_CONFIGURED")
      expect(body.message).toMatch(/未配置 AUTOMATION_L4_CONFIRM_TOKEN/)
      // 不应触发 prisma.update
      expect(mocks.prismaUpdate).not.toHaveBeenCalled()
    } finally {
      restore()
    }
  })

  it("P2-3：L3 env 未配置 token → 503", async () => {
    const { PATCH, restore } = await loadRouteWithEnv({
      AUTOMATION_L3_CONFIRM_TOKEN: undefined,
    })
    try {
      const ctx = { workspaceId: "ws-1", userId: "u-1", role: "OWNER" }
      const res = await PATCH(buildRequest({ level: "L3", confirmToken: "anything" }), ctx)
      const body = await res.json()

      expect(res.status).toBe(503)
      expect(body.error).toBe("L3_TOKEN_NOT_CONFIGURED")
      expect(mocks.prismaUpdate).not.toHaveBeenCalled()
    } finally {
      restore()
    }
  })

  it("P2-3：L4 token 错误 → 400", async () => {
    const { PATCH, restore } = await loadRouteWithEnv({
      AUTOMATION_L4_CONFIRM_TOKEN: "CORRECT_L4_PHRASE",
    })
    try {
      const ctx = { workspaceId: "ws-1", userId: "u-1", role: "OWNER" }
      const res = await PATCH(buildRequest({ level: "L4", confirmToken: "WRONG_PHRASE" }), ctx)
      const body = await res.json()

      expect(res.status).toBe(400)
      expect(body.error).toBe("L4_TOKEN_INVALID")
      expect(mocks.prismaUpdate).not.toHaveBeenCalled()
    } finally {
      restore()
    }
  })

  it("P2-3：L3 token 错误 → 400", async () => {
    const { PATCH, restore } = await loadRouteWithEnv({
      AUTOMATION_L3_CONFIRM_TOKEN: "CORRECT_L3_PHRASE",
    })
    try {
      const ctx = { workspaceId: "ws-1", userId: "u-1", role: "OWNER" }
      const res = await PATCH(buildRequest({ level: "L3", confirmToken: "WRONG" }), ctx)
      const body = await res.json()

      expect(res.status).toBe(400)
      expect(body.error).toBe("L3_TOKEN_INVALID")
    } finally {
      restore()
    }
  })

  it("P2-3：L4 token 正确 → 200（成功变更）", async () => {
    const { PATCH, restore } = await loadRouteWithEnv({
      AUTOMATION_L4_CONFIRM_TOKEN: "CONFIRM_L4_RELEASE_ALL_RISKS",
    })
    try {
      const ctx = { workspaceId: "ws-1", userId: "u-1", role: "OWNER" }
      const res = await PATCH(
        buildRequest({ level: "L4", confirmToken: "CONFIRM_L4_RELEASE_ALL_RISKS" }),
        ctx,
      )
      const body = await res.json()

      expect(res.status).toBe(200)
      expect(body.data.automationLevel).toBe("L4")
      expect(mocks.prismaUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          data: { automationLevel: "L4" },
        }),
      )
      // 审计应记录为 high risk
      expect(mocks.createAuditEntry).toHaveBeenCalledWith(
        expect.objectContaining({
          action: "automation.level.change",
          riskLevel: "high",
        }),
      )
    } finally {
      restore()
    }
  })

  it("P2-3：L3 token 正确 → 200", async () => {
    const { PATCH, restore } = await loadRouteWithEnv({
      AUTOMATION_L3_CONFIRM_TOKEN: "CONFIRM_L3_SUPERVISED_AUTO",
    })
    try {
      const ctx = { workspaceId: "ws-1", userId: "u-1", role: "OWNER" }
      const res = await PATCH(
        buildRequest({ level: "L3", confirmToken: "CONFIRM_L3_SUPERVISED_AUTO" }),
        ctx,
      )

      expect(res.status).toBe(200)
      expect(mocks.createAuditEntry).toHaveBeenCalledWith(
        expect.objectContaining({ riskLevel: "high" }),
      )
    } finally {
      restore()
    }
  })

  it("非法等级参数 → 400", async () => {
    const { PATCH, restore } = await loadRouteWithEnv({})
    try {
      const ctx = { workspaceId: "ws-1", userId: "u-1", role: "OWNER" }
      const res = await PATCH(buildRequest({ level: "L5" }), ctx)
      const body = await res.json()

      expect(res.status).toBe(400)
      expect(body.error).toMatch(/非法的自动化等级参数/)
    } finally {
      restore()
    }
  })

  it("审计上下文快照包含 previousLevel 与 proposedLevel", async () => {
    const { PATCH, restore } = await loadRouteWithEnv({})
    try {
      mocks.prismaFindUnique.mockResolvedValue({ automationLevel: "L2" })
      const ctx = { workspaceId: "ws-1", userId: "u-1", role: "OWNER" }
      await PATCH(buildRequest({ level: "L1" }), ctx)

      expect(mocks.createAuditEntry).toHaveBeenCalledWith(
        expect.objectContaining({
          contextSnapshot: expect.objectContaining({
            previousLevel: "L2",
            proposedLevel: "L1",
          }),
        }),
      )
    } finally {
      restore()
    }
  })
})

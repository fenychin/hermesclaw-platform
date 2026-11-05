// @vitest-environment node
/**
 * 登录路由 DISABLED 分支回归测试（2026-11-06 ADMIN 反馈）
 *
 * 背景：邀约已关闭/过期的账户被治理联动禁用后再次登录，此前只能看到通用
 * 「账户已被禁用，请联系管理员」，用户误以为是平台 bug。现在登录闸门区分
 * 「邀约治理禁用」（code=ACCOUNT_EXPIRED，文案「账户已过期，请联系管理员」，
 * 前端登录页弹窗告示）与其他禁用来源（通用文案）。
 *
 * [长期红线] 断言要点：
 *   1. DISABLED + 邀约过期 → 403 { error: "账户已过期，请联系管理员",
 *      code: "ACCOUNT_EXPIRED" }（前端弹窗契约）；
 *   2. DISABLED + 非邀约来源 → 403 通用禁用文案、无 code（不误报「已过期」）；
 *   3. 正常 ACTIVE 账户登录不受影响（成功路径回归护栏）。
 */

/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, beforeEach, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  rateLimitDistributed: vi.fn(),
  getClientIp: vi.fn(),
  userFindUnique: vi.fn(),
  loginAttemptCreate: vi.fn(),
  loginAttemptFindMany: vi.fn(),
  bcryptCompare: vi.fn(),
  invalidateWorkspaceCache: vi.fn(),
  memberFindMany: vi.fn(),
  workspaceCreate: vi.fn(),
  memberCreate: vi.fn(),
  isInviteExpiredAccount: vi.fn(),
}))

vi.mock("@/lib/rate-limit", () => ({
  rateLimitDistributed: (...a: any[]) => mocks.rateLimitDistributed(...a),
  getClientIp: () => "203.0.113.9",
}))

vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: { findUnique: (...a: any[]) => mocks.userFindUnique(...a) },
    loginAttempt: {
      create: (...a: any[]) => mocks.loginAttemptCreate(...a),
      findMany: (...a: any[]) => mocks.loginAttemptFindMany(...a),
    },
    workspaceMember: {
      findMany: (...a: any[]) => mocks.memberFindMany(...a),
      create: (...a: any[]) => mocks.memberCreate(...a),
    },
    workspace: { create: (...a: any[]) => mocks.workspaceCreate(...a) },
  },
}))

vi.mock("bcryptjs", () => ({
  default: { compare: (...a: any[]) => mocks.bcryptCompare(...a) },
}))

vi.mock("@/lib/workspace", () => ({
  invalidateWorkspaceCache: (...a: any[]) => mocks.invalidateWorkspaceCache(...a),
}))

vi.mock("@/lib/server/invite/disabled-account-reason", () => ({
  isInviteExpiredAccount: (...a: any[]) => mocks.isInviteExpiredAccount(...a),
}))

import { POST } from "../route"

function makeReq(body: Record<string, unknown>) {
  return new Request("http://localhost/api/auth/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  })
}

function baseUser(overrides: Record<string, unknown> = {}) {
  return {
    id: "u-1",
    email: "tester@example.com",
    name: "tester",
    password: "$2a$10$hashed",
    status: "ACTIVE",
    mustChangePassword: false,
    ...overrides,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.rateLimitDistributed.mockResolvedValue(true)
  mocks.loginAttemptCreate.mockResolvedValue({})
  mocks.loginAttemptFindMany.mockResolvedValue([]) // 未锁定
  mocks.memberFindMany.mockResolvedValue([
    { workspaceId: "ws-user-1", role: "OWNER" },
  ])
  mocks.isInviteExpiredAccount.mockResolvedValue(false)
})

describe("POST /api/auth/login DISABLED 分支（邀约过期专属告示，2026-11-06）", () => {
  it("[长期红线] DISABLED + 邀约过期 → 403「账户已过期，请联系管理员」+ code=ACCOUNT_EXPIRED", async () => {
    mocks.userFindUnique.mockResolvedValueOnce(baseUser({ status: "DISABLED" }))
    mocks.isInviteExpiredAccount.mockResolvedValueOnce(true)

    const res = await POST(makeReq({ email: "tester@example.com", password: "any" }) as any)
    const body = await res.json()

    expect(res.status).toBe(403)
    expect(body.error).toBe("账户已过期，请联系管理员")
    expect(body.code).toBe("ACCOUNT_EXPIRED")
    // 判定基于 userId（非登录名），且无论密码对错返回同一响应（P3 N-04 约束）
    expect(mocks.isInviteExpiredAccount).toHaveBeenCalledWith("u-1")
    expect(mocks.bcryptCompare).not.toHaveBeenCalled()
  })

  it("[长期红线] DISABLED + 非邀约来源 → 403 通用禁用文案、无 code（不误报已过期）", async () => {
    mocks.userFindUnique.mockResolvedValueOnce(baseUser({ status: "DISABLED" }))
    mocks.isInviteExpiredAccount.mockResolvedValueOnce(false)

    const res = await POST(makeReq({ email: "tester@example.com", password: "any" }) as any)
    const body = await res.json()

    expect(res.status).toBe(403)
    expect(body.error).toBe("账户已被禁用，请联系管理员")
    expect(body.code).toBeUndefined()
  })

  it("正常 ACTIVE 账户登录不受影响（成功路径回归护栏）", async () => {
    mocks.userFindUnique.mockResolvedValueOnce(baseUser())
    mocks.bcryptCompare.mockResolvedValueOnce(true)

    const res = await POST(makeReq({ email: "tester@example.com", password: "right" }) as any)
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.success).toBe(true)
    expect(body.workspaceId).toBe("ws-user-1")
    // ACTIVE 账户不触发邀约过期判定
    expect(mocks.isInviteExpiredAccount).not.toHaveBeenCalled()
  })
})

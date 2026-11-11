// @vitest-environment node
/**
 * checkTesterBindingGuard 请求级 TESTER 绑定守卫回归测试
 * （2026-10-23 修复「已关闭/已过期仍可用」缺口 3 —— 最后防线；
 *   2026-11-05 治理修订「过期即禁登录」：binding 缺失改条件放行 + fail-closed 兜底）
 *
 * [长期红线] 断言要点：
 *   1. kind=TESTER 且 binding 非 ACTIVE → 403 fail-closed + RBAC_DENIED 审计；
 *   2. binding 缺失 → 仅当该 ws 直接挂着 ACTIVE 且未过期的 campaign
 *      （waitlist 审批形态，受邀窗口内）才放行；否则 403 fail-closed
 *      （历史事实证明「TESTER ws 无 binding」可长期存在且等同使用权应终止）；
 *   3. 非 TESTER workspace（管理员/用户 ws）零绑定查询（性能不变）；
 *   4. 匿名请求（无 userId）直接放行（由上游 401 链路处理）；
 *   5. 守卫自身异常 fail-open（主闸门 User.status=DISABLED 在 auth 层
 *      fail-closed）。
 */

import { describe, it, expect, beforeEach, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  workspaceFindUnique: vi.fn(),
  bindingFindFirst: vi.fn(),
  campaignFindFirst: vi.fn(),
  writeAuditLog: vi.fn(),
}))

vi.mock("@/lib/prisma", () => ({
  prisma: {
    workspace: { findUnique: mocks.workspaceFindUnique },
    testerWorkspaceBinding: { findFirst: mocks.bindingFindFirst },
    inviteCampaign: { findFirst: mocks.campaignFindFirst },
  },
}))

vi.mock("@/lib/server/audit", () => ({
  writeAuditLog: mocks.writeAuditLog,
}))

vi.mock("@/lib/logger", () => ({
  logger: { error: vi.fn(), warn: vi.fn() },
}))

import { checkTesterBindingGuard } from "@/lib/server/tester-binding-guard"

function makeCtx(workspaceId: string, userId?: string) {
  return { workspaceId, role: "MEMBER" as const, userId }
}

function makeRequest(path = "/api/chat") {
  return new Request(`http://localhost${path}`, { method: "POST" })
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.writeAuditLog.mockResolvedValue(undefined)
})

describe("checkTesterBindingGuard", () => {
  it("[长期红线] kind=TESTER 且 binding=REVOKED → 403 fail-closed + RBAC_DENIED 审计", async () => {
    mocks.workspaceFindUnique.mockResolvedValueOnce({ kind: "TESTER" })
    mocks.bindingFindFirst.mockResolvedValueOnce({
      bindingId: "b-1",
      status: "REVOKED",
    })

    const res = await checkTesterBindingGuard(
      makeRequest("/api/agents"),
      makeCtx("ws-tester-1", "u-1"),
    )

    expect(res).not.toBeNull()
    expect(res!.status).toBe(403)
    const body = await res!.json()
    expect(body.error).toBe("TESTER_BINDING_INACTIVE")
    expect(mocks.writeAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        actor: "u-1",
        action: "RBAC_DENIED",
        targetType: "TesterWorkspaceBinding",
        targetId: "b-1",
        workspaceId: "ws-tester-1",
      }),
    )
    // 已有 binding 时不得走 campaign 兜底通道
    expect(mocks.campaignFindFirst).not.toHaveBeenCalled()
  })

  it("kind=TESTER 且 binding=ACTIVE → 放行", async () => {
    mocks.workspaceFindUnique.mockResolvedValueOnce({ kind: "TESTER" })
    mocks.bindingFindFirst.mockResolvedValueOnce({
      bindingId: "b-2",
      status: "ACTIVE",
    })

    const res = await checkTesterBindingGuard(
      makeRequest(),
      makeCtx("ws-tester-2", "u-2"),
    )
    expect(res).toBeNull()
    expect(mocks.writeAuditLog).not.toHaveBeenCalled()
    expect(mocks.campaignFindFirst).not.toHaveBeenCalled()
  })

  it("[长期红线] kind=TESTER 且 binding 缺失、无直接挂载 campaign → 403 fail-closed", async () => {
    mocks.workspaceFindUnique.mockResolvedValueOnce({ kind: "TESTER" })
    mocks.bindingFindFirst.mockResolvedValueOnce(null)
    mocks.campaignFindFirst.mockResolvedValueOnce(null)

    const res = await checkTesterBindingGuard(
      makeRequest(),
      makeCtx("ws-tester-3", "u-3"),
    )
    expect(res).not.toBeNull()
    expect(res!.status).toBe(403)
    const body = await res!.json()
    expect(body.error).toBe("TESTER_BINDING_INACTIVE")
    expect(mocks.campaignFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          workspaceId: "ws-tester-3",
          status: "ACTIVE",
        }),
      }),
    )
  })

  it("[长期红线] binding 缺失 + campaign ACTIVE 且未过期（waitlist 受邀窗口内）→ 放行", async () => {
    mocks.workspaceFindUnique.mockResolvedValueOnce({ kind: "TESTER" })
    mocks.bindingFindFirst.mockResolvedValueOnce(null)
    mocks.campaignFindFirst.mockResolvedValueOnce({ campaignId: "cmp-live" })

    const res = await checkTesterBindingGuard(
      makeRequest(),
      makeCtx("ws-tester-4", "u-4"),
    )
    expect(res).toBeNull()
    expect(mocks.writeAuditLog).not.toHaveBeenCalled()
  })

  it("[长期红线] binding 缺失 + campaign 已 EXPIRED → 403 fail-closed", async () => {
    mocks.workspaceFindUnique.mockResolvedValueOnce({ kind: "TESTER" })
    mocks.bindingFindFirst.mockResolvedValueOnce(null)
    // 查询条件含 status=ACTIVE + expiresAt > now，EXPIRED campaign 不会命中
    mocks.campaignFindFirst.mockResolvedValueOnce(null)

    const res = await checkTesterBindingGuard(
      makeRequest(),
      makeCtx("ws-tester-5", "u-5"),
    )
    expect(res).not.toBeNull()
    expect(res!.status).toBe(403)
  })

  it("[长期红线] binding 缺失的拒绝带 MISSING 审计与 targetId=workspaceId", async () => {
    mocks.workspaceFindUnique.mockResolvedValueOnce({ kind: "TESTER" })
    mocks.bindingFindFirst.mockResolvedValueOnce(null)
    mocks.campaignFindFirst.mockResolvedValueOnce(null)

    await checkTesterBindingGuard(makeRequest(), makeCtx("ws-tester-6", "u-6"))

    expect(mocks.writeAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        actor: "u-6",
        action: "RBAC_DENIED",
        targetId: "ws-tester-6",
        contextSnapshot: expect.objectContaining({ bindingStatus: "MISSING" }),
      }),
    )
  })

  it("[长期红线] 非 TESTER workspace 不触发绑定查询（管理员/用户 ws 零额外开销）", async () => {
    mocks.workspaceFindUnique.mockResolvedValueOnce({ kind: "USER" })

    const res = await checkTesterBindingGuard(
      makeRequest(),
      makeCtx("ws-user-1", "u-7"),
    )
    expect(res).toBeNull()
    expect(mocks.bindingFindFirst).not.toHaveBeenCalled()
    expect(mocks.campaignFindFirst).not.toHaveBeenCalled()
  })

  it("匿名请求（无 userId）直接放行", async () => {
    const res = await checkTesterBindingGuard(makeRequest(), makeCtx("ws-anon"))
    expect(res).toBeNull()
    expect(mocks.workspaceFindUnique).not.toHaveBeenCalled()
  })

  it("守卫自身异常 fail-open 放行（主闸门在 auth 层 fail-closed）", async () => {
    mocks.workspaceFindUnique.mockRejectedValueOnce(new Error("db boom"))

    const res = await checkTesterBindingGuard(
      makeRequest(),
      makeCtx("ws-tester-err", "u-8"),
    )
    expect(res).toBeNull()
  })
})

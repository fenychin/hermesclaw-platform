// @vitest-environment node
/**
 * P2 管控与告警测试（2026-09-05，docs/invite-governance-closure-hardening.md §B/§B2）
 *
 * 账户级 suspend/resume 关键要素防回归：
 *   1. suspend 五步事务：binding ACTIVE→REVOKED（条件 updateMany 防并发）+ User DISABLED
 *      + ISSUED token REVOKED + TESTER ws 调度置停 + 事务内审计 tester.account.suspend；
 *   2. 事务外 best-effort 取消进行中 WorkflowRun（失败不回滚、不计入阻塞）；
 *   3. resume：邮箱指纹一致性校验（token 未被改绑）+ 原地恢复 + 审计 tester.account.resume；
 *   4. 幂等短路：并发双暂停 / 双恢复返回 already-* 而非重复审计；
 *   5. 路由契约：suspend 走 checkAutomationGate(high) + requireGlobalAdmin；resume 免门禁；
 *   6. B2 降级提醒动作条（暂停/加额度/忽略，默认 N=5）+ userStatus 区分「已暂停/已撤销」。
 *
 * 单元测试走 mock prisma；路由/前端用源码级断言（与 governance-accounts-p1.test.ts 同模式）。
 */

import { describe, it, expect, beforeEach, vi } from "vitest"
import * as fs from "fs"
import * as path from "path"
import { AuditAction } from "@orrix/agent-os/event-contracts"
import { WEB_ROOT } from "@/test/app-root"

// ---------------------------------------------------------------
// 第一部分：suspend/resume 服务单元测试（mock prisma）
// ---------------------------------------------------------------

const mocks = vi.hoisted(() => ({
  bindingFindUnique: vi.fn(),
  bindingUpdateMany: vi.fn(),
  userUpdateMany: vi.fn(),
  userFindUnique: vi.fn(),
  tokenUpdateMany: vi.fn(),
  scheduleUpdateMany: vi.fn(),
  auditLogCreate: vi.fn(),
  runFindMany: vi.fn(),
  cancelWorkflowRun: vi.fn(),
  transaction: vi.fn(),
  fingerprintEmail: vi.fn(),
}))

vi.mock("@/lib/prisma", () => ({
  prisma: {
    testerWorkspaceBinding: {
      findUnique: mocks.bindingFindUnique,
      updateMany: mocks.bindingUpdateMany,
    },
    user: {
      updateMany: mocks.userUpdateMany,
      findUnique: mocks.userFindUnique,
    },
    inviteToken: {
      updateMany: mocks.tokenUpdateMany,
    },
    userSchedule: {
      updateMany: mocks.scheduleUpdateMany,
    },
    auditLog: {
      create: mocks.auditLogCreate,
    },
    workflowRun: {
      findMany: mocks.runFindMany,
    },
    $transaction: mocks.transaction,
  },
}))

vi.mock("@/lib/server/workflow/runtime-engine", () => ({
  cancelWorkflowRun: mocks.cancelWorkflowRun,
}))

vi.mock("@/lib/server/invite/token-hash", () => ({
  fingerprintEmail: mocks.fingerprintEmail,
}))

import {
  suspendCampaignAccount,
  resumeCampaignAccount,
} from "@/lib/server/account-suspend"

/** 事务 mock：以共享 tx 对象执行回调（各 updateMany/create 均为共享 vi.fn） */
function txOf() {
  return {
    testerWorkspaceBinding: { updateMany: mocks.bindingUpdateMany },
    user: { updateMany: mocks.userUpdateMany },
    inviteToken: { updateMany: mocks.tokenUpdateMany },
    userSchedule: { updateMany: mocks.scheduleUpdateMany },
    auditLog: { create: mocks.auditLogCreate },
  }
}

const ACTIVE_BINDING = {
  bindingId: "b-1",
  userId: "u-1",
  workspaceId: "ws-t-1",
  campaignId: "camp-1",
  tokenId: "tok-1",
  status: "ACTIVE",
}

function setupSuspendDefaults() {
  mocks.bindingFindUnique.mockResolvedValue({ ...ACTIVE_BINDING })
  mocks.bindingUpdateMany.mockResolvedValue({ count: 1 })
  mocks.userUpdateMany.mockResolvedValue({ count: 1 })
  mocks.tokenUpdateMany.mockResolvedValue({ count: 1 })
  mocks.scheduleUpdateMany.mockResolvedValue({ count: 2 })
  mocks.auditLogCreate.mockResolvedValue({})
  mocks.runFindMany.mockResolvedValue([{ runId: "run-1" }, { runId: "run-2" }])
  mocks.cancelWorkflowRun.mockResolvedValue(undefined)
  mocks.transaction.mockImplementation(
    async (fn: (tx: unknown) => unknown) => fn(txOf()),
  )
}

function setupResumeDefaults() {
  mocks.bindingFindUnique.mockResolvedValue({
    ...ACTIVE_BINDING,
    status: "REVOKED",
    token: { emailFingerprint: "fp:a@x.com", status: "REDEEMED" },
  })
  mocks.userFindUnique.mockResolvedValue({
    id: "u-1",
    email: "a@x.com",
  })
  mocks.fingerprintEmail.mockImplementation((email: string) => `fp:${email}`)
  mocks.bindingUpdateMany.mockResolvedValue({ count: 1 })
  mocks.userUpdateMany.mockResolvedValue({ count: 1 })
  mocks.scheduleUpdateMany.mockResolvedValue({ count: 2 })
  mocks.auditLogCreate.mockResolvedValue({})
  mocks.transaction.mockImplementation(
    async (fn: (tx: unknown) => unknown) => fn(txOf()),
  )
}

describe("suspendCampaignAccount（P2 账户暂停）", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    setupSuspendDefaults()
  })

  it("成功暂停：五步事务按序联动 + 审计 tester.account.suspend", async () => {
    const result = await suspendCampaignAccount({
      bindingId: "b-1",
      campaignId: "camp-1",
      actor: "admin-1",
      reason: "预算连续耗尽",
    })

    expect(result).toEqual({
      kind: "success",
      bindingId: "b-1",
      userId: "u-1",
      workspaceId: "ws-t-1",
      revokedTokenCount: 1,
      disabledScheduleCount: 2,
      cancelledRunCount: 2,
      // 92a4ae8e 停用保活豁免批次新增：disableUser 默认 true，mock userUpdateMany count=1
      disabledUserCount: 1,
    })

    // 1. binding 条件更新（WHERE status='ACTIVE' 防并发）
    expect(mocks.bindingUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { bindingId: "b-1", status: "ACTIVE" },
        data: expect.objectContaining({
          status: "REVOKED",
          revokedBy: "admin-1",
        }),
      }),
    )
    // 2. User DISABLED
    expect(mocks.userUpdateMany).toHaveBeenCalledWith({
      where: { id: "u-1", status: "ACTIVE" },
      data: { status: "DISABLED" },
    })
    // 3. ISSUED token REVOKED
    expect(mocks.tokenUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { tokenId: "tok-1", status: "ISSUED" },
        data: expect.objectContaining({
          status: "REVOKED",
          revokedReason: "account_suspended:b-1",
        }),
      }),
    )
    // 4. TESTER ws 调度置停
    expect(mocks.scheduleUpdateMany).toHaveBeenCalledWith({
      where: { workspaceId: "ws-t-1", enabled: true },
      data: { enabled: false },
    })
    // 5. 事务内审计（riskLevel=high + contextSnapshot）
    expect(mocks.auditLogCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        workspaceId: "ws-t-1",
        actor: "admin-1",
        action: AuditAction.TESTER_ACCOUNT_SUSPEND,
        targetType: "TesterWorkspaceBinding",
        targetId: "b-1",
        riskLevel: "high",
        status: "success",
      }),
    })
    const auditArg = mocks.auditLogCreate.mock.calls[0][0] as {
      data: { contextSnapshot: Record<string, unknown> }
    }
    expect(auditArg.data.contextSnapshot).toEqual(
      expect.objectContaining({
        campaignId: "camp-1",
        bindingId: "b-1",
        userId: "u-1",
        accountStatus: "DISABLED",
        revokedTokenCount: 1,
        disabledScheduleCount: 2,
        reason: "预算连续耗尽",
      }),
    )
    // contextSnapshot 不含明文 email（PII 最小化）
    expect(JSON.stringify(auditArg.data.contextSnapshot)).not.toContain("@")
  })

  it("事务外 best-effort 取消活跃 run：逐条调用 cancelWorkflowRun（自带审计，不入主事务）", async () => {
    await suspendCampaignAccount({
      bindingId: "b-1",
      campaignId: "camp-1",
      actor: "admin-1",
    })

    expect(mocks.runFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          workspaceId: "ws-t-1",
          status: { in: ["pending", "running", "waiting"] },
        }),
      }),
    )
    expect(mocks.cancelWorkflowRun).toHaveBeenCalledTimes(2)
    expect(mocks.cancelWorkflowRun).toHaveBeenNthCalledWith(
      1,
      "run-1",
      "ws-t-1",
      "admin-1",
    )
  })

  it("run 取消失败不阻塞暂停：cancelledRunCount=0 且结果仍为 success", async () => {
    mocks.cancelWorkflowRun.mockRejectedValue(new Error("engine busy"))

    const result = await suspendCampaignAccount({
      bindingId: "b-1",
      campaignId: "camp-1",
      actor: "admin-1",
    })

    expect(result.kind).toBe("success")
    expect(
      (result as { kind: string; cancelledRunCount: number }).cancelledRunCount,
    ).toBe(0)
  })

  it("无 tokenId 时跳过 token 撤销（幂等 no-op）", async () => {
    mocks.bindingFindUnique.mockResolvedValue({
      ...ACTIVE_BINDING,
      tokenId: null,
    })

    const result = await suspendCampaignAccount({
      bindingId: "b-1",
      campaignId: "camp-1",
      actor: "admin-1",
    })

    expect(result.kind).toBe("success")
    expect(mocks.tokenUpdateMany).not.toHaveBeenCalled()
    expect(
      (result as { kind: string; revokedTokenCount: number }).revokedTokenCount,
    ).toBe(0)
  })

  it("binding 不存在 → not-found；不属于该 campaign → binding-not-in-campaign", async () => {
    mocks.bindingFindUnique.mockResolvedValue(null)
    expect(
      await suspendCampaignAccount({
        bindingId: "b-x",
        campaignId: "camp-1",
        actor: "admin-1",
      }),
    ).toEqual({ kind: "not-found" })

    mocks.bindingFindUnique.mockResolvedValue({
      ...ACTIVE_BINDING,
      campaignId: "camp-other",
    })
    expect(
      await suspendCampaignAccount({
        bindingId: "b-1",
        campaignId: "camp-1",
        actor: "admin-1",
      }),
    ).toEqual({ kind: "binding-not-in-campaign", bindingId: "b-1" })

    expect(mocks.transaction).not.toHaveBeenCalled()
  })

  it("已 REVOKED → already-suspended（幂等，不重复审计）", async () => {
    mocks.bindingFindUnique.mockResolvedValue({
      ...ACTIVE_BINDING,
      status: "REVOKED",
    })

    expect(
      await suspendCampaignAccount({
        bindingId: "b-1",
        campaignId: "camp-1",
        actor: "admin-1",
      }),
    ).toEqual({ kind: "already-suspended", bindingId: "b-1" })
    expect(mocks.transaction).not.toHaveBeenCalled()
  })

  it("并发双暂停：条件 updateMany count=0 → 事务内短路为 already-suspended（无双份审计）", async () => {
    mocks.bindingUpdateMany.mockResolvedValue({ count: 0 })

    const result = await suspendCampaignAccount({
      bindingId: "b-1",
      campaignId: "camp-1",
      actor: "admin-1",
    })

    expect(result).toEqual({ kind: "already-suspended", bindingId: "b-1" })
    expect(mocks.auditLogCreate).not.toHaveBeenCalled()
    expect(mocks.cancelWorkflowRun).not.toHaveBeenCalled()
  })
})

describe("resumeCampaignAccount（P2 账户恢复）", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    setupResumeDefaults()
  })

  it("成功恢复：邮箱指纹一致 → 原地 ACTIVE + User ACTIVE + 调度恢复 + 审计 tester.account.resume", async () => {
    const result = await resumeCampaignAccount({
      bindingId: "b-1",
      campaignId: "camp-1",
      actor: "admin-1",
      reason: "预算已调增",
    })

    expect(result).toEqual({
      kind: "success",
      bindingId: "b-1",
      userId: "u-1",
      workspaceId: "ws-t-1",
      restoredScheduleCount: 2,
    })

    // 邮箱一致性：fingerprintEmail(目标账户 email) 与 token fingerprint 比对
    expect(mocks.fingerprintEmail).toHaveBeenCalledWith("a@x.com")

    // 原地恢复（REVOKED → ACTIVE，清空撤销痕迹）
    expect(mocks.bindingUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { bindingId: "b-1", status: "REVOKED" },
        data: expect.objectContaining({
          status: "ACTIVE",
          revokedAt: null,
          revokedBy: null,
        }),
      }),
    )
    // User DISABLED → ACTIVE（仅当仍处 DISABLED）
    expect(mocks.userUpdateMany).toHaveBeenCalledWith({
      where: { id: "u-1", status: "DISABLED" },
      data: { status: "ACTIVE" },
    })
    // 调度恢复
    expect(mocks.scheduleUpdateMany).toHaveBeenCalledWith({
      where: { workspaceId: "ws-t-1", enabled: false },
      data: { enabled: true },
    })
    // 审计
    expect(mocks.auditLogCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        workspaceId: "ws-t-1",
        actor: "admin-1",
        action: AuditAction.TESTER_ACCOUNT_RESUME,
        targetType: "TesterWorkspaceBinding",
        targetId: "b-1",
        riskLevel: "medium",
        status: "success",
      }),
    })
  })

  it("令牌已被改绑（指纹不一致）→ email-mismatch，不做任何状态变更", async () => {
    mocks.bindingFindUnique.mockResolvedValue({
      ...ACTIVE_BINDING,
      status: "REVOKED",
      token: { emailFingerprint: "fp:other@x.com", status: "REDEEMED" },
    })
    mocks.userFindUnique.mockResolvedValue({ id: "u-1", email: "a@x.com" })

    expect(
      await resumeCampaignAccount({
        bindingId: "b-1",
        campaignId: "camp-1",
        actor: "admin-1",
      }),
    ).toEqual({ kind: "email-mismatch", bindingId: "b-1" })
    expect(mocks.transaction).not.toHaveBeenCalled()
  })

  it("token 或 user email 缺失 → email-mismatch（fail-closed）", async () => {
    mocks.bindingFindUnique.mockResolvedValue({
      ...ACTIVE_BINDING,
      status: "REVOKED",
      token: null,
    })
    mocks.userFindUnique.mockResolvedValue({ id: "u-1", email: null })

    expect(
      await resumeCampaignAccount({
        bindingId: "b-1",
        campaignId: "camp-1",
        actor: "admin-1",
      }),
    ).toEqual({ kind: "email-mismatch", bindingId: "b-1" })
  })

  it("binding ACTIVE → already-active（幂等）；并发恢复 count=0 → 事务内短路", async () => {
    mocks.bindingFindUnique.mockResolvedValue({
      ...ACTIVE_BINDING,
      token: { emailFingerprint: "fp:a@x.com", status: "REDEEMED" },
    })
    mocks.userFindUnique.mockResolvedValue({ id: "u-1", email: "a@x.com" })

    expect(
      await resumeCampaignAccount({
        bindingId: "b-1",
        campaignId: "camp-1",
        actor: "admin-1",
      }),
    ).toEqual({ kind: "already-active", bindingId: "b-1" })
    expect(mocks.transaction).not.toHaveBeenCalled()

    // 并发双恢复：binding 已 REVOKED，事务内条件 updateMany count=0
    mocks.bindingFindUnique.mockResolvedValue({
      ...ACTIVE_BINDING,
      status: "REVOKED",
      token: { emailFingerprint: "fp:a@x.com", status: "REDEEMED" },
    })
    mocks.bindingUpdateMany.mockResolvedValue({ count: 0 })
    expect(
      await resumeCampaignAccount({
        bindingId: "b-1",
        campaignId: "camp-1",
        actor: "admin-1",
      }),
    ).toEqual({ kind: "already-active", bindingId: "b-1" })
    expect(mocks.auditLogCreate).not.toHaveBeenCalled()
  })

  it("binding ACTIVE 但账户被禁用 → 只恢复账户与调度（2026-11-14 修复）", async () => {
    mocks.bindingFindUnique.mockResolvedValue({
      ...ACTIVE_BINDING,
      token: { emailFingerprint: "fp:a@x.com", status: "REDEEMED" },
    })
    mocks.userFindUnique.mockResolvedValue({
      id: "u-1",
      email: "a@x.com",
      status: "DISABLED",
    })

    const result = await resumeCampaignAccount({
      bindingId: "b-1",
      campaignId: "camp-1",
      actor: "admin-1",
      reason: "邀约已重开",
    })

    expect(result.kind).toBe("success")
    // binding 本就 ACTIVE，不重复拨状态
    expect(mocks.bindingUpdateMany).not.toHaveBeenCalled()
    expect(mocks.userUpdateMany).toHaveBeenCalledWith({
      where: { id: "u-1", status: "DISABLED" },
      data: { status: "ACTIVE" },
    })
    expect(mocks.scheduleUpdateMany).toHaveBeenCalledWith({
      where: { workspaceId: "ws-t-1", enabled: false },
      data: { enabled: true },
    })
    expect(mocks.auditLogCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: AuditAction.TESTER_ACCOUNT_RESUME,
        contextSnapshot: expect.objectContaining({
          previousStatus: "ACTIVE",
          accountOnlyRestore: true,
        }),
      }),
    })
  })

  it("binding 不存在 / 不属于该 campaign → 短路返回，不进事务", async () => {
    mocks.bindingFindUnique.mockResolvedValue(null)
    expect(
      await resumeCampaignAccount({
        bindingId: "b-x",
        campaignId: "camp-1",
        actor: "admin-1",
      }),
    ).toEqual({ kind: "not-found" })

    mocks.bindingFindUnique.mockResolvedValue({
      ...ACTIVE_BINDING,
      status: "REVOKED",
      campaignId: "camp-other",
    })
    expect(
      await resumeCampaignAccount({
        bindingId: "b-1",
        campaignId: "camp-1",
        actor: "admin-1",
      }),
    ).toEqual({ kind: "binding-not-in-campaign", bindingId: "b-1" })

    expect(mocks.transaction).not.toHaveBeenCalled()
  })
})

// ---------------------------------------------------------------
// 第二部分：路由 / 审计常量 / 前端源码级契约断言
// ---------------------------------------------------------------

const REPO_ROOT = path.resolve(WEB_ROOT, "..", "..")
const SUSPEND_ROUTE = path.resolve(
  WEB_ROOT,
  "src/app/api/governance/invite-campaigns/[campaignId]/accounts/[bindingId]/suspend/route.ts",
)
const RESUME_ROUTE = path.resolve(
  WEB_ROOT,
  "src/app/api/governance/invite-campaigns/[campaignId]/accounts/[bindingId]/resume/route.ts",
)
const SERVICE = path.resolve(WEB_ROOT, "src/lib/server/account-suspend.ts")
const ACCOUNT_USAGE = path.resolve(WEB_ROOT, "src/lib/server/account-usage.ts")
const AUDIT_ACTION = path.resolve(
  REPO_ROOT,
  "packages/agent-os/src/event-contracts/audit-action.ts",
)
const PAGE = path.resolve(
  WEB_ROOT,
  "src/app/(workspace)/invite-campaigns/[campaignId]/page-client.tsx",
)

function read(p: string): string {
  return fs.readFileSync(p, "utf-8")
}

describe("P2 审计动作常量", () => {
  it("AuditAction 声明 tester.account.suspend / tester.account.resume", () => {
    const src = read(AUDIT_ACTION)
    expect(src).toMatch(/TESTER_ACCOUNT_SUSPEND:\s*"tester\.account\.suspend"/)
    expect(src).toMatch(/TESTER_ACCOUNT_RESUME:\s*"tester\.account\.resume"/)
  })
})

describe("suspend 路由（高风险治理动作）", () => {
  const route = read(SUSPEND_ROUTE)

  it("ADMIN + requireGlobalAdmin（禁用账户为全局管理员专属动作）", () => {
    expect(route).toMatch(/"ADMIN"/)
    expect(route).toMatch(/requireGlobalAdmin:\s*true/)
  })

  it("作用域 resolveCampaignReadScope（跨租户仅 global admin × TESTER ws）", () => {
    expect(route).toMatch(/resolveCampaignReadScope/)
    expect(route).toMatch(/CAMPAIGN_NOT_FOUND|CAMPAIGN_FORBIDDEN/)
  })

  it("binding 归属预检（不属于该 campaign → 404）", () => {
    expect(route).toMatch(/BINDING_NOT_FOUND/)
    expect(route).toMatch(/binding\.campaignId !== campaignId/)
  })

  it("checkAutomationGate riskLevel=high（P0-11 语义：body.confirm=true 二次确认）", () => {
    expect(route).toMatch(/checkAutomationGate/)
    expect(route).toMatch(/riskLevel:\s*"high"/)
    expect(route).toMatch(/confirm/)
    expect(route).toMatch(/APPROVAL_GATE_BLOCKED/)
    expect(route).toMatch(/L4_FORBIDDEN/)
  })

  it("门禁拦截写入审计（tester.account.suspend.gate.blocked）", () => {
    expect(route).toMatch(/tester\.account\.suspend\.gate\.blocked/)
  })

  it("幂等冲突 409（ALREADY_SUSPENDED）", () => {
    expect(route).toMatch(/ALREADY_SUSPENDED/)
  })

  it("调用共享服务 suspendCampaignAccount", () => {
    expect(route).toMatch(/suspendCampaignAccount/)
  })
})

describe("resume 路由（低风险放行动作）", () => {
  const route = read(RESUME_ROUTE)

  it("同样 ADMIN + requireGlobalAdmin（方案 §B：resume 仅 global admin）", () => {
    expect(route).toMatch(/"ADMIN"/)
    expect(route).toMatch(/requireGlobalAdmin:\s*true/)
  })

  it("不做自动化门禁（恢复为放行动作，无需 confirm）", () => {
    expect(route).not.toMatch(/checkAutomationGate/)
  })

  it("邮箱不一致 409（EMAIL_MISMATCH）与幂等 409（ALREADY_ACTIVE）", () => {
    expect(route).toMatch(/EMAIL_MISMATCH/)
    expect(route).toMatch(/ALREADY_ACTIVE/)
  })

  it("调用共享服务 resumeCampaignAccount", () => {
    expect(route).toMatch(/resumeCampaignAccount/)
  })
})

describe("共享服务源码契约", () => {
  const src = read(SERVICE)

  it("suspend 使用条件 updateMany（WHERE status='ACTIVE'）防并发", () => {
    expect(src).toMatch(/where:\s*\{\s*bindingId,\s*status:\s*"ACTIVE"/)
  })

  it("resume 原地恢复（REVOKED → ACTIVE + 清空撤销痕迹）", () => {
    expect(src).toMatch(/where:\s*\{\s*bindingId,\s*status:\s*"REVOKED"/)
    expect(src).toMatch(/revokedAt:\s*null/)
  })

  it("run 取消在事务外（注释声明 + cancelRuns 开关）", () => {
    expect(src).toMatch(/cancelRuns\?:\s*boolean/)
    expect(src).toMatch(/cancelWorkflowRun/)
  })
})

describe("A1 契约扩展：userStatus 区分「已暂停」与「普通撤销」", () => {
  it("GET /accounts 聚合返回 userStatus（单独批量查 User，binding 无 user 关系）", () => {
    const src = read(ACCOUNT_USAGE)
    expect(src).toMatch(/userStatus:\s*string/)
    expect(src).toMatch(/userStatusById\.get\(b\.userId\)/)
    // schema 中 TesterWorkspaceBinding 仅有 userId 标量、无 user 关系：
    // 禁止在 binding select 里出现无效的 user 键（tsc 会报 TS2353）
    expect(src).not.toMatch(/user:\s*\{\s*select:/)
  })
})

describe("B2 前端：账户卡片管控与降级提醒", () => {
  const page = read(PAGE)

  it("卡片调用 suspend / resume 端点（suspend 带 confirm=true 二次确认）", () => {
    expect(page).toMatch(
      /invite-campaigns\/\$\{campaignId\}\/accounts\/\$\{account\.bindingId\}\/suspend/,
    )
    expect(page).toMatch(
      /invite-campaigns\/\$\{campaignId\}\/accounts\/\$\{account\.bindingId\}\/resume/,
    )
    expect(page).toMatch(/confirm:\s*true/)
  })

  it("B2 降级提醒动作条：暂停 / 加额度 / 忽略 三动作", () => {
    expect(page).toMatch(/加额度/)
    expect(page).toMatch(/忽略/)
    expect(page).toMatch(/暂停/)
  })

  it("降级阈值可配置（默认 N=5）", () => {
    expect(page).toMatch(/DEGRADED_ALERT_THRESHOLD = 5/)
  })

  it("状态徽章区分「使用中 / 已暂停 / 已撤销」（userStatus 语义）", () => {
    expect(page).toMatch(/isSuspended/)
    expect(page).toMatch(/"已暂停"/)
    expect(page).toMatch(/"已撤销"/)
  })

  it("两个确认弹窗均含原因输入（计入审计）", () => {
    expect(page).toMatch(/suspend-reason-/)
    expect(page).toMatch(/resume-reason-/)
  })
})

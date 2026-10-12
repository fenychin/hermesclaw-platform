/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * decide 路由既有三分支行为快照测试（N1-3 执行条件 1）
 *
 * 目的：在追加 `capability.lifecycle.transition` 分支前，锁定既有 canary /
 * invite / resume 三分支的当前行为，防止新分支破坏它们。diff 不得改动既有
 * 分支任何一行，本测试即为回归护栏。
 */
import { describe, it, expect, vi, beforeEach } from "vitest"
import { POST } from "../route"
import { INVITE_CAMPAIGN_CREATE_APPROVAL_TYPE } from "@orrix/agent-os/event-contracts"

vi.mock("@/lib/auth", () => ({
  auth: vi.fn(() => Promise.resolve({ user: { id: "u-1", email: "admin@x.com" } })),
}))
vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))
vi.mock("@/lib/workspace", async () => {
  const actual = await vi.importActual<typeof import("@/lib/workspace-roles")>("@/lib/workspace-roles")
  return {
    ...actual,
    buildWorkspaceContext: vi.fn(() =>
      Promise.resolve({ workspaceId: "ws-1", role: "ADMIN", userId: "u-1" }),
    ),
    ForbiddenError: class extends Error {},
  }
})

const mocks = vi.hoisted(() => ({
  checkpointFindUnique: vi.fn(),
  decideApprovalCheckpoint: vi.fn(),
  resumeWorkflowRun: vi.fn(),
  activateInviteCampaign: vi.fn(),
  rejectInviteCampaign: vi.fn(),
  writeAuditLog: vi.fn(),
  createAuditEntry: vi.fn(),
  updateAuditEntry: vi.fn(),
  checkAutomationGate: vi.fn(),
  executeLifecycleTransition: vi.fn(),
}))

vi.mock("@/lib/prisma", () => ({
  prisma: {
    approvalCheckpoint: { findUnique: (...a: any[]) => mocks.checkpointFindUnique(...a) },
    auditLog: { findFirst: vi.fn().mockResolvedValue(null) },
  },
}))
vi.mock("@/lib/server/approval", () => ({
  decideApprovalCheckpoint: (...a: any[]) => mocks.decideApprovalCheckpoint(...a),
  ApprovalConfirmationRequiredError: class extends Error { response = new Response(null, { status: 409 }) },
}))
vi.mock("@/lib/server/audit", () => ({
  writeAuditLog: (...a: any[]) => mocks.writeAuditLog(...a),
  createAuditEntry: (...a: any[]) => mocks.createAuditEntry(...a),
  updateAuditEntry: (...a: any[]) => mocks.updateAuditEntry(...a),
}))
vi.mock("@/lib/server/guardrail", () => ({
  checkAutomationGate: (...a: any[]) => mocks.checkAutomationGate(...a),
}))
vi.mock("@/lib/server/workflow-run-starter", () => ({
  resumeWorkflowRun: (...a: any[]) => mocks.resumeWorkflowRun(...a),
}))
vi.mock("@/lib/server/invite/activate-campaign", () => ({
  activateInviteCampaign: (...a: any[]) => mocks.activateInviteCampaign(...a),
}))
vi.mock("@/lib/server/invite/reject-campaign", () => ({
  rejectInviteCampaign: (...a: any[]) => mocks.rejectInviteCampaign(...a),
}))
vi.mock("@/lib/server/capability-registry/registry-service", () => ({
  executeLifecycleTransition: (...a: any[]) => mocks.executeLifecycleTransition(...a),
}))

function makeReq(body: Record<string, unknown>) {
  return new Request("http://localhost/api/approvals/acp-1/decide", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  })
}

function baseCheckpoint(overrides: Record<string, unknown> = {}) {
  return {
    checkpointId: "acp-1",
    // P1 租户隔离修复（2026-09-03）后路由强制校验 checkpoint.workspaceId 与调用方一致
    workspaceId: "ws-1",
    proposalId: null,
    workflowRunId: null,
    taskId: null,
    riskLevel: "low",
    automationLevel: "L2",
    actionSummary: "测试审批",
    inputSnapshot: {},
    ...overrides,
  }
}

describe("decide 路由既有分支行为快照", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.checkpointFindUnique.mockResolvedValue(baseCheckpoint())
    mocks.decideApprovalCheckpoint.mockResolvedValue(baseCheckpoint())
    mocks.resumeWorkflowRun.mockResolvedValue(undefined)
    mocks.activateInviteCampaign.mockResolvedValue({ kind: "activated" })
    mocks.rejectInviteCampaign.mockResolvedValue(undefined)
    mocks.writeAuditLog.mockResolvedValue(undefined)
    mocks.createAuditEntry.mockResolvedValue({ auditId: "a-1", ok: true })
    mocks.updateAuditEntry.mockResolvedValue(undefined)
    mocks.checkAutomationGate.mockResolvedValue({ ok: true })
    mocks.executeLifecycleTransition.mockResolvedValue(undefined)
  })

  it("canary 分支：decideApprovalCheckpoint 的 deps 携带 recordProposalSnapshot 与 triggerCanary", async () => {
    await POST(makeReq({ decision: "approved" }), { params: Promise.resolve({ id: "acp-1" }) })
    expect(mocks.decideApprovalCheckpoint).toHaveBeenCalledTimes(1)
    const deps = mocks.decideApprovalCheckpoint.mock.calls[0][4]
    expect(typeof deps.recordProposalSnapshot).toBe("function")
    expect(typeof deps.triggerCanary).toBe("function")
  })

  it("resume 分支：approved 且 workflowRunId 存在时调用 resumeWorkflowRun", async () => {
    mocks.decideApprovalCheckpoint.mockResolvedValue(baseCheckpoint({ workflowRunId: "wf-1" }))
    await POST(makeReq({ decision: "approved" }), { params: Promise.resolve({ id: "acp-1" }) })
    expect(mocks.resumeWorkflowRun).toHaveBeenCalledTimes(1)
    expect(mocks.resumeWorkflowRun.mock.calls[0][0]).toBe("wf-1")
  })

  it("invite 分支：approved 时调用 activateInviteCampaign", async () => {
    mocks.decideApprovalCheckpoint.mockResolvedValue(
      baseCheckpoint({
        inputSnapshot: { type: INVITE_CAMPAIGN_CREATE_APPROVAL_TYPE, campaignId: "c-1" },
      }),
    )
    await POST(makeReq({ decision: "approved" }), { params: Promise.resolve({ id: "acp-1" }) })
    expect(mocks.activateInviteCampaign).toHaveBeenCalledTimes(1)
  })

  it("invite 分支：rejected 时调用 rejectInviteCampaign", async () => {
    mocks.decideApprovalCheckpoint.mockResolvedValue(
      baseCheckpoint({
        inputSnapshot: { type: INVITE_CAMPAIGN_CREATE_APPROVAL_TYPE, campaignId: "c-1" },
      }),
    )
    await POST(makeReq({ decision: "rejected" }), { params: Promise.resolve({ id: "acp-1" }) })
    expect(mocks.rejectInviteCampaign).toHaveBeenCalledTimes(1)
  })

  it("lifecycle 分支：approved 且 type=capability.lifecycle.transition 时调用 executeLifecycleTransition", async () => {
    mocks.decideApprovalCheckpoint.mockResolvedValue(
      baseCheckpoint({
        inputSnapshot: { type: "capability.lifecycle.transition", implementationId: "impl-1", to: "shadow" },
        policySnapshotVersion: "snap-1",
      }),
    )
    await POST(makeReq({ decision: "approved" }), { params: Promise.resolve({ id: "acp-1" }) })
    expect(mocks.executeLifecycleTransition).toHaveBeenCalledTimes(1)
    expect(mocks.executeLifecycleTransition.mock.calls[0][1]).toBe("impl-1")
    expect(mocks.executeLifecycleTransition.mock.calls[0][2]).toBe("shadow")
  })

  it("promotion 分支：approved 且 type=capability.promotion 时调用 executeLifecycleTransition", async () => {
    mocks.decideApprovalCheckpoint.mockResolvedValue(
      baseCheckpoint({
        inputSnapshot: { type: "capability.promotion", implementationId: "impl-1", to: "active" },
        policySnapshotVersion: "snap-1",
      }),
    )
    await POST(makeReq({ decision: "approved" }), { params: Promise.resolve({ id: "acp-1" }) })
    expect(mocks.executeLifecycleTransition).toHaveBeenCalledTimes(1)
    expect(mocks.executeLifecycleTransition.mock.calls[0][1]).toBe("impl-1")
    expect(mocks.executeLifecycleTransition.mock.calls[0][2]).toBe("active")
  })

  it("promotion 分支：rejected 时 NOT 调用 executeLifecycleTransition（拒绝不迁移）", async () => {
    mocks.decideApprovalCheckpoint.mockResolvedValue(
      baseCheckpoint({
        inputSnapshot: { type: "capability.promotion", implementationId: "impl-1", to: "active" },
        policySnapshotVersion: "snap-1",
      }),
    )
    await POST(makeReq({ decision: "rejected" }), { params: Promise.resolve({ id: "acp-1" }) })
    expect(mocks.executeLifecycleTransition).not.toHaveBeenCalled()
  })
})

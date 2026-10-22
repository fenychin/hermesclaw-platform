import { describe, it, expect, vi, beforeEach } from "vitest"
import { ApprovalTriggerReason } from "@orrix/agent-os/event-contracts"

const mockFindUnique = vi.fn()
const mockUpdate = vi.fn()

vi.mock("@/lib/prisma", () => ({
  prisma: {
    approvalCheckpoint: {
      findUnique: (...args: unknown[]) => mockFindUnique(...args),
      findFirst: vi.fn().mockResolvedValue(null),
      update: (...args: unknown[]) => mockUpdate(...args),
    },
    auditLog: {
      create: vi.fn().mockResolvedValue({}),
    },
    connectorLease: {
      findMany: vi.fn().mockResolvedValue([]),
      updateMany: vi.fn().mockResolvedValue({ count: 0 }),
    },
    connectorSetup: {
      findMany: vi.fn().mockResolvedValue([]),
    },
    skillBinding: {
      findMany: vi.fn().mockResolvedValue([]),
      findFirst: vi.fn().mockResolvedValue(null),
      updateMany: vi.fn().mockResolvedValue({ count: 0 }),
    },
  },
}))

vi.mock("@/lib/server/audit", () => ({
  writeAuditLog: vi.fn().mockResolvedValue(undefined),
  actorFromSession: () => Promise.resolve("test-user"),
}))

const mockApplyBriefDecision = vi.fn()
vi.mock("@/lib/server/content-factory/brief-service", () => ({
  listBriefs: vi.fn(),
  getBrief: vi.fn(),
  updateBrief: vi.fn(),
  applyBriefDecision: (...args: unknown[]) => mockApplyBriefDecision(...args),
}))

import { decideApprovalCheckpoint } from "../approval"

function makeDbRecord(overrides: Record<string, unknown> = {}) {
  return {
    checkpointId: "acp-brief-brief-1",
    taskId: null,
    workflowRunId: null,
    proposalId: null,
    workspaceId: "ws-1",
    decision: "pending",
    triggerReason: ApprovalTriggerReason.BRIEF_DECISION_REVIEW,
    requestedAt: new Date("2026-09-15T00:00:00Z"),
    decidedAt: null,
    decidedBy: null,
    expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
    riskLevel: "medium",
    automationLevel: "L2",
    actionSummary: "内容工厂创意草案人工裁决：Brief #1（痛点直击）",
    inputSnapshot: {
      targetKind: "brief",
      briefId: "brief-1",
      campaignId: "camp-1",
      briefNo: 1,
    },
    policySnapshotVersion: "growth-content-factory-v1",
    requiredSigners: null,
    signedList: null,
    ...overrides,
  }
}

describe("decideApprovalCheckpoint × Brief 裁决联动（M2-B）", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it("rejected 落决联动：applyBriefDecision 以 (workspaceId, briefId, 'rejected') 调用", async () => {
    const record = makeDbRecord()
    mockFindUnique.mockResolvedValue(record)
    mockUpdate.mockResolvedValue({
      ...record,
      decision: "rejected",
      decidedBy: "user-1",
      decidedAt: new Date(),
    })

    const result = await decideApprovalCheckpoint("acp-brief-brief-1", "rejected", "user-1")

    expect(result.decision).toBe("rejected")
    expect(mockApplyBriefDecision).toHaveBeenCalledTimes(1)
    expect(mockApplyBriefDecision).toHaveBeenCalledWith("ws-1", "brief-1", "rejected")
  })

  it("approved 落决联动（经典单人分支）：applyBriefDecision 以 'approved' 调用", async () => {
    const record = makeDbRecord()
    mockFindUnique.mockResolvedValue(record)
    mockUpdate.mockResolvedValue({
      ...record,
      decision: "approved",
      decidedBy: "user-1",
      decidedAt: new Date(),
    })

    const result = await decideApprovalCheckpoint("acp-brief-brief-1", "approved", "user-1")

    expect(result.decision).toBe("approved")
    expect(mockApplyBriefDecision).toHaveBeenCalledTimes(1)
    expect(mockApplyBriefDecision).toHaveBeenCalledWith("ws-1", "brief-1", "approved")
  })

  it("多签全票分支联动：全员签字 approved 同样触发 Brief 同步", async () => {
    const record = makeDbRecord({
      requiredSigners: JSON.stringify(["user-1", "user-2"]),
      signedList: JSON.stringify(["user-2"]),
    })
    mockFindUnique.mockResolvedValue(record)
    mockUpdate.mockResolvedValue({
      ...record,
      decision: "approved",
      decidedBy: "user-1",
      decidedAt: new Date(),
      signedList: JSON.stringify(["user-2", "user-1"]),
    })

    await decideApprovalCheckpoint("acp-brief-brief-1", "approved", "user-1")

    expect(mockApplyBriefDecision).toHaveBeenCalledWith("ws-1", "brief-1", "approved")
  })

  it("非 brief targetKind 不联动：applyBriefDecision 零调用", async () => {
    const record = makeDbRecord({
      inputSnapshot: { targetKind: "skillBinding", skillBindingId: "sb-1" },
    })
    mockFindUnique.mockResolvedValue(record)
    mockUpdate.mockResolvedValue({
      ...record,
      decision: "approved",
      decidedBy: "user-1",
      decidedAt: new Date(),
    })

    await decideApprovalCheckpoint("acp-brief-brief-1", "approved", "user-1")

    expect(mockApplyBriefDecision).not.toHaveBeenCalled()
  })

  it("inputSnapshot 缺少 briefId 不联动：零调用", async () => {
    const record = makeDbRecord({ inputSnapshot: { targetKind: "brief" } })
    mockFindUnique.mockResolvedValue(record)
    mockUpdate.mockResolvedValue({
      ...record,
      decision: "approved",
      decidedBy: "user-1",
      decidedAt: new Date(),
    })

    await decideApprovalCheckpoint("acp-brief-brief-1", "approved", "user-1")

    expect(mockApplyBriefDecision).not.toHaveBeenCalled()
  })

  it("联动失败不阻断审批主流程：decide 正常返回且仅降级 warn", async () => {
    const record = makeDbRecord()
    mockFindUnique.mockResolvedValue(record)
    mockUpdate.mockResolvedValue({
      ...record,
      decision: "rejected",
      decidedBy: "user-1",
      decidedAt: new Date(),
    })
    mockApplyBriefDecision.mockRejectedValue(new Error("sync down"))

    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {})

    try {
      const result = await decideApprovalCheckpoint("acp-brief-brief-1", "rejected", "user-1")
      expect(result.decision).toBe("rejected")
      expect(mockApplyBriefDecision).toHaveBeenCalledTimes(1)
      expect(warnSpy).toHaveBeenCalledWith(
        "[approval] syncBriefDecisionByApproval failed (non-blocking)",
        expect.objectContaining({
          checkpointId: "acp-brief-brief-1",
          decidedBy: "user-1",
          decision: "rejected",
        }),
      )
    } finally {
      warnSpy.mockRestore()
    }
  })
})

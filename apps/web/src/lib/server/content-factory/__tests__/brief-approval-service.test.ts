import { describe, it, expect, vi, beforeEach } from "vitest"
import { ApprovalTriggerReason } from "@orrix/agent-os/event-contracts"
import { AppException } from "@/lib/server/exceptions"

const mockCreateApprovalCheckpoint = vi.fn()
const mockDecideApprovalCheckpoint = vi.fn()

vi.mock("../../approval", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>()
  return {
    ...actual,
    createApprovalCheckpoint: (...args: unknown[]) => mockCreateApprovalCheckpoint(...args),
    decideApprovalCheckpoint: (...args: unknown[]) => mockDecideApprovalCheckpoint(...args),
  }
})

const mockGetBrief = vi.fn()
const mockApplyBriefDecision = vi.fn()
vi.mock("../brief-service", () => ({
  getBrief: (...args: unknown[]) => mockGetBrief(...args),
  applyBriefDecision: (...args: unknown[]) => mockApplyBriefDecision(...args),
}))

vi.mock("@/lib/prisma", () => ({ prisma: {} }))

import {
  BRIEF_DECISION_CHECKPOINT_EXPIRY_MS,
  BRIEF_DECISION_POLICY_SNAPSHOT_VERSION,
  buildBriefDecisionCheckpointId,
  createBriefDecisionCheckpoint,
  decideBriefViaApproval,
} from "../brief-approval-service"
import {
  ApprovalAlreadyDecidedError,
  ApprovalExpiredError,
  ApprovalNotFoundError,
} from "../../approval"

const BRIEF_ROW = {
  id: "brief-1",
  workspaceId: "ws-1",
  campaignId: "camp-1",
  briefNo: 1,
  status: "draft",
  version: 1,
  creativeAngle: "痛点直击",
}

const CHECKPOINT_ROW = {
  checkpointId: "acp-brief-brief-1",
  workspaceId: "ws-1",
  decision: "pending",
  triggerReason: ApprovalTriggerReason.BRIEF_DECISION_REVIEW,
}

describe("createBriefDecisionCheckpoint", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it("draft Brief 创建裁决审批点：枚举/等级/快照/7 天过期全部落位", async () => {
    mockGetBrief.mockResolvedValue(BRIEF_ROW)
    mockCreateApprovalCheckpoint.mockResolvedValue(CHECKPOINT_ROW)

    const result = await createBriefDecisionCheckpoint("ws-1", "brief-1", "user-1")

    expect(result).toBe(CHECKPOINT_ROW)
    expect(mockGetBrief).toHaveBeenCalledWith("ws-1", "brief-1")
    expect(mockCreateApprovalCheckpoint).toHaveBeenCalledTimes(1)
    const input = mockCreateApprovalCheckpoint.mock.calls[0][0]
    expect(input).toMatchObject({
      checkpointId: "acp-brief-brief-1",
      workspaceId: "ws-1",
      taskId: null,
      workflowRunId: null,
      proposalId: null,
      triggerReason: ApprovalTriggerReason.BRIEF_DECISION_REVIEW,
      riskLevel: "medium",
      automationLevel: "L2",
      creator: "user-1",
      policySnapshotVersion: BRIEF_DECISION_POLICY_SNAPSHOT_VERSION,
      inputSnapshot: {
        targetKind: "brief",
        briefId: "brief-1",
        campaignId: "camp-1",
        briefNo: 1,
      },
    })
    const minExpiry = Date.now() + BRIEF_DECISION_CHECKPOINT_EXPIRY_MS - 60 * 1000
    expect((input.expiresAt as Date).getTime()).toBeGreaterThanOrEqual(minExpiry)
  })

  it("幂等：重复发起复用同一 checkpointId（acp-brief-{briefId}）", async () => {
    mockGetBrief.mockResolvedValue(BRIEF_ROW)
    mockCreateApprovalCheckpoint.mockResolvedValue(CHECKPOINT_ROW)

    await createBriefDecisionCheckpoint("ws-1", "brief-1", "user-1")
    await createBriefDecisionCheckpoint("ws-1", "brief-1", "user-2")

    const firstId = mockCreateApprovalCheckpoint.mock.calls[0][0].checkpointId
    const secondId = mockCreateApprovalCheckpoint.mock.calls[1][0].checkpointId
    expect(firstId).toBe("acp-brief-brief-1")
    expect(secondId).toBe(firstId)
  })

  it("已裁决 Brief（approved）拒绝重复发起：409 BRIEF_ALREADY_DECIDED 且零创建", async () => {
    mockGetBrief.mockResolvedValue({ ...BRIEF_ROW, status: "approved" })

    await expect(createBriefDecisionCheckpoint("ws-1", "brief-1", "user-1")).rejects.toMatchObject({
      errorCode: "BRIEF_ALREADY_DECIDED",
      httpStatus: 409,
    })
    expect(mockCreateApprovalCheckpoint).not.toHaveBeenCalled()
  })

  it("Brief 不存在：透传 BRIEF_NOT_FOUND 404 且零创建", async () => {
    mockGetBrief.mockRejectedValue(new AppException("BRIEF_NOT_FOUND", "CreativeBrief 不存在或无权访问", 404))

    await expect(createBriefDecisionCheckpoint("ws-1", "brief-404", "user-1")).rejects.toMatchObject({
      errorCode: "BRIEF_NOT_FOUND",
      httpStatus: 404,
    })
    expect(mockCreateApprovalCheckpoint).not.toHaveBeenCalled()
  })

  it("buildBriefDecisionCheckpointId：acp- 前缀拼接", () => {
    expect(buildBriefDecisionCheckpointId("brief-9")).toBe("acp-brief-brief-9")
  })
})

describe("decideBriefViaApproval", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it("approved 落决：参数顺序 (checkpointId, decision, decidedBy, reason) + 补偿同步 applyBriefDecision", async () => {
    mockGetBrief.mockResolvedValue(BRIEF_ROW)
    const checkpoint = { ...CHECKPOINT_ROW, decision: "approved" }
    mockDecideApprovalCheckpoint.mockResolvedValue(checkpoint)

    const result = await decideBriefViaApproval("ws-1", "brief-1", "user-1", "approved", "保留该角度")

    expect(result).toBe(checkpoint)
    expect(mockDecideApprovalCheckpoint).toHaveBeenCalledWith(
      "acp-brief-brief-1",
      "approved",
      "user-1",
      "保留该角度",
    )
    expect(mockApplyBriefDecision).toHaveBeenCalledWith("ws-1", "brief-1", "approved")
  })

  it("rejected 落决：补偿同步 applyBriefDecision 'rejected'", async () => {
    mockGetBrief.mockResolvedValue(BRIEF_ROW)
    mockDecideApprovalCheckpoint.mockResolvedValue({ ...CHECKPOINT_ROW, decision: "rejected" })

    await decideBriefViaApproval("ws-1", "brief-1", "user-1", "rejected")

    expect(mockDecideApprovalCheckpoint).toHaveBeenCalledWith(
      "acp-brief-brief-1",
      "rejected",
      "user-1",
      undefined,
    )
    expect(mockApplyBriefDecision).toHaveBeenCalledWith("ws-1", "brief-1", "rejected")
  })

  it("审批点已决（异向）：映射 409 BRIEF_ALREADY_DECIDED 且零补偿", async () => {
    mockGetBrief.mockResolvedValue(BRIEF_ROW)
    mockDecideApprovalCheckpoint.mockRejectedValue(new ApprovalAlreadyDecidedError("acp-brief-brief-1", "approved"))

    await expect(decideBriefViaApproval("ws-1", "brief-1", "user-1", "rejected")).rejects.toMatchObject({
      errorCode: "BRIEF_ALREADY_DECIDED",
      httpStatus: 409,
    })
    expect(mockApplyBriefDecision).not.toHaveBeenCalled()
  })

  it("审批点过期：映射 409 BRIEF_APPROVAL_EXPIRED", async () => {
    mockGetBrief.mockResolvedValue(BRIEF_ROW)
    mockDecideApprovalCheckpoint.mockRejectedValue(new ApprovalExpiredError("acp-brief-brief-1"))

    await expect(decideBriefViaApproval("ws-1", "brief-1", "user-1", "approved")).rejects.toMatchObject({
      errorCode: "BRIEF_APPROVAL_EXPIRED",
      httpStatus: 409,
    })
  })

  it("审批点缺失：幂等补建（acp-brief-{briefId}）后重试落决成功", async () => {
    mockGetBrief.mockResolvedValue(BRIEF_ROW)
    const checkpoint = { ...CHECKPOINT_ROW, decision: "approved" }
    mockCreateApprovalCheckpoint.mockResolvedValue(CHECKPOINT_ROW)
    mockDecideApprovalCheckpoint
      .mockRejectedValueOnce(new ApprovalNotFoundError("acp-brief-brief-1"))
      .mockResolvedValueOnce(checkpoint)

    const result = await decideBriefViaApproval("ws-1", "brief-1", "user-1", "approved", "保留该角度")

    expect(result).toBe(checkpoint)
    expect(mockCreateApprovalCheckpoint).toHaveBeenCalledTimes(1)
    expect(mockCreateApprovalCheckpoint.mock.calls[0][0]).toMatchObject({
      checkpointId: "acp-brief-brief-1",
      workspaceId: "ws-1",
      creator: "user-1",
    })
    expect(mockDecideApprovalCheckpoint).toHaveBeenCalledTimes(2)
    expect(mockDecideApprovalCheckpoint).toHaveBeenNthCalledWith(
      2,
      "acp-brief-brief-1",
      "approved",
      "user-1",
      "保留该角度",
    )
    expect(mockApplyBriefDecision).toHaveBeenCalledWith("ws-1", "brief-1", "approved")
  })

  it("审批点缺失且补建后重试仍已决（并发竞态）：映射 409 BRIEF_ALREADY_DECIDED 且零补偿", async () => {
    mockGetBrief.mockResolvedValue(BRIEF_ROW)
    mockCreateApprovalCheckpoint.mockResolvedValue(CHECKPOINT_ROW)
    mockDecideApprovalCheckpoint
      .mockRejectedValueOnce(new ApprovalNotFoundError("acp-brief-brief-1"))
      .mockRejectedValueOnce(new ApprovalAlreadyDecidedError("acp-brief-brief-1", "approved"))

    await expect(decideBriefViaApproval("ws-1", "brief-1", "user-1", "rejected")).rejects.toMatchObject({
      errorCode: "BRIEF_ALREADY_DECIDED",
      httpStatus: 409,
    })
    expect(mockApplyBriefDecision).not.toHaveBeenCalled()
  })

  it("未知错误透传，不吞异常", async () => {
    mockGetBrief.mockResolvedValue(BRIEF_ROW)
    mockDecideApprovalCheckpoint.mockRejectedValue(new Error("db down"))

    await expect(decideBriefViaApproval("ws-1", "brief-1", "user-1", "approved")).rejects.toThrow("db down")
  })

  it("补偿同步抛错（并发同向裁决冲突）不阻断：正常返回 checkpoint", async () => {
    mockGetBrief.mockResolvedValue(BRIEF_ROW)
    const checkpoint = { ...CHECKPOINT_ROW, decision: "approved" }
    mockDecideApprovalCheckpoint.mockResolvedValue(checkpoint)
    mockApplyBriefDecision.mockRejectedValue(new AppException("BRIEF_ALREADY_DECIDED", "已裁决", 409))

    const result = await decideBriefViaApproval("ws-1", "brief-1", "user-1", "approved")

    expect(result).toBe(checkpoint)
    expect(mockApplyBriefDecision).toHaveBeenCalledTimes(1)
  })
})

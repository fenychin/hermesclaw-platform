// @vitest-environment node
/**
 * PublishTask 发布审核服务单测（M4 / Prompt 6）
 * 覆盖：版本化审批点 ID / 发起门禁（仅 DRAFT + 三件套）/ 重提 revision+1 /
 *       ensure-then-decide 补建重试 / 异常映射（409 已决 / 409 过期）/ 补偿兜底
 */
import { beforeEach, describe, expect, it, vi } from "vitest"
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

const mockGetPublishTask = vi.fn()
const mockRunPublishGate = vi.fn()
const mockApplyPublishDecision = vi.fn()
vi.mock("../publish-service", () => ({
  getPublishTask: (...args: unknown[]) => mockGetPublishTask(...args),
  runPublishGate: (...args: unknown[]) => mockRunPublishGate(...args),
  applyPublishDecision: (...args: unknown[]) => mockApplyPublishDecision(...args),
}))

const mockNotifyPublishReviewCreated = vi.fn()
vi.mock("../notify-publish-review", () => ({
  notifyPublishReviewCreated: (...args: unknown[]) => mockNotifyPublishReviewCreated(...args),
}))

const prismaMock = vi.hoisted(() => ({
  approvalCheckpoint: { findUnique: vi.fn() },
  publishTask: { update: vi.fn() },
}))
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }))

const JSON_NULL_MARKER = vi.hoisted(() => ({ __prismaJsonNull: "JsonNull" }) as const)
vi.mock("@/generated/prisma-v3/client", () => ({ Prisma: { JsonNull: JSON_NULL_MARKER } }))

import {
  buildPublishCheckpointId,
  createPublishApproval,
  decidePublishViaApproval,
  PUBLISH_REVIEW_CHECKPOINT_EXPIRY_MS,
  PUBLISH_REVIEW_POLICY_SNAPSHOT_VERSION,
} from "../publish-approval-service"
import {
  ApprovalAlreadyDecidedError,
  ApprovalExpiredError,
  ApprovalNotFoundError,
} from "../../approval"

function buildTask(overrides: Record<string, unknown> = {}) {
  return {
    id: "pt-1",
    workspaceId: "ws-1",
    title: "十月新品视频",
    caption: "a brand new product",
    hashtags: ["#new"],
    status: "DRAFT",
    scriptId: "script-1",
    campaignId: null,
    coverAssetId: null,
    contentAssetIds: ["asset-1"],
    approvalCheckpointId: null,
    approvalRevision: 0,
    ...overrides,
  }
}

const GATE_PASS = {
  blocked: false,
  brandKitId: "bk-1",
  checklist: [{ key: "brand-info", label: "品牌信息完整性", status: "passed", detail: "ok" }],
  failureReason: null,
}

const CHECKPOINT_ROW = {
  checkpointId: "acp-publish-pt-1-r0",
  workspaceId: "ws-1",
  decision: "pending",
}

describe("buildPublishCheckpointId（版本化审批点 ID）", () => {
  it("拼接 acp-publish-{id}-r{revision}", () => {
    expect(buildPublishCheckpointId("pt-9", 3)).toBe("acp-publish-pt-9-r3")
  })
})

describe("createPublishApproval（发起发布审核）", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockGetPublishTask.mockResolvedValue(buildTask())
    mockRunPublishGate.mockResolvedValue(GATE_PASS)
    mockCreateApprovalCheckpoint.mockResolvedValue(CHECKPOINT_ROW)
    prismaMock.publishTask.update.mockResolvedValue(buildTask())
  })

  it("DRAFT 创建：枚举/等级/快照/7 天过期全部落位 + publishTask 冗余列回写 + IM 通知 fire-and-forget", async () => {
    const before = Date.now()
    const { task, checkpoint } = await createPublishApproval("ws-1", "pt-1", "user-1")

    expect(task).toBeDefined()
    expect(checkpoint).toBe(CHECKPOINT_ROW)
    expect(prismaMock.approvalCheckpoint.findUnique).not.toHaveBeenCalled()
    expect(mockCreateApprovalCheckpoint).toHaveBeenCalledTimes(1)
    const input = mockCreateApprovalCheckpoint.mock.calls[0][0]
    expect(input).toMatchObject({
      checkpointId: "acp-publish-pt-1-r0",
      workspaceId: "ws-1",
      taskId: null,
      workflowRunId: null,
      proposalId: null,
      triggerReason: ApprovalTriggerReason.PUBLISH_REVIEW,
      riskLevel: "high",
      automationLevel: "L2",
      creator: "user-1",
      requestedBy: "user-1",
      policySnapshotVersion: PUBLISH_REVIEW_POLICY_SNAPSHOT_VERSION,
      inputSnapshot: { targetKind: "publish", publishTaskId: "pt-1", revision: 0 },
      checklist: GATE_PASS.checklist,
    })
    expect((input.expiresAt as Date).getTime()).toBeGreaterThanOrEqual(
      before + PUBLISH_REVIEW_CHECKPOINT_EXPIRY_MS - 60 * 1000,
    )
    expect(prismaMock.publishTask.update).toHaveBeenCalledWith({
      where: { id: "pt-1" },
      data: {
        approvalCheckpointId: "acp-publish-pt-1-r0",
        approvalRevision: 0,
        failureReason: JSON_NULL_MARKER,
        updatedBy: "user-1",
      },
    })
    expect(mockNotifyPublishReviewCreated).toHaveBeenCalledTimes(1)
    expect(mockNotifyPublishReviewCreated).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "ws-1",
        publishTaskId: "pt-1",
        checkpointId: "acp-publish-pt-1-r0",
        revision: 0,
        requestedBy: "user-1",
      }),
    )
  })

  it("门禁拦截：400 PUBLISH_GATE_BLOCKED，不建审批点、不回写、不通知", async () => {
    mockRunPublishGate.mockResolvedValue({
      blocked: true,
      brandKitId: null,
      checklist: [{ key: "brand-info", label: "品牌信息完整性", status: "failed", detail: "缺 toneOfVoice" }],
      failureReason: { code: "PUBLISH_GATE_BLOCKED", message: "缺 toneOfVoice", checklist: [] },
    })

    await expect(createPublishApproval("ws-1", "pt-1", "user-1")).rejects.toMatchObject({
      errorCode: "PUBLISH_GATE_BLOCKED",
      httpStatus: 400,
      details: { publishTaskId: "pt-1" },
    })
    expect(mockCreateApprovalCheckpoint).not.toHaveBeenCalled()
    expect(prismaMock.publishTask.update).not.toHaveBeenCalled()
    expect(mockNotifyPublishReviewCreated).not.toHaveBeenCalled()
  })

  it("READY（已批准）重复发起：409 PUBLISH_ALREADY_DECIDED", async () => {
    mockGetPublishTask.mockResolvedValue(buildTask({ status: "READY" }))

    await expect(createPublishApproval("ws-1", "pt-1", "user-1")).rejects.toMatchObject({
      errorCode: "PUBLISH_ALREADY_DECIDED",
      httpStatus: 409,
    })
    expect(mockCreateApprovalCheckpoint).not.toHaveBeenCalled()
  })

  it("SCHEDULED 等非 DRAFT 状态发起：409 PUBLISH_REVIEW_NOT_ALLOWED", async () => {
    mockGetPublishTask.mockResolvedValue(buildTask({ status: "SCHEDULED" }))

    await expect(createPublishApproval("ws-1", "pt-1", "user-1")).rejects.toMatchObject({
      errorCode: "PUBLISH_REVIEW_NOT_ALLOWED",
      httpStatus: 409,
    })
  })

  it("任务不存在：404 透传且零创建", async () => {
    mockGetPublishTask.mockRejectedValue(
      new AppException("PUBLISH_TASK_NOT_FOUND", "PublishTask 不存在", 404),
    )

    await expect(createPublishApproval("ws-1", "pt-404", "user-1")).rejects.toMatchObject({
      errorCode: "PUBLISH_TASK_NOT_FOUND",
      httpStatus: 404,
    })
    expect(mockCreateApprovalCheckpoint).not.toHaveBeenCalled()
  })

  it("重提 revision+1：旧审批点已终结（rejected）→ 新审批点 r1，旧点保留历史链", async () => {
    mockGetPublishTask.mockResolvedValue(
      buildTask({ approvalCheckpointId: "acp-publish-pt-1-r0", approvalRevision: 0 }),
    )
    prismaMock.approvalCheckpoint.findUnique.mockResolvedValue({ decision: "rejected" })

    await createPublishApproval("ws-1", "pt-1", "user-1")

    expect(mockCreateApprovalCheckpoint).toHaveBeenCalledTimes(1)
    const input = mockCreateApprovalCheckpoint.mock.calls[0][0]
    expect(input.checkpointId).toBe("acp-publish-pt-1-r1")
    expect(input.inputSnapshot).toMatchObject({ revision: 1 })
    expect(prismaMock.publishTask.update).toHaveBeenCalledWith({
      where: { id: "pt-1" },
      data: expect.objectContaining({ approvalCheckpointId: "acp-publish-pt-1-r1", approvalRevision: 1 }),
    })
  })

  it("pending 审批点复用当前 revision（幂等重提）", async () => {
    mockGetPublishTask.mockResolvedValue(
      buildTask({ approvalCheckpointId: "acp-publish-pt-1-r0", approvalRevision: 0 }),
    )
    prismaMock.approvalCheckpoint.findUnique.mockResolvedValue({ decision: "pending" })

    await createPublishApproval("ws-1", "pt-1", "user-1")

    const input = mockCreateApprovalCheckpoint.mock.calls[0][0]
    expect(input.checkpointId).toBe("acp-publish-pt-1-r0")
    expect(prismaMock.publishTask.update).toHaveBeenCalledWith({
      where: { id: "pt-1" },
      data: expect.objectContaining({ approvalRevision: 0 }),
    })
  })

  it("auto-approved 审批点同样复用当前 revision", async () => {
    mockGetPublishTask.mockResolvedValue(
      buildTask({ approvalCheckpointId: "acp-publish-pt-1-r0", approvalRevision: 0 }),
    )
    prismaMock.approvalCheckpoint.findUnique.mockResolvedValue({ decision: "auto-approved" })

    await createPublishApproval("ws-1", "pt-1", "user-1")

    expect(mockCreateApprovalCheckpoint.mock.calls[0][0].checkpointId).toBe("acp-publish-pt-1-r0")
  })
})

describe("decidePublishViaApproval（发布审核落决）", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockGetPublishTask.mockResolvedValue(
      buildTask({ approvalCheckpointId: "acp-publish-pt-1-r0" }),
    )
    mockRunPublishGate.mockResolvedValue(GATE_PASS)
    mockCreateApprovalCheckpoint.mockResolvedValue(CHECKPOINT_ROW)
    prismaMock.publishTask.update.mockResolvedValue(buildTask())
  })

  it("approved 落决：参数顺序 (checkpointId, decision, decidedBy, reason) + 补偿 applyPublishDecision", async () => {
    const checkpoint = { ...CHECKPOINT_ROW, decision: "approved" }
    mockDecideApprovalCheckpoint.mockResolvedValue(checkpoint)

    const result = await decidePublishViaApproval("ws-1", "pt-1", "user-1", "approved", "放行")

    expect(result).toBe(checkpoint)
    expect(mockDecideApprovalCheckpoint).toHaveBeenCalledWith(
      "acp-publish-pt-1-r0",
      "approved",
      "user-1",
      "放行",
    )
    expect(mockApplyPublishDecision).toHaveBeenCalledWith("ws-1", "pt-1", "approved", "user-1")
  })

  it("rejected / changes_requested 落决均走补偿同步", async () => {
    mockDecideApprovalCheckpoint.mockResolvedValue({ ...CHECKPOINT_ROW, decision: "rejected" })
    await decidePublishViaApproval("ws-1", "pt-1", "user-1", "rejected")
    expect(mockApplyPublishDecision).toHaveBeenCalledWith("ws-1", "pt-1", "rejected", "user-1")

    vi.clearAllMocks()
    mockGetPublishTask.mockResolvedValue(buildTask({ approvalCheckpointId: "acp-publish-pt-1-r0" }))
    mockRunPublishGate.mockResolvedValue(GATE_PASS)
    mockCreateApprovalCheckpoint.mockResolvedValue(CHECKPOINT_ROW)
    mockDecideApprovalCheckpoint.mockResolvedValue({ ...CHECKPOINT_ROW, decision: "changes_requested" })
    await decidePublishViaApproval("ws-1", "pt-1", "user-1", "changes_requested")
    expect(mockApplyPublishDecision).toHaveBeenCalledWith("ws-1", "pt-1", "changes_requested", "user-1")
  })

  it("approvalCheckpointId 缺失时按 revision 兜底拼 checkpointId", async () => {
    mockGetPublishTask.mockResolvedValue(buildTask({ approvalCheckpointId: null, approvalRevision: 2 }))
    const checkpoint = { ...CHECKPOINT_ROW, decision: "approved" }
    mockDecideApprovalCheckpoint.mockResolvedValue(checkpoint)

    await decidePublishViaApproval("ws-1", "pt-1", "user-1", "approved")

    expect(mockDecideApprovalCheckpoint).toHaveBeenCalledWith(
      "acp-publish-pt-1-r2",
      "approved",
      "user-1",
      undefined,
    )
  })

  it("审批点已决：映射 409 PUBLISH_ALREADY_DECIDED 且零补偿", async () => {
    mockDecideApprovalCheckpoint.mockRejectedValue(
      new ApprovalAlreadyDecidedError("acp-publish-pt-1-r0", "approved"),
    )

    await expect(decidePublishViaApproval("ws-1", "pt-1", "user-1", "rejected")).rejects.toMatchObject({
      errorCode: "PUBLISH_ALREADY_DECIDED",
      httpStatus: 409,
    })
    expect(mockApplyPublishDecision).not.toHaveBeenCalled()
  })

  it("审批点过期：映射 409 PUBLISH_APPROVAL_EXPIRED", async () => {
    mockDecideApprovalCheckpoint.mockRejectedValue(new ApprovalExpiredError("acp-publish-pt-1-r0"))

    await expect(decidePublishViaApproval("ws-1", "pt-1", "user-1", "approved")).rejects.toMatchObject({
      errorCode: "PUBLISH_APPROVAL_EXPIRED",
      httpStatus: 409,
    })
  })

  it("审批点缺失：ensure-then-decide 幂等补建后重试落决成功", async () => {
    const checkpoint = { ...CHECKPOINT_ROW, decision: "approved" }
    mockCreateApprovalCheckpoint.mockResolvedValue(CHECKPOINT_ROW)
    mockDecideApprovalCheckpoint
      .mockRejectedValueOnce(new ApprovalNotFoundError("acp-publish-pt-1-r0"))
      .mockResolvedValueOnce(checkpoint)

    const result = await decidePublishViaApproval("ws-1", "pt-1", "user-1", "approved", "放行")

    expect(result).toBe(checkpoint)
    expect(mockGetPublishTask).toHaveBeenCalledTimes(2)
    expect(mockCreateApprovalCheckpoint).toHaveBeenCalledTimes(1)
    expect(mockCreateApprovalCheckpoint.mock.calls[0][0]).toMatchObject({
      checkpointId: "acp-publish-pt-1-r0",
      workspaceId: "ws-1",
      creator: "user-1",
    })
    expect(mockDecideApprovalCheckpoint).toHaveBeenCalledTimes(2)
    expect(mockDecideApprovalCheckpoint).toHaveBeenNthCalledWith(
      2,
      "acp-publish-pt-1-r0",
      "approved",
      "user-1",
      "放行",
    )
    expect(mockApplyPublishDecision).toHaveBeenCalledWith("ws-1", "pt-1", "approved", "user-1")
  })

  it("补建后重试仍已决（并发竞态）：映射 409 且零补偿", async () => {
    mockCreateApprovalCheckpoint.mockResolvedValue(CHECKPOINT_ROW)
    mockDecideApprovalCheckpoint
      .mockRejectedValueOnce(new ApprovalNotFoundError("acp-publish-pt-1-r0"))
      .mockRejectedValueOnce(new ApprovalAlreadyDecidedError("acp-publish-pt-1-r0", "approved"))

    await expect(decidePublishViaApproval("ws-1", "pt-1", "user-1", "rejected")).rejects.toMatchObject({
      errorCode: "PUBLISH_ALREADY_DECIDED",
      httpStatus: 409,
    })
    expect(mockApplyPublishDecision).not.toHaveBeenCalled()
  })

  it("未知错误透传，不吞异常", async () => {
    mockDecideApprovalCheckpoint.mockRejectedValue(new Error("db down"))

    await expect(decidePublishViaApproval("ws-1", "pt-1", "user-1", "approved")).rejects.toThrow("db down")
  })

  it("补偿同步抛错（并发同向裁决冲突）不阻断：正常返回 checkpoint", async () => {
    const checkpoint = { ...CHECKPOINT_ROW, decision: "approved" }
    mockDecideApprovalCheckpoint.mockResolvedValue(checkpoint)
    mockApplyPublishDecision.mockRejectedValue(
      new AppException("PUBLISH_TASK_INVALID_TRANSITION", "已流转", 400),
    )

    const result = await decidePublishViaApproval("ws-1", "pt-1", "user-1", "approved")

    expect(result).toBe(checkpoint)
    expect(mockApplyPublishDecision).toHaveBeenCalledTimes(1)
  })

  it("返回 checkpoint 决策与请求不一致时不补偿（守卫）", async () => {
    mockDecideApprovalCheckpoint.mockResolvedValue({ ...CHECKPOINT_ROW, decision: "pending" })

    await decidePublishViaApproval("ws-1", "pt-1", "user-1", "approved")

    expect(mockApplyPublishDecision).not.toHaveBeenCalled()
  })
})

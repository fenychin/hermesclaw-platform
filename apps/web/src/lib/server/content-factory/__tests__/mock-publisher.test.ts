// @vitest-environment node
/**
 * mock-publisher 单测（M4 / Prompt 6 · 模拟发布）
 *
 * 覆盖：
 * - MOCK_PUBLISHER_PROVIDER 恒为 "MockPublisher"（R2 显式标注）
 * - mockPublishInputSchema：合法 outcome 解析 + 非法值拒绝 + 默认 success
 * - assertSubmittable（经 mockPublish）：仅 channel=mock 可提交（400 PUBLISH_CHANNEL_MISMATCH）
 * - READY 自动代调度（schedulePublishTask 代调用）；非 READY/SCHEDULED → 409 PUBLISH_NOT_SUBMITTABLE
 * - 审批 fail-closed：assertPublishApprovalApproved 拒绝 → 不提交
 * - 三态分支（注入 5）：
 *   - success → completePublishTask（receiptId/postedUrl 回执）
 *   - failure → failPublishTask（MOCK_PUBLISH_FAILED）
 *   - timeout → 挂起后 failPublishTask（MOCK_PUBLISH_TIMEOUT）
 * - 提交动作独立审计 GROWTH_PUBLISH_TASK_SUBMIT
 */
import { beforeEach, describe, expect, it, vi } from "vitest"
import { AppException } from "@/lib/server/exceptions"

const mockGetPublishTask = vi.fn()
const mockAssertPublishApprovalApproved = vi.fn()
const mockSchedulePublishTask = vi.fn()
const mockCompletePublishTask = vi.fn()
const mockFailPublishTask = vi.fn()
vi.mock("../publish-service", () => ({
  getPublishTask: (...args: unknown[]) => mockGetPublishTask(...args),
  assertPublishApprovalApproved: (...args: unknown[]) => mockAssertPublishApprovalApproved(...args),
  schedulePublishTask: (...args: unknown[]) => mockSchedulePublishTask(...args),
  completePublishTask: (...args: unknown[]) => mockCompletePublishTask(...args),
  failPublishTask: (...args: unknown[]) => mockFailPublishTask(...args),
}))

const mockRecordAudit = vi.fn()
vi.mock("../audit", () => ({
  recordContentFactoryAudit: (...args: unknown[]) => mockRecordAudit(...args),
}))

vi.mock("@/lib/prisma", () => ({ prisma: {} }))
vi.mock("@/generated/prisma-v3/client", () => ({
  Prisma: { JsonNull: { __prismaJsonNull: "JsonNull" } },
}))

import {
  MOCK_PUBLISHER_PROVIDER,
  MOCK_PUBLISH_OUTCOMES,
  mockPublish,
  mockPublishInputSchema,
} from "../mock-publisher"

const WORKSPACE = "ws-1"
const ACTOR = "user-admin"
const TASK_ID = "pt-1"

function buildTask(overrides: Record<string, unknown> = {}) {
  return {
    id: TASK_ID,
    workspaceId: WORKSPACE,
    channel: "mock",
    status: "SCHEDULED",
    ...overrides,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  mockGetPublishTask.mockResolvedValue(buildTask())
  mockAssertPublishApprovalApproved.mockResolvedValue(undefined)
  mockSchedulePublishTask.mockImplementation((_ws: string, _id: string, _actor: string) =>
    Promise.resolve(buildTask({ status: "SCHEDULED" })),
  )
  mockCompletePublishTask.mockResolvedValue(buildTask({ status: "PUBLISHED" }))
  mockFailPublishTask.mockResolvedValue(buildTask({ status: "FAILED" }))
})

describe("常量与 schema", () => {
  it("provider 恒为 MockPublisher（R2）", () => {
    expect(MOCK_PUBLISHER_PROVIDER).toBe("MockPublisher")
  })

  it("三态枚举 success/failure/timeout", () => {
    expect([...MOCK_PUBLISH_OUTCOMES]).toEqual(["success", "failure", "timeout"])
  })

  it("outcome 合法值解析通过", () => {
    for (const outcome of MOCK_PUBLISH_OUTCOMES) {
      expect(mockPublishInputSchema.safeParse({ outcome }).success).toBe(true)
    }
  })

  it("缺省 outcome 默认 success", () => {
    expect(mockPublishInputSchema.parse({})).toEqual({ outcome: "success" })
  })

  it("非法 outcome 拒绝（含真实渠道名防混淆）", () => {
    expect(mockPublishInputSchema.safeParse({ outcome: "tiktok" }).success).toBe(false)
    expect(mockPublishInputSchema.safeParse({ outcome: "youtube" }).success).toBe(false)
    expect(mockPublishInputSchema.safeParse({}).success).toBe(true)
  })
})

describe("mockPublish · 门禁", () => {
  it("channel≠mock → 400 PUBLISH_CHANNEL_MISMATCH，不进审批检查不提交", async () => {
    mockGetPublishTask.mockResolvedValue(buildTask({ channel: "tiktok" }))
    await expect(mockPublish(WORKSPACE, TASK_ID, ACTOR, { outcome: "success" })).rejects.toMatchObject({
      errorCode: "PUBLISH_CHANNEL_MISMATCH",
      httpStatus: 400,
      message: expect.stringContaining("channel=export 请使用导出包分发"),
    })
    expect(mockAssertPublishApprovalApproved).not.toHaveBeenCalled()
    expect(mockCompletePublishTask).not.toHaveBeenCalled()
    expect(mockRecordAudit).not.toHaveBeenCalled()
  })

  it("未获审批 → 透传 PUBLISH_NOT_APPROVED，不提交", async () => {
    mockAssertPublishApprovalApproved.mockRejectedValue(
      new AppException("PUBLISH_NOT_APPROVED", "尚未审批", 400),
    )
    await expect(mockPublish(WORKSPACE, TASK_ID, ACTOR, { outcome: "success" })).rejects.toMatchObject({
      errorCode: "PUBLISH_NOT_APPROVED",
      httpStatus: 400,
    })
    expect(mockCompletePublishTask).not.toHaveBeenCalled()
    expect(mockRecordAudit).not.toHaveBeenCalled()
  })

  it("非 READY/SCHEDULED 状态 → 409 PUBLISH_NOT_SUBMITTABLE", async () => {
    mockGetPublishTask.mockResolvedValue(buildTask({ status: "DRAFT" }))
    await expect(mockPublish(WORKSPACE, TASK_ID, ACTOR, { outcome: "success" })).rejects.toMatchObject({
      errorCode: "PUBLISH_NOT_SUBMITTABLE",
      httpStatus: 409,
    })
    expect(mockSchedulePublishTask).not.toHaveBeenCalled()
    expect(mockRecordAudit).not.toHaveBeenCalled()
  })
})

describe("mockPublish · 调度与审计", () => {
  it("READY → 自动代调度 schedulePublishTask（立即排期）", async () => {
    mockGetPublishTask.mockResolvedValue(buildTask({ status: "READY" }))
    await mockPublish(WORKSPACE, TASK_ID, ACTOR, { outcome: "success" })
    expect(mockSchedulePublishTask).toHaveBeenCalledTimes(1)
    expect(mockSchedulePublishTask).toHaveBeenCalledWith(
      WORKSPACE,
      TASK_ID,
      ACTOR,
      expect.any(String),
    )
  })

  it("SCHEDULED → 不重复调度，直接提交", async () => {
    await mockPublish(WORKSPACE, TASK_ID, ACTOR, { outcome: "success" })
    expect(mockSchedulePublishTask).not.toHaveBeenCalled()
    expect(mockRecordAudit).toHaveBeenCalledTimes(1)
  })

  it("提交动作独立审计 GROWTH_PUBLISH_TASK_SUBMIT（先于回执落库）", async () => {
    await mockPublish(WORKSPACE, TASK_ID, ACTOR, { outcome: "failure" })
    expect(mockRecordAudit).toHaveBeenCalledTimes(1)
    expect(mockRecordAudit.mock.calls[0][0]).toMatchObject({
      workspaceId: WORKSPACE,
      actorId: ACTOR,
      entityType: "publish",
      entityId: TASK_ID,
      keyInput: {
        publishTaskId: TASK_ID,
        outcome: "failure",
        provider: MOCK_PUBLISHER_PROVIDER,
      },
      metadata: expect.objectContaining({ provider: MOCK_PUBLISHER_PROVIDER, outcome: "failure" }),
    })
  })
})

describe("mockPublish · 三态回执（注入 5）", () => {
  it("success → completePublishTask（SCHEDULED → PUBLISHED 回执）", async () => {
    const result = await mockPublish(WORKSPACE, TASK_ID, ACTOR, { outcome: "success" })
    expect(result.status).toBe("PUBLISHED")
    expect(mockCompletePublishTask).toHaveBeenCalledTimes(1)
    expect(mockFailPublishTask).not.toHaveBeenCalled()
    expect(mockCompletePublishTask).toHaveBeenCalledWith(
      WORKSPACE,
      TASK_ID,
      ACTOR,
      expect.objectContaining({
        provider: MOCK_PUBLISHER_PROVIDER,
        status: "published",
        receiptId: expect.stringMatching(/^mock-/),
        postedUrl: expect.stringContaining("https://mock.social/posts/"),
      }),
    )
  })

  it("failure → failPublishTask（结构化 failureReason）", async () => {
    const result = await mockPublish(WORKSPACE, TASK_ID, ACTOR, { outcome: "failure" })
    expect(result.status).toBe("FAILED")
    expect(mockFailPublishTask).toHaveBeenCalledTimes(1)
    expect(mockCompletePublishTask).not.toHaveBeenCalled()
    expect(mockFailPublishTask).toHaveBeenCalledWith(
      WORKSPACE,
      TASK_ID,
      ACTOR,
      expect.objectContaining({
        provider: MOCK_PUBLISHER_PROVIDER,
        code: "MOCK_PUBLISH_FAILED",
      }),
    )
  })

  it("timeout → 挂起后 failPublishTask（MOCK_PUBLISH_TIMEOUT，可走重试路径恢复）", async () => {
    const start = Date.now()
    const result = await mockPublish(WORKSPACE, TASK_ID, ACTOR, { outcome: "timeout" })
    const elapsed = Date.now() - start
    expect(result.status).toBe("FAILED")
    expect(elapsed).toBeGreaterThanOrEqual(1400)
    expect(mockFailPublishTask).toHaveBeenCalledWith(
      WORKSPACE,
      TASK_ID,
      ACTOR,
      expect.objectContaining({
        provider: MOCK_PUBLISHER_PROVIDER,
        code: "MOCK_PUBLISH_TIMEOUT",
        message: expect.stringContaining("1500ms"),
      }),
    )
  })
})

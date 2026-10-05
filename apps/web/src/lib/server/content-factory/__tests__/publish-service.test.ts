// @vitest-environment node
/**
 * PublishTask 服务单测（M4 / Prompt 6）
 * 覆盖：状态机流转矩阵 / 三件套门禁 / 创建与编辑 / 审批联动 / fail-closed 门禁 / 五个流转函数 / API 入参 schema
 */
import { beforeEach, describe, expect, it, vi } from "vitest"
import { AuditAction } from "@orrix/agent-os/event-contracts"
import { AppException } from "@/lib/server/exceptions"

const mockGetAsset = vi.fn()
const mockAssertAssetUsable = vi.fn()
vi.mock("../asset-service", () => ({
  getAsset: (...args: unknown[]) => mockGetAsset(...args),
  assertAssetUsable: (...args: unknown[]) => mockAssertAssetUsable(...args),
}))

const mockCheckBrandCompliance = vi.fn()
vi.mock("../brand-compliance", () => ({
  checkBrandCompliance: (...args: unknown[]) => mockCheckBrandCompliance(...args),
}))

const mockGetBrandKit = vi.fn()
vi.mock("../brand-service", () => ({
  getBrandKit: (...args: unknown[]) => mockGetBrandKit(...args),
}))

const mockRecordAudit = vi.fn()
vi.mock("../audit", () => ({
  recordContentFactoryAudit: (...args: unknown[]) => mockRecordAudit(...args),
}))

const mockStoreReceipt = vi.fn()
vi.mock("@/lib/server/receipt-store", () => ({
  storeReceipt: (...args: unknown[]) => mockStoreReceipt(...args),
}))

const JSON_NULL_MARKER = vi.hoisted(() => ({ __prismaJsonNull: "JsonNull" }) as const)
vi.mock("@/generated/prisma-v3/client", () => ({ Prisma: { JsonNull: JSON_NULL_MARKER } }))

const prismaMock = vi.hoisted(() => ({
  publishTask: { findFirst: vi.fn(), create: vi.fn(), update: vi.fn() },
  approvalCheckpoint: { findUnique: vi.fn() },
  videoScript: { findFirst: vi.fn() },
  campaign: { findFirst: vi.fn() },
}))
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }))

import {
  applyPublishDecision,
  assertPublishApprovalApproved,
  assertPublishTransition,
  cancelPublishTask,
  completePublishTask,
  createPublishTask,
  failPublishTask,
  publishTransitionInputSchema,
  retryPublishTask,
  runPublishGate,
  schedulePublishTask,
  updatePublishTask,
} from "../publish-service"

function buildTask(overrides: Record<string, unknown> = {}) {
  return {
    id: "pt-1",
    workspaceId: "ws-1",
    title: "十月新品视频",
    caption: "a brand new product",
    hashtags: ["#new"],
    locale: "en-US",
    channel: "export",
    status: "DRAFT",
    scheduledAt: null,
    coverAssetId: null,
    contentAssetIds: [] as string[],
    campaignId: null,
    scriptId: null,
    approvalCheckpointId: null,
    approvalRevision: 0,
    retryCount: 0,
    exportPackageUrl: null,
    failureReason: null,
    createdBy: "user-1",
    updatedBy: null,
    ...overrides,
  }
}

const BRAND_KIT = {
  id: "bk-1",
  disallowedTerms: ["最便宜"],
  sensitiveClaims: ["治愈"],
  logoUrl: "https://cdn.example.com/logo.png",
  toneOfVoice: "专业克制",
  targetMarkets: ["US", "DE"],
  archivedAt: null,
}

const GATE_INPUT = {
  caption: "a brand new product",
  hashtags: ["#new"],
  contentAssetIds: ["asset-1"],
  coverAssetId: "cover-1",
  scriptId: "script-1",
  campaignId: "camp-1",
  brandKitId: "bk-1",
}

/** 门禁全通过默认桩：素材可用 + BrandKit 齐备 + 合规不拦截 */
function mockGatePass() {
  mockGetAsset.mockImplementation(async (_ws: string, id: string) => ({
    id,
    licenseStatus: "approved",
    archivedAt: null,
  }))
  mockGetBrandKit.mockResolvedValue(BRAND_KIT)
  mockCheckBrandCompliance.mockReturnValue({ blocked: false, matched: [], matchedSensitiveClaims: [] })
}

describe("assertPublishTransition（状态机流转矩阵）", () => {
  it.each([
    ["DRAFT", "READY"],
    ["DRAFT", "CANCELLED"],
    ["READY", "SCHEDULED"],
    ["READY", "DRAFT"],
    ["READY", "CANCELLED"],
    ["SCHEDULED", "PUBLISHED"],
    ["SCHEDULED", "FAILED"],
    ["SCHEDULED", "CANCELLED"],
    ["FAILED", "SCHEDULED"],
  ] as const)("合法流转 %s → %s 不抛", (from, to) => {
    expect(() => assertPublishTransition(from, to)).not.toThrow()
  })

  it.each([
    ["DRAFT", "SCHEDULED"],
    ["DRAFT", "PUBLISHED"],
    ["DRAFT", "FAILED"],
    ["READY", "PUBLISHED"],
    ["SCHEDULED", "READY"],
    ["PUBLISHED", "READY"],
    ["PUBLISHED", "CANCELLED"],
    ["CANCELLED", "DRAFT"],
    ["FAILED", "READY"],
    ["FAILED", "FAILED"],
  ] as const)("非法流转 %s → %s 抛 400 PUBLISH_TASK_INVALID_TRANSITION", (from, to) => {
    expect(() => assertPublishTransition(from, to)).toThrowError(
      expect.objectContaining({ errorCode: "PUBLISH_TASK_INVALID_TRANSITION", httpStatus: 400 }),
    )
  })
})

describe("runPublishGate（三件套门禁）", () => {
  beforeEach(() => {
    vi.resetAllMocks()
  })

  it("三件套全通过：checklist 三项全 passed，failureReason 为 null", async () => {
    mockGatePass()

    const result = await runPublishGate("ws-1", GATE_INPUT)

    expect(result).toMatchObject({
      blocked: false,
      brandKitId: "bk-1",
      failureReason: null,
    })
    expect(result.checklist.map((item) => [item.key, item.status])).toEqual([
      ["asset-license", "passed"],
      ["brand-compliance", "passed"],
      ["brand-info", "passed"],
    ])
    expect(mockGetAsset).toHaveBeenCalledTimes(2)
    expect(mockGetAsset).toHaveBeenNthCalledWith(1, "ws-1", "asset-1")
    expect(mockGetAsset).toHaveBeenNthCalledWith(2, "ws-1", "cover-1")
    expect(mockCheckBrandCompliance).toHaveBeenCalledWith("a brand new product\n#new", {
      disallowedTerms: BRAND_KIT.disallowedTerms,
      sensitiveClaims: BRAND_KIT.sensitiveClaims,
    })
  })

  it("素材授权拦截：asset-license failed + 结构化 failureReason", async () => {
    mockGatePass()
    mockAssertAssetUsable.mockRejectedValue(
      new AppException("ASSET_LICENSE_UNDECLARED", "素材授权状态未声明", 400),
    )

    const result = await runPublishGate("ws-1", GATE_INPUT)

    expect(result.blocked).toBe(true)
    expect(result.checklist[0]).toMatchObject({ key: "asset-license", status: "failed" })
    expect(result.failureReason).toMatchObject({ code: "PUBLISH_GATE_BLOCKED" })
    expect(result.failureReason?.message).toContain("素材授权门禁失败")
  })

  it("品牌合规拦截：brand-compliance failed，禁用词与敏感主张写入 detail", async () => {
    mockGatePass()
    mockCheckBrandCompliance.mockReturnValue({
      blocked: true,
      matched: ["最便宜"],
      matchedSensitiveClaims: ["治愈"],
    })

    const result = await runPublishGate("ws-1", GATE_INPUT)

    expect(result.blocked).toBe(true)
    expect(result.checklist[1]).toMatchObject({ key: "brand-compliance", status: "failed" })
    expect(result.failureReason?.message).toContain("最便宜")
    expect(result.failureReason?.message).toContain("治愈")
  })

  it("BrandKit 缺必填字段：brand-info failed，detail 列出缺失字段", async () => {
    mockGatePass()
    mockGetBrandKit.mockResolvedValue({ ...BRAND_KIT, toneOfVoice: "" })

    const result = await runPublishGate("ws-1", GATE_INPUT)

    expect(result.blocked).toBe(true)
    expect(result.checklist[2]).toMatchObject({ key: "brand-info", status: "failed" })
    expect(result.failureReason?.message).toContain("toneOfVoice")
  })

  it("BrandKit 已归档：brand-info failed（fail-closed）", async () => {
    mockGatePass()
    mockGetBrandKit.mockResolvedValue({ ...BRAND_KIT, archivedAt: new Date("2026-01-01T00:00:00.000Z") })

    const result = await runPublishGate("ws-1", GATE_INPUT)

    expect(result.blocked).toBe(true)
    expect(result.checklist[2]).toMatchObject({ key: "brand-info", status: "failed" })
    expect(result.failureReason?.message).toContain("已归档")
  })

  it("BrandKit 解析链：无显式入参时经 Script.brandKitId 解析", async () => {
    mockGatePass()
    prismaMock.videoScript.findFirst.mockResolvedValue({ brandKitId: "bk-from-script" })
    mockGetBrandKit.mockImplementation((_ws: string, kitId: string) =>
      Promise.resolve({ ...BRAND_KIT, id: kitId }),
    )

    const result = await runPublishGate("ws-1", { ...GATE_INPUT, brandKitId: undefined })

    expect(prismaMock.videoScript.findFirst).toHaveBeenCalledWith({
      where: { id: "script-1", workspaceId: "ws-1" },
      select: { brandKitId: true },
    })
    expect(mockGetBrandKit).toHaveBeenCalledWith("ws-1", "bk-from-script")
    expect(result.brandKitId).toBe("bk-from-script")
  })

  it("BrandKit 全部落空：不抛出，落入 brand-info failed（blocked）", async () => {
    mockGatePass()
    prismaMock.videoScript.findFirst.mockResolvedValue(null)
    prismaMock.campaign.findFirst.mockResolvedValue(null)

    const result = await runPublishGate("ws-1", {
      caption: "x",
      hashtags: [],
      contentAssetIds: [],
      brandKitId: null,
      scriptId: null,
      campaignId: null,
    })

    expect(result.blocked).toBe(true)
    expect(result.brandKitId).toBeNull()
    // 无 BrandKit 时仅产出 2 项（合规检查无从执行），brand-info failed 由 PUBLISH_BRANDKIT_REQUIRED 捕获而来
    expect(result.checklist.map((i) => i.key)).toEqual(["asset-license", "brand-info"])
    expect(result.checklist.find((i) => i.key === "brand-info")).toMatchObject({ status: "failed" })
    expect(result.failureReason?.message).toContain("无法解析发布任务的 BrandKit")
  })

  it("素材引用 404 直接向上透传（输入错误，不进 checklist）", async () => {
    mockGatePass()
    mockGetAsset.mockRejectedValue(new AppException("ASSET_NOT_FOUND", "Asset 不存在", 404))

    await expect(runPublishGate("ws-1", GATE_INPUT)).rejects.toMatchObject({
      errorCode: "ASSET_NOT_FOUND",
      httpStatus: 404,
    })
  })
})

describe("createPublishTask", () => {
  beforeEach(() => {
    vi.resetAllMocks()
  })

  const CREATE_INPUT = {
    title: "十月新品视频",
    caption: "a brand new product",
    hashtags: ["#new"],
    locale: "en-US",
    channel: "export" as const,
    coverAssetId: "cover-1",
    contentAssetIds: ["asset-1"],
    campaignId: "camp-1",
    scriptId: "script-1",
    brandKitId: "bk-1",
  }

  it("门禁通过：DRAFT 建档 + failureReason 置 JsonNull + low 审计", async () => {
    mockGatePass()
    prismaMock.publishTask.create.mockResolvedValue(buildTask({ id: "pt-1" }))

    const result = await createPublishTask("ws-1", "user-1", CREATE_INPUT)

    expect(result.id).toBe("pt-1")
    expect(prismaMock.publishTask.create).toHaveBeenCalledTimes(1)
    const data = prismaMock.publishTask.create.mock.calls[0][0].data
    expect(data).toMatchObject({
      workspaceId: "ws-1",
      status: "DRAFT",
      createdBy: "user-1",
      channel: "export",
      coverAssetId: "cover-1",
      failureReason: JSON_NULL_MARKER,
    })
    expect(mockRecordAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: AuditAction.GROWTH_PUBLISH_TASK_CREATE,
        riskLevel: "low",
        entityId: "pt-1",
      }),
    )
  })

  it("门禁拦截：仍 DRAFT 建档留痕 + 400 PUBLISH_GATE_BLOCKED（details 携带 publishTaskId）+ medium 审计", async () => {
    mockGatePass()
    mockAssertAssetUsable.mockRejectedValue(
      new AppException("ASSET_LICENSE_UNDECLARED", "素材授权状态未声明", 400),
    )
    prismaMock.publishTask.create.mockResolvedValue(buildTask({ id: "pt-1" }))

    await expect(createPublishTask("ws-1", "user-1", CREATE_INPUT)).rejects.toMatchObject({
      errorCode: "PUBLISH_GATE_BLOCKED",
      httpStatus: 400,
      details: { publishTaskId: "pt-1" },
    })

    expect(prismaMock.publishTask.create).toHaveBeenCalledTimes(1)
    const data = prismaMock.publishTask.create.mock.calls[0][0].data
    expect(data.failureReason).toMatchObject({ code: "PUBLISH_GATE_BLOCKED" })
    expect(mockRecordAudit).toHaveBeenCalledWith(
      expect.objectContaining({ action: AuditAction.GROWTH_PUBLISH_TASK_CREATE, riskLevel: "medium" }),
    )
  })

  it("scheduledAt 非法：400 PUBLISH_SCHEDULED_AT_INVALID，不建档", async () => {
    mockGatePass()

    await expect(
      createPublishTask("ws-1", "user-1", { ...CREATE_INPUT, scheduledAt: "not-a-date" }),
    ).rejects.toMatchObject({ errorCode: "PUBLISH_SCHEDULED_AT_INVALID", httpStatus: 400 })
    expect(prismaMock.publishTask.create).not.toHaveBeenCalled()
  })
})

describe("updatePublishTask", () => {
  beforeEach(() => {
    vi.resetAllMocks()
  })

  it("DRAFT 可编辑：update + 审计", async () => {
    prismaMock.publishTask.findFirst.mockResolvedValue(buildTask())
    prismaMock.publishTask.update.mockResolvedValue(buildTask({ title: "新标题" }))

    const result = await updatePublishTask("ws-1", "pt-1", "user-2", { title: "新标题" })

    expect(result.title).toBe("新标题")
    expect(prismaMock.publishTask.update).toHaveBeenCalledWith({
      where: { id: "pt-1" },
      data: { title: "新标题", updatedBy: "user-2" },
    })
    expect(mockRecordAudit).toHaveBeenCalledWith(
      expect.objectContaining({ action: AuditAction.GROWTH_PUBLISH_TASK_UPDATE }),
    )
  })

  it("非 DRAFT 不可编辑：409 PUBLISH_TASK_NOT_EDITABLE", async () => {
    prismaMock.publishTask.findFirst.mockResolvedValue(buildTask({ status: "READY" }))

    await expect(updatePublishTask("ws-1", "pt-1", "user-2", { title: "新标题" })).rejects.toMatchObject({
      errorCode: "PUBLISH_TASK_NOT_EDITABLE",
      httpStatus: 409,
    })
    expect(prismaMock.publishTask.update).not.toHaveBeenCalled()
  })
})

describe("applyPublishDecision（审批联动）", () => {
  beforeEach(() => {
    vi.resetAllMocks()
  })

  it("approved：DRAFT → READY", async () => {
    prismaMock.publishTask.findFirst.mockResolvedValue(buildTask())
    prismaMock.publishTask.update.mockResolvedValue(buildTask({ status: "READY" }))

    await applyPublishDecision("ws-1", "pt-1", "approved", "user-2")

    expect(prismaMock.publishTask.update).toHaveBeenCalledWith({
      where: { id: "pt-1" },
      data: { status: "READY", updatedBy: "user-2" },
    })
    expect(mockRecordAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: AuditAction.GROWTH_PUBLISH_TASK_TRANSITION,
        metadata: expect.objectContaining({ from: "DRAFT", to: "READY", decision: "approved" }),
      }),
    )
  })

  it("rejected：DRAFT → CANCELLED", async () => {
    prismaMock.publishTask.findFirst.mockResolvedValue(buildTask())
    prismaMock.publishTask.update.mockResolvedValue(buildTask({ status: "CANCELLED" }))

    await applyPublishDecision("ws-1", "pt-1", "rejected", "user-2")

    expect(prismaMock.publishTask.update).toHaveBeenCalledWith({
      where: { id: "pt-1" },
      data: { status: "CANCELLED", updatedBy: "user-2" },
    })
  })

  it("changes_requested：READY → DRAFT（回退修订）", async () => {
    prismaMock.publishTask.findFirst.mockResolvedValue(buildTask({ status: "READY" }))
    prismaMock.publishTask.update.mockResolvedValue(buildTask())

    await applyPublishDecision("ws-1", "pt-1", "changes_requested", "user-2")

    expect(prismaMock.publishTask.update).toHaveBeenCalledWith({
      where: { id: "pt-1" },
      data: { status: "DRAFT", updatedBy: "user-2" },
    })
  })

  it("同向重复联动幂等返回：零 update", async () => {
    const task = buildTask()
    prismaMock.publishTask.findFirst.mockResolvedValue(task)

    const result = await applyPublishDecision("ws-1", "pt-1", "changes_requested", "user-2")

    expect(result).toBe(task)
    expect(prismaMock.publishTask.update).not.toHaveBeenCalled()
  })

  it("异向冲突（CANCELLED 上 approved）：400 非法流转", async () => {
    prismaMock.publishTask.findFirst.mockResolvedValue(buildTask({ status: "CANCELLED" }))

    await expect(applyPublishDecision("ws-1", "pt-1", "approved", "user-2")).rejects.toMatchObject({
      errorCode: "PUBLISH_TASK_INVALID_TRANSITION",
      httpStatus: 400,
    })
    expect(prismaMock.publishTask.update).not.toHaveBeenCalled()
  })
})

describe("assertPublishApprovalApproved（fail-closed 门禁）", () => {
  beforeEach(() => {
    vi.resetAllMocks()
  })

  it("未发起审批（无 checkpointId）：400 PUBLISH_NOT_APPROVED", async () => {
    await expect(
      assertPublishApprovalApproved({ approvalCheckpointId: null }),
    ).rejects.toMatchObject({ errorCode: "PUBLISH_NOT_APPROVED", httpStatus: 400 })
    expect(prismaMock.approvalCheckpoint.findUnique).not.toHaveBeenCalled()
  })

  it("审批点 pending：400 PUBLISH_NOT_APPROVED", async () => {
    prismaMock.approvalCheckpoint.findUnique.mockResolvedValue({ decision: "pending" })

    await expect(
      assertPublishApprovalApproved({ approvalCheckpointId: "acp-publish-pt-1-r0" }),
    ).rejects.toMatchObject({ errorCode: "PUBLISH_NOT_APPROVED", httpStatus: 400 })
  })

  it("审批点不存在：400 PUBLISH_NOT_APPROVED", async () => {
    prismaMock.approvalCheckpoint.findUnique.mockResolvedValue(null)

    await expect(
      assertPublishApprovalApproved({ approvalCheckpointId: "acp-publish-pt-1-r0" }),
    ).rejects.toMatchObject({ errorCode: "PUBLISH_NOT_APPROVED", httpStatus: 400 })
  })

  it("decision=approved：放行不抛", async () => {
    prismaMock.approvalCheckpoint.findUnique.mockResolvedValue({ decision: "approved" })

    await expect(
      assertPublishApprovalApproved({ approvalCheckpointId: "acp-publish-pt-1-r0" }),
    ).resolves.toBeUndefined()
    expect(prismaMock.approvalCheckpoint.findUnique).toHaveBeenCalledWith({
      where: { checkpointId: "acp-publish-pt-1-r0" },
      select: { decision: true },
    })
  })
})

describe("发布链流转函数", () => {
  beforeEach(() => {
    vi.resetAllMocks()
  })

  function mockApprovedTask(overrides: Record<string, unknown> = {}) {
    prismaMock.publishTask.findFirst.mockResolvedValue(
      buildTask({ approvalCheckpointId: "acp-publish-pt-1-r0", ...overrides }),
    )
    prismaMock.approvalCheckpoint.findUnique.mockResolvedValue({ decision: "approved" })
    prismaMock.publishTask.update.mockResolvedValue(buildTask({ status: "SCHEDULED" }))
  }

  it("schedulePublishTask：READY → SCHEDULED（scheduledAt 落库 + 审计）", async () => {
    mockApprovedTask({ status: "READY", scheduledAt: null })
    prismaMock.publishTask.update.mockResolvedValue(buildTask({ status: "SCHEDULED" }))

    const result = await schedulePublishTask("ws-1", "pt-1", "user-2", "2026-10-01T00:00:00.000Z")

    expect(result.status).toBe("SCHEDULED")
    const data = prismaMock.publishTask.update.mock.calls[0][0].data
    expect(data.status).toBe("SCHEDULED")
    expect(data.scheduledAt).toBeInstanceOf(Date)
    expect((data.scheduledAt as Date).toISOString()).toBe("2026-10-01T00:00:00.000Z")
    expect(mockRecordAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: AuditAction.GROWTH_PUBLISH_TASK_SCHEDULE,
        metadata: expect.objectContaining({ from: "READY", to: "SCHEDULED" }),
      }),
    )
  })

  it("schedulePublishTask 无 scheduledAt：400 PUBLISH_SCHEDULED_AT_REQUIRED", async () => {
    mockApprovedTask({ status: "READY", scheduledAt: null })

    await expect(schedulePublishTask("ws-1", "pt-1", "user-2")).rejects.toMatchObject({
      errorCode: "PUBLISH_SCHEDULED_AT_REQUIRED",
      httpStatus: 400,
    })
    expect(prismaMock.publishTask.update).not.toHaveBeenCalled()
  })

  it("schedulePublishTask 未审批：400 PUBLISH_NOT_APPROVED（fail-closed）", async () => {
    prismaMock.publishTask.findFirst.mockResolvedValue(
      buildTask({ status: "READY", approvalCheckpointId: "acp-publish-pt-1-r0" }),
    )
    prismaMock.approvalCheckpoint.findUnique.mockResolvedValue({ decision: "pending" })

    await expect(
      schedulePublishTask("ws-1", "pt-1", "user-2", "2026-10-01T00:00:00.000Z"),
    ).rejects.toMatchObject({ errorCode: "PUBLISH_NOT_APPROVED", httpStatus: 400 })
    expect(prismaMock.publishTask.update).not.toHaveBeenCalled()
  })

  it("completePublishTask：SCHEDULED → PUBLISHED（externalReference 落库）", async () => {
    mockApprovedTask({ status: "SCHEDULED" })
    prismaMock.publishTask.update.mockResolvedValue(buildTask({ status: "PUBLISHED" }))

    await completePublishTask("ws-1", "pt-1", "user-2", {
      provider: "MockPublisher",
      receiptId: "mock-1",
    })

    expect(prismaMock.publishTask.update).toHaveBeenCalledWith({
      where: { id: "pt-1" },
      data: expect.objectContaining({
        status: "PUBLISHED",
        externalReference: { provider: "MockPublisher", receiptId: "mock-1" },
      }),
    })
    expect(mockRecordAudit).toHaveBeenCalledWith(
      expect.objectContaining({ action: AuditAction.GROWTH_PUBLISH_TASK_SUCCEED }),
    )
    // §3.4 发布回执：social.publish.<channel> 前缀（流量监测过滤口径）+ retryCount 幂等键
    expect(mockStoreReceipt).toHaveBeenCalledWith(
      expect.objectContaining({
        receiptId: "receipt-publish-pt-1:r0",
        connectorId: "social.publish.export",
        idempotencyKey: "publish-receipt:pt-1:r0",
        outcome: "success",
        workflowRunId: "publish-task-pt-1",
      }),
    )
  })

  it("failPublishTask：SCHEDULED → FAILED（结构化 failureReason + medium 审计）", async () => {
    mockApprovedTask({ status: "SCHEDULED" })
    prismaMock.publishTask.update.mockResolvedValue(buildTask({ status: "FAILED" }))

    await failPublishTask("ws-1", "pt-1", "user-2", {
      code: "MOCK_PUBLISH_FAILED",
      message: "Mock 发布失败",
    })

    // 失败也落回执（monitor 失败轮次可见 + §3.4 中间失败留证据）
    expect(mockStoreReceipt).toHaveBeenCalledWith(
      expect.objectContaining({
        receiptId: "receipt-publish-pt-1:fail:r0",
        outcome: "failure",
        failureReason: "Mock 发布失败",
        retryable: true,
      }),
    )

    const data = prismaMock.publishTask.update.mock.calls[0][0].data
    expect(data.status).toBe("FAILED")
    expect(data.failureReason).toMatchObject({ code: "MOCK_PUBLISH_FAILED" })
    expect(mockRecordAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: AuditAction.GROWTH_PUBLISH_TASK_FAIL,
        riskLevel: "medium",
      }),
    )
  })

  it("retryPublishTask：FAILED → SCHEDULED（retryCount 递增 + medium 审计）", async () => {
    mockApprovedTask({ status: "FAILED", retryCount: 1 })
    prismaMock.publishTask.update.mockResolvedValue(buildTask({ status: "SCHEDULED", retryCount: 2 }))

    await retryPublishTask("ws-1", "pt-1", "user-2")

    expect(prismaMock.publishTask.update).toHaveBeenCalledWith({
      where: { id: "pt-1" },
      data: expect.objectContaining({ status: "SCHEDULED", retryCount: { increment: 1 } }),
    })
    expect(mockRecordAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: AuditAction.GROWTH_PUBLISH_TASK_RETRY,
        riskLevel: "medium",
      }),
    )
  })

  it("cancelPublishTask：DRAFT → CANCELLED", async () => {
    prismaMock.publishTask.findFirst.mockResolvedValue(buildTask())
    prismaMock.publishTask.update.mockResolvedValue(buildTask({ status: "CANCELLED" }))

    await cancelPublishTask("ws-1", "pt-1", "user-2", "不再发布")

    expect(prismaMock.publishTask.update).toHaveBeenCalledWith({
      where: { id: "pt-1" },
      data: expect.objectContaining({ status: "CANCELLED", updatedBy: "user-2" }),
    })
    expect(mockRecordAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: AuditAction.GROWTH_PUBLISH_TASK_CANCEL,
        metadata: expect.objectContaining({ from: "DRAFT", to: "CANCELLED" }),
      }),
    )
  })

  it("非法流转入口（DRAFT 上 complete）：400 非法流转，update 未调用", async () => {
    mockApprovedTask({ status: "DRAFT" })

    await expect(
      completePublishTask("ws-1", "pt-1", "user-2", { provider: "MockPublisher" }),
    ).rejects.toMatchObject({ errorCode: "PUBLISH_TASK_INVALID_TRANSITION", httpStatus: 400 })
    expect(prismaMock.publishTask.update).not.toHaveBeenCalled()
  })
})

describe("publishTransitionInputSchema（API 入参）", () => {
  it("schedule / cancel / retry 三动作均解析通过", () => {
    expect(publishTransitionInputSchema.safeParse({ action: "schedule", scheduledAt: "2026-10-01T00:00:00.000Z" }).success).toBe(true)
    expect(publishTransitionInputSchema.safeParse({ action: "cancel", reason: "不再发布" }).success).toBe(true)
    expect(publishTransitionInputSchema.safeParse({ action: "retry" }).success).toBe(true)
  })

  it("未知 action 与超长 reason 均拒绝", () => {
    expect(publishTransitionInputSchema.safeParse({ action: "publish" }).success).toBe(false)
    expect(
      publishTransitionInputSchema.safeParse({ action: "cancel", reason: "x".repeat(501) }).success,
    ).toBe(false)
  })
})

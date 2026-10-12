// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest"
import { prisma } from "@/lib/prisma"
import { AppException } from "@/lib/server/exceptions"
import { storeReceipt, verifyReceiptHash } from "@/lib/server/receipt-store"
import { AuditAction } from "@orrix/agent-os/event-contracts"
import { recordContentFactoryAudit } from "../audit"
import { assertScriptGeneratable } from "../script-factory-service"
import { createAsset } from "../asset-service"
import { NEGATIVE_PROMPT_BASE } from "../prompt-compiler"
import {
  DETERMINISTIC_MOCK_PROVIDER_ID,
  MOCK_GENERATION_MODEL,
  deterministicMockProvider,
} from "../generation-provider"
import { enqueueGenerationJobSchema } from "../generation-orchestrator"
import {
  cancelGenerationJob,
  enqueueGenerationJob,
  getGenerationJobDetail,
  listGenerationJobs,
  reapStaleGenerationJobs,
  runGenerationJob,
} from "../generation-orchestrator"

vi.mock("@/lib/prisma", () => ({
  prisma: {
    generationJob: {
      findUnique: vi.fn(),
      findFirst: vi.fn(),
      findMany: vi.fn(),
      create: vi.fn(),
      updateMany: vi.fn(),
    },
    videoScript: { findFirst: vi.fn() },
    actionReceipt: { findMany: vi.fn() },
    asset: { findMany: vi.fn() },
  },
}))
vi.mock("../audit", () => ({ recordContentFactoryAudit: vi.fn() }))
vi.mock("@/lib/server/receipt-store", () => ({ storeReceipt: vi.fn(), verifyReceiptHash: vi.fn() }))
vi.mock("@/lib/server/growth/media-storage", () => ({
  getMediaStorage: vi.fn(() => ({
    provider: "local",
    put: vi.fn(async () => ({ url: "/uploads/generation/mock-url", provider: "local" })),
    get: vi.fn(async () => Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
  })),
}))
vi.mock("../script-factory-service", () => ({ assertScriptGeneratable: vi.fn() }))
vi.mock("../asset-service", () => ({ createAsset: vi.fn() }))

const jobMock = vi.mocked(prisma.generationJob, true)
const videoScriptMock = vi.mocked(prisma.videoScript, true)
const actionReceiptMock = vi.mocked(prisma.actionReceipt, true)
const assetMock = vi.mocked(prisma.asset, true)
const auditMock = vi.mocked(recordContentFactoryAudit, true)
const storeReceiptMock = vi.mocked(storeReceipt, true)
const verifyReceiptHashMock = vi.mocked(verifyReceiptHash, true)
const assertScriptGeneratableMock = vi.mocked(assertScriptGeneratable, true)
const createAssetMock = vi.mocked(createAsset, true)

const WS = "ws-test-content-factory"
const ACTOR = "user-test-1"
const PROMPT = "15 秒产品主图提示词：工业级齿轮特写，冷色调金属质感"

const SNAPSHOT_KEYS = [
  "jobType",
  "scriptId",
  "shotId",
  "prompt",
  "negativePrompt",
  "provider",
  "providerVersion",
  "providerOptions",
  "components",
  "campaignId",
  "templateId",
  "maxCostPerRun",
  "scriptVersionSnapshot",
  "harnessVersion",
  "modelRouting",
  "billing",
].sort()

function makeSnapshot(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    jobType: "image",
    scriptId: null,
    shotId: null,
    prompt: PROMPT,
    negativePrompt: NEGATIVE_PROMPT_BASE,
    provider: DETERMINISTIC_MOCK_PROVIDER_ID,
    providerVersion: "mock-v1",
    providerOptions: null,
    campaignId: null,
    templateId: null,
    maxCostPerRun: 50,
    scriptVersionSnapshot: {},
    ...overrides,
  }
}

function makeJobRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "job-1",
    workspaceId: WS,
    campaignId: null,
    scriptId: null,
    shotId: null,
    templateId: null,
    jobType: "image",
    provider: DETERMINISTIC_MOCK_PROVIDER_ID,
    model: MOCK_GENERATION_MODEL,
    inputSnapshot: makeSnapshot(),
    status: "QUEUED",
    costEstimate: 0.2,
    actualCost: null,
    outputAssetIds: [],
    idempotencyKey: "idem-key-0001",
    retryCount: 0,
    errorCode: null,
    errorMessage: null,
    startedAt: null,
    finishedAt: null,
    deadlineAt: null,
    createdAt: new Date("2026-01-01T00:00:00Z"),
    updatedAt: new Date("2026-01-01T00:00:00Z"),
    createdBy: ACTOR,
    ...overrides,
  }
}

function makeScriptRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "script-1",
    workspaceId: WS,
    status: "APPROVED",
    title: "工业齿轮出海主图脚本",
    voiceover: "这条视频带你三分钟看懂精密齿轮的加工工艺。",
    captions: ["第一句字幕", "第二句字幕"],
    publishCopy: "精密齿轮源头工厂直供",
    cta: "点击询盘获取报价",
    targetDurationSec: 15,
    storyboard: [{ shotId: "shot-1", generationPrompt: "分镜一：车间全景推镜" }],
    updatedAt: new Date("2026-01-01T00:00:00Z"),
    ...overrides,
  }
}

async function expectAppError(
  promise: Promise<unknown>,
  errorCode: string,
  httpStatus: number,
  details?: Record<string, unknown>,
): Promise<void> {
  const error = await promise.then(
    () => {
      throw new Error(`期望抛出 AppException(${errorCode})，但调用成功了`)
    },
    (caught) => caught,
  )
  expect(error).toBeInstanceOf(AppException)
  expect((error as AppException).errorCode).toBe(errorCode)
  expect((error as AppException).httpStatus).toBe(httpStatus)
  if (details) {
    expect((error as AppException).details).toEqual(details)
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  jobMock.findUnique.mockReset()
  jobMock.findFirst.mockReset()
  jobMock.findMany.mockReset()
  jobMock.create.mockReset()
  jobMock.updateMany.mockReset()
  videoScriptMock.findFirst.mockReset()
  actionReceiptMock.findMany.mockReset()
  assetMock.findMany.mockReset()
  storeReceiptMock.mockResolvedValue(undefined)
  auditMock.mockResolvedValue(undefined)
})

describe("enqueueGenerationJob", () => {
  it("幂等重放：同 workspaceId + idempotencyKey 命中原 Job，不建行、不审计、不派发", async () => {
    const original = makeJobRow({ id: "job-orig", status: "SUCCEEDED" })
    jobMock.findUnique.mockResolvedValueOnce(original as never)

    const result = await enqueueGenerationJob(WS, ACTOR, { jobType: "image", prompt: PROMPT, idempotencyKey: "idem-key-0001" })

    expect(result.idempotentReplay).toBe(true)
    expect(result.job.id).toBe("job-orig")
    expect(result.job.status).toBe("SUCCEEDED")
    expect(jobMock.findUnique).toHaveBeenCalledTimes(1)
    expect(jobMock.findUnique).toHaveBeenCalledWith({
      where: { workspaceId_idempotencyKey: { workspaceId: WS, idempotencyKey: "idem-key-0001" } },
      select: {
        id: true,
        jobType: true,
        status: true,
        provider: true,
        costEstimate: true,
        idempotencyKey: true,
        retryCount: true,
        outputAssetIds: true,
        errorCode: true,
        errorMessage: true,
        createdAt: true,
      },
    })
    expect(jobMock.create).not.toHaveBeenCalled()
    expect(jobMock.updateMany).not.toHaveBeenCalled()
    expect(auditMock).not.toHaveBeenCalled()
  })

  it("门禁 SCRIPT_NOT_FOUND：scriptId 不存在抛 404", async () => {
    jobMock.findUnique.mockResolvedValueOnce(null)
    videoScriptMock.findFirst.mockResolvedValueOnce(null)

    await expectAppError(
      enqueueGenerationJob(WS, ACTOR, { jobType: "image", scriptId: "script-missing", idempotencyKey: "gate-key-0001" }),
      "SCRIPT_NOT_FOUND",
      404,
    )
    expect(jobMock.create).not.toHaveBeenCalled()
  })

  it("门禁 SHOT_NOT_FOUND：shotId 不在 storyboard 行内抛 404", async () => {
    jobMock.findUnique.mockResolvedValueOnce(null)
    videoScriptMock.findFirst.mockResolvedValueOnce(makeScriptRow() as never)

    await expectAppError(
      enqueueGenerationJob(WS, ACTOR, {
        jobType: "image",
        scriptId: "script-1",
        shotId: "shot-not-exist",
        idempotencyKey: "gate-key-0002",
      }),
      "SHOT_NOT_FOUND",
      404,
    )
  })

  it("门禁 assertScriptGeneratable 异常原样传播", async () => {
    jobMock.findUnique.mockResolvedValueOnce(null)
    videoScriptMock.findFirst.mockResolvedValueOnce(makeScriptRow() as never)
    assertScriptGeneratableMock.mockRejectedValueOnce(new AppException("SCRIPT_NOT_EDITABLE", "脚本当前状态不可生成", 409))

    await expectAppError(
      enqueueGenerationJob(WS, ACTOR, { jobType: "image", scriptId: "script-1", idempotencyKey: "gate-key-0003" }),
      "SCRIPT_NOT_EDITABLE",
      409,
    )
    expect(jobMock.create).not.toHaveBeenCalled()
  })

  it("门禁 GENERATION_PROMPT_MISSING：显式 prompt 为空且无法派生抛 400", async () => {
    jobMock.findUnique.mockResolvedValueOnce(null)
    videoScriptMock.findFirst.mockResolvedValueOnce(
      makeScriptRow({ storyboard: [{ shotId: "shot-1", generationPrompt: "   " }] }) as never,
    )

    await expectAppError(
      enqueueGenerationJob(WS, ACTOR, { jobType: "image", scriptId: "script-1", idempotencyKey: "gate-key-0004" }),
      "GENERATION_PROMPT_MISSING",
      400,
    )
  })

  it("供应商路由 PROVIDER_NOT_FOUND：未知 provider 抛 400", async () => {
    jobMock.findUnique.mockResolvedValueOnce(null)

    await expectAppError(
      enqueueGenerationJob(WS, ACTOR, {
        jobType: "image",
        prompt: PROMPT,
        provider: "unknown-provider",
        idempotencyKey: "prov-key-0001",
      }),
      "PROVIDER_NOT_FOUND",
      400,
    )
  })

  it("成本熔断：image 估算 0.2 超过 maxCostPerRun 0.1 抛 402（含熔断明细）", async () => {
    jobMock.findUnique.mockResolvedValueOnce(null)

    await expectAppError(
      enqueueGenerationJob(WS, ACTOR, {
        jobType: "image",
        prompt: PROMPT,
        idempotencyKey: "budget-key-001",
        maxCostPerRun: 0.1,
      }),
      "GENERATION_BUDGET_EXCEEDED",
      402,
      { costEstimate: 0.2, maxCostPerRun: 0.1, jobType: "image" },
    )
    expect(jobMock.create).not.toHaveBeenCalled()
    expect(auditMock).not.toHaveBeenCalled()
  })

  it("入队成功：inputSnapshot 13 字段建行定稿 + 派发审计 + fire-and-forget 派发", async () => {
    jobMock.findUnique.mockResolvedValueOnce(null)
    jobMock.create.mockResolvedValueOnce(makeJobRow() as never)

    const result = await enqueueGenerationJob(WS, ACTOR, { jobType: "image", prompt: PROMPT, idempotencyKey: "idem-key-0001" })

    expect(result.idempotentReplay).toBe(false)
    expect(result.job.id).toBe("job-1")
    expect(jobMock.create).toHaveBeenCalledTimes(1)
    const createArgs = jobMock.create.mock.calls[0][0] as { data: Record<string, unknown> }
    expect(createArgs.data).toMatchObject({
      workspaceId: WS,
      jobType: "image",
      provider: DETERMINISTIC_MOCK_PROVIDER_ID,
      model: MOCK_GENERATION_MODEL,
      status: "QUEUED",
      costEstimate: 0.2,
      outputAssetIds: [],
      idempotencyKey: "idem-key-0001",
      createdBy: ACTOR,
    })
    const snapshot = createArgs.data.inputSnapshot as Record<string, unknown>
    expect(Object.keys(snapshot).sort()).toEqual(SNAPSHOT_KEYS)
    expect(snapshot.negativePrompt).toBe(NEGATIVE_PROMPT_BASE)
    expect(snapshot.maxCostPerRun).toBe(50)
    expect(snapshot.providerVersion).toBe("mock-v1")
    expect(snapshot.scriptVersionSnapshot).toEqual({})

    expect(auditMock).toHaveBeenCalledTimes(1)
    expect(auditMock.mock.calls[0][0]).toMatchObject({
      action: AuditAction.GROWTH_JOB_DISPATCH,
      entityType: "generation-job",
      entityId: "job-1",
      metadata: { idempotencyKey: "idem-key-0001", provider: DETERMINISTIC_MOCK_PROVIDER_ID, costEstimate: 0.2, maxCostPerRun: 50 },
    })

    await vi.waitFor(() => {
      expect(jobMock.findUnique).toHaveBeenCalledTimes(2)
    })
    expect(jobMock.findUnique).toHaveBeenNthCalledWith(2, { where: { id: "job-1" } })
  })
})

describe("runGenerationJob", () => {
  it("failOnce 重试链：首次注入失败 → 条件回队 QUEUED → 递归重试成功 → SUCCEEDED", async () => {
    const jobAttempt1 = makeJobRow({
      idempotencyKey: "retry-key-0001",
      inputSnapshot: makeSnapshot({
        prompt: PROMPT,
        providerOptions: { mock: { failOnce: true } },
      }),
    })
    const jobAttempt2 = makeJobRow({
      idempotencyKey: "retry-key-0001",
      retryCount: 1,
      inputSnapshot: makeSnapshot({
        prompt: PROMPT,
        providerOptions: { mock: { failOnce: true } },
      }),
    })
    jobMock.findUnique.mockResolvedValueOnce(jobAttempt1 as never).mockResolvedValueOnce(jobAttempt2 as never)
    jobMock.updateMany.mockResolvedValue({ count: 1 })
    createAssetMock.mockResolvedValue({ id: "asset-1" } as never)

    await runGenerationJob("job-1")

    await vi.waitFor(() => {
      expect(auditMock.mock.calls.some((call) => call[0].action === AuditAction.GROWTH_JOB_SUCCEED)).toBe(true)
    })

    expect(storeReceiptMock).toHaveBeenCalledTimes(2)
    const failReceipt = storeReceiptMock.mock.calls[0][0]
    expect(failReceipt).toMatchObject({
      receiptId: "receipt-job-1-1",
      taskId: "job-1",
      outcome: "failure",
      errorCode: "PROVIDER_MOCK_FAIL_INJECTED",
      retryable: true,
      version: "m3b-v1",
    })
    const successReceipt = storeReceiptMock.mock.calls[1][0]
    expect(successReceipt).toMatchObject({
      receiptId: "receipt-job-1-2",
      taskId: "job-1",
      outcome: "success",
      version: "m3b-v1",
    })
    expect(successReceipt.response).toMatchObject({
      assetId: "asset-1",
      fileUrl: "/uploads/generation/mock-url",
      storageProvider: "local",
      contentType: "image/svg+xml",
    })

    expect(jobMock.updateMany).toHaveBeenCalledTimes(4)
    const updateArgs = jobMock.updateMany.mock.calls.map((call) => call[0]) as Array<{
      where: Record<string, unknown>
      data: Record<string, unknown>
    }>
    expect(updateArgs[0].where).toEqual({ id: "job-1", status: "QUEUED" })
    expect(updateArgs[0].data).toMatchObject({ status: "RUNNING", deadlineAt: expect.any(Date) })
    expect(updateArgs[1].where).toEqual({ id: "job-1", status: "RUNNING" })
    expect(updateArgs[1].data).toMatchObject({
      status: "QUEUED",
      retryCount: 1,
      errorCode: "PROVIDER_MOCK_FAIL_INJECTED",
      deadlineAt: null,
      startedAt: null,
    })
    expect(updateArgs[2].where).toEqual({ id: "job-1", status: "QUEUED" })
    expect(updateArgs[3].where).toEqual({ id: "job-1", status: "RUNNING" })
    expect(updateArgs[3].data).toMatchObject({
      status: "SUCCEEDED",
      actualCost: 0.2,
      outputAssetIds: ["asset-1"],
      errorCode: null,
      errorMessage: null,
    })

    expect(createAssetMock).toHaveBeenCalledWith(
      WS,
      expect.objectContaining({
        fileName: "image-job-1-attempt2.svg",
        fileUrl: "/uploads/generation/mock-url",
        purpose: "generation:image",
        source: "generation-job:job-1",
        licenseStatus: "declared",
      }),
    )

    const actions = auditMock.mock.calls.map((call) => call[0].action)
    expect(actions).toContain(AuditAction.GROWTH_JOB_RETRY)
    expect(actions).toContain(AuditAction.GROWTH_JOB_SUCCEED)
    expect(actions).not.toContain(AuditAction.GROWTH_JOB_FAIL)
    const retryAudit = auditMock.mock.calls.find((call) => call[0].action === AuditAction.GROWTH_JOB_RETRY)?.[0]
    expect(retryAudit?.metadata).toMatchObject({
      errorCode: "PROVIDER_MOCK_FAIL_INJECTED",
      retryCount: 1,
      maxRetries: 2,
    })
  })

  it("快照 jobType 非法：GENERATION_SNAPSHOT_INVALID 条件终态 FAILED（RUNNING→FAILED），不写回执", async () => {
    jobMock.findUnique.mockResolvedValueOnce(
      makeJobRow({ inputSnapshot: { jobType: "hologram", prompt: PROMPT } }) as never,
    )
    jobMock.updateMany.mockResolvedValueOnce({ count: 1 })

    await runGenerationJob("job-1")

    expect(jobMock.updateMany).toHaveBeenCalledTimes(1)
    const updateArgs = jobMock.updateMany.mock.calls[0][0] as {
      where: Record<string, unknown>
      data: Record<string, unknown>
    }
    expect(updateArgs.where).toEqual({ id: "job-1", status: "RUNNING" })
    expect(updateArgs.data).toMatchObject({
      status: "FAILED",
      errorCode: "GENERATION_SNAPSHOT_INVALID",
      deadlineAt: null,
    })
    expect(storeReceiptMock).not.toHaveBeenCalled()
    expect(auditMock).toHaveBeenCalledTimes(1)
    expect(auditMock.mock.calls[0][0].action).toBe(AuditAction.GROWTH_JOB_FAIL)
    expect(auditMock.mock.calls[0][0].metadata).toMatchObject({ errorCode: "GENERATION_SNAPSHOT_INVALID" })
  })

  it("认领失败：QUEUED→RUNNING count=0 时静默退出（取消/收尸竞态安全）", async () => {
    jobMock.findUnique.mockResolvedValueOnce(makeJobRow({ status: "CANCELLED" }) as never)
    jobMock.updateMany.mockResolvedValueOnce({ count: 0 })

    await runGenerationJob("job-1")

    expect(jobMock.updateMany).toHaveBeenCalledTimes(1)
    expect(createAssetMock).not.toHaveBeenCalled()
    expect(storeReceiptMock).not.toHaveBeenCalled()
    expect(auditMock).not.toHaveBeenCalled()
  })
})

describe("cancelGenerationJob", () => {
  it("QUEUED 任务取消成功：条件 updateMany → CANCELLED + GROWTH_JOB_CANCEL 审计", async () => {
    jobMock.findFirst.mockResolvedValueOnce(makeJobRow({ status: "QUEUED" }) as never)
    jobMock.updateMany.mockResolvedValueOnce({ count: 1 })

    const result = await cancelGenerationJob(WS, "job-1", ACTOR)

    expect(result).toEqual({ id: "job-1", status: "CANCELLED" })
    const updateArgs = jobMock.updateMany.mock.calls[0][0] as {
      where: Record<string, unknown>
      data: Record<string, unknown>
    }
    expect(updateArgs.where).toEqual({ id: "job-1", workspaceId: WS, status: { in: ["QUEUED", "RUNNING"] } })
    expect(updateArgs.data).toMatchObject({ status: "CANCELLED", deadlineAt: null })
    expect(auditMock.mock.calls[0][0]).toMatchObject({
      action: AuditAction.GROWTH_JOB_CANCEL,
      entityId: "job-1",
      keyInput: { fromStatus: "QUEUED" },
    })
  })

  it("终态任务不可取消：SUCCEEDED 抛 409（details.currentStatus）", async () => {
    jobMock.findFirst.mockResolvedValueOnce(makeJobRow({ status: "SUCCEEDED" }) as never)

    await expectAppError(cancelGenerationJob(WS, "job-1", ACTOR), "GENERATION_JOB_NOT_CANCELLABLE", 409, {
      currentStatus: "SUCCEEDED",
    })
    expect(jobMock.updateMany).not.toHaveBeenCalled()
  })

  it("取消竞态：updateMany count=0 抛 409 状态已变化", async () => {
    jobMock.findFirst.mockResolvedValueOnce(makeJobRow({ status: "RUNNING" }) as never)
    jobMock.updateMany.mockResolvedValueOnce({ count: 0 })

    await expectAppError(cancelGenerationJob(WS, "job-1", ACTOR), "GENERATION_JOB_NOT_CANCELLABLE", 409)
    expect(auditMock).not.toHaveBeenCalled()
  })

  it("任务不存在：404 GENERATION_JOB_NOT_FOUND", async () => {
    jobMock.findFirst.mockResolvedValueOnce(null)

    await expectAppError(cancelGenerationJob(WS, "job-missing", ACTOR), "GENERATION_JOB_NOT_FOUND", 404)
  })
})

describe("reapStaleGenerationJobs", () => {
  it("过期 RUNNING 收尸：条件判死 FAILED(GENERATION_JOB_TIMEOUT) + timeout 回执（stale-reap 幂等键）", async () => {
    jobMock.findMany.mockResolvedValueOnce([
      makeJobRow({ status: "RUNNING", retryCount: 1, deadlineAt: new Date(Date.now() - 60_000) }) as never,
    ])
    jobMock.updateMany.mockResolvedValueOnce({ count: 1 })

    const result = await reapStaleGenerationJobs()

    expect(result).toEqual({ reaped: 1, jobIds: ["job-1"] })
    const updateArgs = jobMock.updateMany.mock.calls[0][0] as {
      where: Record<string, unknown>
      data: Record<string, unknown>
    }
    expect(updateArgs.where).toEqual({
      id: "job-1",
      status: "RUNNING",
      deadlineAt: { lt: expect.any(Date) },
    })
    expect(updateArgs.data).toMatchObject({
      status: "FAILED",
      errorCode: "GENERATION_JOB_TIMEOUT",
      deadlineAt: null,
    })
    expect(storeReceiptMock).toHaveBeenCalledTimes(1)
    expect(storeReceiptMock.mock.calls[0][0]).toMatchObject({
      receiptId: "receipt-job-1-timeout",
      taskId: "job-1",
      idempotencyKey: "stale-reap-job-1",
      outcome: "failure",
      errorCode: "GENERATION_JOB_TIMEOUT",
      retryable: false,
      version: "m3b-v1",
    })
    expect(auditMock.mock.calls[0][0]).toMatchObject({
      action: AuditAction.GROWTH_JOB_FAIL,
      entityId: "job-1",
      metadata: { errorCode: "GENERATION_JOB_TIMEOUT", reason: "stale-reap", retryCount: 1 },
    })
  })

  it("无过期任务：findMany 空列表直接返回 {reaped:0}，零写操作", async () => {
    jobMock.findMany.mockResolvedValueOnce([])

    const result = await reapStaleGenerationJobs()

    expect(result).toEqual({ reaped: 0, jobIds: [] })
    expect(jobMock.updateMany).not.toHaveBeenCalled()
    expect(storeReceiptMock).not.toHaveBeenCalled()
    expect(auditMock).not.toHaveBeenCalled()
  })

  it("收尸竞态：条件 updateMany count=0 跳过该任务，不计入 reaped", async () => {
    jobMock.findMany.mockResolvedValueOnce([
      makeJobRow({ id: "job-raced", status: "RUNNING", deadlineAt: new Date(Date.now() - 60_000) }) as never,
    ])
    jobMock.updateMany.mockResolvedValueOnce({ count: 0 })

    const result = await reapStaleGenerationJobs()

    expect(result).toEqual({ reaped: 0, jobIds: [] })
    expect(storeReceiptMock).not.toHaveBeenCalled()
    expect(auditMock).not.toHaveBeenCalled()
  })
})

describe("listGenerationJobs / getGenerationJobDetail", () => {
  it("list：status 白名单外抛 400；limit 钳制到 [1,200]", async () => {
    await expectAppError(
      listGenerationJobs(WS, { status: "DONE" }),
      "GENERATION_JOB_STATUS_INVALID",
      400,
    )

    jobMock.findMany.mockResolvedValueOnce([])
    await listGenerationJobs(WS, { limit: 300, status: "QUEUED", scriptId: "script-1" })
    expect(jobMock.findMany).toHaveBeenCalledWith({
      where: { workspaceId: WS, scriptId: "script-1", status: "QUEUED" },
      orderBy: { createdAt: "desc" },
      take: 200,
    })

    jobMock.findMany.mockResolvedValueOnce([])
    await listGenerationJobs(WS, { limit: 0 })
    expect(jobMock.findMany).toHaveBeenLastCalledWith(
      expect.objectContaining({ take: 1 }),
    )
  })

  it("detail：Job 行 + ActionReceipt 链读后核验（verifyReceiptHash）+ 12 字段视图映射", async () => {
    jobMock.findFirst.mockResolvedValueOnce(makeJobRow({ status: "SUCCEEDED" }) as never)
    actionReceiptMock.findMany.mockResolvedValueOnce([
      {
        receiptId: "receipt-job-1-1",
        taskId: "job-1",
        workflowRunId: "gen-job-job-1",
        connectorId: DETERMINISTIC_MOCK_PROVIDER_ID,
        outcome: "success",
        executedAt: new Date("2026-01-01T00:01:00Z"),
        durationMs: 120,
        errorCode: null,
        failureReason: null,
        compiledPrompt: PROMPT,
        modelParams: { provider: DETERMINISTIC_MOCK_PROVIDER_ID, model: MOCK_GENERATION_MODEL, jobType: "image" },
        inputVersionSnapshot: { scriptId: "script-1" },
        outputAssetIds: ["asset-1"],
        receiptHash: "hash-abc",
      },
    ] as never)
    verifyReceiptHashMock.mockReturnValue({ valid: true } as never)

    const detail = await getGenerationJobDetail(WS, "job-1")

    expect(detail.job.id).toBe("job-1")
    expect(actionReceiptMock.findMany).toHaveBeenCalledWith({
      where: { taskId: "job-1", workspaceId: WS },
      orderBy: { executedAt: "asc" },
    })
    expect(verifyReceiptHashMock).toHaveBeenCalledWith(
      expect.objectContaining({
        receiptId: "receipt-job-1-1",
        taskId: "job-1",
        workflowRunId: "gen-job-job-1",
        connectorId: DETERMINISTIC_MOCK_PROVIDER_ID,
        outcome: "success",
        receiptHash: "hash-abc",
      }),
    )
    expect(detail.receipts).toHaveLength(1)
    expect(detail.receipts[0]).toEqual({
      receiptId: "receipt-job-1-1",
      receiptHash: "hash-abc",
      hashValid: true,
      outcome: "success",
      executedAt: new Date("2026-01-01T00:01:00Z"),
      durationMs: 120,
      errorCode: null,
      failureReason: null,
      compiledPrompt: PROMPT,
      modelParams: { provider: DETERMINISTIC_MOCK_PROVIDER_ID, model: MOCK_GENERATION_MODEL, jobType: "image" },
      inputVersionSnapshot: { scriptId: "script-1" },
      outputAssetIds: ["asset-1"],
    })
  })

  it("detail：任务不存在抛 404", async () => {
    jobMock.findFirst.mockResolvedValueOnce(null)

    await expectAppError(getGenerationJobDetail(WS, "job-missing"), "GENERATION_JOB_NOT_FOUND", 404)
  })
})

// ─── 图生图参考图（复刻模板闭环）：components assetId + 分镜 assetReferences 自动附加 ───

describe("enqueueGenerationJobSchema components（assetId 契约）", () => {
  it("assetId 项通过校验（fileUrl 可省略）", () => {
    const parsed = enqueueGenerationJobSchema.safeParse({
      jobType: "image",
      prompt: PROMPT,
      idempotencyKey: "idem-ref-0001",
      components: [{ assetId: "asset-1" }, { fileUrl: "/uploads/a.png", kind: "product" }],
    })
    expect(parsed.success).toBe(true)
  })

  it("既无 fileUrl 也无 assetId → 校验失败", () => {
    const parsed = enqueueGenerationJobSchema.safeParse({
      jobType: "image",
      prompt: PROMPT,
      idempotencyKey: "idem-ref-0002",
      components: [{ kind: "reference" }],
    })
    expect(parsed.success).toBe(false)
  })
})

describe("enqueueGenerationJob 图生图参考图", () => {
  function scriptWithReferences(overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return makeScriptRow({
      storyboard: [
        {
          shotId: "shot-1",
          generationPrompt: "分镜一：车间全景推镜",
          assetReferences: ["asset-cover", "asset-product"],
        },
      ],
      ...overrides,
    })
  }

  it("自动附加：scriptId+shotId + 分镜 assetReferences → components 盖章进快照 + 审计 referenceCount", async () => {
    jobMock.findUnique.mockResolvedValueOnce(null)
    videoScriptMock.findFirst.mockResolvedValueOnce(scriptWithReferences() as never)
    jobMock.create.mockResolvedValueOnce(makeJobRow() as never)

    await enqueueGenerationJob(WS, ACTOR, {
      jobType: "image",
      scriptId: "script-1",
      shotId: "shot-1",
      idempotencyKey: "idem-ref-0003",
    })

    const createArgs = jobMock.create.mock.calls[0][0] as { data: Record<string, unknown> }
    const snapshot = createArgs.data.inputSnapshot as Record<string, unknown>
    expect(snapshot.components).toEqual([
      { assetId: "asset-cover", kind: "reference" },
      { assetId: "asset-product", kind: "reference" },
    ])
    expect(auditMock.mock.calls[0][0]).toMatchObject({
      metadata: expect.objectContaining({ referenceCount: 2 }),
    })
  })

  it("voice/subtitle 不附加参考图（REFERENCE_JOB_TYPES 限定 image/video/cover）", async () => {
    jobMock.findUnique.mockResolvedValueOnce(null)
    videoScriptMock.findFirst.mockResolvedValueOnce(scriptWithReferences() as never)
    jobMock.create.mockResolvedValueOnce(
      makeJobRow({ jobType: "voice" }) as never,
    )

    await enqueueGenerationJob(WS, ACTOR, {
      jobType: "voice",
      scriptId: "script-1",
      shotId: "shot-1",
      idempotencyKey: "idem-ref-0004",
    })

    const createArgs = jobMock.create.mock.calls[0][0] as { data: Record<string, unknown> }
    const snapshot = createArgs.data.inputSnapshot as Record<string, unknown>
    expect(snapshot.components).toBeNull()
  })

  it("显式 components 优先，不被 assetReferences 覆盖", async () => {
    jobMock.findUnique.mockResolvedValueOnce(null)
    videoScriptMock.findFirst.mockResolvedValueOnce(scriptWithReferences() as never)
    jobMock.create.mockResolvedValueOnce(makeJobRow() as never)

    await enqueueGenerationJob(WS, ACTOR, {
      jobType: "image",
      scriptId: "script-1",
      shotId: "shot-1",
      components: [{ fileUrl: "data:image/png;base64,aGVsbG8=", kind: "product" }],
      idempotencyKey: "idem-ref-0005",
    })

    const createArgs = jobMock.create.mock.calls[0][0] as { data: Record<string, unknown> }
    const snapshot = createArgs.data.inputSnapshot as Record<string, unknown>
    expect(snapshot.components).toEqual([
      { fileUrl: "data:image/png;base64,aGVsbG8=", kind: "product" },
    ])
  })
})

describe("runGenerationJob 参考图解析", () => {
  it("components.assetId → data URL 注入 Provider referenceImages（Mock SVG 角标 refs: 1）", async () => {
    const generateSpy = vi.spyOn(deterministicMockProvider, "generate")
    jobMock.findUnique.mockResolvedValueOnce(
      makeJobRow({
        inputSnapshot: makeSnapshot({
          components: [{ assetId: "asset-1", kind: "reference" }],
        }),
      }) as never,
    )
    jobMock.updateMany.mockResolvedValue({ count: 1 })
    createAssetMock.mockResolvedValue({ id: "asset-new-1" } as never)
    assetMock.findMany.mockResolvedValueOnce([
      {
        id: "asset-1",
        fileName: "product.png",
        fileType: "image/png",
        fileUrl: "/uploads/product.png",
        purpose: "product_image",
      },
    ] as never)

    await runGenerationJob("job-1")

    await vi.waitFor(() => {
      expect(auditMock.mock.calls.some((call) => call[0].action === AuditAction.GROWTH_JOB_SUCCEED)).toBe(true)
    })
    expect(generateSpy).toHaveBeenCalledTimes(1)
    const input = generateSpy.mock.calls[0][0]
    expect(input.referenceImages).toEqual([
      {
        assetId: "asset-1",
        kind: "product_image",
        dataUrl: expect.stringMatching(/^data:image\/png;base64,/),
      },
    ])
    generateSpy.mockRestore()
  })

  it("参考图读取失败单项跳过不阻断：referenceImages 空数组，任务照常 SUCCEEDED", async () => {
    const generateSpy = vi.spyOn(deterministicMockProvider, "generate")
    jobMock.findUnique.mockResolvedValueOnce(
      makeJobRow({
        inputSnapshot: makeSnapshot({
          components: [{ assetId: "asset-missing", kind: "reference" }],
        }),
      }) as never,
    )
    jobMock.updateMany.mockResolvedValue({ count: 1 })
    createAssetMock.mockResolvedValue({ id: "asset-new-2" } as never)
    assetMock.findMany.mockResolvedValueOnce([] as never)

    await runGenerationJob("job-1")

    await vi.waitFor(() => {
      expect(auditMock.mock.calls.some((call) => call[0].action === AuditAction.GROWTH_JOB_SUCCEED)).toBe(true)
    })
    expect(generateSpy.mock.calls[0][0].referenceImages).toEqual([])
    generateSpy.mockRestore()
  })
})

// ─── Studio 生成 Harness：目录模型感知路由（openai-images / byteplus-seedance）───

describe("enqueueGenerationJob 模型感知路由", () => {
  it("providerOptions.model=gpt-image-2-5-flare + key 就位 → 路由 openai-images，model 列落目录模型", async () => {
    process.env.OPENAI_API_KEY = "sk-test"
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).toString("base64")
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ data: [{ b64_json: png }] }), { status: 200 })),
    )
    jobMock.findUnique
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(
        makeJobRow({
          provider: "openai-images",
          model: "gpt-image-2-5-flare",
          inputSnapshot: makeSnapshot({
            provider: "openai-images",
            providerOptions: { model: "gpt-image-2-5-flare" },
            modelRouting: { requested: "gpt-image-2-5-flare", routed: "gpt-image-2-5-flare", fallbackReason: null },
          }),
        }) as never,
      )
    jobMock.create.mockResolvedValueOnce(
      makeJobRow({ provider: "openai-images", model: "gpt-image-2-5-flare" }) as never,
    )
    jobMock.updateMany.mockResolvedValue({ count: 1 })
    createAssetMock.mockResolvedValue({ id: "asset-openai-1" } as never)

    const result = await enqueueGenerationJob(WS, ACTOR, {
      jobType: "image",
      prompt: PROMPT,
      providerOptions: { model: "gpt-image-2-5-flare" },
      idempotencyKey: "idem-route-0001",
    })

    expect(result.idempotentReplay).toBe(false)
    const createArgs = jobMock.create.mock.calls[0][0] as { data: Record<string, unknown> }
    expect(createArgs.data.provider).toBe("openai-images")
    expect(createArgs.data.model).toBe("gpt-image-2-5-flare")
    const snapshot = createArgs.data.inputSnapshot as Record<string, unknown>
    expect(snapshot.harnessVersion).toContain("studio-harness")
    expect(snapshot.modelRouting).toEqual({
      requested: "gpt-image-2-5-flare",
      routed: "gpt-image-2-5-flare",
      fallbackReason: null,
    })
    // RMB 计费快照（目录基准价 × 汇率 × 1+损耗，每任务 1 张）
    const billing = snapshot.billing as Record<string, unknown>
    expect(billing).toMatchObject({ unitOfficialUsd: 0.11, fxRate: 7.2, overheadRate: 0.2, count: 1 })
    expect(billing.unitCny).toBeCloseTo(0.9504, 4)

    await vi.waitFor(() => {
      expect(auditMock.mock.calls.some((call) => call[0].action === AuditAction.GROWTH_JOB_SUCCEED)).toBe(true)
    })
    vi.unstubAllGlobals()
    delete process.env.OPENAI_API_KEY
  })

  it("凭据缺失（无 OPENAI_API_KEY）→ 按 harness.gates 降级 mock，fallbackReason=credentials-missing", async () => {
    delete process.env.OPENAI_API_KEY
    jobMock.findUnique.mockResolvedValueOnce(null)
    jobMock.create.mockResolvedValueOnce(makeJobRow() as never)

    await enqueueGenerationJob(WS, ACTOR, {
      jobType: "image",
      prompt: PROMPT,
      providerOptions: { model: "gpt-image-2-5-flare" },
      idempotencyKey: "idem-route-0002",
    })

    const createArgs = jobMock.create.mock.calls[0][0] as { data: Record<string, unknown> }
    expect(createArgs.data.provider).toBe(DETERMINISTIC_MOCK_PROVIDER_ID)
    expect(createArgs.data.model).toBe(MOCK_GENERATION_MODEL)
    const snapshot = createArgs.data.inputSnapshot as Record<string, unknown>
    expect(snapshot.modelRouting).toEqual({
      requested: "gpt-image-2-5-flare",
      routed: null,
      fallbackReason: "credentials-missing",
    })
  })

  it("未接入家族（nano-banana-pro）→ fallbackReason=unknown-family，走 env/mock 链", async () => {
    jobMock.findUnique.mockResolvedValueOnce(null)
    jobMock.create.mockResolvedValueOnce(makeJobRow() as never)

    await enqueueGenerationJob(WS, ACTOR, {
      jobType: "image",
      prompt: PROMPT,
      providerOptions: { model: "nano-banana-pro" },
      idempotencyKey: "idem-route-0003",
    })

    const createArgs = jobMock.create.mock.calls[0][0] as { data: Record<string, unknown> }
    expect(createArgs.data.provider).toBe(DETERMINISTIC_MOCK_PROVIDER_ID)
    const snapshot = createArgs.data.inputSnapshot as Record<string, unknown>
    expect(snapshot.modelRouting).toMatchObject({ requested: "nano-banana-pro", routed: null, fallbackReason: "unknown-family" })
  })

  it("seedance-2-5-edit + key 就位 → 路由 byteplus-seedance（video 任务）", async () => {
    process.env.BYTEPLUS_ARK_API_KEY = "ark-test"
    const mp4 = Buffer.from([
      0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32,
    ])
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input)
        if (url.includes("/contents/generations/tasks")) {
          return new Response(JSON.stringify({ id: "task-x", status: "succeeded", content: { video_url: "https://cdn.test/v.mp4" } }), { status: 200 })
        }
        return new Response(mp4, { status: 200 })
      }),
    )
    jobMock.findUnique
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(
        makeJobRow({
          jobType: "video",
          provider: "byteplus-seedance",
          model: "seedance-2-5-edit",
          inputSnapshot: makeSnapshot({
            jobType: "video",
            provider: "byteplus-seedance",
            providerOptions: { model: "seedance-2-5-edit" },
          }),
        }) as never,
      )
    jobMock.create.mockResolvedValueOnce(
      makeJobRow({ jobType: "video", provider: "byteplus-seedance", model: "seedance-2-5-edit" }) as never,
    )
    jobMock.updateMany.mockResolvedValue({ count: 1 })
    createAssetMock.mockResolvedValue({ id: "asset-seedance-1" } as never)

    await enqueueGenerationJob(WS, ACTOR, {
      jobType: "video",
      prompt: PROMPT,
      providerOptions: { model: "seedance-2-5-edit" },
      idempotencyKey: "idem-route-0004",
    })

    const createArgs = jobMock.create.mock.calls[0][0] as { data: Record<string, unknown> }
    expect(createArgs.data.provider).toBe("byteplus-seedance")
    expect(createArgs.data.model).toBe("seedance-2-5-edit")

    await vi.waitFor(() => {
      expect(auditMock.mock.calls.some((call) => call[0].action === AuditAction.GROWTH_JOB_SUCCEED)).toBe(true)
    })
    vi.unstubAllGlobals()
    delete process.env.BYTEPLUS_ARK_API_KEY
  })
})

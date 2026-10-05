/**
 * Generation Orchestrator — 生成任务编排层（M3-B / §8 Prompt 5）
 *
 * 职责边界：
 * - 入队：幂等查重 → script 门禁（assertScriptGeneratable 六层断言链）→ 成本熔断（checkBudget）
 *   → 建行（inputSnapshot 写后禁 update）→ 派发审计 → fire-and-forget 执行
 * - 执行：updateMany 条件原子认领（QUEUED→RUNNING）→ Provider.generate → media-storage 落盘
 *   → createAsset 归档 → storeReceipt 生成回执（receiptHash 防篡改证据链）→ 条件终态更新 → 成功审计
 * - 失败：自动重试（RUNNING→QUEUED 条件回队，防取消竞态），超次数终态 FAILED
 * - 取消：QUEUED/RUNNING → CANCELLED；RUNNING 中取消后执行器的终态更新自动失效（条件更新兜底）
 * - 收尸：RUNNING 过 deadlineAt 由 stale cron 判死 FAILED（不自动重试，重新生成 = 新 Job）
 *
 * 不变量：
 * 1. inputSnapshot 建行时定稿，此后服务层无任何更新路径（快照不可变，重试/复盘同源）
 * 2. status 全部走 updateMany 条件更新：SUCCEEDED/FAILED 只能从 RUNNING 达成
 * 3. 成功与终局失败均写 ActionReceipt（taskId = GenerationJob.id）
 * 4. Provider 只产 buffer；落盘与 Asset 落库统一经 media-storage + createAsset（真云厂商接入链路不变）
 */
import { z } from "zod"
import type { Prisma } from "@/generated/prisma-v3/client"
import { prisma } from "@/lib/prisma"
import { AppException } from "@/lib/server/exceptions"
import { storeReceipt, verifyReceiptHash } from "@/lib/server/receipt-store"
import { getMediaStorage } from "@/lib/server/growth/media-storage"
import { AuditAction } from "@orrix/agent-os/event-contracts"
import { checkBudget } from "@foreign-trade/growth-content"
import { recordContentFactoryAudit } from "./audit"
import { assertScriptGeneratable } from "./script-factory-service"
import { createAsset } from "./asset-service"
import {
  MOCK_GENERATION_MODEL,
  getGenerationProvider,
  isGenerationJobType,
  resolveProviderForJobType,
  type GenerationJobType,
} from "./generation-provider"
import { NEGATIVE_PROMPT_BASE } from "./prompt-compiler"
import { quoteStudioBilling } from "@/lib/studio-billing"
import { loadReferenceDataUrls, REFERENCE_MAX_COUNT } from "./studio-references"
import {
  hasProviderCredentials,
  resolveStudioGenerationHarness,
  resolveStudioModelRoute,
} from "./studio-generation-harness"
import type { GenerationReferenceImage } from "./generation-provider"

// ─── 常量与校验 ──────────────────────────────────────────────────────────

/** 任务五态（与 schema.prisma GenerationJob.status 注释对齐） */
export const GENERATION_JOB_STATUSES = ["QUEUED", "RUNNING", "SUCCEEDED", "FAILED", "CANCELLED"] as const
export type GenerationJobStatus = (typeof GENERATION_JOB_STATUSES)[number]

/** 执行期自动重试上限（初次执行 + 2 次重试 = 3 次尝试；超时收尸不占用重试额度且不自动重试） */
export const GENERATION_MAX_RETRIES = 2

/** 单任务熔断阈值缺省值（覆盖 mock 全类型单价） */
export const GENERATION_DEFAULT_MAX_COST_PER_RUN = 50

/** jobType 超时窗（秒）：RUNNING 认领时起算 deadlineAt，过期由 stale cron 收尸 */
export const GENERATION_JOB_TIMEOUT_SECONDS: Record<GenerationJobType, number> = {
  image: 120,
  cover: 120,
  subtitle: 120,
  voice: 300,
  video: 600,
  compose: 900,
}

/** 消费参考图的 jobType（图生图/图生视频；voice/subtitle/compose 不附加） */
const REFERENCE_JOB_TYPES: readonly GenerationJobType[] = ["image", "video", "cover"]

/** 入队请求体（路由层 safeParse 后传入；prompt 缺省时按 jobType 从 script 派生） */
export const enqueueGenerationJobSchema = z.object({
  jobType: z.string().refine(isGenerationJobType, {
    message: "jobType 必须是 image/video/voice/subtitle/cover/compose 之一",
  }),
  scriptId: z.string().trim().min(1).max(64).optional(),
  shotId: z.string().trim().min(1).max(128).optional(),
  prompt: z.string().trim().min(1).max(8000).optional(),
  provider: z.string().trim().min(1).max(64).optional(),
  providerOptions: z.record(z.string(), z.unknown()).optional(),
  components: z
    .array(
      z
        .object({
          fileUrl: z.string().trim().min(1).max(2048).optional(),
          assetId: z.string().trim().min(1).max(64).optional(),
          kind: z.string().trim().max(40).optional(),
        })
        .refine((item) => Boolean(item.fileUrl ?? item.assetId), {
          message: "components 项须提供 fileUrl 或 assetId 之一",
        }),
    )
    .min(1)
    .max(20)
    .optional(),
  campaignId: z.string().trim().min(1).max(64).optional(),
  templateId: z.string().trim().min(1).max(64).optional(),
  idempotencyKey: z.string().trim().min(8, "幂等键至少 8 个字符").max(128),
  maxCostPerRun: z.number().positive().max(100000).optional(),
})

export type EnqueueGenerationJobInput = z.infer<typeof enqueueGenerationJobSchema>

// ─── prompt 派生（显式参数优先，缺省按 jobType 从 script 内容派生） ──────

/** storyboard Json 行的最小读取面（行字段：shotId / generationPrompt / assetReferences，无独立分镜表） */
interface StoryboardShotRow {
  shotId: string
  generationPrompt: string
  assetReferences: string[]
}

function readStoryboardRows(storyboard: unknown): StoryboardShotRow[] {
  if (!Array.isArray(storyboard)) return []
  return storyboard.flatMap((row) => {
    if (typeof row !== "object" || row === null) return []
    const record = row as Record<string, unknown>
    const shotId = typeof record.shotId === "string" ? record.shotId : ""
    const prompt = typeof record.generationPrompt === "string" ? record.generationPrompt.trim() : ""
    const assetReferences = Array.isArray(record.assetReferences)
      ? record.assetReferences.filter((id): id is string => typeof id === "string" && id.trim().length > 0)
      : []
    return shotId ? [{ shotId, generationPrompt: prompt, assetReferences }] : []
  })
}

function readCaptions(captions: unknown): string[] {
  return Array.isArray(captions)
    ? captions.filter((item): item is string => typeof item === "string" && item.trim().length > 0)
    : []
}

/** 快照对象字段的安全读取（仅普通对象透传，其余一律 undefined） */
function readRecordField(source: Record<string, unknown>, key: string): Record<string, unknown> | undefined {
  const value = source[key]
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined
  return value as Record<string, unknown>
}

/**
 * 按 jobType 从 script 内容派生 prompt：
 * image/video → 分镜 generationPrompt（指定 shotId 取单镜，否则全部分镜拼接）；
 * voice → voiceover；subtitle → captions；cover/compose → title + publishCopy + cta。
 */
function derivePromptFromScript(
  jobType: GenerationJobType,
  shotId: string | undefined,
  script: {
    storyboard: unknown
    title?: string | null
    voiceover?: string | null
    captions?: unknown
    publishCopy?: string | null
    cta?: string | null
  },
): string {
  const shots = readStoryboardRows(script.storyboard)
  switch (jobType) {
    case "image":
    case "video": {
      if (shotId) {
        const shot = shots.find((row) => row.shotId === shotId)
        return shot?.generationPrompt ?? ""
      }
      return shots
        .map((row) => row.generationPrompt)
        .filter((prompt) => prompt.length > 0)
        .join("\n")
    }
    case "voice":
      return (script.voiceover ?? "").trim()
    case "subtitle":
      return readCaptions(script.captions).join("\n")
    case "cover":
    case "compose":
      return [script.title, script.publishCopy, script.cta]
        .filter((item): item is string => typeof item === "string" && item.trim().length > 0)
        .join("\n")
  }
}

// ─── 入队 ────────────────────────────────────────────────────────────────

export interface EnqueueGenerationJobResult {
  job: {
    id: string
    jobType: string
    status: string
    provider: string
    costEstimate: number | null
    idempotencyKey: string
    retryCount: number
    outputAssetIds: unknown
    errorCode: string | null
    errorMessage: string | null
    createdAt: Date
  }
  /** true = 幂等重放（同 workspaceId + idempotencyKey 命中已有 Job，直接返回原行） */
  idempotentReplay: boolean
}

/**
 * 入队生成任务（M3-B 执行正文第 4 条）：
 * 幂等查重 → 门禁 → 熔断 → 建行（inputSnapshot 定稿）→ 派发审计 → fire-and-forget 执行。
 * 重复派发（同 workspaceId + idempotencyKey）返回原 Job，不新建行、不重复扣费。
 */
export async function enqueueGenerationJob(
  workspaceId: string,
  actorId: string,
  input: EnqueueGenerationJobInput,
): Promise<EnqueueGenerationJobResult> {
  const jobType = input.jobType as GenerationJobType

  // 1. 幂等查重：@@unique([workspaceId, idempotencyKey])
  const existing = await prisma.generationJob.findUnique({
    where: { workspaceId_idempotencyKey: { workspaceId, idempotencyKey: input.idempotencyKey } },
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
  if (existing) {
    return { job: existing, idempotentReplay: true }
  }

  // 2. script 门禁（P5 唯一前置断言链）+ prompt 定稿（显式参数 > script 派生）
  let prompt = input.prompt ?? ""
  let scriptVersionSnapshot: Record<string, unknown> = {}
  let script: Awaited<ReturnType<typeof prisma.videoScript.findFirst>> = null
  if (input.scriptId) {
    script = await prisma.videoScript.findFirst({
      where: { id: input.scriptId, workspaceId },
    })
    if (!script) {
      throw new AppException("SCRIPT_NOT_FOUND", `VideoScript 不存在或无权访问：${input.scriptId}`, 404)
    }
    if (input.shotId) {
      const hasShot = readStoryboardRows(script.storyboard).some((row) => row.shotId === input.shotId)
      if (!hasShot) {
        throw new AppException("SHOT_NOT_FOUND", `分镜不存在：shotId=${input.shotId}`, 404)
      }
    }
    await assertScriptGeneratable(workspaceId, script)
    if (!prompt) {
      prompt = derivePromptFromScript(jobType, input.shotId, script)
    }
    scriptVersionSnapshot = {
      scriptId: script.id,
      scriptStatus: script.status,
      targetDurationSec: script.targetDurationSec,
      scriptUpdatedAt: script.updatedAt.toISOString(),
    }
    // M5 归因链快照补全（script → brief → template；任一环缺失即字段缺省，链断可断言不阻断）
    let briefTemplateVersion: number | null | undefined
    if (script.briefId) {
      const brief = await prisma.creativeBrief.findFirst({
        where: { id: script.briefId, workspaceId },
        select: { id: true, templateId: true, templateVersion: true },
      })
      if (brief) {
        scriptVersionSnapshot.briefId = brief.id
        scriptVersionSnapshot.templateId = brief.templateId ?? script.templateId ?? input.templateId ?? null
        briefTemplateVersion = brief.templateVersion
      }
    }
    if (scriptVersionSnapshot.templateId == null && (script.templateId || input.templateId)) {
      scriptVersionSnapshot.templateId = script.templateId ?? input.templateId
    }
    if (scriptVersionSnapshot.templateId != null) {
      let templateVersion = briefTemplateVersion ?? null
      if (templateVersion == null) {
        const template = await prisma.creativeTemplate.findFirst({
          where: { id: scriptVersionSnapshot.templateId as string, workspaceId },
          select: { version: true },
        })
        templateVersion = template?.version ?? null
      }
      scriptVersionSnapshot.templateVersion = templateVersion
    }
  }
  if (!prompt) {
    throw new AppException(
      "GENERATION_PROMPT_MISSING",
      "生成 prompt 缺省：显式 prompt 为空且无法从 script 派生（未过门禁或内容为空）",
      400,
    )
  }

  // 2.5 图生图参考图：显式 components 优先；缺省时从分镜 assetReferences 自动解析。
  // 单点兜底覆盖全部调用路径（studioGenerate 生成键 / 结果面板失败重试 / 手动入队）——
  // 复刻模板的分镜在编排期已盖章 [模板封面, 产品图…, 头像]（studio-run-service）。
  let components = input.components
  if (
    !components &&
    script &&
    input.shotId &&
    (REFERENCE_JOB_TYPES as readonly string[]).includes(jobType)
  ) {
    const shot = readStoryboardRows(script.storyboard).find((row) => row.shotId === input.shotId)
    const refs = shot?.assetReferences ?? []
    if (refs.length > 0) {
      components = refs
        .slice(0, REFERENCE_MAX_COUNT)
        .map((assetId) => ({ assetId, kind: "reference" }))
    }
  }

  // 3. Provider 路由（harness 模型感知，四级优先）+ 成本估算 + 熔断：
  //   显式 providerId（单任务级覆写）> 目录模型路由（providerOptions.model 前缀 →
  //   harness.modelRouting）> GENERATION_PROVIDER_{JOBTYPE} env 开关 > deterministic-mock。
  //   模型路由命中但凭据缺失时按 harness.gates 降级回落 env/mock 链（快照留
  //   fallbackReason，dev 无 key 不破坏演示流；关闭门控则 fail-fast 由执行层抛 503）。
  const harness = resolveStudioGenerationHarness()
  const requestedModel =
    input.providerOptions && typeof input.providerOptions === "object"
      ? (input.providerOptions as Record<string, unknown>).model
      : undefined
  const requestedModelId = typeof requestedModel === "string" && requestedModel.trim().length > 0
    ? requestedModel.trim()
    : null
  let provider: ReturnType<typeof getGenerationProvider> | null = null
  let routedModelApplied = false
  let modelFallbackReason: string | null = null
  if (input.provider) {
    provider = resolveProviderForJobType(jobType, input.provider)
  } else if (requestedModelId) {
    const route = resolveStudioModelRoute(requestedModelId, harness)
    if (route) {
      const target = getGenerationProvider(route.providerId)
      if (!target.supportedJobTypes.includes(jobType)) {
        throw new AppException(
          "PROVIDER_UNSUPPORTED_JOB_TYPE",
          `模型 ${requestedModelId} 路由到供应商 ${route.providerId}，其不支持任务类型 ${jobType}`,
          400,
        )
      }
      if (hasProviderCredentials(route.providerId) || !harness.gates.fallbackOnMissingCredentials) {
        provider = target
        routedModelApplied = true
      } else {
        modelFallbackReason = "credentials-missing"
      }
    } else {
      modelFallbackReason = "unknown-family"
    }
  }
  if (!provider) {
    provider = resolveProviderForJobType(jobType)
  }
  if (!provider.supportedJobTypes.includes(jobType)) {
    throw new AppException(
      "PROVIDER_UNSUPPORTED_JOB_TYPE",
      `Provider ${provider.name} 不支持任务类型 ${jobType}`,
      400,
    )
  }
  const costEstimate = provider.estimateCost({
    jobId: "estimate",
    workspaceId,
    jobType,
    prompt,
    negativePrompt: NEGATIVE_PROMPT_BASE,
    inputSnapshot: { providerOptions: input.providerOptions ?? null },
    idempotencyKey: input.idempotencyKey,
  })
  const budget = checkBudget(1, 1, costEstimate, input.maxCostPerRun ?? GENERATION_DEFAULT_MAX_COST_PER_RUN)
  if (!budget.ok) {
    throw new AppException("GENERATION_BUDGET_EXCEEDED", budget.reason ?? "成本熔断", 402, {
      costEstimate,
      maxCostPerRun: budget.maxCost,
      jobType,
    })
  }

  // 4. 建行：inputSnapshot 建行时定稿（此后无更新路径）；快照列写后禁 update
  //    model 落库口径：目录模型路由命中 = 所选目录模型（账目/追溯真源）；否则 Provider 默认模型
  const inputSnapshot = {
    jobType,
    scriptId: input.scriptId ?? null,
    shotId: input.shotId ?? null,
    prompt,
    negativePrompt: NEGATIVE_PROMPT_BASE,
    provider: provider.name,
    providerVersion: provider.providerVersion,
    providerOptions: input.providerOptions ?? null,
    components: components ?? null,
    campaignId: input.campaignId ?? null,
    templateId: input.templateId ?? null,
    maxCostPerRun: budget.maxCost,
    scriptVersionSnapshot,
    harnessVersion: harness.version,
    modelRouting: {
      requested: requestedModelId,
      routed: routedModelApplied ? requestedModelId : null,
      fallbackReason: modelFallbackReason,
    },
    // RMB 计费快照（写后禁 update）：目录基准价 × 汇率 × (1+损耗)，每任务 1 张/条；
    // 历史任务与降级任务无快照时由 billing summary 按同口径回补换算
    billing: routedModelApplied && requestedModelId
      ? (() => {
          const quote = quoteStudioBilling({ modelId: requestedModelId, count: 1 })
          return quote
            ? {
                fxRate: quote.fxRate,
                overheadRate: quote.overheadRate,
                unitOfficialUsd: quote.unitOfficialUsd,
                unitCny: quote.unitCny,
                count: quote.count,
                totalCny: quote.totalCny,
              }
            : null
        })()
      : null,
  }
  const created = await prisma.generationJob.create({
    data: {
      workspaceId,
      campaignId: input.campaignId ?? null,
      scriptId: input.scriptId ?? null,
      shotId: input.shotId ?? null,
      templateId: input.templateId ?? null,
      jobType,
      provider: provider.name,
      model: routedModelApplied && requestedModelId ? requestedModelId : provider.defaultModels[jobType] ?? MOCK_GENERATION_MODEL,
      inputSnapshot: inputSnapshot as unknown as Prisma.InputJsonValue,
      status: "QUEUED",
      costEstimate,
      outputAssetIds: [],
      idempotencyKey: input.idempotencyKey,
      createdBy: actorId,
    },
  })

  // 5. 派发审计 + fire-and-forget 执行（执行链内部完整兜底，此处不再传播）
  await recordContentFactoryAudit({
    workspaceId,
    actorId,
    action: AuditAction.GROWTH_JOB_DISPATCH,
    entityType: "generation-job",
    entityId: created.id,
    keyInput: { jobType, scriptId: input.scriptId ?? null, shotId: input.shotId ?? null, promptLength: prompt.length },
    metadata: {
      idempotencyKey: input.idempotencyKey,
      provider: provider.name,
      model: routedModelApplied && requestedModelId ? requestedModelId : null,
      modelRouting: { requested: requestedModelId, routed: routedModelApplied ? requestedModelId : null, fallbackReason: modelFallbackReason },
      harnessVersion: harness.version,
      costEstimate,
      maxCostPerRun: budget.maxCost,
      referenceCount: components?.length ?? 0,
    },
    riskLevel: "low",
  })
  void runGenerationJob(created.id).catch(() => {})

  return {
    job: {
      id: created.id,
      jobType: created.jobType,
      status: created.status,
      provider: created.provider,
      costEstimate: created.costEstimate,
      idempotencyKey: created.idempotencyKey,
      retryCount: created.retryCount,
      outputAssetIds: created.outputAssetIds,
      errorCode: created.errorCode,
      errorMessage: created.errorMessage,
      createdAt: created.createdAt,
    },
    idempotentReplay: false,
  }
}

// ─── 执行（fire-and-forget 主链） ────────────────────────────────────────

function toErrorMeta(error: unknown): { errorCode: string; errorMessage: string } {
  if (error instanceof AppException) {
    return { errorCode: error.errorCode, errorMessage: error.message }
  }
  return {
    errorCode: "GENERATION_INTERNAL_ERROR",
    errorMessage: error instanceof Error ? error.message : String(error),
  }
}

/**
 * 执行期参考图解析：inputSnapshot.components 中 assetId 项 → data URL。
 * 封送失败单项跳过（studio-references 内 console.warn 留痕），不阻断生成主链路；
 * 空数组 = Provider 回落纯文生图/文生视频（向后兼容既有任务快照）。
 */
async function resolveSnapshotReferenceImages(
  workspaceId: string,
  snapshot: Record<string, unknown>,
): Promise<GenerationReferenceImage[]> {
  const raw = snapshot.components
  if (!Array.isArray(raw)) return []
  const assetIds: string[] = []
  for (const item of raw) {
    if (typeof item !== "object" || item === null) continue
    const assetId = (item as Record<string, unknown>).assetId
    if (typeof assetId === "string" && assetId.trim().length > 0) {
      assetIds.push(assetId.trim())
    }
  }
  if (assetIds.length === 0) return []
  return loadReferenceDataUrls(workspaceId, assetIds)
}

/**
 * 执行单个生成任务（可由入队 fire-and-forget、重试链或测试直接调用）：
 * 条件原子认领 → Provider.generate → 落盘 → Asset 归档 → 成功回执 → 条件终态 → 成功审计。
 * 认领失败（已取消/已认领/已终态）静默返回。
 */
export async function runGenerationJob(jobId: string): Promise<void> {
  const job = await prisma.generationJob.findUnique({ where: { id: jobId } })
  if (!job) return

  const snapshot = job.inputSnapshot as Record<string, unknown>
  const snapshotJobType = typeof snapshot.jobType === "string" ? snapshot.jobType : ""
  if (!isGenerationJobType(snapshotJobType)) {
    await finalizeGenerationFailure(job.id, job, {
      errorCode: "GENERATION_SNAPSHOT_INVALID",
      errorMessage: `inputSnapshot.jobType 非法：${snapshotJobType || "(空)"}`,
    })
    return
  }
  const jobType: GenerationJobType = snapshotJobType

  // 条件原子认领：QUEUED→RUNNING（count=0 = 已被取消/认领/终态，静默退出）
  const claimed = await prisma.generationJob.updateMany({
    where: { id: jobId, status: "QUEUED" },
    data: {
      status: "RUNNING",
      startedAt: new Date(),
      deadlineAt: new Date(Date.now() + GENERATION_JOB_TIMEOUT_SECONDS[jobType] * 1000),
    },
  })
  if (claimed.count === 0) return

  const attempt = job.retryCount + 1
  const startedAtMs = Date.now()
  const provider = getGenerationProvider(job.provider)
  const prompt = typeof snapshot.prompt === "string" ? snapshot.prompt : ""
  const negativePrompt = typeof snapshot.negativePrompt === "string" ? snapshot.negativePrompt : ""

  try {
    // 参考图解析置于 try 内：DB/storage 抖动按执行期失败走重试链，不留 RUNNING 僵尸
    const referenceImages = await resolveSnapshotReferenceImages(job.workspaceId, snapshot)
    const providerOutput = await provider.generate({
      jobId,
      workspaceId: job.workspaceId,
      jobType,
      prompt,
      negativePrompt,
      inputSnapshot: snapshot,
      idempotencyKey: job.idempotencyKey,
      referenceImages,
    })

    // 落盘（Provider 只产 buffer；put 由 orchestrator 统一经 media-storage）
    const storage = getMediaStorage()
    const storageKey = `generation/${job.workspaceId}/${jobId}/attempt-${attempt}.${providerOutput.fileExtension}`
    const putResult = await storage.put(storageKey, providerOutput.buffer, providerOutput.contentType)

    // Asset 归档（自产素材授权自持，licenseStatus = declared）
    const asset = await createAsset(job.workspaceId, {
      fileName: `${jobType}-${jobId}-attempt${attempt}.${providerOutput.fileExtension}`,
      fileType: providerOutput.contentType,
      fileSize: providerOutput.buffer.length,
      fileUrl: putResult.url,
      purpose: `generation:${jobType}`,
      source: `generation-job:${jobId}`,
      licenseStatus: "declared",
      licenseNote: `Provider ${provider.name} 自产生成素材（job ${jobId} attempt ${attempt}），授权自持`,
    })
    const outputAssetIds = [asset.id]

    // 成功回执（防篡改证据链；快照三列 + 产物 Asset 指针；失败则进重试链）
    const executedAt = new Date()
    const durationMs = Date.now() - startedAtMs
    await storeReceipt({
      receiptId: `receipt-${jobId}-${attempt}`,
      taskId: jobId,
      workflowRunId: `gen-job-${jobId}`,
      connectorId: provider.name,
      idempotencyKey: job.idempotencyKey,
      outcome: "success",
      executedAt: executedAt.toISOString(),
      response: {
        assetId: asset.id,
        fileUrl: putResult.url,
        storageProvider: putResult.provider,
        contentType: providerOutput.contentType,
        fileSize: providerOutput.buffer.length,
      },
      durationMs,
      version: "m3b-v1",
      workspaceId: job.workspaceId,
      compiledPrompt: prompt,
      modelParams: {
        provider: provider.name,
        providerVersion: provider.providerVersion,
        model: job.model,
        jobType,
      },
      inputVersionSnapshot: readRecordField(snapshot, "scriptVersionSnapshot"),
      outputAssetIds,
    })

    // 条件终态更新：RUNNING→SUCCEEDED（期间被取消则 count=0，产物保留但不改终态）
    const succeeded = await prisma.generationJob.updateMany({
      where: { id: jobId, status: "RUNNING" },
      data: {
        status: "SUCCEEDED",
        actualCost: job.costEstimate,
        outputAssetIds,
        finishedAt: new Date(),
        errorCode: null,
        errorMessage: null,
      },
    })
    if (succeeded.count === 0) return

    await recordContentFactoryAudit({
      workspaceId: job.workspaceId,
      actorId: job.createdBy ?? "system",
      action: AuditAction.GROWTH_JOB_SUCCEED,
      entityType: "generation-job",
      entityId: jobId,
      keyInput: { jobType, attempt, provider: provider.name },
      metadata: {
        outputAssetIds,
        assetId: asset.id,
        fileUrl: putResult.url,
        actualCost: job.costEstimate,
        durationMs,
        receiptId: `receipt-${jobId}-${attempt}`,
      },
      riskLevel: "low",
    })
  } catch (error) {
    await handleGenerationFailure(job, attempt, error)
  }
}

// ─── 失败 / 重试 ─────────────────────────────────────────────────────────

/**
 * 执行期失败处置：先写失败回执（中间失败也留证据）→ 未超重试上限条件回队 QUEUED
 * 并重新 fire-and-forget → 超上限条件终态 FAILED。全程条件更新（与取消竞态安全）。
 */
async function handleGenerationFailure(
  job: {
    id: string
    workspaceId: string
    status: string
    retryCount: number
    idempotencyKey: string
    provider: string
    createdBy: string | null
    inputSnapshot: unknown
  },
  attempt: number,
  error: unknown,
): Promise<void> {
  const { errorCode, errorMessage } = toErrorMeta(error)
  const snapshot = (job.inputSnapshot ?? {}) as Record<string, unknown>

  // 失败回执（含可重试标记；写入失败不掩盖主错误）
  await storeReceipt({
    receiptId: `receipt-${job.id}-${attempt}`,
    taskId: job.id,
    workflowRunId: `gen-job-${job.id}`,
    connectorId: job.provider,
    idempotencyKey: job.idempotencyKey,
    outcome: "failure",
    executedAt: new Date().toISOString(),
    errorCode,
    failureReason: errorMessage,
    retryable: attempt <= GENERATION_MAX_RETRIES,
    version: "m3b-v1",
    workspaceId: job.workspaceId,
    inputVersionSnapshot: readRecordField(snapshot, "scriptVersionSnapshot"),
  }).catch(() => {})

  if (attempt <= GENERATION_MAX_RETRIES) {
    // 条件回队：RUNNING→QUEUED（期间被取消则 count=0，不复活）
    const retried = await prisma.generationJob.updateMany({
      where: { id: job.id, status: "RUNNING" },
      data: {
        status: "QUEUED",
        retryCount: attempt,
        errorCode,
        errorMessage,
        deadlineAt: null,
        startedAt: null,
      },
    })
    if (retried.count === 0) return
    await recordContentFactoryAudit({
      workspaceId: job.workspaceId,
      actorId: job.createdBy ?? "system",
      action: AuditAction.GROWTH_JOB_RETRY,
      entityType: "generation-job",
      entityId: job.id,
      keyInput: { attempt, provider: job.provider },
      metadata: { errorCode, errorMessage, retryCount: attempt, maxRetries: GENERATION_MAX_RETRIES },
      riskLevel: "low",
    }).catch(() => {})
    void runGenerationJob(job.id).catch(() => {})
    return
  }

  await finalizeGenerationFailure(job.id, job, { errorCode, errorMessage })
}

/** 终局失败：RUNNING→FAILED 条件更新 + 失败审计（count=0 = 已被取消/收尸，静默退出） */
async function finalizeGenerationFailure(
  jobId: string,
  job: { workspaceId: string; createdBy: string | null; provider: string },
  meta: { errorCode: string; errorMessage: string },
): Promise<void> {
  const failed = await prisma.generationJob.updateMany({
    where: { id: jobId, status: "RUNNING" },
    data: {
      status: "FAILED",
      errorCode: meta.errorCode,
      errorMessage: meta.errorMessage,
      finishedAt: new Date(),
      deadlineAt: null,
    },
  })
  if (failed.count === 0) return
  await recordContentFactoryAudit({
    workspaceId: job.workspaceId,
    actorId: job.createdBy ?? "system",
    action: AuditAction.GROWTH_JOB_FAIL,
    entityType: "generation-job",
    entityId: jobId,
    keyInput: { provider: job.provider },
    metadata: { errorCode: meta.errorCode, errorMessage: meta.errorMessage },
    riskLevel: "low",
  }).catch(() => {})
}

// ─── 取消 ────────────────────────────────────────────────────────────────

/**
 * 取消生成任务：QUEUED/RUNNING → CANCELLED（条件更新，防与认领/重试竞态）。
 * RUNNING 中取消后，执行器的终态更新因 status 条件不匹配自动失效（产物可能已落盘但状态保持 CANCELLED）。
 */
export async function cancelGenerationJob(
  workspaceId: string,
  jobId: string,
  actorId: string,
): Promise<{ id: string; status: string }> {
  const job = await prisma.generationJob.findFirst({ where: { id: jobId, workspaceId } })
  if (!job) {
    throw new AppException("GENERATION_JOB_NOT_FOUND", `生成任务不存在或无权访问：${jobId}`, 404)
  }
  if (job.status !== "QUEUED" && job.status !== "RUNNING") {
    throw new AppException(
      "GENERATION_JOB_NOT_CANCELLABLE",
      `生成任务当前状态 ${job.status} 不可取消（仅 QUEUED/RUNNING 可取消）`,
      409,
      { currentStatus: job.status },
    )
  }
  const cancelled = await prisma.generationJob.updateMany({
    where: { id: jobId, workspaceId, status: { in: ["QUEUED", "RUNNING"] } },
    data: { status: "CANCELLED", finishedAt: new Date(), deadlineAt: null },
  })
  if (cancelled.count === 0) {
    throw new AppException(
      "GENERATION_JOB_NOT_CANCELLABLE",
      "生成任务状态已变化，取消失败，请刷新后重试",
      409,
    )
  }
  await recordContentFactoryAudit({
    workspaceId,
    actorId,
    action: AuditAction.GROWTH_JOB_CANCEL,
    entityType: "generation-job",
    entityId: jobId,
    keyInput: { fromStatus: job.status },
    metadata: { fromStatus: job.status, retryCount: job.retryCount, provider: job.provider },
    riskLevel: "low",
  })
  return { id: jobId, status: "CANCELLED" }
}

// ─── 超时收尸（stale cron） ─────────────────────────────────────────────

export interface ReapStaleResult {
  reaped: number
  jobIds: string[]
}

/**
 * stale 收尸：RUNNING 且 deadlineAt 过期 → FAILED（GENERATION_JOB_TIMEOUT）。
 * 逐个条件判死（防 cron 双跑重复写审计/回执）；收尸不自动重试，重新生成 = 新 Job。
 */
export async function reapStaleGenerationJobs(): Promise<ReapStaleResult> {
  const staleJobs = await prisma.generationJob.findMany({
    where: { status: "RUNNING", deadlineAt: { lt: new Date() } },
    select: { id: true, workspaceId: true, provider: true, createdBy: true, retryCount: true },
  })
  if (staleJobs.length === 0) return { reaped: 0, jobIds: [] }

  const reapedIds: string[] = []
  for (const job of staleJobs) {
    const reaped = await prisma.generationJob.updateMany({
      where: { id: job.id, status: "RUNNING", deadlineAt: { lt: new Date() } },
      data: {
        status: "FAILED",
        errorCode: "GENERATION_JOB_TIMEOUT",
        errorMessage: `执行超时（超过 ${job.provider} 认领后的超时窗），由 stale 收尸判死`,
        finishedAt: new Date(),
        deadlineAt: null,
      },
    })
    if (reaped.count === 0) continue
    reapedIds.push(job.id)
    await storeReceipt({
      receiptId: `receipt-${job.id}-timeout`,
      taskId: job.id,
      workflowRunId: `gen-job-${job.id}`,
      connectorId: job.provider,
      idempotencyKey: `stale-reap-${job.id}`,
      outcome: "failure",
      executedAt: new Date().toISOString(),
      errorCode: "GENERATION_JOB_TIMEOUT",
      failureReason: "RUNNING 超过 deadlineAt，由 stale cron 收尸判死",
      retryable: false,
      version: "m3b-v1",
      workspaceId: job.workspaceId,
    }).catch(() => {})
    await recordContentFactoryAudit({
      workspaceId: job.workspaceId,
      actorId: job.createdBy ?? "system",
      action: AuditAction.GROWTH_JOB_FAIL,
      entityType: "generation-job",
      entityId: job.id,
      keyInput: { provider: job.provider },
      metadata: { errorCode: "GENERATION_JOB_TIMEOUT", reason: "stale-reap", retryCount: job.retryCount },
      riskLevel: "low",
    }).catch(() => {})
  }
  return { reaped: reapedIds.length, jobIds: reapedIds }
}

// ─── 查询（队列 / 详情） ─────────────────────────────────────────────────

export interface ListGenerationJobsOptions {
  scriptId?: string
  status?: string
  limit?: number
}

export async function listGenerationJobs(workspaceId: string, options: ListGenerationJobsOptions = {}) {
  if (options.status && !(GENERATION_JOB_STATUSES as readonly string[]).includes(options.status)) {
    throw new AppException(
      "GENERATION_JOB_STATUS_INVALID",
      `status 必须是 ${GENERATION_JOB_STATUSES.join("/")} 之一：${options.status}`,
      400,
    )
  }
  const limit = Math.min(Math.max(options.limit ?? 50, 1), 200)
  const rows = await prisma.generationJob.findMany({
    where: {
      workspaceId,
      ...(options.scriptId ? { scriptId: options.scriptId } : {}),
      ...(options.status ? { status: options.status } : {}),
    },
    orderBy: { createdAt: "desc" },
    take: limit,
  })
  return rows
}

export interface GenerationReceiptView {
  receiptId: string
  receiptHash: string | null
  hashValid: boolean
  outcome: string
  executedAt: Date
  durationMs: number | null
  errorCode: string | null
  failureReason: string | null
  compiledPrompt: string | null
  modelParams: unknown
  inputVersionSnapshot: unknown
  outputAssetIds: unknown
}

export interface GenerationJobDetail {
  job: Awaited<ReturnType<typeof listGenerationJobs>>[number]
  receipts: GenerationReceiptView[]
}

/**
 * 任务详情：Job 行 + 关联 ActionReceipt 链（taskId = GenerationJob.id）。
 * 回执返回时逐条 verifyReceiptHash 读后核验（防 DB 内篡改后重哈希对齐）。
 */
export async function getGenerationJobDetail(workspaceId: string, jobId: string): Promise<GenerationJobDetail> {
  const job = await prisma.generationJob.findFirst({ where: { id: jobId, workspaceId } })
  if (!job) {
    throw new AppException("GENERATION_JOB_NOT_FOUND", `生成任务不存在或无权访问：${jobId}`, 404)
  }
  const receiptRows = await prisma.actionReceipt.findMany({
    where: { taskId: jobId, workspaceId },
    orderBy: { executedAt: "asc" },
  })
  const receipts: GenerationReceiptView[] = receiptRows.map((row) => {
    const hashCheck = verifyReceiptHash({
      receiptId: row.receiptId,
      taskId: row.taskId,
      workflowRunId: row.workflowRunId,
      connectorId: row.connectorId,
      outcome: row.outcome,
      executedAt: row.executedAt,
      response: (row.response ?? null) as Record<string, unknown> | null,
      errorCode: row.errorCode ?? undefined,
      receiptHash: row.receiptHash,
    })
    return {
      receiptId: row.receiptId,
      receiptHash: row.receiptHash,
      hashValid: hashCheck.valid,
      outcome: row.outcome,
      executedAt: row.executedAt,
      durationMs: row.durationMs ?? null,
      errorCode: row.errorCode ?? null,
      failureReason: row.failureReason ?? null,
      compiledPrompt: row.compiledPrompt ?? null,
      modelParams: row.modelParams ?? null,
      inputVersionSnapshot: row.inputVersionSnapshot ?? null,
      outputAssetIds: row.outputAssetIds ?? null,
    }
  })
  return { job, receipts }
}

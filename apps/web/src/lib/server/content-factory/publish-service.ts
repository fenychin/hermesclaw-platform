/**
 * PublishTask 服务（M4 / Prompt 6 · 发布任务状态机 + 三件套自动拦截门禁）
 *
 * - 状态机对齐 docs/content-factory/01-execution-plan.md §7：
 *   DRAFT → READY → SCHEDULED → PUBLISHED | FAILED | CANCELLED（FAILED → SCHEDULED 唯一重试路径；
 *   READY → DRAFT 为审批 CHANGES_REQUESTED 联动回退）。assertPublishTransition 是唯一流转入口。
 * - 三件套自动拦截（注入 3，发布前检查清单的机器执行层）：
 *   ① assertAssetUsable（未声明/被拒/已归档素材）→ ② checkBrandCompliance（禁用词/敏感主张）
 *   → ③ BrandKit 信息完整性（logoUrl/toneOfVoice/targetMarkets 必填）。
 *   任一失败 → 创建 400 + 结构化 failureReason（任务以 DRAFT 建档留痕，供修订后重提）。
 * - fail-closed：排期/发布/重试前必须存在 decision === 'approved' 的发布审批点（未批准内容不能发布）。
 * - 审计：状态流转全部写 growth.publish.task.* 专属枚举（R3 禁止万能审计枚举）。
 */
import { z } from "zod"
import { Prisma } from "@/generated/prisma-v3/client"
import { prisma } from "@/lib/prisma"
import { AppException } from "@/lib/server/exceptions"
import { AuditAction, type ApprovalChecklistItem } from "@orrix/agent-os/event-contracts"
import { recordContentFactoryAudit, type GrowthAuditAction } from "./audit"
import { storeReceipt } from "@/lib/server/receipt-store"
import { assertAssetUsable, getAsset } from "./asset-service"
import { checkBrandCompliance } from "./brand-compliance"
import { getBrandKit } from "./brand-service"

// ==============================
// 状态机
// ==============================

export const PUBLISH_TASK_STATUSES = ["DRAFT", "READY", "SCHEDULED", "PUBLISHED", "FAILED", "CANCELLED"] as const
export type PublishTaskStatus = (typeof PUBLISH_TASK_STATUSES)[number]

export const PUBLISH_TASK_CHANNELS = ["export", "mock"] as const
export type PublishTaskChannel = (typeof PUBLISH_TASK_CHANNELS)[number]

/** 审批落决到 PublishTask 的三值联动决策（approved / rejected / changes_requested） */
export type PublishApprovalDecision = "approved" | "rejected" | "changes_requested"

/** 状态机合法流转表（§7；READY → DRAFT 仅审批 CHANGES_REQUESTED 联动使用） */
const PUBLISH_TASK_TRANSITIONS: Record<PublishTaskStatus, PublishTaskStatus[]> = {
  DRAFT: ["READY", "CANCELLED"],
  READY: ["SCHEDULED", "DRAFT", "CANCELLED"],
  SCHEDULED: ["PUBLISHED", "FAILED", "CANCELLED"],
  PUBLISHED: [],
  FAILED: ["SCHEDULED"],
  CANCELLED: [],
}

export function assertPublishTransition(from: PublishTaskStatus, to: PublishTaskStatus): void {
  if (!PUBLISH_TASK_TRANSITIONS[from]?.includes(to)) {
    throw new AppException(
      "PUBLISH_TASK_INVALID_TRANSITION",
      `PublishTask 非法状态流转：${from} → ${to}`,
      400,
    )
  }
}

// ==============================
// 查询
// ==============================

export async function listPublishTasks(
  workspaceId: string,
  options: { campaignId?: string; scriptId?: string; status?: string } = {},
) {
  const where: Record<string, unknown> = { workspaceId }
  if (options.campaignId) where.campaignId = options.campaignId
  if (options.scriptId) where.scriptId = options.scriptId
  if (options.status) where.status = options.status
  return prisma.publishTask.findMany({ where, orderBy: { createdAt: "desc" } })
}

export async function getPublishTask(workspaceId: string, id: string) {
  const row = await prisma.publishTask.findFirst({ where: { id, workspaceId } })
  if (!row) {
    throw new AppException("PUBLISH_TASK_NOT_FOUND", `PublishTask 不存在或无权访问：${id}`, 404)
  }
  return row
}

export type PublishTaskRow = Awaited<ReturnType<typeof getPublishTask>>

// ==============================
// 三件套门禁
// ==============================

/** BrandKit 必填字段（品牌信息完整性检查，缺少任一即拦截） */
export const PUBLISH_BRAND_REQUIRED_FIELDS = ["logoUrl", "toneOfVoice", "targetMarkets"] as const

/** 门禁输入（可直接传 PublishTask 行，也支持创建/重提时的显式入参） */
export interface PublishGateContextInput {
  caption: string
  hashtags?: unknown
  contentAssetIds?: unknown
  coverAssetId?: string | null
  scriptId?: string | null
  campaignId?: string | null
  /** 显式指定 BrandKit 时优先（否则按 入参 > Script > Campaign 链解析） */
  brandKitId?: string | null
}

export interface PublishGateResult {
  blocked: boolean
  /** 解析到的 BrandKit id（blocked 时可能为 null） */
  brandKitId: string | null
  checklist: ApprovalChecklistItem[]
  failureReason: { code: string; message: string; checklist: ApprovalChecklistItem[] } | null
}

/** Json 列脏数据防御：仅保留非空字符串项 */
function normalizeStringList(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value.filter((item): item is string => typeof item === "string" && item.length > 0)
}

/**
 * BrandKit 解析链：显式入参 > Script.brandKitId > Campaign.brandKitId。
 * 全部落空 → 400（缺少品牌信息，门禁无法执行，fail-closed）。
 */
async function resolveBrandKitForPublish(
  workspaceId: string,
  input: Pick<PublishGateContextInput, "brandKitId" | "scriptId" | "campaignId">,
) {
  if (input.brandKitId) return getBrandKit(workspaceId, input.brandKitId)
  if (input.scriptId) {
    const script = await prisma.videoScript.findFirst({
      where: { id: input.scriptId, workspaceId },
      select: { brandKitId: true },
    })
    if (script?.brandKitId) return getBrandKit(workspaceId, script.brandKitId)
  }
  if (input.campaignId) {
    const campaign = await prisma.campaign.findFirst({
      where: { id: input.campaignId, workspaceId },
      select: { brandKitId: true },
    })
    if (campaign?.brandKitId) return getBrandKit(workspaceId, campaign.brandKitId)
  }
  throw new AppException(
    "PUBLISH_BRANDKIT_REQUIRED",
    "无法解析发布任务的 BrandKit（入参/Script/Campaign 均未关联），品牌门禁无法执行",
    400,
  )
}

/**
 * 发布前检查清单的机器执行层（三件套）。
 * - 素材 404（引用无效）直接向上抛，不进 checklist（引用错误属输入错误，非门禁拦截）
 * - 三项检查全部产出 ApprovalChecklistItem 快照（passed/failed），供审批点快照与 UI 展示
 */
export async function runPublishGate(
  workspaceId: string,
  input: PublishGateContextInput,
): Promise<PublishGateResult> {
  const checklist: ApprovalChecklistItem[] = []
  const failures: string[] = []
  let brandKitId: string | null = null

  // 门禁 ①：素材授权（contentAssetIds + coverAssetId 逐个 assertAssetUsable）
  const assetIds = [...new Set([...normalizeStringList(input.contentAssetIds), ...(input.coverAssetId ? [input.coverAssetId] : [])])]
  const failedAssets: string[] = []
  for (const assetId of assetIds) {
    const asset = await getAsset(workspaceId, assetId)
    try {
      await assertAssetUsable({ id: asset.id, licenseStatus: asset.licenseStatus, archivedAt: asset.archivedAt })
    } catch (err) {
      const message = err instanceof AppException ? err.message : String(err)
      failedAssets.push(message)
    }
  }
  if (failedAssets.length > 0) {
    const detail = failedAssets.join("；")
    failures.push(`素材授权门禁失败：${detail}`)
    checklist.push({ key: "asset-license", label: "素材授权声明", status: "failed", detail })
  } else {
    checklist.push({
      key: "asset-license",
      label: "素材授权声明",
      status: "passed",
      detail: assetIds.length > 0 ? `${assetIds.length} 个素材授权全部可用` : "无引用素材",
    })
  }

  // 门禁 ②：品牌合规（禁用词/敏感主张） + 门禁 ③：品牌信息完整性（共享 BrandKit）
  try {
    const brandKit = await resolveBrandKitForPublish(workspaceId, input)
    brandKitId = brandKit.id

    const compliance = checkBrandCompliance(
      `${input.caption}\n${normalizeStringList(input.hashtags).join(" ")}`,
      { disallowedTerms: brandKit.disallowedTerms, sensitiveClaims: brandKit.sensitiveClaims },
    )
    if (compliance.blocked) {
      const detail = `禁用词 [${compliance.matched.join("、")}]；敏感主张 [${compliance.matchedSensitiveClaims.join("、")}]`
      failures.push(`品牌合规门禁失败：${detail}`)
      checklist.push({ key: "brand-compliance", label: "品牌合规（禁用词/敏感主张）", status: "failed", detail })
    } else {
      checklist.push({ key: "brand-compliance", label: "品牌合规（禁用词/敏感主张）", status: "passed", detail: "未命中禁用词与敏感主张" })
    }

    if (brandKit.archivedAt) {
      const detail = `BrandKit ${brandKit.id} 已归档`
      failures.push(`品牌信息门禁失败：${detail}`)
      checklist.push({ key: "brand-info", label: "品牌信息完整性", status: "failed", detail })
    } else {
      const missing = PUBLISH_BRAND_REQUIRED_FIELDS.filter((field) => {
        const value = brandKit[field]
        return Array.isArray(value) ? value.length === 0 : typeof value !== "string" || value.trim().length === 0
      })
      if (missing.length > 0) {
        const detail = `BrandKit 缺少必填信息：${missing.join("、")}`
        failures.push(`品牌信息门禁失败：${detail}`)
        checklist.push({ key: "brand-info", label: "品牌信息完整性", status: "failed", detail })
      } else {
        checklist.push({ key: "brand-info", label: "品牌信息完整性", status: "passed", detail: `BrandKit ${brandKit.id} 必填信息齐备` })
      }
    }
  } catch (err) {
    if (err instanceof AppException && err.errorCode === "PUBLISH_BRANDKIT_REQUIRED") {
      failures.push(`品牌信息门禁失败：${err.message}`)
      checklist.push({ key: "brand-info", label: "品牌信息完整性", status: "failed", detail: err.message })
    } else {
      throw err
    }
  }

  const blocked = failures.length > 0
  return {
    blocked,
    brandKitId,
    checklist,
    failureReason: blocked
      ? { code: "PUBLISH_GATE_BLOCKED", message: failures.join("；"), checklist }
      : null,
  }
}

// ==============================
// 创建 / 编辑
// ==============================

function parseScheduledAt(value: string | undefined | null): Date | null {
  if (value === undefined || value === null || value === "") return null
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) {
    throw new AppException("PUBLISH_SCHEDULED_AT_INVALID", `scheduledAt 不是合法时间：${value}`, 400)
  }
  return date
}

export const createPublishTaskInputSchema = z.object({
  title: z.string().trim().min(1, "标题不能为空").max(200),
  campaignId: z.string().min(1).optional(),
  scriptId: z.string().min(1).optional(),
  caption: z.string().max(4000).default(""),
  hashtags: z.array(z.string().trim().min(1).max(100)).max(50).default([]),
  locale: z.string().trim().min(2).max(16).default("en-US"),
  channel: z.enum(PUBLISH_TASK_CHANNELS).default("export"),
  scheduledAt: z.string().optional(),
  coverAssetId: z.string().min(1).optional(),
  contentAssetIds: z.array(z.string().min(1)).max(20).default([]),
  brandKitId: z.string().min(1).optional(),
})

export type CreatePublishTaskInput = z.infer<typeof createPublishTaskInputSchema>

/**
 * 创建 PublishTask（DRAFT）。
 * - 三件套门禁通过 → DRAFT 建档（checklist 由发起审批时快照到审批点）
 * - 门禁拦截 → 仍以 DRAFT 建档 + failureReason 落库（留痕可修订重提），响应 400 携带结构化 failureReason
 * - 素材引用 404 等输入错误 → 不建档直接抛出
 */
export async function createPublishTask(workspaceId: string, actorId: string, input: CreatePublishTaskInput) {
  const gate = await runPublishGate(workspaceId, input)
  const scheduledAt = parseScheduledAt(input.scheduledAt)

  const data: Prisma.PublishTaskCreateInput = {
    workspaceId,
    title: input.title,
    caption: input.caption,
    hashtags: input.hashtags,
    locale: input.locale,
    channel: input.channel,
    scheduledAt,
    campaignId: input.campaignId ?? null,
    scriptId: input.scriptId ?? null,
    brandKitId: input.brandKitId ?? null,
    coverAssetId: input.coverAssetId ?? null,
    contentAssetIds: input.contentAssetIds,
    status: "DRAFT",
    failureReason: gate.failureReason
      ? (gate.failureReason as Prisma.InputJsonValue)
      : Prisma.JsonNull,
    createdBy: actorId,
  }

  const task = await prisma.publishTask.create({ data })

  await recordContentFactoryAudit({
    workspaceId,
    actorId,
    action: AuditAction.GROWTH_PUBLISH_TASK_CREATE,
    entityType: "publish",
    entityId: task.id,
    keyInput: {
      title: input.title,
      channel: input.channel,
      locale: input.locale,
      contentAssetIds: input.contentAssetIds,
      coverAssetId: input.coverAssetId ?? null,
    },
    metadata: {
      gateBlocked: gate.blocked,
      brandKitId: gate.brandKitId,
      checklist: gate.checklist,
    },
    riskLevel: gate.blocked ? "medium" : "low",
    detail: gate.blocked
      ? `PublishTask 创建被发布门禁拦截（DRAFT 留痕待修订）：${gate.failureReason?.message ?? ""}`
      : `PublishTask 创建成功（DRAFT）：${input.title}`,
  })

  if (gate.blocked) {
    throw new AppException(
      "PUBLISH_GATE_BLOCKED",
      `发布门禁拦截，PublishTask 已建档但禁止进入发布流程：${gate.failureReason?.message ?? ""}`,
      400,
      { failureReason: gate.failureReason, publishTaskId: task.id },
    )
  }

  return task
}

export const updatePublishTaskInputSchema = z
  .object({
    title: z.string().trim().min(1, "标题不能为空").max(200).optional(),
    campaignId: z.string().min(1).nullable().optional(),
    scriptId: z.string().min(1).nullable().optional(),
    caption: z.string().max(4000).optional(),
    hashtags: z.array(z.string().trim().min(1).max(100)).max(50).optional(),
    locale: z.string().trim().min(2).max(16).optional(),
    channel: z.enum(PUBLISH_TASK_CHANNELS).optional(),
    scheduledAt: z.string().nullable().optional(),
    coverAssetId: z.string().min(1).nullable().optional(),
    contentAssetIds: z.array(z.string().min(1)).max(20).optional(),
  })
  .refine((data) => Object.keys(data).length > 0, {
    message: "PATCH 必须至少提供一个待更新字段",
  })

export type UpdatePublishTaskInput = z.infer<typeof updatePublishTaskInputSchema>

/**
 * 人工编辑 PublishTask（仅 DRAFT 可编辑；CHANGES_REQUESTED 审批退回后自动回到 DRAFT）。
 * 门禁不在此处重跑——修订内容后经发起发布审批（createPublishApproval）重新执行三件套。
 */
export async function updatePublishTask(
  workspaceId: string,
  id: string,
  actorId: string,
  input: UpdatePublishTaskInput,
) {
  const task = await getPublishTask(workspaceId, id)
  if (task.status !== "DRAFT") {
    throw new AppException(
      "PUBLISH_TASK_NOT_EDITABLE",
      `PublishTask 当前状态 ${task.status} 不可编辑（仅 DRAFT 可编辑）`,
      409,
    )
  }

  const data: Prisma.PublishTaskUpdateInput = { updatedBy: actorId }
  const changedFields: string[] = []
  if (input.title !== undefined) { data.title = input.title; changedFields.push("title") }
  if (input.caption !== undefined) { data.caption = input.caption; changedFields.push("caption") }
  if (input.hashtags !== undefined) { data.hashtags = input.hashtags; changedFields.push("hashtags") }
  if (input.locale !== undefined) { data.locale = input.locale; changedFields.push("locale") }
  if (input.channel !== undefined) { data.channel = input.channel; changedFields.push("channel") }
  if (input.campaignId !== undefined) { data.campaignId = input.campaignId; changedFields.push("campaignId") }
  if (input.scriptId !== undefined) { data.scriptId = input.scriptId; changedFields.push("scriptId") }
  if (input.coverAssetId !== undefined) { data.coverAssetId = input.coverAssetId; changedFields.push("coverAssetId") }
  if (input.contentAssetIds !== undefined) { data.contentAssetIds = input.contentAssetIds; changedFields.push("contentAssetIds") }
  if (input.scheduledAt !== undefined) {
    data.scheduledAt = parseScheduledAt(input.scheduledAt)
    changedFields.push("scheduledAt")
  }

  const updated = await prisma.publishTask.update({ where: { id }, data })

  await recordContentFactoryAudit({
    workspaceId,
    actorId,
    action: AuditAction.GROWTH_PUBLISH_TASK_UPDATE,
    entityType: "publish",
    entityId: id,
    keyInput: { publishTaskId: id, fields: changedFields },
    metadata: { fields: changedFields },
    riskLevel: "low",
    detail: `PublishTask 人工编辑（DRAFT）：${changedFields.join("、")}`,
  })

  return updated
}

// ==============================
// 审批联动（approval.ts → syncPublishDecisionByApproval 调用）
// ==============================

/**
 * 审批落决同步（targetKind=publish，与 applyBriefDecision 同模式）。
 * approved → READY（可排期）/ rejected → CANCELLED / changes_requested → DRAFT（回退修订）。
 * 同向重复联动幂等返回；异向冲突经 assertPublishTransition 抛 400。
 * 审批动作审计（APPROVAL_DECISION）由 decideApprovalCheckpoint 写入，此处只记状态流转。
 */
export async function applyPublishDecision(
  workspaceId: string,
  publishTaskId: string,
  decision: PublishApprovalDecision,
  actorId: string,
) {
  const task = await getPublishTask(workspaceId, publishTaskId)
  const current = task.status as PublishTaskStatus
  const target: PublishTaskStatus =
    decision === "approved" ? "READY" : decision === "rejected" ? "CANCELLED" : "DRAFT"

  if (current === target) return task

  assertPublishTransition(current, target)

  const updated = await prisma.publishTask.update({
    where: { id: task.id },
    data: { status: target, updatedBy: actorId },
  })

  await recordContentFactoryAudit({
    workspaceId,
    actorId,
    action: AuditAction.GROWTH_PUBLISH_TASK_TRANSITION,
    entityType: "publish",
    entityId: task.id,
    metadata: { from: current, to: target, decision, triggeredBy: "approval-sync" },
    riskLevel: decision === "rejected" ? "medium" : "low",
    detail: `审批联动状态流转：${current} → ${target}（${decision}）`,
  })

  return updated
}

// ==============================
// 发布链流转（fail-closed：全部要求审批 approved）
// ==============================

/** fail-closed 门禁：排期/发布/导出/重试前必须存在 approved 审批点（未批准内容不能发布，R4） */
export async function assertPublishApprovalApproved(task: Pick<PublishTaskRow, "approvalCheckpointId">) {
  if (!task.approvalCheckpointId) {
    throw new AppException(
      "PUBLISH_NOT_APPROVED",
      "PublishTask 尚未发起发布审批，禁止排期/发布（未批准内容不能发布）",
      400,
    )
  }
  const checkpoint = await prisma.approvalCheckpoint.findUnique({
    where: { checkpointId: task.approvalCheckpointId },
    select: { decision: true },
  })
  if (!checkpoint || checkpoint.decision !== "approved") {
    throw new AppException(
      "PUBLISH_NOT_APPROVED",
      `PublishTask 审批未通过（当前：${checkpoint?.decision ?? "unknown"}），禁止排期/发布`,
      400,
    )
  }
}

interface TransitionOptions {
  actorId: string
  auditAction: GrowthAuditAction
  detail: string
  data?: Prisma.PublishTaskUpdateInput
  metadata?: Record<string, unknown>
  riskLevel?: "low" | "medium" | "high"
}

/** 状态流转唯一写入口：assertTransition → update → 审计（from/to/触发原因快照） */
async function transitionPublishTask(
  task: PublishTaskRow,
  to: PublishTaskStatus,
  options: TransitionOptions,
) {
  const from = task.status as PublishTaskStatus
  assertPublishTransition(from, to)

  const updated = await prisma.publishTask.update({
    where: { id: task.id },
    data: { ...options.data, status: to, updatedBy: options.actorId },
  })

  await recordContentFactoryAudit({
    workspaceId: task.workspaceId,
    actorId: options.actorId,
    action: options.auditAction,
    entityType: "publish",
    entityId: task.id,
    metadata: { from, to, ...options.metadata },
    riskLevel: options.riskLevel ?? "low",
    detail: options.detail,
  })

  return updated
}

/** 排期：READY → SCHEDULED（审批 approved 门禁 + scheduledAt 必备） */
export async function schedulePublishTask(
  workspaceId: string,
  id: string,
  actorId: string,
  scheduledAt?: string,
) {
  const task = await getPublishTask(workspaceId, id)
  await assertPublishApprovalApproved(task)

  const when = parseScheduledAt(scheduledAt) ?? (task.scheduledAt as Date | null)
  if (!when) {
    throw new AppException("PUBLISH_SCHEDULED_AT_REQUIRED", "排期必须提供 scheduledAt", 400)
  }

  return transitionPublishTask(task, "SCHEDULED", {
    actorId,
    auditAction: AuditAction.GROWTH_PUBLISH_TASK_SCHEDULE,
    detail: `发布排期：READY → SCHEDULED（${when.toISOString()}）`,
    data: { scheduledAt: when },
    metadata: { scheduledAt: when.toISOString() },
  })
}

/** 发布成功回执落库：SCHEDULED → PUBLISHED（Mock Connector 调用；externalReference 不可变追加） */
export async function completePublishTask(
  workspaceId: string,
  id: string,
  actorId: string,
  externalReference: Record<string, unknown>,
) {
  const task = await getPublishTask(workspaceId, id)
  await assertPublishApprovalApproved(task)

  const provider = typeof externalReference.provider === "string" ? externalReference.provider : "unknown"
  const updated = await transitionPublishTask(task, "PUBLISHED", {
    actorId,
    auditAction: AuditAction.GROWTH_PUBLISH_TASK_SUCCEED,
    detail: `发布成功：SCHEDULED → PUBLISHED（provider: ${provider}）`,
    data: { externalReference: externalReference as Prisma.InputJsonValue },
    metadata: { provider },
  })

  // §3.4 发布回执落库（流量监测/复盘归因的证据链单源）：
  // connectorId 对齐 monitor-service 的 social.publish.* 前缀过滤；
  // 幂等键含 retryCount（FAILED → SCHEDULED 重试后再发布不撞 receiptId 唯一约束）。
  try {
    await storeReceipt({
    receiptId: `receipt-publish-${task.id}:r${task.retryCount}`,
    taskId: task.id,
    workflowRunId: `publish-task-${task.id}`,
    connectorId: `social.publish.${task.channel}`,
    idempotencyKey: `publish-receipt:${task.id}:r${task.retryCount}`,
    outcome: "success",
    executedAt: new Date().toISOString(),
    response: {
      url: typeof externalReference.postedUrl === "string" ? externalReference.postedUrl : undefined,
      provider,
      receiptId:
        typeof externalReference.receiptId === "string" ? externalReference.receiptId : undefined,
    },
    version: "publish-v1",
    workspaceId,
    })
  } catch (error: unknown) {
    // 回执写入失败不回滚已提交的发布状态，但必须留痕供排查
    console.error(
      `[publish-service] 发布回执写入失败 task=${task.id}: ${error instanceof Error ? error.message : String(error)}`,
    )
  }

  return updated
}

/** 发布失败：SCHEDULED → FAILED（Mock Connector 调用；结构化 failureReason 落库） */
export async function failPublishTask(
  workspaceId: string,
  id: string,
  actorId: string,
  failureReason: Record<string, unknown>,
) {
  const task = await getPublishTask(workspaceId, id)
  await assertPublishApprovalApproved(task)

  const updated = await transitionPublishTask(task, "FAILED", {
    actorId,
    auditAction: AuditAction.GROWTH_PUBLISH_TASK_FAIL,
    detail: `发布失败：SCHEDULED → FAILED（${typeof failureReason.message === "string" ? failureReason.message : "详见 failureReason"}）`,
    data: { failureReason: failureReason as Prisma.InputJsonValue },
    metadata: { failureReason },
    riskLevel: "medium",
  })

  // 失败回执（对齐 §3.4：中间失败也留证据；monitor 失败轮次可见）
  try {
    await storeReceipt({
    receiptId: `receipt-publish-${task.id}:fail:r${task.retryCount}`,
    taskId: task.id,
    workflowRunId: `publish-task-${task.id}`,
    connectorId: `social.publish.${task.channel}`,
    idempotencyKey: `publish-receipt-fail:${task.id}:r${task.retryCount}`,
    outcome: "failure",
    executedAt: new Date().toISOString(),
    errorCode:
      typeof failureReason.code === "string" ? failureReason.code : "PUBLISH_UPSTREAM_FAILED",
    failureReason:
      typeof failureReason.message === "string" ? failureReason.message : "发布上游失败",
    retryable: true,
    version: "publish-v1",
    workspaceId,
    })
  } catch (error: unknown) {
    console.error(
      `[publish-service] 发布失败回执写入失败 task=${task.id}: ${error instanceof Error ? error.message : String(error)}`,
    )
  }

  return updated
}

/** 失败重试：FAILED → SCHEDULED（唯一重试路径；审批 approved 门禁保持） */
export async function retryPublishTask(workspaceId: string, id: string, actorId: string) {
  const task = await getPublishTask(workspaceId, id)
  await assertPublishApprovalApproved(task)

  return transitionPublishTask(task, "SCHEDULED", {
    actorId,
    auditAction: AuditAction.GROWTH_PUBLISH_TASK_RETRY,
    detail: `失败重试：FAILED → SCHEDULED（第 ${task.retryCount + 1} 次执行）`,
    data: { retryCount: { increment: 1 } },
    metadata: { retryCount: task.retryCount + 1 },
    riskLevel: "medium",
  })
}

/** 取消发布任务：DRAFT/READY/SCHEDULED → CANCELLED（终态不可再流转） */
export async function cancelPublishTask(
  workspaceId: string,
  id: string,
  actorId: string,
  reason?: string,
) {
  const task = await getPublishTask(workspaceId, id)
  return transitionPublishTask(task, "CANCELLED", {
    actorId,
    auditAction: AuditAction.GROWTH_PUBLISH_TASK_CANCEL,
    detail: `取消发布任务：${task.status} → CANCELLED${reason ? `（${reason}）` : ""}`,
    metadata: { reason: reason ?? null },
  })
}

// ==============================
// 状态流转 API 入参（schedule / cancel / retry 三动作 discriminated union）
// ==============================

export const publishTransitionInputSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("schedule"), scheduledAt: z.string().optional() }),
  z.object({ action: z.literal("cancel"), reason: z.string().trim().max(500).optional() }),
  z.object({ action: z.literal("retry") }),
])

export type PublishTransitionInput = z.infer<typeof publishTransitionInputSchema>

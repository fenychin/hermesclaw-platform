/**
 * PublishTask 发布审核服务（M4 / Prompt 6 · 版本化审批）
 *
 * - 审批点 ID 版本化：acp-publish-{publishTaskId}-r{revision}，CHANGES_REQUESTED 后修订重提 revision+1，
 *   旧审批点（r{N}）保留作审批历史链，不覆盖不删除。
 * - 发起门禁：仅 DRAFT 可发起发布审核；三件套门禁（runPublishGate）被拦截的内容禁止进入审批队列
 *   （拦截内容不得占用审批人力，fail-closed）。
 * - 自审隔离依据：requestedBy 记录审批发起人，decide 侧（API 层）依据其拦截发起人自审。
 * - 审批点审计（APPROVAL_REQUESTED）由 createApprovalCheckpoint 写入，此处不重复。
 */
import { ApprovalTriggerReason } from "@orrix/agent-os/event-contracts"
import { Prisma } from "@/generated/prisma-v3/client"
import { prisma } from "@/lib/prisma"
import { AppException } from "@/lib/server/exceptions"
import {
  ApprovalAlreadyDecidedError,
  ApprovalExpiredError,
  ApprovalNotFoundError,
  createApprovalCheckpoint,
  decideApprovalCheckpoint,
} from "../approval"
import { getPublishTask, runPublishGate } from "./publish-service"
import { notifyPublishReviewCreated } from "./notify-publish-review"

/** 发布审核审批点有效期：7 天（与 Brief 裁决审批对齐） */
export const PUBLISH_REVIEW_CHECKPOINT_EXPIRY_MS = 7 * 24 * 60 * 60 * 1000

/** 发布审核门禁当前生效的策略快照版本 */
export const PUBLISH_REVIEW_POLICY_SNAPSHOT_VERSION = "growth-content-factory-v1"

/** 审批点 ID 版本化：acp-publish-{publishTaskId}-r{revision}（审批历史链按 revision 保留） */
export function buildPublishCheckpointId(publishTaskId: string, revision: number): string {
  return `acp-publish-${publishTaskId}-r${revision}`
}

/**
 * 发起发布审核（targetKind=publish，版本化审批点）。
 * - 仅 DRAFT 可发起；READY（已批准）→ 409 PUBLISH_ALREADY_DECIDED，其余非 DRAFT → 409
 * - 三件套门禁被拦截 → 400 PUBLISH_GATE_BLOCKED（不建审批点，不占审批队列）
 * - 重提判定：当前 approvalCheckpointId 指向的审批点已终结（非 pending/auto-approved）→ revision+1
 *   换新审批点（r{N+1}），旧审批点保留作历史链；审批点缺失（被清理）→ 沿用当前 revision 补建
 */
export async function createPublishApproval(workspaceId: string, publishTaskId: string, actorId: string) {
  const task = await getPublishTask(workspaceId, publishTaskId)

  if (task.status !== "DRAFT") {
    throw new AppException(
      task.status === "READY" ? "PUBLISH_ALREADY_DECIDED" : "PUBLISH_REVIEW_NOT_ALLOWED",
      task.status === "READY"
        ? `PublishTask 已审批通过（READY），不可重复发起发布审核：${publishTaskId}`
        : `PublishTask 当前状态 ${task.status}，不可发起发布审核（仅 DRAFT 可发起）`,
      409,
    )
  }

  const gate = await runPublishGate(workspaceId, {
    caption: task.caption,
    hashtags: task.hashtags,
    contentAssetIds: task.contentAssetIds,
    coverAssetId: task.coverAssetId,
    scriptId: task.scriptId,
    campaignId: task.campaignId,
    // 创建入参落库的 BrandKit（门禁重跑解析链首选；缺失时回落 Script/Campaign）
    brandKitId: task.brandKitId,
  })

  if (gate.blocked) {
    throw new AppException(
      "PUBLISH_GATE_BLOCKED",
      `发布门禁拦截，禁止进入发布审核：${gate.failureReason?.message ?? ""}`,
      400,
      { failureReason: gate.failureReason, publishTaskId: task.id },
    )
  }

  const checkpointId = buildPublishCheckpointId(task.id, task.approvalRevision)
  const existingCheckpoint = await prismaCheckpointDecision(task.approvalCheckpointId)
  const needsNewRevision = existingCheckpoint !== null && existingCheckpoint !== "pending" && existingCheckpoint !== "auto-approved"
  const revision = needsNewRevision ? task.approvalRevision + 1 : task.approvalRevision
  const nextCheckpointId = needsNewRevision ? buildPublishCheckpointId(task.id, revision) : checkpointId

  const checkpoint = await createApprovalCheckpoint({
    checkpointId: nextCheckpointId,
    workspaceId,
    taskId: null,
    workflowRunId: null,
    proposalId: null,
    triggerReason: ApprovalTriggerReason.PUBLISH_REVIEW,
    riskLevel: "high",
    automationLevel: "L2",
    actionSummary: `内容工厂发布审核：${task.title}`,
    inputSnapshot: {
      targetKind: "publish",
      publishTaskId: task.id,
      revision,
    },
    checklist: gate.checklist,
    requestedBy: actorId,
    policySnapshotVersion: PUBLISH_REVIEW_POLICY_SNAPSHOT_VERSION,
    expiresAt: new Date(Date.now() + PUBLISH_REVIEW_CHECKPOINT_EXPIRY_MS),
    creator: actorId,
  })

  const updatedTask = await prisma.publishTask.update({
    where: { id: task.id },
    data: {
      approvalCheckpointId: nextCheckpointId,
      approvalRevision: revision,
      failureReason: Prisma.JsonNull,
      updatedBy: actorId,
    },
  })

  // M4 注入 6：审批创建 IM 通知（best-effort，复用 notification-channels 能力清单；fire-and-forget 不阻塞）
  void notifyPublishReviewCreated({
    workspaceId,
    publishTaskId: task.id,
    publishTaskTitle: task.title,
    checkpointId: nextCheckpointId,
    revision,
    requestedBy: actorId,
    checklist: gate.checklist,
  })

  return { task: updatedTask, checkpoint }
}

/** 查询审批点当前决策（不存在返回 null；供重提 revision 判定） */
async function prismaCheckpointDecision(checkpointId: string | null): Promise<string | null> {
  if (!checkpointId) return null
  const row = await prisma.approvalCheckpoint.findUnique({
    where: { checkpointId },
    select: { decision: true },
  })
  return row?.decision ?? null
}

/** 审批流异常 → AppException 统一映射（409 已决 / 409 过期；其余透传） */
function mapPublishApprovalError(err: unknown, publishTaskId: string): never {
  if (err instanceof ApprovalAlreadyDecidedError) {
    throw new AppException(
      "PUBLISH_ALREADY_DECIDED",
      `PublishTask 审批点已裁决，不可重复裁决：${publishTaskId}`,
      409,
    )
  }
  if (err instanceof ApprovalExpiredError) {
    throw new AppException(
      "PUBLISH_APPROVAL_EXPIRED",
      `PublishTask 发布审核审批点已过期：${publishTaskId}`,
      409,
    )
  }
  throw err
}

/** 落决一次；审批点缺失时按当前 revision 幂等补建后重试（ensure-then-decide） */
async function decideWithEnsure(
  workspaceId: string,
  publishTaskId: string,
  actorId: string,
  checkpointId: string,
  decision: "approved" | "rejected" | "changes_requested",
  reason?: string,
) {
  try {
    return await decideApprovalCheckpoint(checkpointId, decision, actorId, reason)
  } catch (err) {
    if (!(err instanceof ApprovalNotFoundError)) {
      mapPublishApprovalError(err, publishTaskId)
    }
    await createPublishApproval(workspaceId, publishTaskId, actorId)
    try {
      return await decideApprovalCheckpoint(checkpointId, decision, actorId, reason)
    } catch (retryErr) {
      mapPublishApprovalError(retryErr, publishTaskId)
    }
  }
}

/**
 * 人类对发布审核审批点落决（approved=放行 / rejected=撤销 / changes_requested=退回修订）。
 * - 复用通用 decideApprovalCheckpoint（注意参数顺序：checkpointId, decision, decidedBy）
 * - 落决后由 syncPublishDecisionByApproval 联动 PublishTask 状态（best-effort）：
 *   approved → READY / rejected → CANCELLED / changes_requested → DRAFT（revision 在下次重提时 +1）
 * - 审批流错误统一映射 AppException（409 已决 / 409 过期）
 * - ensure-then-decide：审批点缺失时幂等补建后重试落决
 * - 补偿兜底：同向落决成功后再调一次 applyPublishDecision（同向幂等），覆盖联动失败场景
 */
export async function decidePublishViaApproval(
  workspaceId: string,
  publishTaskId: string,
  actorId: string,
  decision: "approved" | "rejected" | "changes_requested",
  reason?: string,
) {
  const task = await getPublishTask(workspaceId, publishTaskId)
  const checkpointId = task.approvalCheckpointId ?? buildPublishCheckpointId(publishTaskId, task.approvalRevision)
  const checkpoint = await decideWithEnsure(
    workspaceId,
    publishTaskId,
    actorId,
    checkpointId,
    decision,
    reason,
  )

  if (checkpoint.decision === decision) {
    try {
      const { applyPublishDecision } = await import("./publish-service")
      await applyPublishDecision(workspaceId, publishTaskId, decision, actorId)
    } catch {
      // 并发同向裁决等冲突：同向幂等语义下视为成功
    }
  }

  return checkpoint
}

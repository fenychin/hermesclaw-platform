import { ApprovalTriggerReason } from "@orrix/agent-os/event-contracts"
import { AppException } from "@/lib/server/exceptions"
import {
  ApprovalAlreadyDecidedError,
  ApprovalExpiredError,
  ApprovalNotFoundError,
  createApprovalCheckpoint,
  decideApprovalCheckpoint,
} from "../approval"
import { applyBriefDecision, getBrief } from "./brief-service"

/** Brief 裁决审批点有效期：7 天（与 Skill 自学习草稿审批对齐） */
export const BRIEF_DECISION_CHECKPOINT_EXPIRY_MS = 7 * 24 * 60 * 60 * 1000

/** Brief 裁决门禁当前生效的策略快照版本 */
export const BRIEF_DECISION_POLICY_SNAPSHOT_VERSION = "growth-content-factory-v1"

/** 同一 Brief 幂等复用同一审批点：acp-brief-{briefId} */
export function buildBriefDecisionCheckpointId(briefId: string): string {
  return `acp-brief-${briefId}`
}

/**
 * Prompt 3 注入 4：为创意草案创建人工裁决审批点（targetKind=brief）。
 * - BRIEF_DECISION_REVIEW 不在 AI 自动审批白名单 → 必然 pending，等人类裁决
 * - checkpointId 固定为 acp-brief-{briefId}：同一 Brief 幂等复用同一审批点
 * - 仅 draft 可发起裁决；已裁决 Brief 拒绝重复创建（409）
 * - 审批点审计（APPROVAL_REQUESTED）由 createApprovalCheckpoint 写入，此处不重复
 */
export async function createBriefDecisionCheckpoint(
  workspaceId: string,
  briefId: string,
  actorId: string,
) {
  const brief = await getBrief(workspaceId, briefId)

  if (brief.status !== "draft") {
    throw new AppException(
      "BRIEF_ALREADY_DECIDED",
      `CreativeBrief 当前状态 ${brief.status}，无需再次发起裁决`,
      409,
    )
  }

  return createApprovalCheckpoint({
    checkpointId: buildBriefDecisionCheckpointId(briefId),
    workspaceId,
    taskId: null,
    workflowRunId: null,
    proposalId: null,
    triggerReason: ApprovalTriggerReason.BRIEF_DECISION_REVIEW,
    riskLevel: "medium",
    automationLevel: "L2",
    actionSummary: `内容工厂创意草案人工裁决：Brief #${brief.briefNo}（${brief.creativeAngle.slice(0, 60)}）`,
    inputSnapshot: {
      targetKind: "brief",
      briefId: brief.id,
      campaignId: brief.campaignId,
      briefNo: brief.briefNo,
    },
    policySnapshotVersion: BRIEF_DECISION_POLICY_SNAPSHOT_VERSION,
    expiresAt: new Date(Date.now() + BRIEF_DECISION_CHECKPOINT_EXPIRY_MS),
    creator: actorId,
  })
}

/** 审批流异常 → AppException 统一映射（409 已决 / 409 过期；其余透传） */
function mapApprovalDecisionError(err: unknown, briefId: string): never {
  if (err instanceof ApprovalAlreadyDecidedError) {
    throw new AppException(
      "BRIEF_ALREADY_DECIDED",
      `CreativeBrief 已裁决，不可重复裁决：${briefId}`,
      409,
    )
  }
  if (err instanceof ApprovalExpiredError) {
    throw new AppException(
      "BRIEF_APPROVAL_EXPIRED",
      `CreativeBrief 裁决审批点已过期：${briefId}`,
      409,
    )
  }
  throw err
}

/** 落决一次；审批点缺失时按 acp-brief-{briefId} 幂等补建后重试（ensure-then-decide） */
async function decideWithEnsure(
  workspaceId: string,
  briefId: string,
  actorId: string,
  checkpointId: string,
  decision: "approved" | "rejected",
  reason?: string,
) {
  try {
    return await decideApprovalCheckpoint(checkpointId, decision, actorId, reason)
  } catch (err) {
    if (!(err instanceof ApprovalNotFoundError)) {
      mapApprovalDecisionError(err, briefId)
    }
    await createBriefDecisionCheckpoint(workspaceId, briefId, actorId)
    try {
      return await decideApprovalCheckpoint(checkpointId, decision, actorId, reason)
    } catch (retryErr) {
      mapApprovalDecisionError(retryErr, briefId)
    }
  }
}

/**
 * 人类对 Brief 审批点落决（approved=保留 / rejected=驳回）。
 * - 复用通用 decideApprovalCheckpoint（注意参数顺序：checkpointId, decision, decidedBy）
 * - 落决后由 syncBriefDecisionByApproval 联动 Brief 状态（best-effort）
 * - 审批流错误统一映射 AppException（409 已决 / 409 过期）
 * - ensure-then-decide：审批点缺失时幂等补建后重试落决，支持生成后直接裁决的
 *   用户旅程，无需先显式发起门禁
 * - 补偿兜底：同向落决成功后再调一次 applyBriefDecision（同向幂等），覆盖联动失败场景
 */
export async function decideBriefViaApproval(
  workspaceId: string,
  briefId: string,
  actorId: string,
  decision: "approved" | "rejected",
  reason?: string,
) {
  await getBrief(workspaceId, briefId)
  const checkpointId = buildBriefDecisionCheckpointId(briefId)
  const checkpoint = await decideWithEnsure(
    workspaceId,
    briefId,
    actorId,
    checkpointId,
    decision,
    reason,
  )

  if (checkpoint.decision === decision) {
    try {
      await applyBriefDecision(workspaceId, briefId, decision)
    } catch {
      // 并发同向裁决等冲突：同向幂等语义下视为成功
    }
  }

  return checkpoint
}

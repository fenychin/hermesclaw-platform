/**
 * POST /api/skill-drafts/[id]/reject
 *
 * 子任务3 修复（v3.43.00-dev）：LearnedSkillDraft 审批 API - reject
 *
 * 用途：
 *   拒绝一条 LearnedSkillDraft，将其状态从 pending_review 改为 rejected。
 *   拒绝后保留为历史记录，不再激活（除非重新生成新 draft）。
 *
 * 治理依据：
 *   - AGENTS.md §6.4：approve/reject 必须校验 workspaceId 归属（403 Forbidden）
 *   - AGENTS.md §6.5：审批检查点生命周期与 AuditLog 强关联
 *
 * 安全设计：
 *   1. 强制校验 LearnedSkillDraft.workspaceId === ctx.workspaceId（跨 workspace 误拒 → 403）
 *   2. MEMBER 角色只能 reject 自己发起的 draft（比照 §6.5 跨人审批防御）
 *   3. 复用 decideApprovalCheckpoint 触发审批决策 + 审计留痕
 *   4. 幂等：已 rejected 的 draft 再次 reject 返回 200（不报错）
 *   5. 必填 rejectedReason（拒绝原因）
 */

import { withRBAC } from "@/lib/server/api-handler"
import type { RouteContext } from "@/lib/server/api-handler"
import { prisma } from "@/lib/prisma"
import { decideApprovalCheckpoint, ApprovalConfirmationRequiredError } from "@/lib/server/approval"
import { checkAutomationGate } from "@/lib/server/guardrail"
import { writeAuditLog } from "@/lib/server/audit"
import { AuditAction } from "@orrix/agent-os/event-contracts"
import { logger } from "@/lib/logger"

export const POST = withRBAC(async (request: any, ctx: any, routeContext: RouteContext<{ id: string }>) => {
  const { id } = await routeContext.params
  const body = await request.json().catch(() => ({}))
  // P0-1 修复：强制使用会话身份，忽略 body.rejectedBy，防止前端硬编码污染审计主体
  const rejectedBy = ctx.userId || "system"
  const rejectedReason = body.reason || body.rejectedReason || ""

  // 1. 拒绝原因必填
  if (!rejectedReason || rejectedReason.trim().length === 0) {
    return Response.json(
      { success: false, error: "拒绝原因（reason）必填" },
      { status: 400 },
    )
  }

  // 2. 查询 LearnedSkillDraft（强制 workspaceId 归属校验，§6.4）
  const draft = await prisma.learnedSkillDraft.findUnique({
    where: { skillDraftId: id },
  })

  if (!draft) {
    return Response.json(
      { success: false, error: "LearnedSkillDraft not found" },
      { status: 404 },
    )
  }

  // §6.4 workspaceId 归属校验：跨 workspace 误拒 → 403 Forbidden
  if (draft.workspaceId !== ctx.workspaceId) {
    logger.warn(
      `[skill-drafts/reject] 跨 workspace 误拒拦截：draft.workspaceId=${draft.workspaceId} ≠ ctx.workspaceId=${ctx.workspaceId}`,
      { skillDraftId: id, actor: ctx.userId },
    )
    return Response.json(
      { success: false, error: "Forbidden: LearnedSkillDraft 不属于当前 workspace" },
      { status: 403 },
    )
  }

  // 3. 幂等：已 rejected 的 draft 直接返回成功
  if (draft.status === "rejected") {
    return Response.json({
      success: true,
      data: { skillDraftId: id, status: "rejected", message: "draft 已被拒绝（幂等返回）" },
    })
  }

  // 4. 状态校验：已 approved 的 draft 不可再 reject（需先 rollback）
  if (draft.status === "approved") {
    return Response.json(
      { success: false, error: "draft 已审批通过，不可直接拒绝（需先回滚审批）" },
      { status: 409 },
    )
  }

  // 5. MEMBER 跨人审批防御（比照 §6.5）
  if (ctx.role !== "ADMIN" && ctx.role !== "OWNER") {
    const requestLog = await prisma.auditLog.findFirst({
      where: {
        action: AuditAction.APPROVAL_REQUESTED,
        targetId: draft.approvalCheckpointId || undefined,
        workspaceId: ctx.workspaceId,
      },
      select: { actor: true },
    })
    const requestedBy = requestLog?.actor || "system"
    if (requestedBy !== ctx.userId) {
      return Response.json(
        { success: false, error: "Forbidden: MEMBER 只能拒绝自己发起的 LearnedSkillDraft" },
        { status: 403 },
      )
    }
  }

  // 6. 调用 decideApprovalCheckpoint 触发审批决策 + 审计留痕
  const confirmed = body.confirm === true
  if (draft.approvalCheckpointId) {
    try {
      await decideApprovalCheckpoint(
        draft.approvalCheckpointId,
        "rejected",
        rejectedBy,
        rejectedReason,
        {
          runL3Gate: async (input) => {
            const gate = await checkAutomationGate(input);
            return gate.ok ? { ok: true } : { ok: false, response: gate.response };
          },
          writeAuditLog: async (input) => {
            await writeAuditLog(input)
          },
        },
        { confirmed },
      )
    } catch (err) {
      if (err instanceof ApprovalConfirmationRequiredError) {
        return err.response
      }
      logger.error(
        `[skill-drafts/reject] decideApprovalCheckpoint 失败`,
        { skillDraftId: id, approvalCheckpointId: draft.approvalCheckpointId, error: String(err) },
      )
    }
  }

  // 7. 更新 LearnedSkillDraft 状态
  const updated = await prisma.learnedSkillDraft.update({
    where: { skillDraftId: id },
    data: {
      status: "rejected",
      reviewedBy: rejectedBy,
      reviewedAt: new Date(),
      rejectedReason,
    },
  })

  // 8. 写审计日志（skill.draft.rejected）
  await writeAuditLog({
    actor: rejectedBy,
    action: "skill.draft.rejected",
    targetType: "learned_skill_draft",
    targetId: id,
    detail: `LearnedSkillDraft 被拒绝：${draft.trigger.slice(0, 60)} | 原因：${rejectedReason.slice(0, 100)}`,
    riskLevel: "medium",
    workspaceId: ctx.workspaceId,
    workflowRunId: draft.sourceWorkflowRunId || undefined,
  }).catch((err: unknown) => {
    logger.warn("[skill-drafts/reject] 审计日志写入失败", {
      skillDraftId: id,
      error: err instanceof Error ? err.message : String(err),
    })
  })

  logger.info(
    `[skill-drafts/reject] LearnedSkillDraft ${id} 被拒绝（rejectedBy: ${rejectedBy}）`,
  )

  return Response.json({
    success: true,
    data: {
      skillDraftId: updated.skillDraftId,
      status: updated.status,
      reviewedBy: updated.reviewedBy,
      reviewedAt: updated.reviewedAt,
      rejectedReason: updated.rejectedReason,
    },
  })
}, "MEMBER")

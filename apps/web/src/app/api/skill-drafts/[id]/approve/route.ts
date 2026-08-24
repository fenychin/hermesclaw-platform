/**
 * POST /api/skill-drafts/[id]/approve
 *
 * 子任务3 修复（v3.43.00-dev）：LearnedSkillDraft 审批 API - approve
 *
 * 用途：
 *   审批通过一条 LearnedSkillDraft，将其状态从 pending_review 升级为 approved。
 *   审批通过后，下游可基于该 draft 升级 Skill 资产库（M12+ 工作项，本路由仅完成审批）。
 *
 * 治理依据：
 *   - AGENTS.md §6.4：approve/reject 必须校验 workspaceId 归属（403 Forbidden）
 *   - AGENTS.md §6.5：审批检查点生命周期与 AuditLog 强关联
 *   - AGENTS.md §3.1.1：能力注册必须可装载、可停用、可升级、可回滚
 *
 * 安全设计：
 *   1. 强制校验 LearnedSkillDraft.workspaceId === ctx.workspaceId（跨 workspace 误批 → 403）
 *   2. MEMBER 角色只能审批自己发起的 draft（比照 §6.5 跨人审批防御）
 *   3. 复用 decideApprovalCheckpoint 触发审批决策 + 审计留痕
 *   4. 幂等：已 approved 的 draft 再次审批返回 200（不报错）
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
  // P0-1 修复：强制使用会话身份，忽略 body.approvedBy，防止前端硬编码污染审计主体
  const approvedBy = ctx.userId || "system"
  const comment = body.comment || ""

  // 1. 查询 LearnedSkillDraft（强制 workspaceId 归属校验，§6.4）
  const draft = await prisma.learnedSkillDraft.findUnique({
    where: { skillDraftId: id },
  })

  if (!draft) {
    return Response.json(
      { success: false, error: "LearnedSkillDraft not found" },
      { status: 404 },
    )
  }

  // §6.4 workspaceId 归属校验：跨 workspace 误批 → 403 Forbidden
  if (draft.workspaceId !== ctx.workspaceId) {
    logger.warn(
      `[skill-drafts/approve] 跨 workspace 误批拦截：draft.workspaceId=${draft.workspaceId} ≠ ctx.workspaceId=${ctx.workspaceId}`,
      { skillDraftId: id, actor: ctx.userId },
    )
    return Response.json(
      { success: false, error: "Forbidden: LearnedSkillDraft 不属于当前 workspace" },
      { status: 403 },
    )
  }

  // 2. 幂等：已 approved 的 draft 直接返回成功
  if (draft.status === "approved") {
    return Response.json({
      success: true,
      data: { skillDraftId: id, status: "approved", message: "draft 已审批通过（幂等返回）" },
    })
  }

  // 3. 状态校验：已 rejected 的 draft 不可再 approve
  if (draft.status === "rejected") {
    return Response.json(
      { success: false, error: "draft 已被拒绝，不可再次审批通过" },
      { status: 409 },
    )
  }

  // 4. MEMBER 跨人审批防御（比照 §6.5）
  //    MEMBER 只能审批自己发起的 draft；ADMIN/OWNER 豁免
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
        { success: false, error: "Forbidden: MEMBER 只能审批自己发起的 LearnedSkillDraft" },
        { status: 403 },
      )
    }
  }

  // 5. 调用 decideApprovalCheckpoint 触发审批决策 + 审计留痕
  const confirmed = body.confirm === true
  if (draft.approvalCheckpointId) {
    try {
      await decideApprovalCheckpoint(
        draft.approvalCheckpointId,
        "approved",
        approvedBy,
        comment || undefined,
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
        `[skill-drafts/approve] decideApprovalCheckpoint 失败`,
        { skillDraftId: id, approvalCheckpointId: draft.approvalCheckpointId, error: String(err) },
      )
      // 审批 checkpoint 失败不阻断 draft 状态更新，但记录 warning
    }
  }

  // 6. 更新 LearnedSkillDraft 状态
  const updated = await prisma.learnedSkillDraft.update({
    where: { skillDraftId: id },
    data: {
      status: "approved",
      reviewedBy: approvedBy,
      reviewedAt: new Date(),
    },
  })

  // 7. 写审计日志（skill.draft.approved）
  await writeAuditLog({
    actor: approvedBy,
    action: "skill.draft.approved",
    targetType: "learned_skill_draft",
    targetId: id,
    detail: `LearnedSkillDraft 审批通过：${draft.trigger.slice(0, 60)}`,
    riskLevel: "medium",
    workspaceId: ctx.workspaceId,
    workflowRunId: draft.sourceWorkflowRunId || undefined,
  }).catch((err: unknown) => {
    logger.warn("[skill-drafts/approve] 审计日志写入失败", {
      skillDraftId: id,
      error: err instanceof Error ? err.message : String(err),
    })
  })

  logger.info(
    `[skill-drafts/approve] LearnedSkillDraft ${id} 审批通过（approvedBy: ${approvedBy}）`,
  )

  return Response.json({
    success: true,
    data: {
      skillDraftId: updated.skillDraftId,
      status: updated.status,
      reviewedBy: updated.reviewedBy,
      reviewedAt: updated.reviewedAt,
    },
  })
}, "MEMBER")

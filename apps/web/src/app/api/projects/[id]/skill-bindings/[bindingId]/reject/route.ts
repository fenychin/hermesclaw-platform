/**
 * POST /api/projects/[id]/skill-bindings/[bindingId]/reject
 *
 * P0-1 修复（2026-07-13）：ProjectSkillBinding L4 审批拒绝 API。
 *
 * 安全设计：
 *   1. 强制校验 ProjectSkillBinding.workspaceId === ctx.workspaceId
 *   2. 拒绝原因必填
 *   3. 复用 decideApprovalCheckpoint 触发审批决策 + 审计留痕
 *   4. 幂等：已 rejected 的 binding 再次 reject 返回 200
 */
import { withRBAC, type RouteContext } from "@/lib/server/api-handler"
import { findProjectOrThrow } from "@/lib/server/project-helpers"
import { prisma } from "@/lib/prisma"
import { decideApprovalCheckpoint } from "@/lib/server/approval"
import { writeAuditLog } from "@/lib/server/audit"
import { AuditAction } from "@orrix/agent-os/event-contracts"
import { logger } from "@/lib/logger"

export const POST = withRBAC(
  async (
    request,
    ctx,
    routeContext: RouteContext<{ id: string; bindingId: string }>,
  ) => {
    try {
      const { id: projectId, bindingId } = await routeContext.params
      const project = await findProjectOrThrow(projectId, ctx, "MEMBER")
      if (project instanceof Response) return project

      const body = await request.json().catch(() => ({}))
      const rejectedBy = body.rejectedBy || ctx.userId || "system"
      const reason = body.reason || body.rejectedReason || ""

      // 拒绝原因必填
      if (!reason || reason.trim().length === 0) {
        return Response.json(
          { success: false, error: "拒绝原因（reason）必填" },
          { status: 400 },
        )
      }

      // P1-2 修复（2026-07-13）：findUnique 改 findFirst + deletedAt: null
      // P2 防御深度补强（第三波 2026-07-20）：SQL 层一次性过滤 projectId + workspaceId + deletedAt
      const binding = await prisma.projectSkillBinding.findFirst({
        where: {
          id: bindingId,
          projectId,
          workspaceId: ctx.workspaceId,
          deletedAt: null,
        },
      })
      if (!binding) {
        return Response.json(
          { success: false, error: "ProjectSkillBinding 不存在或已软删除或跨租户/跨项目" },
          { status: 404 },
        )
      }

      // 幂等
      if (binding.approvalStatus === "rejected") {
        return Response.json({
          success: true,
          data: { bindingId, status: "rejected", message: "binding 已被拒绝（幂等返回）" },
        })
      }
      if (binding.approvalStatus === "approved") {
        return Response.json(
          { success: false, error: "binding 已审批通过，不可直接拒绝（需先回滚审批）" },
          { status: 409 },
        )
      }

      if (binding.approvalCheckpointId) {
        try {
          await decideApprovalCheckpoint(
            binding.approvalCheckpointId,
            "rejected",
            rejectedBy,
            reason,
            {
              writeAuditLog: async (input) => {
                await writeAuditLog(input)
              },
            },
          )
        } catch (err) {
          logger.error(
            `[projects/skill-bindings/reject] decideApprovalCheckpoint 失败`,
            { bindingId, error: String(err) },
          )
        }
      }

      const updated = await prisma.projectSkillBinding.update({
        where: { id: bindingId },
        data: {
          approvalStatus: "rejected",
          approvedBy: rejectedBy,
        },
      })

      await writeAuditLog({
        actor: rejectedBy,
        action: AuditAction.PROJECT_SKILL_BINDING_REJECTED,
        targetType: "project_skill_binding",
        targetId: bindingId,
        detail: `L4 Project Skill 绑定被拒绝 (project: ${projectId}, skill: ${binding.skillId})，原因：${reason.slice(0, 100)}`,
        riskLevel: "high",
        workspaceId: ctx.workspaceId,
        contextSnapshot: {
          projectId,
          skillId: binding.skillId,
          checkpointId: binding.approvalCheckpointId,
          reason,
        },
      }).catch(() => {})

      return Response.json({
        success: true,
        data: {
          bindingId: updated.id,
          projectId: updated.projectId,
          skillId: updated.skillId,
          status: updated.approvalStatus,
        },
      })
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : String(err)
      logger.error("[projects/skill-bindings/reject] 异常", {
        error: errorMessage,
      })
      return Response.json(
        { success: false, error: errorMessage },
        { status: 500 },
      )
    }
  },
  "MEMBER",
)

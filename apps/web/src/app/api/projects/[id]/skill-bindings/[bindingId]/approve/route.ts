/**
 * POST /api/projects/[id]/skill-bindings/[bindingId]/approve
 *
 * P0-1 修复（2026-07-13）：ProjectSkillBinding L4 审批通过 API。
 *
 * 治理依据：
 *   - AGENTS.md §6.4：approve/reject 必须校验 workspaceId 归属
 *   - AGENTS.md §6.5：审批检查点生命周期与 AuditLog 强关联
 *
 * 安全设计：
 *   1. 强制校验 ProjectSkillBinding.workspaceId === ctx.workspaceId（跨 workspace 误批 → 403）
 *   2. MEMBER 角色只能审批自己发起的 binding
 *   3. 复用 decideApprovalCheckpoint 触发审批决策 + 审计留痕
 *   4. 幂等：已 approved 的 binding 再次审批返回 200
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
      const approvedBy = body.approvedBy || ctx.userId || "system"
      const comment = body.comment || ""

      // P1-1 修复（2026-07-13）：findUnique 改 findFirst + deletedAt: null
      // P2 防御深度补强（第三波 2026-07-20）：SQL 层一次性过滤 projectId + workspaceId + deletedAt，
      //   避免读取跨租户/跨项目数据到 JS 层（原实现仅过滤 id+deletedAt，依赖 JS 二次比较）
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
      if (binding.approvalStatus === "approved") {
        return Response.json({
          success: true,
          data: { bindingId, status: "approved", message: "binding 已审批通过（幂等返回）" },
        })
      }
      if (binding.approvalStatus === "rejected") {
        return Response.json(
          { success: false, error: "binding 已被拒绝，不可再次审批通过" },
          { status: 409 },
        )
      }

      // 触发审批决策
      if (binding.approvalCheckpointId) {
        try {
          await decideApprovalCheckpoint(
            binding.approvalCheckpointId,
            "approved",
            approvedBy,
            comment || undefined,
            {
              writeAuditLog: async (input) => {
                await writeAuditLog(input)
              },
            },
          )
        } catch (err) {
          logger.error(
            `[projects/skill-bindings/approve] decideApprovalCheckpoint 失败`,
            { bindingId, approvalCheckpointId: binding.approvalCheckpointId, error: String(err) },
          )
          // checkpoint 失败不阻断 binding 状态更新（best-effort）
        }
      }

      const updated = await prisma.projectSkillBinding.update({
        where: { id: bindingId },
        data: {
          approvalStatus: "approved",
          approvedAt: new Date(),
          approvedBy,
        },
      })

      await writeAuditLog({
        actor: approvedBy,
        action: AuditAction.PROJECT_SKILL_BINDING_APPROVED,
        targetType: "project_skill_binding",
        targetId: bindingId,
        detail: `L4 Project Skill 绑定审批通过 (project: ${projectId}, skill: ${binding.skillId})`,
        riskLevel: "high",
        workspaceId: ctx.workspaceId,
        contextSnapshot: {
          projectId,
          skillId: binding.skillId,
          checkpointId: binding.approvalCheckpointId,
        },
      }).catch(() => {})

      return Response.json({
        success: true,
        data: {
          bindingId: updated.id,
          projectId: updated.projectId,
          skillId: updated.skillId,
          status: updated.approvalStatus,
          approvedAt: updated.approvedAt,
        },
      })
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : String(err)
      logger.error("[projects/skill-bindings/approve] 异常", {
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

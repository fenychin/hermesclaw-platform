/**
 * POST /api/skills/sync
 * 从 OpenClaw Runtime（clawhub）拉取技能清单，物化进当前工作空间的 Skill 表。
 *
 * 打通原理：/brain/skills 页面与对话技能选择器（/api/skills/list）本就同源
 * （同一张 Skill 表），clawhub 技能一旦落库，两条链路无需任何前端改动即可见；
 * 对话挂载注入（chat-route-service P1 通道）按 skillMdContent 注入 SKILL.md 全文。
 *
 * 请求体（可选 JSON）：{ includeBundled?: boolean; includeDisabled?: boolean }
 *
 * 门禁：withRBAC('MEMBER') + Automation Gate L2 + AuditLog（与 skill.install 对齐）。
 */
import { successResponse, errorResponse } from "@/lib/api-utils"
import { withRBAC } from "@/lib/server/api-handler"
import type { WorkspaceContext } from "@/lib/workspace"
import { createAuditEntry, updateAuditEntry, actorFromSession } from "@/lib/server/audit"
import { checkAutomationGate } from "@/lib/server/guardrail"
import { syncClawhubSkillsToWorkspace } from "@/lib/server/clawhub-sync"
import { logger } from "@/lib/logger"

export const POST = withRBAC(async (request: Request, ctx: WorkspaceContext) => {
  const actor = await actorFromSession()
  const auditEntry = await createAuditEntry({
    actor, action: "skill.sync", targetType: "skill", targetId: "batch",
    detail: "从 OpenClaw Runtime 同步技能", riskLevel: "medium",
    workspaceId: ctx.workspaceId,
    automationLevel: "L2", triggeredBy: "user"
  })

  // 审批门禁 — 技能同步必须过自动化门禁
  const gate = await checkAutomationGate({
    automationLevel: 'L2',
    riskLevel: 'medium',
    confirmed: false,
    actionName: '同步技能',
  })
  if (!gate.ok) {
    await updateAuditEntry({ auditId: auditEntry.auditId, status: 'failed', detail: '审批门禁未通过' })
    return gate.response
  }

  try {
    let body: Record<string, unknown> = {}
    try {
      body = (await request.json()) as Record<string, unknown>
    } catch {
      body = {}
    }

    const result = await syncClawhubSkillsToWorkspace({
      workspaceId: ctx.workspaceId,
      includeBundled: typeof body.includeBundled === "boolean" ? body.includeBundled : undefined,
      includeDisabled: typeof body.includeDisabled === "boolean" ? body.includeDisabled : undefined,
    })

    const detail =
      `同步完成：扫描 ${result.total}，新增 ${result.created}，更新 ${result.updated}，` +
      `下线 ${result.deactivated}，冲突 ${result.conflict}，失败 ${result.failures.length}`
    await updateAuditEntry({ auditId: auditEntry.auditId, status: "success", detail })
    return successResponse(result)
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    logger.error("POST /api/skills/sync: 失败", { error: msg })
    await updateAuditEntry({ auditId: auditEntry.auditId, status: "failed", detail: msg })
    return errorResponse(`同步技能失败: ${msg}`)
  }
}, "MEMBER")

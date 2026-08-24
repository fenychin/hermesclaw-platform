import { prisma } from "@/lib/prisma"
import { withRBAC } from "@/lib/server/api-handler"
import { successResponse, errorResponse } from "@/lib/api-utils"
import { createAuditEntry, updateAuditEntry } from "@/lib/server/audit"
import { AuditAction } from "@orrix/agent-os/event-contracts"
import crypto from "crypto"

// P2-3：确认 token 统一从 env 读取，缺失则返回空字符串（拒绝所有高危变更）
// 部署时必须配置 AUTOMATION_L3_CONFIRM_TOKEN / AUTOMATION_L4_CONFIRM_TOKEN 环境变量
const L4_CONFIRM_TOKEN = process.env["AUTOMATION_L4_CONFIRM_TOKEN"] ?? ""
const L3_CONFIRM_TOKEN = process.env["AUTOMATION_L3_CONFIRM_TOKEN"] ?? ""

export const GET = withRBAC(async (request: any, ctx: any) => {
  try {
    const workspace = await prisma.workspace.findUnique({ where: { id: ctx.workspaceId }, select: { automationLevel: true } })
    // P2-3：返回 L3/L4 确认短语提示（从 env 读取，前端不再硬编码 token）
    // 仅 OWNER 能看到真实提示短语，其他角色返回 null（前端无法构造有效请求）
    const canSeeHint = ctx.role === "OWNER"
    return successResponse({
      workspaceId: ctx.workspaceId,
      automationLevel: workspace?.automationLevel || "L2",
      confirmTokenHints: canSeeHint
        ? {
            L3: L3_CONFIRM_TOKEN,
            L4: L4_CONFIRM_TOKEN,
          }
        : null,
    })
  } catch { return errorResponse("获取配置失败", 500) }
}, "VIEWER")

export const PATCH = withRBAC(async (request: any, ctx: any) => {
  let auditId: string | undefined = undefined
  try {
    const { level, confirmToken } = await request.json()
    if (!["L1", "L2", "L3", "L4"].includes(level)) return errorResponse("非法的自动化等级参数", 400)
    // P2-3：token 未配置时拒绝高危变更（env 缺失保护）
    if (level === "L4") {
      if (!L4_CONFIRM_TOKEN) return Response.json({ success: false, error: "L4_TOKEN_NOT_CONFIGURED", message: "服务端未配置 AUTOMATION_L4_CONFIRM_TOKEN，L4 变更被禁用" }, { status: 503 })
      if (confirmToken !== L4_CONFIRM_TOKEN) return Response.json({ success: false, error: "L4_TOKEN_INVALID", message: "设置全自动需要输入正确的安全确认标识" }, { status: 400 })
    }
    if (level === "L3") {
      if (!L3_CONFIRM_TOKEN) return Response.json({ success: false, error: "L3_TOKEN_NOT_CONFIGURED", message: "服务端未配置 AUTOMATION_L3_CONFIRM_TOKEN，L3 变更被禁用" }, { status: 503 })
      if (confirmToken !== L3_CONFIRM_TOKEN) return Response.json({ success: false, error: "L3_TOKEN_INVALID", message: "启用监督自动需要后端确认令牌", requiresConfirmation: true }, { status: 400 })
    }
    
    const prev = await prisma.workspace.findUnique({ where: { id: ctx.workspaceId }, select: { automationLevel: true } })
    // actor 回退为 "system"，避免 userId 缺失时审计日志冒充 OWNER
    const activeActor = ctx.userId || "system"

    // 1. 预记录审计条目（§6.2 automation.level.change 必须留痕）
    const auditResult = await createAuditEntry({
      actor: activeActor,
      action: AuditAction.AUTOMATION_LEVEL_CHANGE,
      targetType: "workspace",
      targetId: ctx.workspaceId,
      riskLevel: level === "L4" || level === "L3" ? "high" : "medium",
      workspaceId: ctx.workspaceId,
      contextSnapshot: {
        previousLevel: prev?.automationLevel || "L2",
        proposedLevel: level,
        confirmTokenSignature: confirmToken ? crypto.createHash('sha256').update(confirmToken).digest('hex') : null
      }
    })
    auditId = auditResult.auditId

    const updated = await prisma.workspace.update({ where: { id: ctx.workspaceId }, data: { automationLevel: level } })

    // 2. 更新审计状态为成功
    await updateAuditEntry({
      auditId,
      status: "success",
      detail: `更新自动化等级: ${prev?.automationLevel || "L2"} → ${level}`
    })

    return successResponse({ workspaceId: ctx.workspaceId, automationLevel: updated.automationLevel })
  } catch (error) {
    if (auditId) {
      await updateAuditEntry({
        auditId,
        status: "failed",
        detail: error instanceof Error ? error.message : "修改自动化等级失败"
      })
    }
    return errorResponse(error instanceof Error ? error.message : "修改自动化等级失败", 500)
  }
}, "OWNER")

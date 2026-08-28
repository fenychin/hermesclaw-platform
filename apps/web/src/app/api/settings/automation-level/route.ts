import { prisma } from "@/lib/prisma"
import { withRBAC } from "@/lib/server/api-handler"
import { successResponse, errorResponse } from "@/lib/api-utils"
import { createAuditEntry, updateAuditEntry } from "@/lib/server/audit"
import { AuditAction } from "@orrix/agent-os/event-contracts"
import crypto from "crypto"

// P2 自助配置改造：确认短语哈希由 OWNER 通过 POST 设置并存储于 Workspace 表，
// 不再依赖部署环境变量（原 AUTOMATION_L3/L4_CONFIRM_TOKEN）。
// 安全模型与 env 方案等价：服务端仅存 sha256 哈希、不回显明文；升级等级时用同哈希比对，
// 杜绝客户端伪造与"照抄回显"退化。未配置短语时 L3/L4 变更被拒绝（503），提示用户自助设置。

const sha256 = (value: string) => crypto.createHash("sha256").update(value).digest("hex")

const CONFIRM_LEVELS = ["L3", "L4"] as const
const hashFieldForLevel = (level: string): "automationL4ConfirmTokenHash" | "automationL3ConfirmTokenHash" =>
  level === "L4" ? "automationL4ConfirmTokenHash" : "automationL3ConfirmTokenHash"

const notConfiguredResponse = (level: string) =>
  Response.json(
    { success: false, error: `${level}_TOKEN_NOT_CONFIGURED`, message: `尚未设置 ${level} 确认短语，请先在工作空间设置页自助配置` },
    { status: 503 },
  )

const invalidTokenResponse = (level: string) =>
  Response.json(
    { success: false, error: `${level}_TOKEN_INVALID`, message: `启用${level === "L4" ? "全自动" : "监督自动"}需要输入正确的安全确认短语`, requiresConfirmation: true },
    { status: 400 },
  )

export const GET = withRBAC(async (request, ctx) => {
  try {
    const workspace = await prisma.workspace.findUnique({
      where: { id: ctx.workspaceId },
      select: { automationLevel: true, automationL3ConfirmTokenHash: true, automationL4ConfirmTokenHash: true },
    })
    // P0 安全修复：GET 不再向任何角色下发令牌明文（原 confirmTokenHints 会把真实短语回显在 UI，
    // 使"秘密比对"退化为"照抄回显"），仅返回是否已配置的布尔状态供前端给出可操作提示。
    // 布尔状态非敏感，对所有可见角色一致；短语比对唯一发生在 PATCH 服务端。
    return successResponse({
      workspaceId: ctx.workspaceId,
      automationLevel: workspace?.automationLevel || "L2",
      confirmTokenConfigured: {
        L3: Boolean(workspace?.automationL3ConfirmTokenHash),
        L4: Boolean(workspace?.automationL4ConfirmTokenHash),
      },
    })
  } catch { return errorResponse("获取配置失败", 500) }
}, "VIEWER")

// P2 自助配置改造：OWNER 设置/更新确认短语（仅存 sha256 哈希到 Workspace 表）
export const POST = withRBAC(async (request, ctx) => {
  try {
    const { level, token } = await request.json()
    if (!CONFIRM_LEVELS.includes(level)) return errorResponse("非法的自动化等级参数", 400)
    if (typeof token !== "string" || token.trim().length < 8) return errorResponse("确认短语至少需要 8 个字符", 400)

    const field = hashFieldForLevel(level)
    await prisma.workspace.update({
      where: { id: ctx.workspaceId },
      data: { [field]: sha256(token.trim()) },
    })

    const auditResult = await createAuditEntry({
      actor: ctx.userId || "system",
      action: AuditAction.AUTOMATION_LEVEL_CHANGE,
      targetType: "workspace",
      targetId: ctx.workspaceId,
      riskLevel: "medium",
      workspaceId: ctx.workspaceId,
      contextSnapshot: {
        event: "confirm_token_set",
        level,
        confirmTokenSetBy: ctx.userId || "system",
      },
    })
    await updateAuditEntry({ auditId: auditResult.auditId, status: "success", detail: `设置 ${level} 确认短语` })

    return successResponse({ success: true, level, configured: true })
  } catch (error) {
    return errorResponse(error instanceof Error ? error.message : "设置确认短语失败", 500)
  }
}, "OWNER")

export const PATCH = withRBAC(async (request, ctx) => {
  let auditId: string | undefined = undefined
  try {
    const { level, confirmToken } = await request.json()
    if (!["L1", "L2", "L3", "L4"].includes(level)) return errorResponse("非法的自动化等级参数", 400)

    const workspace = await prisma.workspace.findUnique({
      where: { id: ctx.workspaceId },
      select: { automationLevel: true, automationL3ConfirmTokenHash: true, automationL4ConfirmTokenHash: true },
    })

    // L3/L4 为敏感等级，需比对确认短语哈希（fail-closed：未配置或缺 token 均拒绝）
    if (level === "L4") {
      if (!workspace?.automationL4ConfirmTokenHash) return notConfiguredResponse("L4")
      if (typeof confirmToken !== "string" || !confirmToken || sha256(confirmToken.trim()) !== workspace.automationL4ConfirmTokenHash)
        return invalidTokenResponse("L4")
    }
    if (level === "L3") {
      if (!workspace?.automationL3ConfirmTokenHash) return notConfiguredResponse("L3")
      if (typeof confirmToken !== "string" || !confirmToken || sha256(confirmToken.trim()) !== workspace.automationL3ConfirmTokenHash)
        return invalidTokenResponse("L3")
    }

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
        previousLevel: workspace?.automationLevel || "L2",
        proposedLevel: level,
        confirmTokenSignature: typeof confirmToken === "string" && confirmToken ? sha256(confirmToken.trim()) : null
      }
    })
    auditId = auditResult.auditId

    const updated = await prisma.workspace.update({ where: { id: ctx.workspaceId }, data: { automationLevel: level } })

    // 2. 更新审计状态为成功
    await updateAuditEntry({
      auditId,
      status: "success",
      detail: `更新自动化等级: ${workspace?.automationLevel || "L2"} → ${level}`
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

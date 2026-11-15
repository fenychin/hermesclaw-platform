/**
 * POST /api/plugins/dev-marketplace/install
 * 安装/更新 dev 市场插件（技能型注入，Skill EXTERNAL + category=external:dev-<id>）。
 *
 * 更新语义：磁盘 manifest.version > 已装版本时，更新既有 Skill（version/description/
 * skillMdContent 同步刷新，保留 Agent 绑定）；幂等：同版本重装直接返回。
 *
 * 请求体：{ id: string, confirm?: boolean }（L2 门禁，UI 安装/更新按钮 confirm=true）
 */
import { ApiResponse } from "@/lib/server/api-response"
import { withRBAC } from "@/lib/server/api-handler"
import type { WorkspaceContext } from "@/lib/workspace"
import { createAuditEntry, updateAuditEntry, actorFromSession } from "@/lib/server/audit"
import { checkAutomationGate } from "@/lib/server/guardrail"
import { listDevMarketplace, installDevPlugin } from "@/lib/server/dev-marketplace"

export const POST = withRBAC(async (request: Request, ctx: WorkspaceContext) => {
  const actor = await actorFromSession()
  let id = ""
  try {
    const body = await request.json()
    id = String(body?.id || "")
    if (!id) return ApiResponse.error("缺少插件 id", 400)

    // 先读清单供门禁/审计文案（不合法时 installDevPlugin 内部会再校验）
    const entries = await listDevMarketplace(ctx.workspaceId)
    const entry = entries.find((e) => e.manifest.id === id)
    const displayName = entry?.manifest.name ?? id

    // L2 自动化门禁（UI 安装/更新点击后 confirm=true 才执行）
    const gate = await checkAutomationGate({
      automationLevel: "L2",
      riskLevel: "medium",
      confirmed: body?.confirm === true,
      actionName: `${entry?.upgradable ? "更新" : "安装"} dev 插件: ${displayName}`,
    })
    if (!gate.ok) return gate.response

    const auditEntry = await createAuditEntry({
      actor,
      action: "plugin.dev.install",
      targetType: "skill",
      targetId: id,
      detail: `${entry?.upgradable ? "更新" : "安装"} dev 市场插件: ${displayName} (v${entry?.manifest.version ?? "?"})`,
      riskLevel: "medium",
      workspaceId: ctx.workspaceId,
      automationLevel: "L2",
      triggeredBy: "user",
    })

    const result = await installDevPlugin(id, ctx.workspaceId)
    await updateAuditEntry({
      auditId: auditEntry.auditId,
      status: "success",
      detail: `dev 插件${result.updated ? "更新" : "安装"}成功: ${displayName} v${result.version} → skill ${result.skillId}`,
    })
    return ApiResponse.ok(result)
  } catch (error) {
    return ApiResponse.error(error instanceof Error ? error.message : `安装 dev 插件失败: ${id}`, 400)
  }
}, "MEMBER")

/**
 * GET  /api/plugins/dev-marketplace          — 本地 dev 市场插件列表（含安装状态与版本对比）
 * DELETE /api/plugins/dev-marketplace?id=    — 卸载 dev 插件（软删 Skill，绑定守卫同既有口径）
 *
 * 本地 dev 市场复刻 ZCode plugin-creator 的「本地 dev 市场」环节：
 * 插件源 = <repo>/plugins-dev/<id>/（plugin.json + SKILL.md），安装真源与外部插件
 * 同口径（Skill EXTERNAL + category=external:dev-<id>）。
 */
import { ApiResponse } from "@/lib/server/api-response"
import { withRBAC } from "@/lib/server/api-handler"
import type { WorkspaceContext } from "@/lib/workspace"
import { actorFromSession, createAuditEntry, updateAuditEntry } from "@/lib/server/audit"
import { listDevMarketplace, uninstallDevPlugin } from "@/lib/server/dev-marketplace"

export const GET = withRBAC(async (_request: Request, ctx: WorkspaceContext) => {
  try {
    const plugins = await listDevMarketplace(ctx.workspaceId)
    return ApiResponse.ok({ plugins, total: plugins.length })
  } catch (error) {
    return ApiResponse.error(error instanceof Error ? error.message : "dev 市场列表获取失败", 500)
  }
}, "VIEWER")

export const DELETE = withRBAC(async (request: Request, ctx: WorkspaceContext) => {
  const actor = await actorFromSession()
  const id = new URL(request.url).searchParams.get("id") ?? ""
  if (!id) return ApiResponse.error("缺少插件 id", 400)
  try {
    const auditEntry = await createAuditEntry({
      actor,
      action: "plugin.dev.uninstall",
      targetType: "skill",
      targetId: id,
      detail: `卸载 dev 市场插件: ${id}`,
      riskLevel: "medium",
      workspaceId: ctx.workspaceId,
      triggeredBy: "user",
    })
    const result = await uninstallDevPlugin(id, ctx.workspaceId)
    await updateAuditEntry({
      auditId: auditEntry.auditId,
      status: "success",
      detail: `dev 插件卸载成功: ${id} → skill ${result.skillId}（软删，可重装复活）`,
    })
    return ApiResponse.ok(result)
  } catch (error) {
    return ApiResponse.error(error instanceof Error ? error.message : `卸载 dev 插件失败: ${id}`, 400)
  }
}, "MEMBER")

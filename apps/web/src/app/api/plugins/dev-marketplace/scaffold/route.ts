/**
 * POST /api/plugins/dev-marketplace/scaffold
 * 插件创建器脚手架：在 plugins-dev/<id>/ 生成 plugin.json + SKILL.md 模板。
 *
 * 复刻 ZCode plugin-creator 的「开发」环节：agent/用户给出 id/名称/描述/能力清单，
 * 服务端落盘骨架，后续走「校验 → 安装 → 试用 → 更新」闭环。
 *
 * 请求体：{ id, name, description, category?, icon?, author?, capabilities? }
 */
import { ApiResponse } from "@/lib/server/api-response"
import { withRBAC } from "@/lib/server/api-handler"
import type { WorkspaceContext } from "@/lib/workspace"
import { createAuditEntry, updateAuditEntry, actorFromSession } from "@/lib/server/audit"
import { scaffoldDevPlugin, validateDevPlugin } from "@/lib/server/dev-marketplace"

export const POST = withRBAC(async (request: Request, ctx: WorkspaceContext) => {
  const actor = await actorFromSession()
  let id = ""
  try {
    const body = await request.json()
    id = String(body?.id || "")
    if (!id) return ApiResponse.error("缺少插件 id", 400)

    const auditEntry = await createAuditEntry({
      actor,
      action: "plugin.dev.scaffold",
      targetType: "skill",
      targetId: id,
      detail: `脚手架生成 dev 插件: ${String(body?.name || id)}`,
      riskLevel: "low",
      workspaceId: ctx.workspaceId,
      triggeredBy: "user",
    })

    const result = scaffoldDevPlugin({
      id,
      name: String(body?.name || ""),
      description: String(body?.description || ""),
      category: body?.category ? String(body.category) : undefined,
      icon: body?.icon ? String(body.icon) : undefined,
      author: body?.author ? String(body.author) : undefined,
      capabilities: Array.isArray(body?.capabilities) ? body.capabilities.map(String) : undefined,
    })

    // 生成后立即自检（新插件应一次通过）
    const report = validateDevPlugin(result.pluginId)

    await updateAuditEntry({
      auditId: auditEntry.auditId,
      status: "success",
      detail: `脚手架生成成功: plugins-dev/${result.pluginId}/（${result.files.join(", ")}），自检 ${report.valid ? "通过" : "未通过"}`,
    })
    return ApiResponse.ok({ ...result, report })
  } catch (error) {
    return ApiResponse.error(error instanceof Error ? error.message : `脚手架生成失败: ${id}`, 400)
  }
}, "MEMBER")

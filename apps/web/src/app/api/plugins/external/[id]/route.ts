/**
 * GET /api/plugins/external/[id]
 * 单个外部技能详情（中文介绍 + 能力清单 + 已安装状态），供详情页渲染。
 *
 * DELETE /api/plugins/external/[id]
 * 卸载外部技能：软删除对应 Skill（status=inactive）。
 * 若技能仍被 Agent 绑定，deleteSkillRecord 拒绝（与产品既有守卫一致）。
 */
import { ApiResponse } from "@/lib/server/api-response";
import { withRBAC } from "@/lib/server/api-handler";
import type { WorkspaceContext } from "@/lib/workspace";
import { createAuditEntry, updateAuditEntry, actorFromSession } from "@/lib/server/audit";
import {
  getExternalPlugin,
  isExternalInstalled,
  uninstallExternalPlugin,
  classifyPluginTrust,
} from "@/lib/server/external-plugin-adapter";

/** 从 ctx 或 URL 解析动态路由 id（withRBAC 包装下 params 可能是 Promise） */
async function resolveId(request: Request, ctx: WorkspaceContext): Promise<string> {
  const params = (ctx as unknown as { params?: Promise<{ id: string }> | { id: string } }).params;
  const resolved = params instanceof Promise ? await params : params;
  return resolved?.id ?? new URL(request.url).pathname.split("/").filter(Boolean).pop() ?? "";
}

export const GET = withRBAC(
  async (request: Request, ctx: WorkspaceContext) => {
    try {
      const id = await resolveId(request, ctx);
      const plugin = await getExternalPlugin(id);
      if (!plugin) return ApiResponse.error(`外部技能不存在: ${id}`, 404);
      const { installed, skillId } = await isExternalInstalled(id, ctx.workspaceId);
      return ApiResponse.ok({
        plugin: { ...plugin, installed, skillId: skillId ?? null, trust: await classifyPluginTrust(id) },
      });
    } catch (error) {
      return ApiResponse.error(error instanceof Error ? error.message : "未知错误", 500);
    }
  },
  "VIEWER"
);

export const DELETE = withRBAC(
  async (request: Request, ctx: WorkspaceContext) => {
    const actor = await actorFromSession();
    try {
      const id = await resolveId(request, ctx);
      const plugin = await getExternalPlugin(id);
      if (!plugin) return ApiResponse.error(`外部技能不存在: ${id}`, 404);

      const auditEntry = await createAuditEntry({
        actor,
        action: "plugin.external.uninstall",
        targetType: "skill",
        targetId: id,
        detail: `卸载外部技能: ${plugin.name}`,
        riskLevel: "low",
        workspaceId: ctx.workspaceId,
        automationLevel: "L2",
        triggeredBy: "user",
      });

      const result = await uninstallExternalPlugin(id, ctx.workspaceId);
      await updateAuditEntry({
        auditId: auditEntry.auditId,
        status: "success",
        detail: `外部技能已卸载: ${plugin.name}`,
      });
      return ApiResponse.ok(result);
    } catch (error) {
      const msg = error instanceof Error ? error.message : "卸载外部技能失败";
      // 技能被引用 → 409 冲突；未安装 → 404
      const status = /正在被|解除绑定/.test(msg) ? 409 : /未安装/.test(msg) ? 404 : 500;
      return ApiResponse.error(msg, status);
    }
  },
  "MEMBER"
);

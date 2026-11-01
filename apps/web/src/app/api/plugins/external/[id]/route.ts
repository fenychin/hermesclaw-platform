/**
 * GET /api/plugins/external/[id]
 * 单个外部插件详情（中文介绍 + 能力清单 + 已安装状态），供详情页渲染。
 *
 * DELETE /api/plugins/external/[id]
 * 卸载外部插件：软删除对应 Skill（status=inactive）。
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
import { getDevPluginDetail, uninstallDevPlugin } from "@/lib/server/dev-marketplace";

/** 从 ctx 或 URL 解析动态路由 id（withRBAC 包装下 params 可能是 Promise） */
async function resolveId(request: Request, ctx: WorkspaceContext): Promise<string> {
  const params = (ctx as unknown as { params?: Promise<{ id: string }> | { id: string } }).params;
  const resolved = params instanceof Promise ? await params : params;
  const raw = resolved?.id ?? new URL(request.url).pathname.split("/").filter(Boolean).pop() ?? "";
  // Next 动态路由参数保留 URL 编码（如 dev%3Aplugin-creator），统一解码后匹配
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

export const GET = withRBAC(
  async (request: Request, ctx: WorkspaceContext) => {
    try {
      const id = await resolveId(request, ctx);
      // dev: 前缀 → 本地 dev 市场插件详情（虚拟 id 与列表路由 dev:<pluginId> 对齐）
      if (id.startsWith("dev:")) {
        const detail = await getDevPluginDetail(ctx.workspaceId, id.slice(4));
        if (!detail) return ApiResponse.error(`dev 插件不存在: ${id}`, 404);
        return ApiResponse.ok({
          plugin: {
            id: detail.id,
            name: detail.manifest.name,
            description: detail.manifest.description,
            introZh: detail.manifest.description,
            capabilities: detail.manifest.capabilities,
            repo: detail.sourceDir,
            repoUrl: "",
            stars: 0,
            category: detail.manifest.category,
            tags: [detail.manifest.category],
            icon: detail.manifest.icon,
            installed: detail.installed,
            skillId: detail.skillId,
            version: detail.manifest.version,
            author: detail.manifest.author,
            sourceDir: detail.sourceDir,
            upgradable: detail.upgradable,
            installedVersion: detail.installedVersion,
            trust: {
              trust: "trusted" as const,
              curated: true,
              label: "本地 dev 市场",
              hint: "该插件来自仓库本地 dev 市场（plugins-dev/），安装前已通过清单与 SKILL.md 一致性校验。",
            },
          },
        });
      }
      const plugin = await getExternalPlugin(id);
      if (!plugin) return ApiResponse.error(`外部插件不存在: ${id}`, 404);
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
      // dev: 前缀 → 走本地 dev 市场卸载（软删，守卫同款）
      if (id.startsWith("dev:")) {
        const devId = id.slice(4);
        const detail = await getDevPluginDetail(ctx.workspaceId, devId);
        if (!detail) return ApiResponse.error(`dev 插件不存在: ${id}`, 404);
        const auditEntry = await createAuditEntry({
          actor,
          action: "plugin.dev.uninstall",
          targetType: "skill",
          targetId: devId,
          detail: `卸载 dev 市场插件: ${detail.manifest.name}`,
          riskLevel: "low",
          workspaceId: ctx.workspaceId,
          triggeredBy: "user",
        });
        const devResult = await uninstallDevPlugin(devId, ctx.workspaceId);
        await updateAuditEntry({
          auditId: auditEntry.auditId,
          status: "success",
          detail: `dev 插件已卸载: ${detail.manifest.name}`,
        });
        return ApiResponse.ok(devResult);
      }
      const plugin = await getExternalPlugin(id);
      if (!plugin) return ApiResponse.error(`外部插件不存在: ${id}`, 404);

      const auditEntry = await createAuditEntry({
        actor,
        action: "plugin.external.uninstall",
        targetType: "skill",
        targetId: id,
        detail: `卸载外部插件: ${plugin.name}`,
        riskLevel: "low",
        workspaceId: ctx.workspaceId,
        automationLevel: "L2",
        triggeredBy: "user",
      });

      const result = await uninstallExternalPlugin(id, ctx.workspaceId);
      await updateAuditEntry({
        auditId: auditEntry.auditId,
        status: "success",
        detail: `外部插件已卸载: ${plugin.name}`,
      });
      return ApiResponse.ok(result);
    } catch (error) {
      const msg = error instanceof Error ? error.message : "卸载外部插件失败";
      // 技能被引用 → 409 冲突；未安装 → 404
      const status = /正在被|解除绑定/.test(msg) ? 409 : /未安装/.test(msg) ? 404 : 500;
      return ApiResponse.error(msg, status);
    }
  },
  "MEMBER"
);

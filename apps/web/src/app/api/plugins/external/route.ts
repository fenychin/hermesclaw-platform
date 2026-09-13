/**
 * GET /api/plugins/external
 * 外部技能市场列表（GitHub agent-plugins 精选，静态清单）。
 * 返回每个技能的完整信息 + 当前工作空间已安装状态（Skill 表 source=EXTERNAL 为真源）。
 */
import { ApiResponse } from "@/lib/server/api-response";
import { withRBAC } from "@/lib/server/api-handler";
import type { WorkspaceContext } from "@/lib/workspace";
import {
  listExternalPlugins,
  listInstalledExternal,
  classifyPluginTrust,
} from "@/lib/server/external-plugin-adapter";

/** 社区技能（gh-*）无精选中文介绍，从 pluginId 派生一个可读名称用于菜单展示 */
function prettyCommunityName(pluginId: string): string {
  return pluginId
    .replace(/^gh-/, "")
    .split("-")
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
}

export const GET = withRBAC(async (_request: Request, ctx: WorkspaceContext) => {
  try {
    const plugins = await listExternalPlugins();
    const curatedIds = new Set(plugins.map((p) => p.id));
    const installed = await listInstalledExternal(ctx.workspaceId);
    const installedByPluginId = new Map(installed.map((i) => [i.pluginId, i]));

    // 精选清单技能（含已安装/未安装，trusted 已人工打磨中文介绍）
    const curatedList = await Promise.all(
      plugins.map(async (p) => ({
        ...p,
        installed: installedByPluginId.has(p.id),
        skillId: installedByPluginId.get(p.id)?.skillId ?? null,
        trust: await classifyPluginTrust(p.id),
      }))
    );

    // 社区技能（GitHub 直通安装，pluginId=gh-*，不在精选清单）→ 合并进列表供对话框挂载
    // 无精选中文介绍，名称由 pluginId 派生，未经人工安全核验（trust=community）
    const communityInstalled = installed.filter((i) => !curatedIds.has(i.pluginId));
    const communityList = await Promise.all(
      communityInstalled.map(async (m) => ({
        id: m.pluginId,
        name: prettyCommunityName(m.pluginId),
        description: m.description,
        repo: m.pluginId,
        repoUrl: "",
        stars: 0,
        category: "tools",
        tags: [],
        icon: "🧩",
        installed: true,
        skillId: m.skillId,
        trust: await classifyPluginTrust(m.pluginId),
      }))
    );

    return ApiResponse.ok({
      plugins: [...curatedList, ...communityList],
      installedCount: installed.length,
    });
  } catch (error) {
    return ApiResponse.error(error instanceof Error ? error.message : "未知错误", 500);
  }
}, "VIEWER");

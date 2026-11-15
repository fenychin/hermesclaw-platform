/**
 * GET /api/plugins/external
 * 外部插件市场列表（GitHub agent-plugins 精选，静态清单）。
 * 返回每个插件的完整信息 + 当前工作空间已安装状态（Skill 表 source=EXTERNAL 为真源）。
 */
import { ApiResponse } from "@/lib/server/api-response";
import { withRBAC } from "@/lib/server/api-handler";
import type { WorkspaceContext } from "@/lib/workspace";
import { prisma } from "@/lib/prisma";
import {
  listExternalPlugins,
  listInstalledExternal,
  classifyPluginTrust,
} from "@/lib/server/external-plugin-adapter";
import { listDevMarketplace } from "@/lib/server/dev-marketplace";
import CLAWHUB_SKILL_META, { fallbackSkillIcon } from "@/data/clawhub-skill-meta";
import { CLAWHUB_CATEGORY_PREFIX } from "@/lib/server/clawhub-sync";

/** 社区插件（gh-*）无精选中文介绍，从 pluginId 派生一个可读名称用于菜单展示 */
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

    // 精选清单插件（含已安装/未安装，trusted 已人工打磨中文介绍）
    const curatedList = await Promise.all(
      plugins.map(async (p) => ({
        ...p,
        installed: installedByPluginId.has(p.id),
        skillId: installedByPluginId.get(p.id)?.skillId ?? null,
        trust: await classifyPluginTrust(p.id),
      }))
    );

    // 社区插件（GitHub 直通安装，pluginId=gh-*，不在精选清单）→ 合并进列表供对话框挂载
    // 无精选中文介绍，名称由 pluginId 派生，未经人工安全核验（trust=community）
    // 2026-11-01：dev- 前缀（本地 dev 市场）不落入社区分支 —— 单独走下方 dev 分支
    const communityInstalled = installed.filter(
      (i) => !curatedIds.has(i.pluginId) && !i.pluginId.startsWith("dev-")
    );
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

    // ClawHub 插件市场安装的插件（category=clawhub:*，active）合并进列表：
    // 对话框「插件」挂载菜单以本路由为唯一数据源，缺失会导致 ClawHub 插件
    // 无法在对话中勾选挂载（挂载注入按 skillId 查 Skill 表，与来源无关）。
    const clawhubInstalled = await prisma.skill.findMany({
      where: {
        workspaceId: ctx.workspaceId,
        category: { startsWith: CLAWHUB_CATEGORY_PREFIX },
        status: "active",
      },
      select: { id: true, name: true, description: true },
      take: 100,
    });
    const clawhubList = clawhubInstalled.map((s) => ({
      id: `clawhub:${s.name}`,
      name: CLAWHUB_SKILL_META[s.name]?.nameZh ?? s.name,
      description: s.description,
      repo: "clawhub.ai",
      repoUrl: "",
      stars: 0,
      category: "clawhub",
      tags: ["clawhub"],
      // 图标与插件市场卡片同源：中文文档层专属图标，未收录时按名稳定兜底
      icon: CLAWHUB_SKILL_META[s.name]?.icon ?? fallbackSkillIcon(s.name),
      installed: true,
      skillId: s.id,
      trust: {
        trust: "trusted",
        curated: true,
        label: "ClawHub 插件",
        hint: "该插件来自 ClawHub 插件仓库，上游已完成第一道安全初审。",
      },
    }));

    // 本地 dev 市场插件（category=external:dev-*，active）合并进列表：
    // 对话框「插件」挂载菜单以本路由为唯一数据源。虚拟 id = dev:<pluginId>
    // （与 clawhub 分支的 clawhub:<name> 同款前缀惯例），trust=trusted ——
    // 本地仓库源，安装前已通过清单与 SKILL.md 一致性校验。
    const devEntries = await listDevMarketplace(ctx.workspaceId);
    const devList = devEntries
      .filter((e) => e.installed)
      .map((e) => ({
        id: `dev:${e.manifest.id}`,
        name: e.manifest.name,
        description: e.manifest.description,
        repo: `plugins-dev/${e.manifest.id}`,
        repoUrl: "",
        stars: 0,
        category: e.manifest.category,
        tags: [e.manifest.category],
        icon: e.manifest.icon,
        installed: true,
        skillId: e.skillId,
        trust: {
          trust: "trusted" as const,
          curated: true,
          label: "本地 dev 市场",
          hint: "该插件来自仓库本地 dev 市场（plugins-dev/），安装前已通过清单与 SKILL.md 一致性校验。",
        },
      }));

    // MCP 能力插件（capabilityType=mcp，capabilityId=mcp:*，active）合并进列表：
    // 此前安装只写 CapabilityRegistry（不落 Skill 表），而本路由是对话框「插件」
    // 挂载菜单的唯一数据源 —— 已安装的 MCP 插件在插件市场显示「已安装」，菜单里
    // 却永远找不到、无法调用（2026-11-12 根因修复）。skillId=null：MCP 工具本体
    // 已由聊天链路 getMcpToolsManifest 自动装配，无需 SKILL.md 挂载，菜单展示为
    // 「对话自动可用」。
    // 来源区分（复审修正 2026-11-12）：publishedBy=orrix.official 为官方办公应用；
    // 其余（/brain/mcp 用户自注册，publishedBy=actor）为「MCP 服务」，不得冒标官方。
    const mcpInstalled = await prisma.capabilityVersion.findMany({
      where: {
        workspaceId: ctx.workspaceId,
        capabilityType: "mcp",
        capabilityId: { startsWith: "mcp:" },
        status: "active",
      },
      orderBy: { createdAt: "desc" },
      select: {
        capabilityId: true,
        displayName: true,
        description: true,
        publishedBy: true,
      },
      take: 50,
    });
    // 同一 capabilityId 取最新一条：列表已按 createdAt desc 排序，
    // first-wins（Map 后者覆盖前者，此处必须倒置，否则拿到最旧一条）
    const mcpLatest = new Map<string, (typeof mcpInstalled)[number]>();
    for (const c of mcpInstalled) {
      if (!mcpLatest.has(c.capabilityId)) mcpLatest.set(c.capabilityId, c);
    }
    const mcpList = [...mcpLatest.values()].map((c) => {
      const isOfficial = c.publishedBy === "orrix.official";
      return {
        id: `official:${c.capabilityId}`,
        name: c.displayName,
        description: c.description,
        repo: "",
        repoUrl: "",
        stars: 0,
        category: "official",
        tags: ["official"],
        icon: isOfficial ? "🛰️" : "🔌",
        installed: true,
        skillId: null,
        trust: {
          trust: "trusted" as const,
          curated: true,
          label: isOfficial ? "官方办公应用" : "MCP 服务",
          hint: isOfficial
            ? "官方 MCP 插件：工具在对话中自动可用，无需勾选挂载。"
            : "工作空间注册的 MCP 服务：工具在对话中自动可用，无需勾选挂载。",
        },
      };
    });

    return ApiResponse.ok({
      plugins: [
        ...curatedList,
        ...communityList,
        ...clawhubList,
        ...devList,
        ...mcpList,
      ],
      installedCount:
        installed.length + clawhubInstalled.length + mcpList.length,
    });
  } catch (error) {
    return ApiResponse.error(error instanceof Error ? error.message : "未知错误", 500);
  }
}, "VIEWER");

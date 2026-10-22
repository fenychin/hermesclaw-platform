"use client";

import { memo, useState, useEffect, useCallback } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useSession } from "next-auth/react";
import { useTranslations } from "next-intl";
import { cn } from "@/lib/utils";
import { Brain, ChevronDown, Package, PackageOpen, Store } from "lucide-react";
import { brainNav } from "@/config/navigation";
import { fetchWithWorkspace } from "@/lib/api-client";

interface SidebarBrainProps {
  collapsed?: boolean;
  isActive?: boolean;
}

interface InstalledPack {
  packId: string;
  packName: string;
  packVersion: string;
  packType: "official-plugin" | "industry-pack";
  gics?: { sector?: string; industryGroup?: string; vertical?: string } | null;
}

/**
 * 智慧大脑侧边栏下拉可折叠导航项
 * —— 左侧点击直接跳转至短期记忆 /brain/short-memory
 * —— 右侧点击 Chevron 图标实现折叠/展开子模块
 * —— 如果当前路由属于智慧大脑（pathname以/brain/开头），则高亮并默认展开
 *
 * B11 分类：
 * —— 「插件」分组：ORRIX 官方插件（跨行业能力，packType=official-plugin）
 * —— 「行业包」分组：GICS 行业包（packType=industry-pack，绑定行业垂直）
 * 安装后的能力包自动出现在对应分组下，点击进入通用包控制台。
 */
export const SidebarBrain = memo(function SidebarBrain({
  collapsed = false,
  isActive = false,
}: SidebarBrainProps) {
  const pathname = usePathname();
  const router = useRouter();
  const { data: session } = useSession();
  const isGlobalAdmin = session?.user?.role === "admin";
  const t = useTranslations("shell");
  // href → brainChildren 翻译键映射（配置文件中的 label 为中文兜底）
  const childLabels: Record<string, string> = {
    "/knowledge": t("brainChildren.memory"),
    "/knowledge-hub": t("brainChildren.knowledgeHub"),
    "/brain/skills": t("brainChildren.skills"),
    "/plugins": t("brainChildren.plugins"),
    "/brain/connectors": t("brainChildren.connectors"),
    "/brain/mcp": t("brainChildren.mcp"),
    "/industry-packs": t("brainChildren.industryPacks"),
  };
  // 角色过滤：roles 未填 = 所有角色可见；填了 = 仅指定角色可见（如插件管理仅全局管理员）
  const visibleBrainNav = brainNav.filter(
    (item) => !item.roles || item.roles.includes(isGlobalAdmin ? "admin" : "user"),
  );
  // 能力包分类：/plugins 与 /industry-packs 渲染为可展开分组，其余保持普通二级项
  const pluginNavItem = visibleBrainNav.find((item) => item.href === "/plugins");
  const packNavItem = visibleBrainNav.find((item) => item.href === "/industry-packs");
  const otherBrainNav = visibleBrainNav.filter(
    (item) => item.href !== "/plugins" && item.href !== "/industry-packs",
  );
  const PluginNavIcon = pluginNavItem?.icon ?? Store;
  const PackNavIcon = packNavItem?.icon ?? PackageOpen;

  // 插件管理是「插件」的子集路由，避免在 /plugins/admin 时「插件」误高亮
  const isChildActive = (childHref: string) =>
    childHref === "/plugins"
      ? pathname === "/plugins"
      : pathname === childHref || pathname.startsWith(`${childHref}/`);

  // 是否展开子菜单 (初次渲染或在大脑相关路由时，默认展开)
  const [expanded, setExpanded] = useState(isActive);

  // 当外部 isActive 变为 true 时，自动展开下拉项（方便直观跳转定位）
  useEffect(() => {
    if (isActive) {
      setExpanded(true);
    }
  }, [isActive]);

  const effectiveExpanded = collapsed ? false : expanded;

  const toggleExpanded = useCallback(() => {
    setExpanded((prev) => !prev);
  }, []);

  // 分组展开状态：在对应路由下默认展开
  const [pluginsExpanded, setPluginsExpanded] = useState(pathname.startsWith("/plugins"));
  const [packsExpanded, setPacksExpanded] = useState(pathname.startsWith("/industry-packs"));
  useEffect(() => {
    if (pathname.startsWith("/plugins")) setPluginsExpanded(true);
    if (pathname.startsWith("/industry-packs")) setPacksExpanded(true);
  }, [pathname]);

  // 已安装能力包：按 packType 分到「插件」或「行业包」分组
  const [officialPlugins, setOfficialPlugins] = useState<InstalledPack[]>([]);
  const [industryPacks, setIndustryPacks] = useState<InstalledPack[]>([]);

  const loadInstalledPacks = useCallback(async () => {
    if (!session?.user) return;
    try {
      const [installedRes, availableRes] = await Promise.all([
        fetchWithWorkspace("/api/industry-packs?status=installed&pageSize=50"),
        fetchWithWorkspace("/api/industry-packs/available"),
      ]);
      const installedJson = installedRes.ok ? await installedRes.json() : null;
      const availableJson = availableRes.ok ? await availableRes.json() : null;
      const installed = (installedJson?.data?.packs ?? installedJson?.packs ?? []) as Array<{
        packId?: string;
        packName?: string;
        packVersion?: string;
      }>;
      const installedIds = new Set(
        installed.map((p) => String(p.packId ?? "")).filter(Boolean),
      );
      const available = (availableJson?.data?.available ?? availableJson?.available ?? []) as Array<{
        packId?: string;
        packName?: string;
        version?: string;
        packType?: string;
        gics?: { sector?: string; industryGroup?: string; vertical?: string } | null;
      }>;

      let entries: InstalledPack[] = [];
      if (available.length > 0) {
        entries = available
          .filter((p) => p.packId && installedIds.has(String(p.packId)))
          .map((p) => ({
            packId: String(p.packId),
            packName: String(p.packName ?? p.packId),
            packVersion: String(p.version ?? ""),
            packType: p.packType === "official-plugin" ? "official-plugin" : "industry-pack",
            gics: p.gics ?? null,
          }));
      } else {
        // 降级：available 不可用时按安装记录展示（默认归入行业包）
        entries = installed
          .filter((p) => typeof p.packId === "string" && p.packId.length > 0)
          .map((p) => ({
            packId: String(p.packId),
            packName: String(p.packName ?? p.packId),
            packVersion: String(p.packVersion ?? ""),
            packType: "industry-pack" as const,
          }));
      }
      setOfficialPlugins(entries.filter((p) => p.packType === "official-plugin"));
      setIndustryPacks(entries.filter((p) => p.packType === "industry-pack"));
    } catch {
      // 静默失败：侧栏不因包列表接口异常而中断
    }
  }, [session?.user]);

  useEffect(() => {
    void loadInstalledPacks();
  }, [loadInstalledPacks, pathname]);

  useEffect(() => {
    const handler = () => void loadInstalledPacks();
    window.addEventListener("orrix:pack-changed", handler);
    return () => window.removeEventListener("orrix:pack-changed", handler);
  }, [loadInstalledPacks]);

  const prewarm = useCallback(
    (href: string) => {
      router.prefetch(href);
    },
    [router],
  );

  const renderPackGroup = (options: {
    key: string;
    href: string;
    label: string;
    icon: React.ComponentType<{ className?: string }>;
    items: InstalledPack[];
    expanded: boolean;
    onToggle: () => void;
    emptyText: string;
    testId: string;
  }) => {
    const Icon = options.icon;
    const parentActive = pathname === options.href || pathname.startsWith(options.href + "/");
    return (
      <div key={options.key} data-testid={options.testId}>
        <div
          className={cn(
            "flex items-center rounded-lg text-xs transition-colors",
            parentActive
              ? "bg-accent/80 text-foreground font-semibold"
              : "text-muted-foreground hover:bg-sidebar-accent hover:text-foreground",
          )}
        >
          <Link
            href={options.href}
            onPointerEnter={() => prewarm(options.href)}
            onFocus={() => prewarm(options.href)}
            className="flex min-w-0 flex-1 items-center gap-2.5 px-3 py-2"
          >
            <Icon className="size-3.5 shrink-0 text-muted-foreground" />
            <span className="truncate flex-1 text-left">{options.label}</span>
            {options.items.length > 0 && (
              <span className="rounded-full bg-muted/60 px-1.5 py-0.5 font-mono text-[9px] text-muted-foreground">
                {options.items.length}
              </span>
            )}
          </Link>
          <button
            type="button"
            aria-label={options.expanded ? `收起${options.label}` : `展开${options.label}`}
            onClick={options.onToggle}
            className="shrink-0 px-2 py-2 text-muted-foreground/70 hover:text-foreground"
          >
            <ChevronDown
              className={cn(
                "size-3.5 transition-transform duration-150",
                options.expanded && "rotate-180",
              )}
            />
          </button>
        </div>
        {options.expanded && (
          <div
            className="ml-4 mt-0.5 space-y-0.5 border-l border-sidebar-border/40 pl-2"
            data-testid={`${options.testId}-entries`}
          >
            {options.items.length === 0 ? (
              <div className="px-3 py-1.5 text-[10px] text-hint">{options.emptyText}</div>
            ) : (
              options.items.map((pack) => {
                const href = "/industry-packs/" + pack.packId;
                const active = pathname === href || pathname.startsWith(href + "/");
                return (
                  <Link
                    key={pack.packId}
                    href={href}
                    onPointerEnter={() => prewarm(href)}
                    onFocus={() => prewarm(href)}
                    title={"打开 " + pack.packName + " 控制台"}
                    className={cn(
                      "flex items-center gap-2.5 rounded-lg px-3 py-2 text-xs transition-colors",
                      active
                        ? "bg-accent/80 text-foreground font-semibold"
                        : "text-muted-foreground hover:bg-sidebar-accent hover:text-foreground",
                    )}
                  >
                    <Package
                      className={cn(
                        "size-3.5 shrink-0",
                        active ? "text-brand" : "text-muted-foreground",
                      )}
                    />
                    <span className="truncate flex-1 text-left">{pack.packName}</span>
                    <span className="font-mono text-[9px] text-hint">v{pack.packVersion}</span>
                  </Link>
                );
              })
            )}
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="w-full">
      {/* 触发行 */}
      {collapsed ? (
        <Link
          href="/brain/memory"
          className={cn(
            "w-full h-10 flex items-center justify-center rounded-lg transition-all duration-150",
            isActive
              ? "bg-accent text-foreground font-semibold"
              : "text-muted-foreground hover:bg-accent/50 hover:text-foreground",
          )}
          title={t("nav.brain.label")}
          onPointerEnter={() => prewarm("/brain/memory")}
          onFocus={() => prewarm("/brain/memory")}
        >
          <Brain className={cn("size-[18px]", isActive && "text-brand")} />
        </Link>
      ) : (
        <button
          type="button"
          onClick={toggleExpanded}
          className={cn(
            "w-full flex items-center gap-3 rounded-lg px-3 h-10 text-sm font-medium transition-all duration-150 select-none cursor-pointer",
            isActive
              ? "bg-accent text-foreground font-semibold"
              : "text-muted-foreground hover:bg-accent/50 hover:text-foreground",
          )}
          title={t("nav.brain.desc")}
        >
          <Brain className={cn("size-[18px] shrink-0", isActive && "text-brand")} />
          <span className="truncate flex-1 text-left">{t("nav.brain.label")}</span>
          <span
            className={cn(
              "shrink-0 flex items-center justify-center text-muted-foreground/60 transition-transform duration-150 ease-out",
              effectiveExpanded && "rotate-180",
            )}
          >
            <ChevronDown className="size-3.5" />
          </span>
        </button>
      )}

      {/* 大脑二级子导航（平铺扁平化，仅在非折叠状态展示展开） */}
      <div
        className={cn(
          "grid overflow-hidden transition-[grid-template-rows] duration-200 ease-out",
          effectiveExpanded ? "grid-rows-[1fr]" : "grid-rows-[0fr]",
        )}
      >
        <div className="min-h-0">
          <div className="mt-1 ml-4 space-y-0.5 border-l border-sidebar-border/40 pl-2">
            {otherBrainNav.map((child) => {
              const ChildIcon = child.icon;
              const isChildActiveState = isChildActive(child.href);
              return (
                <Link
                  key={child.href}
                  href={child.href}
                  onPointerEnter={() => prewarm(child.href)}
                  onFocus={() => prewarm(child.href)}
                  className={cn(
                    "flex items-center gap-2.5 px-3 py-2 rounded-lg text-xs transition-colors relative group/item",
                    isChildActiveState
                      ? "bg-accent/80 text-foreground font-semibold"
                      : "text-muted-foreground hover:bg-sidebar-accent hover:text-foreground",
                  )}
                >
                  <ChildIcon
                    className={cn(
                      "size-3.5 shrink-0 transition-transform duration-200 group-hover/item:scale-110",
                      isChildActiveState ? "text-brand" : "text-muted-foreground",
                    )}
                  />
                  <span className="truncate flex-1 text-left">{childLabels[child.href] ?? child.label}</span>
                </Link>
              );
            })}
            {pluginNavItem &&
              renderPackGroup({
                key: "/plugins",
                href: "/plugins",
                label: childLabels["/plugins"] ?? pluginNavItem.label,
                icon: PluginNavIcon,
                items: officialPlugins,
                expanded: pluginsExpanded,
                onToggle: () => setPluginsExpanded((prev) => !prev),
                emptyText: "暂无已安装官方插件",
                testId: "official-plugin-group",
              })}
            {packNavItem &&
              renderPackGroup({
                key: "/industry-packs",
                href: "/industry-packs",
                label: childLabels["/industry-packs"] ?? packNavItem.label,
                icon: PackNavIcon,
                items: industryPacks,
                expanded: packsExpanded,
                onToggle: () => setPacksExpanded((prev) => !prev),
                emptyText: "暂无已安装行业包",
                testId: "industry-pack-group",
              })}
          </div>
        </div>
      </div>
    </div>
  );
});

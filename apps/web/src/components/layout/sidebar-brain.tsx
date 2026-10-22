"use client";

import { memo, useState, useEffect, useCallback } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useSession } from "next-auth/react";
import { useTranslations } from "next-intl";
import { cn } from "@/lib/utils";
import { Brain, ChevronDown, Package } from "lucide-react";
import { brainNav } from "@/config/navigation";
import { fetchWithWorkspace } from "@/lib/api-client";

interface SidebarBrainProps {
  collapsed?: boolean;
  isActive?: boolean;
}

/**
 * 智慧大脑侧边栏下拉可折叠导航项
 * —— 左侧点击直接跳转至短期记忆 /brain/short-memory
 * —— 右侧点击 Chevron 图标实现折叠/展开子模块
 * —— 如果当前路由属于智慧大脑（pathname以/brain/开头），则高亮并默认展开
 *
 * PERF: 为避免点击主板块时产生动画帧卡顿，本组件不使用 framer-motion。
 * 旋转与高度展开全部改用 CSS transition，由浏览器合成层处理，降低主线程阻塞。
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
  // 行业包：管理入口 + 已安装包作为其展开子项（安装后自动出现）
  const packNavItem = visibleBrainNav.find((item) => item.href === "/industry-packs")
  const otherBrainNav = visibleBrainNav.filter((item) => item.href !== "/industry-packs")
  const PackNavIcon = packNavItem?.icon ?? Package

  // 插件管理是「插件」的子集路由，避免在 /plugins/admin 时「插件」误高亮
  const isChildActive = (childHref: string) =>
    childHref === "/plugins"
      ? pathname === "/plugins"
      : pathname === childHref || pathname.startsWith(`${childHref}/`);

  // 是否展开子菜单 (初次渲染或在大脑相关路由时，默认展开)
  const [expanded, setExpanded] = useState(isActive);

  // 行业包分组：默认在行业包相关路由展开
  const [packsExpanded, setPacksExpanded] = useState(pathname.startsWith("/industry-packs"));
  useEffect(() => {
    if (pathname.startsWith("/industry-packs")) setPacksExpanded(true);
  }, [pathname]);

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

  // 已安装行业包：安装后自动出现在「智慧大脑」下拉中（点击进入通用包控制台）
  const [installedPacks, setInstalledPacks] = useState<
    Array<{ packId: string; packName: string; packVersion: string }>
  >([]);

  const loadInstalledPacks = useCallback(async () => {
    if (!session?.user) return;
    try {
      const res = await fetchWithWorkspace("/api/industry-packs?status=installed&pageSize=50");
      if (!res.ok) return;
      const json = await res.json();
      const packs = (json?.data?.packs ?? json?.packs ?? []) as Array<{
        packId?: string;
        packName?: string;
        packVersion?: string;
      }>;
      setInstalledPacks(
        packs
          .filter((p) => typeof p.packId === "string" && p.packId.length > 0)
          .map((p) => ({
            packId: String(p.packId),
            packName: String(p.packName ?? p.packId),
            packVersion: String(p.packVersion ?? ""),
          })),
      );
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
            {/* §L.18：协作看版入口已从侧栏收回至【设置 → 智能体与集成】分组，
                合适时再提炼为独立分区；本块暂保留以便回滚 */}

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
            {packNavItem && (
              <div data-testid="industry-pack-group">
                <div
                  className={cn(
                    "flex items-center rounded-lg text-xs transition-colors",
                    pathname.startsWith("/industry-packs")
                      ? "bg-accent/80 text-foreground font-semibold"
                      : "text-muted-foreground hover:bg-sidebar-accent hover:text-foreground",
                  )}
                >
                  <Link
                    href="/industry-packs"
                    onPointerEnter={() => prewarm("/industry-packs")}
                    onFocus={() => prewarm("/industry-packs")}
                    className="flex min-w-0 flex-1 items-center gap-2.5 px-3 py-2"
                  >
                    <PackNavIcon className="size-3.5 shrink-0 text-muted-foreground" />
                    <span className="truncate flex-1 text-left">
                      {childLabels["/industry-packs"] ?? packNavItem.label}
                    </span>
                    {installedPacks.length > 0 && (
                      <span className="rounded-full bg-muted/60 px-1.5 py-0.5 font-mono text-[9px] text-muted-foreground">
                        {installedPacks.length}
                      </span>
                    )}
                  </Link>
                  <button
                    type="button"
                    aria-label={packsExpanded ? "收起已安装行业包" : "展开已安装行业包"}
                    onClick={() => setPacksExpanded((prev) => !prev)}
                    className="shrink-0 px-2 py-2 text-muted-foreground/70 hover:text-foreground"
                  >
                    <ChevronDown
                      className={cn(
                        "size-3.5 transition-transform duration-150",
                        packsExpanded && "rotate-180",
                      )}
                    />
                  </button>
                </div>
                {packsExpanded && (
                  <div
                    className="ml-4 mt-0.5 space-y-0.5 border-l border-sidebar-border/40 pl-2"
                    data-testid="installed-pack-entries"
                  >
                    {installedPacks.length === 0 ? (
                      <div className="px-3 py-1.5 text-[10px] text-hint">暂无已安装行业包</div>
                    ) : (
                      installedPacks.map((pack) => {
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
            )}
          </div>
        </div>
      </div>
    </div>
  );
});

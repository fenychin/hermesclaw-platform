"use client";

import { memo, useState, useEffect, useCallback } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { cn } from "@/lib/utils";
import { Clapperboard, ChevronDown, FolderKanban, Library, Layers, BarChart3, FlaskConical, ListChecks, Send } from "lucide-react";

interface SidebarGrowthProps {
  collapsed?: boolean;
  isActive?: boolean;
}

const GROWTH_CHILDREN = [
  { href: "/growth", label: "工作台", icon: Clapperboard },
  { href: "/growth/projects", label: "项目管理", icon: FolderKanban },
  { href: "/growth/assets", label: "素材库", icon: Library },
  { href: "/growth/templates", label: "模板库", icon: Layers },
  { href: "/growth/generation-jobs", label: "生成队列", icon: ListChecks },
  { href: "/growth/publishing", label: "发布中心", icon: Send },
  { href: "/growth/insights", label: "复盘中心", icon: FlaskConical },
  { href: "/growth/monitor", label: "流量监测", icon: BarChart3 },
];

/**
 * 内容工厂侧边栏可折叠导航项（图1 P2 调整）
 * —— 把原顶部 tabs（工作台/项目管理/素材库）下沉到侧边栏【内容工厂】展开列表内
 * —— 非折叠态可展开/收起二级入口；折叠态仅保留一级入口（点击跳工作台）
 * —— 当前路由在 /growth/* 下时默认展开并高亮
 */
export const SidebarGrowth = memo(function SidebarGrowth({
  collapsed = false,
  isActive = false,
}: SidebarGrowthProps) {
  const pathname = usePathname();
  const router = useRouter();
  const t = useTranslations("shell");

  const childLabels: Record<string, string> = {
    "/growth": t("growth.workspace"),
    "/growth/projects": t("growth.projects"),
    "/growth/assets": t("growth.assets"),
    "/growth/publishing": t("growth.publishing"),
    "/growth/monitor": t("growth.monitor"),
  };
  const [expanded, setExpanded] = useState(isActive);

  useEffect(() => {
    if (isActive) setExpanded(true);
  }, [isActive]);

  const effectiveExpanded = collapsed ? false : expanded;
  const toggleExpanded = useCallback(() => setExpanded((p) => !p), []);
  const prewarm = useCallback((href: string) => router.prefetch(href), [router]);

  return (
    <div className="w-full">
      {collapsed ? (
        <Link
          href="/growth"
          className={cn(
            "flex h-10 w-full items-center justify-center rounded-lg transition-all duration-150",
            isActive
              ? "bg-accent text-foreground font-semibold"
              : "text-muted-foreground hover:bg-accent/50 hover:text-foreground",
          )}
          title={t("nav.contentFactory.label")}
          onPointerEnter={() => prewarm("/growth")}
          onFocus={() => prewarm("/growth")}
        >
          <Clapperboard className={cn("size-[18px]", isActive && "text-brand")} />
        </Link>
      ) : (
        <button
          type="button"
          onClick={toggleExpanded}
          className={cn(
            "flex h-10 w-full cursor-pointer select-none items-center gap-3 rounded-lg px-3 text-sm font-medium transition-all duration-150",
            isActive
              ? "bg-accent text-foreground font-semibold"
              : "text-muted-foreground hover:bg-accent/50 hover:text-foreground",
          )}
          title={t("nav.contentFactory.label")}
        >
          <Clapperboard className={cn("size-[18px] shrink-0", isActive && "text-brand")} />
          <span className="flex-1 truncate text-left">{t("nav.contentFactory.label")}</span>
          <span
            className={cn(
              "flex shrink-0 items-center justify-center text-muted-foreground/60 transition-transform duration-150 ease-out",
              effectiveExpanded && "rotate-180",
            )}
          >
            <ChevronDown className="size-3.5" />
          </span>
        </button>
      )}

      <div
        className={cn(
          "grid overflow-hidden transition-[grid-template-rows] duration-200 ease-out",
          effectiveExpanded ? "grid-rows-[1fr]" : "grid-rows-[0fr]",
        )}
      >
        <div className="min-h-0">
          <div className="ml-4 mt-1 space-y-0.5 border-l border-sidebar-border/40 pl-2">
            {GROWTH_CHILDREN.map((child) => {
              const ChildIcon = child.icon;
              const isChildActive = pathname === child.href || pathname.startsWith(`${child.href}/`);
              return (
                <Link
                  key={child.href}
                  href={child.href}
                  onPointerEnter={() => prewarm(child.href)}
                  onFocus={() => prewarm(child.href)}
                  className={cn(
                    "group/item relative flex items-center gap-2.5 rounded-lg px-3 py-2 text-xs transition-colors",
                    isChildActive
                      ? "bg-accent/80 text-foreground font-semibold"
                      : "text-muted-foreground hover:bg-sidebar-accent hover:text-foreground",
                  )}
                >
                  <ChildIcon
                    className={cn(
                      "size-3.5 shrink-0 transition-transform duration-200 group-hover/item:scale-110",
                      isChildActive ? "text-brand" : "text-muted-foreground",
                    )}
                  />
                  <span className="flex-1 truncate text-left">{childLabels[child.href] ?? child.label}</span>
                </Link>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
});

"use client";

import { memo, useState, useEffect, useCallback } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { cn } from "@/lib/utils";
import { Megaphone, ChevronDown } from "lucide-react";
import { growthNav } from "@/config/navigation";

interface SidebarGrowthProps {
  collapsed?: boolean;
  isActive?: boolean;
}

/**
 * 营销工作室侧边栏下拉导航
 *
 * 层级：与「智慧大脑」同级的一级入口，位置在智慧大脑下方。
 * 子项（原版排版）：工作台 / 模板库 / 项目管理 / 发布中心 / 复盘中心 / 流量监测。
 */
export const SidebarGrowth = memo(function SidebarGrowth({
  collapsed = false,
  isActive = false,
}: SidebarGrowthProps) {
  const pathname = usePathname();
  const router = useRouter();
  const t = useTranslations("shell");
  const childLabels: Record<string, string> = {
    "/growth": t("growthChildren.workbench"),
    "/growth/templates": t("growthChildren.templates"),
    "/growth/projects": t("growthChildren.projects"),
    "/growth/publishing": t("growthChildren.publishing"),
    "/growth/insights": t("growthChildren.insights"),
    "/growth/monitor": t("growthChildren.monitor"),
  };

  const isChildActive = (childHref: string) =>
    childHref === "/growth"
      ? pathname === "/growth"
      : pathname === childHref || pathname.startsWith(`${childHref}/`);

  // 当前路由属于营销工作室时默认展开
  const [expanded, setExpanded] = useState(isActive);

  useEffect(() => {
    if (isActive) setExpanded(true);
  }, [isActive]);

  const effectiveExpanded = collapsed ? false : expanded;

  const toggleExpanded = useCallback(() => {
    setExpanded((prev) => !prev);
  }, []);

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
          href="/growth"
          className={cn(
            "w-full h-10 flex items-center justify-center rounded-lg transition-all duration-150",
            isActive
              ? "bg-accent text-foreground font-semibold"
              : "text-muted-foreground hover:bg-accent/50 hover:text-foreground",
          )}
          title={t("nav.contentFactory.label")}
          onPointerEnter={() => prewarm("/growth")}
          onFocus={() => prewarm("/growth")}
        >
          <Megaphone className={cn("size-[18px]", isActive && "text-brand")} />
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
          title={t("nav.contentFactory.desc")}
        >
          <Megaphone className={cn("size-[18px] shrink-0", isActive && "text-brand")} />
          <span className="truncate flex-1 text-left">{t("nav.contentFactory.label")}</span>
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

      {/* 二级子导航（原版排版：工作台/模板库/项目管理/发布中心/复盘中心/流量监测） */}
      <div
        className={cn(
          "grid overflow-hidden transition-[grid-template-rows] duration-200 ease-out",
          effectiveExpanded ? "grid-rows-[1fr]" : "grid-rows-[0fr]",
        )}
      >
        <div className="min-h-0">
          <div className="mt-1 ml-4 space-y-0.5 border-l border-sidebar-border/40 pl-2">
            {growthNav.map((child) => {
              const ChildIcon = child.icon;
              const active = isChildActive(child.href);
              return (
                <Link
                  key={child.href}
                  href={child.href}
                  onPointerEnter={() => prewarm(child.href)}
                  onFocus={() => prewarm(child.href)}
                  className={cn(
                    "flex items-center gap-2.5 px-3 py-2 rounded-lg text-xs transition-colors relative group/item",
                    active
                      ? "bg-accent/80 text-foreground font-semibold"
                      : "text-muted-foreground hover:bg-sidebar-accent hover:text-foreground",
                  )}
                >
                  <ChildIcon
                    className={cn(
                      "size-3.5 shrink-0 transition-transform duration-200 group-hover/item:scale-110",
                      active ? "text-brand" : "text-muted-foreground",
                    )}
                  />
                  <span className="truncate flex-1 text-left">{childLabels[child.href] ?? child.label}</span>
                </Link>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
});

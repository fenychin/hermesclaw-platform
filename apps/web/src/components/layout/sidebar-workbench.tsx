"use client";

import { memo, useState, useEffect, useCallback } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { cn } from "@/lib/utils";
import { Ship, ChevronDown } from "lucide-react";
import { workbenchNav } from "@/config/navigation";

interface SidebarWorkbenchProps {
  collapsed?: boolean;
  isActive?: boolean;
}

/**
 * 工作台侧边栏下拉可折叠导航项
 * —— 左侧点击直接跳转至行业工作台 /foreign-trade
 * —— 右侧点击 Chevron 图标实现折叠/展开子模块
 * —— 如果当前路由属于工作台板块（pathname 以 /foreign-trade 开头），则高亮并默认展开
 */
export const SidebarWorkbench = memo(function SidebarWorkbench({
  collapsed = false,
  isActive = false,
}: SidebarWorkbenchProps) {
  const pathname = usePathname();
  const router = useRouter();

  const [expanded, setExpanded] = useState(isActive);

  useEffect(() => {
    if (isActive) {
      setExpanded(true);
    }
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
          href="/foreign-trade"
          className={cn(
            "w-full h-10 flex items-center justify-center rounded-xl transition-all duration-150",
            isActive
              ? "bg-accent text-foreground font-semibold"
              : "text-muted-foreground hover:bg-accent/50 hover:text-foreground",
          )}
          title="工作台"
          onPointerEnter={() => prewarm("/foreign-trade")}
          onFocus={() => prewarm("/foreign-trade")}
        >
          <Ship className={cn("size-[18px]", isActive && "text-[#6D5EF9]")} />
        </Link>
      ) : (
        <button
          type="button"
          onClick={toggleExpanded}
          className={cn(
            "w-full flex items-center gap-3 rounded-xl px-3 h-10 text-sm font-medium transition-all duration-150 select-none cursor-pointer",
            isActive
              ? "bg-accent text-foreground font-semibold"
              : "text-muted-foreground hover:bg-accent/50 hover:text-foreground",
          )}
          title="工作台"
        >
          <Ship className={cn("size-[18px] shrink-0", isActive && "text-[#6D5EF9]")} />
          <span className="truncate flex-1 text-left">工作台</span>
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

      {/* 工作台二级子导航 */}
      <div
        className={cn(
          "grid overflow-hidden transition-[grid-template-rows] duration-200 ease-out",
          effectiveExpanded ? "grid-rows-[1fr]" : "grid-rows-[0fr]",
        )}
      >
        <div className="min-h-0">
          <div className="mt-1 ml-4 space-y-0.5 border-l border-sidebar-border/40 pl-2">
            {workbenchNav.map((child) => {
              const ChildIcon = child.icon;
              const isChildActive = pathname === child.href || pathname.startsWith(`${child.href}/`);
              return (
                <Link
                  key={child.href}
                  href={child.href}
                  onPointerEnter={() => prewarm(child.href)}
                  onFocus={() => prewarm(child.href)}
                  className={cn(
                    "flex items-center gap-2.5 px-3 py-2 rounded-lg text-xs transition-colors relative group/item",
                    isChildActive
                      ? "bg-accent/80 text-foreground font-semibold"
                      : "text-muted-foreground hover:bg-sidebar-accent hover:text-foreground",
                  )}
                >
                  <ChildIcon
                    className={cn(
                      "size-3.5 shrink-0 transition-transform duration-200 group-hover/item:scale-110",
                      isChildActive ? "text-[#6D5EF9]" : "text-muted-foreground",
                    )}
                  />
                  <span className="truncate flex-1 text-left">{child.label}</span>
                </Link>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
});
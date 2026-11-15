"use client";

import { memo } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { cn } from "@/lib/utils";
import type { NavItem } from "@/config/navigation";
import { prewarmWorkspaceRoute } from "@/lib/workspace-route-prewarm";

interface SidebarNavItemProps {
  item: NavItem;
  /** 侧边栏是否折叠（仅显示图标） */
  collapsed?: boolean;
  /** 当前路由是否激活（由父组件传入，避免子组件自行 usePathname 导致全部 re-render） */
  isActive: boolean;
  /** 数量 badge（用于审批等需要显示未读计数的导航项） */
  count?: number;
  /**
   * 可选点击接管（如【新对话】需要先重置工作区再导航）：
   * 调用方 preventDefault 后自行 router.push，Link 仅保留 href 语义
   * （中键/新标签页打开仍然可用，新标签页 sessionStorage 全新 = 全新对话）。
   */
  onClick?: (e: React.MouseEvent) => void;
}

export const SidebarNavItem = memo(function SidebarNavItem({
  item,
  collapsed = false,
  isActive,
  count,
  onClick,
}: SidebarNavItemProps) {
  const router = useRouter();
  const Icon = item.icon;

  const prewarm = () => {
    router.prefetch(item.href);
    prewarmWorkspaceRoute(item.href);
  };

  const isAgents = item.href === "/brain/agents";

  return (
    <Link
      href={item.href}
      title={collapsed ? item.label : (item.description ?? item.label)}
      aria-label={item.label}
      aria-current={isActive ? "page" : undefined}
      onClick={onClick}
      onPointerEnter={prewarm}
      onFocus={prewarm}
      className={cn(
        "flex items-center rounded-lg px-3 h-10 text-sm font-medium transition-all duration-150 relative group/item",
        "text-muted-foreground hover:bg-accent/50 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50",
        isActive ? "bg-accent text-foreground" : (isAgents && "text-foreground/90 font-medium"),
        collapsed ? "gap-0 justify-center px-0" : "gap-3",
      )}
    >
      <Icon
        className={cn(
          "size-[18px] shrink-0 transition-transform duration-200 group-hover/item:scale-110",
          (isActive || isAgents) ? "text-brand" : "text-muted-foreground",
          isAgents && "animate-pulse"
        )}
      />
      <span
        className={cn(
          "truncate overflow-hidden whitespace-nowrap transition-all duration-150 ease-in-out inline-block",
          collapsed ? "opacity-0 w-0" : "opacity-100 w-auto"
        )}
      >
        {item.label}
      </span>
      {isAgents && !collapsed && (
        <span className="text-[9px] font-semibold text-primary bg-primary/10 border border-primary/20 rounded px-1.5 py-0.5 scale-90 origin-right select-none  shadow-primary/5 shrink-0 ml-auto">
          CORE
        </span>
      )}
      {!collapsed && count !== undefined && count > 0 && (
        <span className="text-[10px] font-bold text-danger bg-danger/10 rounded px-1.5 py-0.5 shrink-0 ml-auto">
          {count > 99 ? "99+" : count}
        </span>
      )}
      {collapsed && count !== undefined && count > 0 && (
        <span className="absolute -right-1 -top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-danger px-1 text-[9px] font-bold text-foreground ring-2 ring-sidebar">
          {count > 99 ? "99+" : count}
        </span>
      )}
    </Link>
  );
});

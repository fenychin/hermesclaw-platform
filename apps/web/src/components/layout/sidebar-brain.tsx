"use client";

import { memo, useState, useEffect, useCallback } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useSession } from "next-auth/react";
import { useTranslations } from "next-intl";
import { cn } from "@/lib/utils";
import { Brain, ChevronDown } from "lucide-react";
import { brainNav } from "@/config/navigation";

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
    "/brain/memory": t("brainChildren.memory"),
    "/knowledge-hub": t("brainChildren.knowledgeHub"),
    "/brain/skills": t("brainChildren.skills"),
    "/plugins": t("brainChildren.plugins"),
    "/brain/connectors": t("brainChildren.connectors"),
    "/industry-packs": t("brainChildren.industryPacks"),
  };
  // 角色过滤：roles 未填 = 所有角色可见；填了 = 仅指定角色可见（如插件管理仅全局管理员）
  const visibleBrainNav = brainNav.filter(
    (item) => !item.roles || item.roles.includes(isGlobalAdmin ? "admin" : "user"),
  );
  // 插件管理是「插件」的子集路由，避免在 /plugins/admin 时「插件」误高亮
  const isChildActive = (childHref: string) =>
    childHref === "/plugins"
      ? pathname === "/plugins"
      : pathname === childHref || pathname.startsWith(`${childHref}/`);

  // 任一二级子项命中当前路由时，高亮下沉到二级；一级仅在无子项命中的 brain 路由（如 /brain/kpi）保留强高亮。
  // 折叠态无二级可见，一级维持原高亮行为。
  const hasActiveChild = visibleBrainNav.some((child) => isChildActive(child.href));
  const parentActive = collapsed ? isActive : isActive && !hasActiveChild;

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
            parentActive
              ? "bg-accent text-foreground font-semibold"
              : "text-muted-foreground hover:bg-accent/50 hover:text-foreground",
          )}
          title={t("nav.brain.label")}
          onPointerEnter={() => prewarm("/brain/memory")}
          onFocus={() => prewarm("/brain/memory")}
        >
          <Brain className={cn("size-[18px]", parentActive && "text-brand")} />
        </Link>
      ) : (
        <button
          type="button"
          onClick={toggleExpanded}
          className={cn(
            "w-full flex items-center gap-3 rounded-lg px-3 h-10 text-sm font-medium transition-all duration-150 select-none cursor-pointer",
            parentActive
              ? "bg-accent text-foreground font-semibold"
              : "text-muted-foreground hover:bg-accent/50 hover:text-foreground",
          )}
          title={t("nav.brain.desc")}
        >
          <Brain className={cn("size-[18px] shrink-0", parentActive && "text-brand")} />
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

            {visibleBrainNav.map((child) => {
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
          </div>
        </div>
      </div>
    </div>
  );
});

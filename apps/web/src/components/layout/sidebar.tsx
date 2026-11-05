"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { motion, AnimatePresence } from "framer-motion";
import { PanelLeftClose, PanelLeftOpen, X, MessageSquarePlus, Plus } from "lucide-react";
import { useReducedMotion } from "@/hooks/use-reduced-motion";
import { useSession } from "next-auth/react";
import { useTranslations } from "next-intl";
import { mainNav, bottomNav, type NavItem } from "@/config/navigation";
import { isNavRouteHidden } from "@/lib/restricted-pages";
import { siteConfig } from "@/config/site";
import { useUiStore } from "@/stores/ui-store";
import { useChatTopicsStore } from "@/stores/chat-topics-store";
import { useCurrentWorkspaceRole } from "@/hooks/use-workspace-role";
import { SidebarNavItem } from "./sidebar-nav-item";
import { SidebarRecent } from "./sidebar-recent";
import { SidebarBrain } from "./sidebar-brain";
import { SidebarGrowth } from "./sidebar-growth";
import { FeedbackDialog } from "../feedback/feedback-dialog";
import { cn } from "@/lib/utils";
import { prewarmWorkspaceRoute } from "@/lib/workspace-route-prewarm";

// href → nav 翻译键映射：将配置文件中的中文 label/description 换成当前语言的文案，
// 未收录的 href（由 SidebarRecent/SidebarBrain/SidebarGrowth 自行本地化）原样返回
const NAV_LABEL_KEYS: Record<string, string> = {
  "/workspace/chat": "nav.chat.label",
  "/projects": "nav.spaces.label",
  "/workspace/automations": "nav.automations.label",
  "/brain/agents": "nav.agents.label",
  "/approvals": "nav.approvals.label",
  "/diagnosis": "nav.diagnosis.label",
  "/settings": "nav.settings.label",
};
const NAV_DESC_KEYS: Record<string, string> = {
  "/workspace/chat": "nav.chat.desc",
  "/projects": "nav.spaces.desc",
  "/workspace/automations": "nav.automations.desc",
  "/brain/agents": "nav.agents.desc",
  "/approvals": "nav.approvals.desc",
  "/diagnosis": "nav.diagnosis.desc",
  "/settings": "nav.settings.desc",
};

/** 左侧固定侧边栏：品牌区 + 主导航 + 可展开最近 + 左下角固定设置 */
export function Sidebar({
  hiddenNavRoutes = [],
}: {
  /** 受限页面（销售工具机制）：当前账户不可见的导航路由前缀（服务端 layout 注入；未注入 = 不隐藏） */
  hiddenNavRoutes?: string[];
}) {
  const sidebarCollapsed = useUiStore((s) => s.sidebarCollapsed);
  const toggleSidebar = useUiStore((s) => s.toggleSidebar);
  const mobileSidebarOpen = useUiStore((s) => s.mobileSidebarOpen);
  const setMobileSidebarOpen = useUiStore((s) => s.setMobileSidebarOpen);
  // P3 修复：从 useUiStore 订阅读取，轮询由 AppShell 单点执行
  const pendingCount = useUiStore((s) => s.pendingApprovalsCount);
  const t = useTranslations("shell");

  // 角色过滤：roles 未填 = 所有角色可见；填了 = 仅指定角色可见
  const { role } = useCurrentWorkspaceRole();
  // 内容工厂主板块：仅全局管理员可见（其他用户由服务端路由守卫兜底提示「正在优化中敬请期待」）
  const { data: session } = useSession();
  const isGlobalAdmin = session?.user?.role === "admin";
  const visibleMainNav = mainNav.filter((item) => {
    if (item.href === "/growth" && !isGlobalAdmin) return false;
    if (isNavRouteHidden(item.href, hiddenNavRoutes)) return false;
    return !item.roles || item.roles.includes(role);
  });
  const visibleBottomNav = bottomNav.filter(
    (item) =>
      !isNavRouteHidden(item.href, hiddenNavRoutes) &&
      (!item.roles || item.roles.includes(role)),
  );

  /** 响应式检测：< 1024px 为移动端 */
  const [isMobile, setIsMobile] = useState(false);

  /** 系统减少动画偏好 */
  const reducedMotion = useReducedMotion();
  const sidebarTransition = reducedMotion
    ? { duration: 0 }
    : { duration: 0.2, ease: "easeOut" as const };

  useEffect(() => {
    const check = () => setIsMobile(window.innerWidth < 1024);
    check();
    window.addEventListener("resize", check);
    return () => window.removeEventListener("resize", check);
  }, []);

  /** 移动端关闭侧边栏后自动关闭 overlay */
  useEffect(() => {
    if (!isMobile) {
      setMobileSidebarOpen(false);
    }
  }, [isMobile, setMobileSidebarOpen]);

  // ---- 意见反馈对话框 ----
  const [feedbackOpen, setFeedbackOpen] = useState(false);

  // ---- 提升 usePathname 到父组件，减少子组件 context 订阅 re-render ----
  const pathname = usePathname();
  // 2026-11-05：新增话题改走客户端路由——window.location.assign 整页刷新会
  // 摧毁模块级单例（深度研究 live-state / EventSource），导致后台运行的话题
  // 「返回查看就消失」，且刷新竞态造成一次点击双开话题的观感。
  const router = useRouter();

  // ✅ pathname 变化时一次性计算所有激活项，O(N) 而非每个 item 单独判断
  const activeSet = useMemo(() => {
    const set = new Set<string>();
    [...visibleMainNav, ...visibleBottomNav].forEach((item) => {
      if (item.href === "/workspace/chat") {
        // P1-2 修复（2026-07-24）：收窄 active 判断，避免 /workspace/automations 等页面误高亮
        if (pathname === "/workspace/chat" || pathname.startsWith("/workspace/chat/")) {
          set.add(item.href);
        }
      } else if (item.href === "/brain/agents") {
        if (pathname === "/brain/agents" || pathname.startsWith("/brain/agents/")) {
          set.add(item.href);
        }
      } else if (item.href === "/brain/memory") {
        if (
          (pathname.startsWith("/brain/") && !pathname.startsWith("/brain/agents")) ||
          pathname.startsWith("/knowledge") ||
          pathname.startsWith("/settings/industry-packs") ||
          pathname.startsWith("/industry-packs") ||
          pathname.startsWith("/plugins")
        ) {
          set.add(item.href);
        }
      } else if (item.href === "/files") {
        if (pathname === "/files" || pathname.startsWith("/files/") || pathname.startsWith("/knowledge/")) {
          set.add(item.href);
        }
      } else if (item.href === "/settings") {
        if (pathname.startsWith("/settings") && !pathname.startsWith("/settings/industry-packs")) {
          set.add(item.href);
        }
      } else if (pathname === item.href || pathname.startsWith(`${item.href}/`)) {
        set.add(item.href);
      }
    });
    return set;
  }, [pathname, visibleMainNav, visibleBottomNav]);

  // ✅ 稳定引用：activeSet 不变时 isActive 引用不变
  // → SidebarNavItem 收到相同 boolean 时 memo 浅比较通过，跳过重渲染
  const isActive = useCallback(
    (href: string) => activeSet.has(href),
    [activeSet],
  );

  const localizeItem = useCallback(
    (item: NavItem): NavItem => ({
      ...item,
      label: NAV_LABEL_KEYS[item.href] ? t(NAV_LABEL_KEYS[item.href]) : item.label,
      description: NAV_DESC_KEYS[item.href] ? t(NAV_DESC_KEYS[item.href]) : item.description,
    }),
    [t],
  );

  // ---- 桌面端始终可见 ----
  const showContentDesktop = !isMobile;

  /** 侧边栏内容 */
  const sidebarContent = (
    <div
      className={cn(
        "bg-sidebar border-sidebar-border flex h-full flex-col border-r",
        "overflow-hidden",
      )}
    >
      {/* 品牌与折叠区 */}
      <div
        className={cn(
          "flex h-14 items-center px-4 transition-all duration-150 shrink-0",
          sidebarCollapsed ? "justify-center" : "justify-between"
        )}
      >
        <Link
          href={siteConfig.defaultRoute}
          onPointerEnter={() => prewarmWorkspaceRoute(siteConfig.defaultRoute)}
          onFocus={() => prewarmWorkspaceRoute(siteConfig.defaultRoute)}
          className={cn(
            "text-foreground font-semibold text-sm whitespace-nowrap transition-all duration-150 rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50",
            sidebarCollapsed ? "opacity-0 w-0 overflow-hidden" : "opacity-100 w-auto px-1 -ml-1"
          )}
          onClick={() => isMobile && setMobileSidebarOpen(false)}
        >
          <img
            src="/logos/orrix-full.png"
            alt={siteConfig.name}
            className="h-4 w-auto"
          />
        </Link>
        {!isMobile && (
          <button
            type="button"
            onClick={toggleSidebar}
            className="text-muted-foreground hover:text-foreground flex size-7 items-center justify-center rounded-lg transition-colors hover:bg-accent/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
            aria-label={sidebarCollapsed ? t("sidebar.expand") : t("sidebar.collapse")}
          >
            {sidebarCollapsed ? (
              <PanelLeftOpen className="size-[18px]" />
            ) : (
              <PanelLeftClose className="size-[18px]" />
            )}
          </button>
        )}
      </div>

      {/* 主导航（业务层） */}
      <nav className="flex-1 space-y-1 overflow-y-auto overflow-x-hidden px-3 py-2">
        {visibleMainNav.map((item) => {
          // "最近"使用可展开面板（SidebarRecent），其余用标准导航项
          if (item.href === "/recent") {
            return (
              <SidebarRecent
                key={item.href}
                collapsed={sidebarCollapsed}
              />
            );
          }
          // "智慧大脑"使用下拉折叠面板（SidebarBrain）
          if (item.href === "/brain/memory") {
            return (
              <SidebarBrain
                key={item.href}
                collapsed={sidebarCollapsed}
                isActive={isActive(item.href)}
              />
            );
          }
          // "内容工厂"使用下拉折叠面板（SidebarGrowth）—— 工作台/项目管理/素材库
          if (item.href === "/growth") {
            return (
              <SidebarGrowth
                key={item.href}
                collapsed={sidebarCollapsed}
                isActive={isActive(item.href)}
              />
            );
          }
          // 【新对话】右侧【+】：随时新增话题框，正在沟通的对话继续在后台运行
          if (item.href === "/workspace/chat") {
            return (
              <div key={item.href} className="flex items-center gap-1">
                <div className="flex-1 min-w-0">
                  <SidebarNavItem
                    item={localizeItem(item)}
                    collapsed={sidebarCollapsed}
                    isActive={isActive(item.href)}
                  />
                </div>
                {!sidebarCollapsed && (
                  <button
                    type="button"
                    title="新增话题（当前对话继续在后台运行）"
                    aria-label="新增话题"
                    onClick={(e) => {
                      e.stopPropagation();
                      useChatTopicsStore.getState().addTopic();
                      if (pathname !== "/workspace/chat") router.push("/workspace/chat");
                      if (isMobile) setMobileSidebarOpen(false);
                    }}
                    className="shrink-0 flex items-center justify-center size-6 rounded-md text-muted-foreground hover:text-foreground hover:bg-accent/60 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
                  >
                    <Plus className="size-3.5" />
                  </button>
                )}
              </div>
            );
          }
          return (
            <SidebarNavItem
              key={item.href}
              item={localizeItem(item)}
              collapsed={sidebarCollapsed}
              isActive={isActive(item.href)}
            />
          );
        })}
      </nav>

      {/* 底部固定块：意见反馈 + 决策层（审批 / 设置）— mt-auto 贴底 */}
      <div className="mt-auto space-y-1 px-3 py-3 shrink-0">
        {/* 意见反馈入口（审批上方） */}
        <button
          type="button"
          onClick={() => setFeedbackOpen(true)}
          title={t("sidebar.feedbackHint")}
          aria-label={t("sidebar.feedbackAria")}
          className={cn(
            "flex items-center rounded-lg h-10 text-sm font-medium transition-all duration-150 relative group/feedback w-full",
            "text-muted-foreground hover:bg-accent/50 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50",
            sidebarCollapsed ? "gap-0 justify-center px-0" : "gap-3 px-3",
          )}
        >
          <MessageSquarePlus
            className={cn(
              "size-[18px] shrink-0 transition-transform duration-200 group-hover/feedback:scale-110 text-muted-foreground",
            )}
          />
          <span
            className={cn(
              "truncate overflow-hidden whitespace-nowrap transition-all duration-150 ease-in-out inline-block",
              sidebarCollapsed ? "opacity-0 w-0" : "opacity-100 w-auto",
            )}
          >
            {t("sidebar.feedbackAria")}
          </span>
        </button>

        {visibleBottomNav.map((item) => {
          // "审批"项带待处理数量 badge
          if (item.href === "/approvals") {
            return (
              <SidebarNavItem
                key={item.href}
                item={localizeItem(item)}
                collapsed={sidebarCollapsed}
                isActive={isActive(item.href)}
                count={pendingCount}
              />
            );
          }
          return (
            <SidebarNavItem
              key={item.href}
              item={localizeItem(item)}
              collapsed={sidebarCollapsed}
              isActive={isActive(item.href)}
            />
          );
        })}
      </div>
    </div>
  );

  // ---- 渲染逻辑 ----
  return (
    <>
      {/* ========== 桌面端：固定宽度侧边栏（带动画） ========== */}
      {showContentDesktop && (
        <motion.aside
          initial={false}
          animate={{ width: sidebarCollapsed ? 60 : 220 }}
          transition={sidebarTransition}
          className="hidden h-full shrink-0 lg:block"
          style={{ overflow: "hidden" }}
        >
          {sidebarContent}
        </motion.aside>
      )}

      {/* ========== 移动端：overlay 模式 ========== */}
      {isMobile && (
        <AnimatePresence>
          {mobileSidebarOpen && (
            <>
              {/* 遮罩 */}
              <motion.div
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={sidebarTransition}
                className="bg-black/50 fixed inset-0 z-40"
                onClick={() => setMobileSidebarOpen(false)}
              />

              {/* 侧边栏面板 */}
              <motion.aside
                initial={{ x: -220 }}
                animate={{ x: 0 }}
                exit={{ x: -220 }}
                transition={sidebarTransition}
                className="fixed left-0 top-0 z-50 h-full w-[220px]"
              >
                {/* 移动端关闲按钮 */}
                <div className="absolute right-3 top-3 z-10">
                  <button
                    type="button"
                    onClick={() => setMobileSidebarOpen(false)}
                    className="hover:bg-sidebar-accent text-muted-foreground hover:text-sidebar-foreground flex size-7 items-center justify-center rounded-full transition-colors"
                    aria-label={t("sidebar.close")}
                  >
                    <X className="size-4" />
                  </button>
                </div>
                {sidebarContent}
              </motion.aside>
            </>
          )}
        </AnimatePresence>
      )}

      {/* 意见反馈对话框（全局唯一实例，桌面/移动端共用） */}
      <FeedbackDialog open={feedbackOpen} onOpenChange={setFeedbackOpen} />
    </>
  );
}

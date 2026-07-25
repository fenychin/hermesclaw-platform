"use client";

import React, { useState, useSyncExternalStore, Suspense } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useSession } from "next-auth/react";
import { useUser } from "@/hooks/use-user";
import { useWorkspaceData } from "@/hooks/use-workspace";
import type { WorkspaceRole } from "@/lib/workspace-roles";
import {
  X,
  User,
  Settings,
  CreditCard,
  Shield,
  Code,
  Sparkles,
  Building2,
  Users,
  Cpu,
  Plug,
  GitBranch,
  ShieldCheck,
  ScrollText,
  ShieldAlert,
  Palette,
  PackageOpen,
  Globe,
  MessageSquare,
  Server,
  // §L.18：从智慧大脑收回的 4 个治理面入口
  LayoutGrid,
  Search,
  FileEdit,
  Cloud,
  ChevronDown,
} from "lucide-react";
import Link from "next/link";
import { cn } from "@/lib/utils";

/** 设置中心 4 大类分组（P1：设置中心重构） */
/** P2-折叠：默认展开的分组 key；其余分组默认折叠 */
const DEFAULT_EXPANDED_GROUP_KEYS: ReadonlySet<string> = new Set(["account", "workspace"]);
const SETTINGS_GROUPS = [
  {
    key: "account",
    label: "账户与计费",
    items: [
      { label: "个人资料", href: "/settings/profile", icon: User },
      { label: "偏好设置", href: "/settings/preferences", icon: Settings },
      { label: "账户账单", href: "/settings/billing", icon: CreditCard },
      { label: "受保护密钥", href: "/settings/secrets", icon: Shield },
      { label: "API 密钥", href: "/settings/api-keys", icon: Code },
    ],
  },
  {
    key: "workspace",
    label: "工作空间",
    items: [
      { label: "企业信息", href: "/settings/system?section=company", icon: Building2 },
      { label: "团队与权限", href: "/settings/team", icon: Users },
      { label: "品牌设置", href: "/settings/system?section=brand", icon: Palette },
    ],
  },
  {
    key: "agents-integrations",
    label: "智能体与集成",
    items: [
      { label: "模型路由", href: "/settings/models", icon: Cpu },
      { label: "自动化等级", href: "/settings/automation", icon: ShieldCheck },
      { label: "连接器授权", href: "/settings/system?section=connectors", icon: Plug },
      { label: "渠道", href: "/settings/channels", icon: MessageSquare },
      { label: "MCP Servers", href: "/settings/mcp-servers", icon: Server },
      { label: "能力注册", href: "/settings/capabilities", icon: Cpu },
      { label: "行业包管理", href: "/industry-packs", icon: PackageOpen },
      // SEARCH-P2-#101：浏览器画像（用于 L3 实时浏览器接管 + CF / captcha 拦截场景）
      { label: "浏览器画像", href: "/settings/system?section=browser-profiles", icon: Globe },
      // §L.18：从智慧大脑收回的 4 个治理面入口（合适的时候再提炼为独立分区）
      { label: "协作看版", href: "/workspace/agents/kanban", icon: LayoutGrid },
      { label: "topK 检索", href: "/brain/memory-search", icon: Search },
      { label: "自学习草稿", href: "/brain/skill-drafts", icon: FileEdit },
      { label: "Supermemory", href: "/brain/supermemory", icon: Cloud },
    ],
  },
  {
    key: "governance",
    label: "治理与审计",
    items: [
      { label: "Harness 治理", href: "/settings/harness-governance", icon: ShieldCheck },
      { label: "Harness 审批", href: "/settings/harness", icon: GitBranch },
      { label: "审计日志", href: "/settings/system?section=audit", icon: ScrollText },
      { label: "AGENTS 规则", href: "/settings/agents", icon: ShieldAlert, ownerOnly: true },
    ],
  },
];

function SettingsSidebarNav() {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const { data: session } = useSession();
  const { members } = useWorkspaceData();

  // P2-折叠：分组展开/折叠状态；初始默认仅展开「账户与计费」「工作空间」
  const [expandedKeys, setExpandedKeys] = useState<Set<string>>(
    () => new Set(DEFAULT_EXPANDED_GROUP_KEYS),
  );

  const toggleGroup = (key: string) => {
    setExpandedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) {
        next.delete(key);
      } else {
        next.add(key);
      }
      return next;
    });
  };

  const currentRole: WorkspaceRole | undefined = members.find(
    (m) => m.email === session?.user?.email,
  )?.role as WorkspaceRole | undefined;

  const checkIsActive = (href: string) => {
    const url = new URL(href, "http://localhost");
    const itemPathname = url.pathname;
    const itemSection = url.searchParams.get("section");

    if (pathname !== itemPathname) return false;

    if (itemSection) {
      const currentSection = searchParams.get("section") || "company";
      return currentSection === itemSection;
    }

    if (pathname === "/settings/system") {
      const currentSection = searchParams.get("section");
      return !currentSection || currentSection === "company";
    }

    return true;
  };

  return (
    <nav className="space-y-5 overflow-y-auto pr-1 flex-1 min-h-0 select-none">
      {SETTINGS_GROUPS.map((group) => {
        const visibleItems = group.items.filter(
          (item) => !item.ownerOnly || currentRole === "OWNER",
        );
        if (visibleItems.length === 0) return null;

        const isExpanded = expandedKeys.has(group.key);
        // P2-折叠：若分组当前处于折叠态，但有匹配当前路由的子项，
        // 则自动展开该分组（避免用户进入子页面后侧栏"消失"）
        const hasActiveItem = visibleItems.some((item) =>
          checkIsActive(item.href),
        );
        const showItems = isExpanded || (hasActiveItem && !isExpanded);

        return (
          <div key={group.key} className="space-y-0.5">
            <button
              type="button"
              onClick={() => toggleGroup(group.key)}
              aria-expanded={isExpanded}
              className="w-full flex items-center justify-between px-3 mb-1.5 group cursor-pointer select-none"
            >
              <span className="text-[10px] text-muted-foreground/40 font-semibold uppercase tracking-wider group-hover:text-muted-foreground/70 transition-colors">
                {group.label}
              </span>
              <ChevronDown
                className={cn(
                  "size-3 text-muted-foreground/40 transition-transform duration-200 group-hover:text-muted-foreground/70",
                  !isExpanded && "-rotate-90",
                )}
              />
            </button>
            {showItems &&
              visibleItems.map((item) => {
                const Icon = item.icon;
                const isActive = checkIsActive(item.href);

                return (
                  <Link
                    key={item.href}
                    href={item.href}
                    className={cn(
                      "flex items-center gap-2.5 px-3 h-9 rounded-lg text-xs transition-all relative cursor-pointer",
                      isActive
                        ? "bg-card text-foreground font-semibold border-l-2 border-l-brand rounded-l-none"
                        : "text-muted-foreground hover:text-foreground hover:bg-card/40",
                    )}
                  >
                    <Icon
                      className={cn(
                        "size-3.5",
                        isActive ? "text-brand" : "text-muted-foreground",
                      )}
                    />
                    <span>{item.label}</span>
                  </Link>
                );
              })}
          </div>
        );
      })}
    </nav>
  );
}

export default function SettingsLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const pathname = usePathname();
  const router = useRouter();
  const { data: session } = useSession();
  const { plan } = useUser();
  const mounted = useSyncExternalStore(
    () => () => {},
    () => true,
    () => false,
  );

  const isSettingsPage = pathname.startsWith("/settings");

  // 如果没有挂载，提供骨架屏避免 hydration mismatch
  if (!mounted) {
    return (
      <div className="flex h-screen bg-background text-foreground font-sans animate-pulse">
        <div className="w-[220px] bg-card border-r border-border" />
        <div className="flex-1 bg-background" />
      </div>
    );
  }

  // 只要不是以 /settings 开头的页面，进行直通渲染，绝不破坏原有页面布局
  if (!isSettingsPage) {
    return <>{children}</>;
  }

  const userEmail = session?.user?.email || "guest@hermesclaw.ai";

  const getBadgeStyle = () => {
    switch (plan) {
      case "pro":
        return { text: "专业", style: "text-brand bg-brand/10 border-brand/20" };
      case "enterprise":
        return { text: "企业", style: "text-warning bg-warning/10 border-warning/20" };
      default:
        return { text: "免费", style: "text-muted-foreground bg-muted border-border" };
    }
  };

  const badge = getBadgeStyle();

  return (
    <div className="flex h-screen bg-background text-foreground font-sans select-none overflow-hidden relative">
      {/* 左侧导航栏 (宽 220px, bg var(--card), border-r var(--border)) */}
      <div className="w-[220px] bg-card border-r border-border flex flex-col justify-between p-4 shrink-0 relative">
        <div className="flex flex-col gap-6 flex-1 min-h-0">
          {/* 顶部 Logo 与区域标识 */}
          <div className="flex items-center justify-between px-1 select-none pt-2 shrink-0">
            <div className="flex items-center gap-2">
              <div className="flex size-7 items-center justify-center rounded-lg bg-gradient-to-br from-brand to-chart-1 shadow-md shadow-brand/10 shrink-0">
                <svg
                  className="size-3.5 text-foreground"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                >
                  <path d="M12 2L2 7l10 5 10-5-10-5z" />
                  <path d="M2 17l10 5 10-5" />
                  <path d="M2 12l10 5 10-5" />
                </svg>
              </div>
              <span className="text-foreground text-sm font-bold tracking-wide">
                设置中心
              </span>
            </div>
            {/* 关闭按钮 (X，右上角) */}
            <button
              onClick={() => router.push("/workspace/chat")}
              className="flex size-6 items-center justify-center rounded-md border border-border bg-card text-muted-foreground hover:text-foreground hover:border-border transition-all duration-200 shadow-sm cursor-pointer group"
              title="关闭设置"
            >
              <X className="size-3 group-hover:rotate-90 transition-transform duration-300" />
            </button>
          </div>

          {/* 导航菜单部分 */}
          <Suspense fallback={<div className="text-xs text-hint p-3">加载中...</div>}>
            <SettingsSidebarNav />
          </Suspense>
        </div>

        {/* 底部展示用户邮箱 + 套餐徽章 */}
        <div className="border-t border-border pt-3 pb-1 flex flex-col gap-1.5 px-1 min-w-0 shrink-0">
          <div className="text-xs text-muted-foreground truncate select-all" title={userEmail}>
            {userEmail}
          </div>
          <div className="flex items-center gap-1.5">
            <span className={cn("inline-flex items-center px-1.5 py-0.5 rounded-md text-[9px] font-semibold border leading-none select-none", badge.style)}>
              {badge.text}
            </span>
            {plan !== "free" && (
              <Sparkles className="size-3 text-brand fill-brand" />
            )}
          </div>
        </div>
      </div>

      {/* 右侧内容区 (bg-background, flex-1) */}
      <div className="flex-1 bg-background flex flex-col relative h-full">
        {/* 主内容载体 (max-w 900px, 居中) */}
        <div className="flex-1 overflow-y-auto px-8 py-12 md:px-16 lg:px-24">
          <div className="max-w-[900px] w-full mx-auto min-h-full pb-12">
            {children}
          </div>
        </div>
      </div>
    </div>
  );
}

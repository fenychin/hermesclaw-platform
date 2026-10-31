"use client";

import React, { useState, useSyncExternalStore, Suspense } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useSession } from "next-auth/react";
import { useTranslations } from "next-intl";
import { useUser } from "@/hooks/use-user";
import { useWorkspaceData } from "@/hooks/use-workspace";
import { type WorkspaceRole } from "@/lib/workspace-roles";
import {
  X,
  User,
  Settings,
  CreditCard,
  Gauge,
  Shield,
  Sparkles,
  Cpu,
  Plug,
  GitBranch,
  ShieldCheck,
  ScrollText,
  Globe,
  MessageSquare,
  MessageCircle,
  // §L.18：从智慧大脑收回的 4 个治理面入口
  Search,
  FileEdit,
  ChevronDown,
  Activity,
} from "lucide-react";
import Link from "next/link";
import { cn } from "@/lib/utils";

/**
 * 设置中心分组（P1：设置中心重构；MVP 简化）
 *
 * MVP 发布策略（按"保护核心机密 + 不暴露未完成能力"原则收敛）：
 * - 隐藏「工作空间」分组（企业信息 / 团队与权限 / 品牌设置）：避免暴露组织治理细节。
 * - 隐藏「受保护密钥」「API 密钥」：写入链路已闭环但读取链路断裂（decrypt 死代码、
 *   bcrypt.compare 无验签方），UI 暴露会让用户误以为"配置即生效"，待下游消费方
 *   （agent runtime Secret 解密、middleware ApiKey 验签）落地后再放出。
 * - 隐藏「Supermemory」：implementationStage="design-only"，0% 实现、零下游消费方，
 *   页面渲染 4 阶段演进图会误导用户。
 * - 隐藏「AGENTS 规则」：/api/agents-md 已 DEPRECATED 不返回 content，页面静默失败；
 *   AGENTS.md 物理文件保护 OK（restricted-blocklist 三重拦截），引导用户通过 Git 查看。
 * - 默认展开「账户与计费」分组，便于用户首屏完成个人资料配置。
 *
 * 所有被隐藏的页面文件保留，可通过直接 URL 访问，便于后续阶段恢复。
 */
type SettingsNavItem = {
  labelKey: string;
  href: string;
  icon: React.ComponentType<{ className?: string }>;
  ownerOnly?: boolean;
  /** 仅管理员（OWNER / ADMIN）可见：用于模型路由等基础设施配置入口 */
  adminOnly?: boolean;
};

type SettingsGroup = {
  key: string;
  labelKey: string;
  items: SettingsNavItem[];
};

const DEFAULT_EXPANDED_GROUP_KEYS: ReadonlySet<string> = new Set(["account"]);
const SETTINGS_GROUPS: SettingsGroup[] = [
  {
    key: "account",
    labelKey: "groups.account",
    items: [
      { labelKey: "items.profile", href: "/settings/profile", icon: User },
      { labelKey: "items.preferences", href: "/settings/preferences", icon: Settings },
      // 用量管理：真实模型 / token 用量与积分消耗 — 对所有登录用户开放（查看自己的用量）
      // 2026-08-28：从 adminOnly 改为全量开放（原「邀约测试阶段仅管理员」策略撤销）
      { labelKey: "items.usage", href: "/settings/usage", icon: Gauge },
      // 订阅管理：仅全局管理员可见（购买/积分/发票入口）
      { labelKey: "items.billing", href: "/settings/billing", icon: CreditCard, adminOnly: true },
      // 安全设置：修改密码、两步验证、活跃设备 — 邀约闭环用户首次登录后在此修改临时密码
      { labelKey: "items.security", href: "/settings/security", icon: Shield },
      // MVP 简化：隐藏「受保护密钥」与「API 密钥」——读取链路断裂，待下游消费方落地后恢复
      // { label: "受保护密钥", href: "/settings/secrets", icon: Shield },
      // { label: "API 密钥", href: "/settings/api-keys", icon: Code },
    ],
  },
  // 「工作空间」分组已在 MVP 简化中隐藏：企业信息、团队与权限、品牌设置
  // 如需恢复，将下方注释块加入 SETTINGS_GROUPS 即可：
  // {
  //   key: "workspace",
  //   label: "工作空间",
  //   items: [
  //     { label: "企业信息", href: "/settings/system?section=company", icon: Building2 },
  //     { label: "团队与权限", href: "/settings/team", icon: Users },
  //     { label: "品牌设置", href: "/settings/system?section=brand", icon: Palette },
  //   ],
  // },
  {
    key: "agents-integrations",
    labelKey: "groups.agentsIntegrations",
    items: [
      // 模型管理（Model Picker + 路由配置）：基础设施级配置，仅管理员可见
      // —— 普通用户无操作价值（Key 由运维配 env），且 Provider 状态属内部运维情报
      { labelKey: "items.models", href: "/settings/models", icon: Cpu, adminOnly: true },
      { labelKey: "items.automation", href: "/settings/automation", icon: ShieldCheck },
      { labelKey: "items.connectors", href: "/settings/system?section=connectors", icon: Plug },
      // 渠道管理（OpenClaw 投递渠道）：基础设施级配置，仅管理员可见（2026-08-28，与模型管理对齐）
      // —— 渠道状态为 Gateway 全局态（非 workspace 隔离），普通用户配置会污染全服务器渠道路由
      { labelKey: "items.channels", href: "/settings/channels", icon: MessageSquare, adminOnly: true },
      // IM 渠道（Hermes webhook 入站：飞书/企微/Telegram/Discord）：按 workspace 隔离，全部登录用户可见；
      // 列表只读，写操作由后端 requireWritable（非 VIEWER）控制
      { labelKey: "items.imChannels", href: "/settings/im-channels", icon: MessageCircle },
      // 方案 A（2026-08-28）：MCP Server 折叠进连接器系统 —— 从 Settings 导航移除独立入口，
      // 普通用户无需区分 MCP 与连接器。页面保留（/settings/mcp-servers URL 可达），
      // 由连接器页（/brain/connectors）「通过 MCP 接入」入口跳转管理。
      // { labelKey: "items.mcp", href: "/settings/mcp-servers", icon: Server },
      // 能力注册表：Capability Registry 是基础设施级监控视图（系统自动注册组件 + 健康趋势），
      // 普通用户无操作价值且易误解为"需要手动注册"，仅全局管理员可见（与 models/channels 同款 adminOnly 惯例）
      { labelKey: "items.capabilities", href: "/settings/capabilities", icon: Cpu, adminOnly: true },
      // 集成健康：智慧大脑第三方 Skill/Connector/MCP/Plugin 状态与熔断器（只读诊断，adminOnly）
      { labelKey: "items.integrationHealth", href: "/settings/integrations-health", icon: Activity, adminOnly: true },
      // 行业包管理：与「智慧大脑 → 行业包」(brainNav，navigation.ts) 指向同一页面 /industry-packs，
      // 属于重复导航面，从设置侧栏移除（2026-08-28）。页面本身保留——/industry-packs 仍被
      // 仪表盘、升级弹窗、推荐工作流等深度链接引用，智慧大脑侧栏为唯一入口。
      // 如后续需要恢复独立入口，取消注释并重新引入 PackageOpen 图标即可。
      // { labelKey: "items.industryPacks", href: "/industry-packs", icon: PackageOpen },
      // SEARCH-P2-#101：浏览器画像（用于 L3 实时浏览器接管 + CF / captcha 拦截场景）
      { labelKey: "items.browserProfiles", href: "/settings/system?section=browser-profiles", icon: Globe },
      // §L.18：从智慧大脑收回的 4 个治理面入口（合适的时候再提炼为独立分区）
      // 2026-08-29：原 /brain/memory-search 独立页已收编为 /brain/memory 的
      // 「策略配置」Tab（MemoryRevisionPanel，即 topK 配置处）；检索调试面板
      // （MemorySearchPanel）暂时下线不渲染（组件保留，后端 /api/brain/memory/search
      // 数据链路不变），恢复方式见 memory-view.tsx admin 视图注释。
      // 入口仍指深链 ?view=admin，仅管理员可见（与模型管理同款 adminOnly 惯例）
      { labelKey: "items.topK", href: "/brain/memory?view=admin", icon: Search, adminOnly: true },
      // 自学习草稿：治理面（技能升级审批），普通用户无直接使用价值，仅管理员可见
      // （2026-08-29，与 models/channels 同款 adminOnly 惯例；页面已同步加全局管理员守卫）
      { labelKey: "items.skillDrafts", href: "/brain/skill-drafts", icon: FileEdit, adminOnly: true },
      // MVP 简化：隐藏「Supermemory」——0% 实现、零下游消费方，待 V2 落地后恢复
      // { label: "Supermemory", href: "/brain/supermemory", icon: Cloud },
    ],
  },
  {
    key: "governance",
    labelKey: "groups.governance",
    items: [
      // MVP 简化：合并「Harness 治理」入口到「Harness 审批」页面（导航层合并）
      // 治理页面仍可通过 /settings/harness-governance 直接访问，或从审批页面顶部按钮跳转
      // { label: "Harness 治理", href: "/settings/harness-governance", icon: ShieldCheck },
      { labelKey: "items.harness", href: "/settings/harness", icon: GitBranch },
      // 2026-08-29 收敛：审计日志含项目构建过程等内部治理情报，仅管理员可见（与 models/channels 同款 adminOnly 惯例）
      { labelKey: "items.audit", href: "/settings/system?section=audit", icon: ScrollText, adminOnly: true },
      // MVP 简化：隐藏「AGENTS 规则」——/api/agents-md 已 DEPRECATED，页面静默失败；
      // AGENTS.md 物理文件保护 OK，引导用户通过 Git 查看。待 ContextBroker 落地后恢复。
      // { label: "AGENTS 规则", href: "/settings/agents", icon: ShieldAlert, ownerOnly: true },
    ],
  },
];

function SettingsSidebarNav() {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const { data: session } = useSession();
  const { members } = useWorkspaceData();
  const t = useTranslations("settings");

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

  // 2026-08-28 绕过修复：adminOnly 板块以全局管理员（User.role === "admin"）判定，
  // workspace 角色可被个人 ws-user-* workspace 的 OWNER 身份绕过
  const isGlobalAdmin = session?.user?.role === "admin";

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
          (item) =>
            (!item.ownerOnly || currentRole === "OWNER") &&
            (!item.adminOnly || isGlobalAdmin),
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
                {t(group.labelKey)}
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
                    <span>{t(item.labelKey)}</span>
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
  const t = useTranslations("settings");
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

  // 移除硬编码 guest@hermesclaw.ai 兜底 —— session 缺失时显示空串，避免假数据误导
  const userEmail = session?.user?.email || "";

  const getBadgeStyle = () => {
    switch (plan) {
      case "pro":
        return { text: t("plan.pro"), style: "text-brand bg-brand/10 border-brand/20" };
      case "enterprise":
        return { text: t("plan.enterprise"), style: "text-warning bg-warning/10 border-warning/20" };
      default:
        return { text: t("plan.free"), style: "text-muted-foreground bg-muted border-border" };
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
              {/* 顶部区域图标：单色描边，不带渐变/底色（与 UI 统一规范一致） */}
              <div className="flex size-7 items-center justify-center shrink-0">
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
                {t("title")}
              </span>
            </div>
            {/* 关闭按钮 (X，右上角) */}
            <button
              onClick={() => router.push("/workspace/chat")}
              className="flex size-6 items-center justify-center rounded-md border border-border bg-card text-muted-foreground hover:text-foreground hover:border-border transition-all duration-200  cursor-pointer group"
              title={t("close")}
            >
              <X className="size-3 group-hover:rotate-90 transition-transform duration-300" />
            </button>
          </div>

          {/* 导航菜单部分 */}
          <Suspense fallback={<div className="text-xs text-hint p-3">{t("loading")}</div>}>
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

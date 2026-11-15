"use client";

import { useState, useEffect, useCallback, useRef, useMemo } from "react";
import Link from "next/link";
import { useSession } from "next-auth/react";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Globe,
  RefreshCw,
  Search,
  ShieldCheck,
  Sparkles,
  Store,
  Trash2,
  User,
  X,
  BookOpen,
} from "lucide-react";
import { PageHeader } from "@/components/common/page-header";
import { EmptyState } from "@/components/common/empty-state";
import { PageTransition } from "@/components/common/PageTransition";
import {
  OFFICIAL_OFFICE_APPS,
  useOfficialOfficeApps,
  type OfficialOfficeApp,
} from "./_components/use-official-office-apps";
import { ConfirmModal as SharedConfirmModal } from "@/components/industry-packs/ConfirmModal";
import { cn } from "@/lib/utils";
import { fetchWithWorkspace } from "@/lib/api-client";
import {
  CLAWHUB_SKILL_CATEGORIES,
  clawhubCategoryLabel,
} from "@/data/clawhub-skill-meta";

// ============================================================
// 插件市场（2026-11-02 简洁市场改造，对齐官方插件市场范式）
//   一张卡片同时解决「安装 + 激活」：
//     未安装 → 「安装」按钮（点击即安装并激活）；
//     已安装 → 开关（开=激活，关=停用即软下线，可随时重开）。
//   分类语义：
//     公开 = 官方货架（对所有人开放）：官方精选插件 + 运行时内置技能目录 +
//            本地 dev 官方插件，均可浏览安装；
//     个人 = 我的已装库（所有来源安装的插件均进个人）：从公开货架安装的、
//            插件管理「新增精选插件」后安装的、对话框 LLM 安装的社区插件
//            （gh-*）、ClawHub 仓库直装的插件（origin=repo）。
//   数据三源合一（精选外部插件 / ClawHub 市场 / 本地 dev 市场）统一渲染，
//   激活真源为 Skill.status（active/inactive）：安装=幂等 upsert（可复活软删），
//   停用=既有软卸载链路（dev 插件复用 DELETE /api/plugins/external/dev:<id>
//   内建分支），全部复用既有 API，不新增后端。
//   官方办公应用（飞书 / 企微 / Slack MCP，2026-11-09）不再单独分区，作为
//   「办公应用」分类条目并入统一卡片：安装=按钮，已装=开关，
//   走 /api/plugins/official/<pluginId>/install 的 install/uninstall 动作。
//   ClawHub 外接仓库（clawhub.ai 排名榜直装）为独立内页 /plugins/clawhub，
//   入口收敛在本页右上角「ClawHub 插件仓库」按钮。
// UIRR 结论：✅ 复用 Skill.status 激活语义 + 既有安装/卸载 API（含 dev: 卸载
//   分支）+ PageHeader/ConfirmModal/switch 范式；🆕 仅自研前端统一卡片/分区组件。
// ============================================================

interface ExternalPlugin {
  id: string;
  name: string;
  description: string;
  repo: string;
  repoUrl: string;
  stars: number;
  category: string;
  tags: string[];
  icon: string;
  mcpSetup?: { serverName: string; command: string; args: string[] };
}

/** Clawhub 市场技能视图（GET /api/plugins/clawhub 返回项） */
interface ClawhubSkillView {
  name: string;
  nameZh: string | null;
  description: string;
  emoji: string | null;
  category: string;
  categoryZh: string;
  usageZh: string[];
  trigger: string | null;
  /** 真实前置依赖 / 能力缺口（仅在有硬性前提时返回） */
  requiresZh?: string[];
  eligible: boolean;
  source: string | null;
  homepage: string | null;
  blockedByAllowlist: boolean;
  missing: string | null;
  installed: boolean;
  installStatus: string | null;
  skillId: string | null;
  /** 清单来源：catalog=运行时内置目录（官方货架）；repo=仓库直装物化（个人已装） */
  origin?: "catalog" | "repo" | null;
}

/** Clawhub 技能详情（GET /api/plugins/clawhub/[name] 返回项） */
interface ClawhubSkillDetail extends ClawhubSkillView {
  skillMdContent: string | null;
}

/** 本地 dev 市场条目（GET /api/plugins/dev-marketplace 返回项） */
interface DevMarketplaceEntry {
  manifest: {
    id: string;
    name: string;
    description: string;
    version: string;
    category: string;
    icon: string;
    author: string;
    capabilities: string[];
  };
  skillMdValid: boolean;
  skillMdErrors: string[];
  installed: boolean;
  installedVersion: string | null;
  upgradable: boolean;
  skillId: string | null;
}

/** 插件分类键（六大分类，与 CLAWHUB_SKILL_CATEGORIES 键序一致） */
type PluginCategoryKey = keyof typeof CLAWHUB_SKILL_CATEGORIES;

/** 精选外部插件旧分类 → 六大插件分类映射 */
const EXTERNAL_CATEGORY_TO_PLUGIN: Record<string, PluginCategoryKey> = {
  office: "office",
  tools: "utilities",
  browser: "utilities",
  mcp: "utilities",
  "memory-rag": "utilities",
  skills: "productivity",
};

/** 插件分类键 → 中文名 */
const PLUGIN_CATEGORY_LABELS = CLAWHUB_SKILL_CATEGORIES;

/** 六大分类展示顺序（办公应用 → 实用工具 → 生产力 → 行业效率 → 内容创作 → 其他） */
const PLUGIN_CATEGORY_ORDER = Object.keys(CLAWHUB_SKILL_CATEGORIES);

/** dev 插件中文分类标签 → 六大分类键（plugin.json category 为自由中文标签） */
const DEV_CATEGORY_TO_KEY: Record<string, PluginCategoryKey> = Object.fromEntries(
  Object.entries(CLAWHUB_SKILL_CATEGORIES).map(([k, label]) => [label, k as PluginCategoryKey])
);

// ============================================================
// 统一市场条目（三源归一后交给卡片渲染的视图模型）
// ============================================================

interface MarketItem {
  /** 唯一键（external:<id> / clawhub:<name> / dev:<id>） */
  key: string;
  name: string;
  description: string;
  icon: string;
  category: PluginCategoryKey;
  installed: boolean;
  /** 处理器内部的 busy 标识（与 busyKey 比对） */
  busyId: string;
  /** dev 插件：仓库版本可升级 */
  upgradable: boolean;
  /** dev 插件：SKILL.md 校验状态（null = 非 dev 插件，不校验） */
  skillMdValid: boolean | null;
  skillMdErrors: string[];
  kind: "curated" | "clawhub" | "community" | "dev";
  /** 仅进「个人」：非官方货架条目（对话 LLM 安装的社区插件 / 仓库直装） */
  personalOnly: boolean;
  /** ClawHub 条目：仓库直装物化（origin=repo，用户本地工作区技能，恒驻「个人」） */
  repoOrigin: boolean;
  /** 精选外部插件详情页链接 */
  detailHref: string | null;
  /** 打开 ClawHub 中文详情弹窗 */
  openDetail: (() => void) | null;
  install: () => void;
  uninstall: (() => void) | null;
  /** dev 插件校验（仅 dev 卡片提供） */
  validate: (() => void) | null;
  /** 安装按钮置灰（缺运行依赖等硬性条件，如 pptx-generator 缺 python3） */
  installDisabled?: boolean;
  /** 置灰原因（可直接上屏） */
  disabledReason?: string | null;
}

// ============================================================
// 开关（激活/停用）—— 复用 settings 页 role="switch" 范式
// ============================================================

function PluginSwitch({
  checked,
  disabled,
  title,
  onToggle,
}: {
  checked: boolean;
  disabled: boolean;
  title: string;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={title}
      title={title}
      disabled={disabled}
      onClick={onToggle}
      data-state={checked ? "on" : "off"}
      className={cn(
        "relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors disabled:cursor-not-allowed disabled:opacity-50",
        checked ? "bg-primary" : "bg-muted"
      )}
    >
      <span
        className={cn(
          "inline-block size-3.5 rounded-full bg-background shadow transition-transform",
          checked ? "translate-x-[18px]" : "translate-x-[3px]"
        )}
      />
    </button>
  );
}

// ============================================================
// 统一市场卡片：图标 + 名称/描述 + 右侧「开关 或 安装」（无描边行式卡片）
//   未安装 → 安装按钮；已安装 → 开关（开=激活，关=停用/软卸载）
//   dev 插件附加：校验图标按钮 + 可更新时「更新」按钮
// ============================================================

function MarketCard({ item, busy }: { item: MarketItem; busy: boolean }) {
  const nameEl = item.detailHref ? (
    <Link
      href={item.detailHref}
      className="text-foreground text-sm font-medium leading-tight truncate hover:text-brand transition-colors"
    >
      {item.name}
    </Link>
  ) : item.openDetail ? (
    <button
      type="button"
      onClick={item.openDetail}
      className="text-foreground text-sm font-medium leading-tight truncate hover:text-brand transition-colors text-left"
      title="查看使用说明"
    >
      {item.name}
    </button>
  ) : (
    <span className="text-foreground text-sm font-medium leading-tight truncate">
      {item.name}
    </span>
  );

  return (
    <div
      className="flex items-center gap-3 rounded-lg px-2 py-2.5 transition-colors hover:bg-accent/40"
      data-testid={`plugin-card-${item.key}`}
    >
      <span className="text-2xl shrink-0 leading-none">{item.icon || "🧩"}</span>
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5 min-w-0">
          {nameEl}
          {item.upgradable && (
            <span
              className="inline-flex items-center rounded-full bg-warning/10 border border-warning/20 px-1.5 py-0.5 text-[10px] font-semibold text-warning shrink-0"
              title="仓库内有新版本，点击「更新」升级"
            >
              可更新
            </span>
          )}
          {item.skillMdValid === false && (
            <span
              className="inline-flex items-center gap-1 rounded-full bg-warning/10 border border-warning/20 px-1.5 py-0.5 text-[10px] font-semibold text-warning shrink-0"
              title={item.skillMdErrors.join("; ")}
            >
              <AlertTriangle className="size-2.5" />
              校验未通过
            </span>
          )}
          {item.installDisabled && !item.installed && (
            <span
              className="inline-flex items-center gap-1 rounded-full bg-muted border border-border px-1.5 py-0.5 text-[10px] font-semibold text-muted-foreground shrink-0"
              title={item.disabledReason ?? "运行环境未满足依赖条件"}
            >
              <AlertTriangle className="size-2.5" />
              缺依赖
            </span>
          )}
        </div>
        <p className="text-xs text-muted-foreground leading-relaxed truncate mt-0.5">
          {item.description || "（暂无描述）"}
        </p>
      </div>
      <div className="flex items-center gap-1.5 shrink-0">
        {/* dev 插件：SKILL.md 校验（图标按钮，保持卡片克制） */}
        {item.validate && (
          <button
            type="button"
            onClick={item.validate}
            disabled={busy}
            title="校验 SKILL.md"
            aria-label={`校验 ${item.name}`}
            className="inline-flex items-center rounded-lg border border-border px-2 py-1 text-muted-foreground hover:bg-accent hover:text-foreground transition-colors disabled:opacity-50"
          >
            <ShieldCheck className="size-3.5" />
          </button>
        )}
        {/* dev 插件可更新：更新按钮（安装语义，upsert 幂等） */}
        {item.upgradable && (
          <button
            type="button"
            onClick={item.install}
            disabled={busy}
            title={`更新${item.skillMdValid === false ? "（SKILL.md 校验未通过，请先修复）" : ""}`}
            className={cn(
              "inline-flex items-center gap-1 rounded-lg px-3 py-1 text-xs font-medium transition-colors disabled:opacity-50",
              item.skillMdValid === false
                ? "border border-border text-muted-foreground hover:bg-accent"
                : "bg-warning/10 border border-warning/30 text-warning hover:bg-warning/20"
            )}
          >
            {busy ? <RefreshCw className="size-3 animate-spin" /> : null}
            更新
          </button>
        )}
        {/* 核心：已安装 → 开关（激活/停用）；未安装 → 安装（安装即激活） */}
        {item.installed ? (
          <PluginSwitch
            checked
            disabled={busy || !item.uninstall}
            title={
              item.uninstall
                ? "停用插件（软下线，可随时重新安装）"
                : "本地 dev 插件请在插件创建器中更新或移除"
            }
            onToggle={() => item.uninstall?.()}
          />
        ) : (
          <button
            type="button"
            onClick={item.install}
            disabled={busy || item.skillMdValid === false || item.installDisabled}
            title={
              item.installDisabled
                ? item.disabledReason ?? "运行环境未满足该插件的依赖条件"
                : item.skillMdValid === false
                  ? "SKILL.md 校验未通过，请先修复后再安装"
                  : "安装并激活"
            }
            className={cn(
              "inline-flex items-center gap-1 rounded-lg px-3 py-1 text-xs font-medium transition-colors disabled:opacity-50",
              item.installDisabled
                ? "border border-border bg-muted/40 text-muted-foreground cursor-not-allowed"
                : "bg-accent text-foreground hover:bg-accent/80"
            )}
          >
            {busy ? <RefreshCw className="size-3 animate-spin" /> : null}
            安装
          </button>
        )}
      </div>
    </div>
  );
}

// ============================================================
// 分类分区：顶部分隔线 + 分类名 + 两列卡片网格 + 收起/展开
// ============================================================

function CategorySection({
  label,
  count,
  collapsed,
  onToggleCollapsed,
  children,
}: {
  label: string;
  count: number;
  collapsed: boolean;
  onToggleCollapsed: () => void;
  children: React.ReactNode;
}) {
  return (
    <section className="border-t border-border pt-5" data-category={label}>
      <div className="flex items-center gap-2 px-2 mb-1">
        <h3 className="text-sm font-semibold text-foreground">{label}</h3>
        <span className="text-[10px] text-hint">{count}</span>
      </div>
      {!collapsed && <div className="grid gap-x-8 md:grid-cols-2">{children}</div>}
      <button
        type="button"
        onClick={onToggleCollapsed}
        className="mt-1 inline-flex items-center gap-1 px-2 text-xs text-muted-foreground hover:text-foreground transition-colors"
      >
        <ChevronDown className={cn("size-3 transition-transform", collapsed && "-rotate-90")} />
        {collapsed ? "展开" : "收起"}
      </button>
    </section>
  );
}

// ============================================================
// Clawhub 技能详情弹窗（中文使用说明；点卡片名称打开）
// ============================================================

function ClawhubDetailModal({
  name,
  detail,
  loading,
  busy,
  onClose,
  onInstall,
  onUninstall,
}: {
  name: string;
  detail: ClawhubSkillDetail | null;
  loading: boolean;
  busy: boolean;
  onClose: () => void;
  onInstall: (skill: Pick<ClawhubSkillView, "name" | "nameZh">) => void;
  onUninstall: (skill: Pick<ClawhubSkillView, "name" | "nameZh">) => void;
}) {
  const display = detail
    ? { title: detail.nameZh || detail.name, sub: detail.nameZh ? detail.name : null }
    : { title: name, sub: null };
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <div className="w-full max-w-xl rounded-lg border border-border bg-card shadow-lg animate-in fade-in zoom-in-95 duration-200 max-h-[85vh] overflow-y-auto">
        {/* 头部：图标 + 中文名 + 操作 */}
        <div className="flex items-start justify-between gap-3 p-6 pb-4">
          <div className="flex items-center gap-3 min-w-0">
            <span className="text-4xl shrink-0 leading-none">
              {detail?.emoji || "🧩"}
            </span>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h2 className="text-foreground font-bold text-lg leading-tight">
                  {display.title}
                </h2>
                {detail?.installed && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-success/10 border border-success/20 px-2 py-0.5 text-[10px] font-semibold text-success shrink-0">
                    <CheckCircle2 className="size-2.5" />
                    已安装
                  </span>
                )}
                {detail?.categoryZh && (
                  <span className="inline-flex items-center rounded-md bg-brand/5 border border-brand/15 px-2 py-0.5 text-[10px] font-medium text-brand">
                    {detail.categoryZh}
                  </span>
                )}
              </div>
              {display.sub && (
                <div className="mt-0.5 font-mono text-[10px] text-muted-foreground truncate">
                  {display.sub}
                </div>
              )}
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1 text-muted-foreground hover:bg-accent transition-colors shrink-0"
            aria-label="关闭"
          >
            <X className="size-4" />
          </button>
        </div>

        <div className="px-6 pb-6 space-y-4">
          {loading ? (
            <div className="space-y-2">
              <div className="h-4 w-3/4 bg-accent animate-pulse rounded" />
              <div className="h-4 w-full bg-accent animate-pulse rounded" />
              <div className="h-4 w-2/3 bg-accent animate-pulse rounded" />
            </div>
          ) : !detail ? (
            <div className="rounded-lg border border-dashed border-border py-8 text-center text-xs text-muted-foreground">
              详情加载失败，请关闭后重试
            </div>
          ) : (
            <>
              {/* 中文说明 */}
              <p className="text-muted-foreground text-sm leading-relaxed">
                {detail.description || "（暂无说明）"}
              </p>

              {/* 使用指引 */}
              {detail.usageZh.length > 0 && (
                <div className="rounded-lg border border-border/50 bg-accent/20 p-4 space-y-2">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                    <BookOpen className="size-3.5 text-brand" />
                    使用指引
                  </div>
                  <ul className="space-y-1.5">
                    {detail.usageZh.map((u, i) => (
                      <li
                        key={i}
                        className="flex items-start gap-2 text-xs text-foreground/90 leading-relaxed"
                      >
                        <span className="mt-1.5 size-1 shrink-0 rounded-full bg-brand" />
                        {u}
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {/* 触发方式 */}
              {detail.trigger && (
                <div className="flex items-start gap-2 rounded-lg border border-info/20 bg-info/5 px-3 py-2.5 text-xs text-info">
                  <Sparkles className="size-3.5 shrink-0 mt-0.5" />
                  <span className="leading-relaxed">
                    <span className="font-semibold">触发方式：</span>
                    {detail.trigger}
                  </span>
                </div>
              )}

              {/* 依赖缺失（Runtime missing 归一化文案，解释为何无法安装） */}
              {!detail.eligible && detail.missing && (
                <div className="flex items-start gap-2 rounded-lg border border-destructive/25 bg-destructive/5 px-3 py-2.5 text-xs text-destructive">
                  <AlertTriangle className="size-3.5 shrink-0 mt-0.5" />
                  <span className="leading-relaxed">
                    <span className="font-semibold">依赖缺失：</span>
                    {detail.missing}。补齐依赖后可重新安装。
                  </span>
                </div>
              )}

              {/* 运行前提 / 能力边界（避免用户误以为插件能凭空完成外部动作） */}
              {detail.requiresZh && detail.requiresZh.length > 0 && (
                <div className="rounded-lg border border-warning/25 bg-warning/5 px-3 py-2.5 space-y-1.5">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-warning">
                    <AlertTriangle className="size-3.5" />
                    运行前提
                  </div>
                  <ul className="space-y-1">
                    {detail.requiresZh.map((r, i) => (
                      <li
                        key={i}
                        className="flex items-start gap-2 text-[11px] text-foreground/80 leading-relaxed"
                      >
                        <span className="mt-1.5 size-1 shrink-0 rounded-full bg-warning" />
                        {r}
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {/* SKILL.md 原文（折叠，保持原文不翻译） */}
              {detail.skillMdContent && (
                <details className="group rounded-lg border border-border/50">
                  <summary className="flex cursor-pointer select-none items-center gap-1.5 px-3 py-2 text-xs text-muted-foreground hover:text-foreground transition-colors">
                    <ChevronRight className="size-3 transition-transform group-open:rotate-90" />
                    插件定义原文（SKILL.md，保持原文）
                  </summary>
                  <pre className="max-h-64 overflow-auto border-t border-border/40 bg-muted/40 p-3 text-[11px] leading-relaxed text-foreground/80 whitespace-pre-wrap break-words">
                    {detail.skillMdContent}
                  </pre>
                </details>
              )}
            </>
          )}

          {/* 操作按钮 */}
          {detail && (
            <div className="flex items-center justify-end gap-2 pt-1">
              {detail.installed ? (
                <button
                  type="button"
                  onClick={() => onUninstall(detail)}
                  disabled={busy}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-border px-4 py-2 text-sm font-medium text-muted-foreground hover:bg-destructive/10 hover:text-destructive hover:border-destructive/30 transition-colors disabled:opacity-50"
                >
                  {busy ? (
                    <RefreshCw className="size-4 animate-spin" />
                  ) : (
                    <Trash2 className="size-4" />
                  )}
                  卸载
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => onInstall(detail)}
                  disabled={busy || !detail.eligible || detail.blockedByAllowlist}
                  title={
                    !detail.eligible || detail.blockedByAllowlist
                      ? detail.blockedByAllowlist
                        ? "该技能不在当前允许清单内，无法安装"
                        : detail.missing
                          ? `依赖缺失：${detail.missing}`
                          : "该技能当前不可安装（未满足运行条件）"
                      : undefined
                  }
                  className="inline-flex items-center gap-1.5 rounded-lg bg-brand px-5 py-2 text-sm font-semibold text-brand-foreground hover:bg-brand/90 transition-colors disabled:opacity-50"
                >
                  {busy ? (
                    <RefreshCw className="size-4 animate-spin" />
                  ) : (
                    <CheckCircle2 className="size-4" />
                  )}
                  安装
                </button>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

// ============================================================
// 主页面组件
// ============================================================

export default function PluginsPage() {
  // 插件管理是插件市场的治理面（仅全局管理员），入口收敛在本页右上角
  const { data: session } = useSession();
  const isGlobalAdmin = session?.user?.role === "admin";

  // 公开（市场全量可装）/ 个人（已安装）两大分类，默认公开
  const [scope, setScope] = useState<"public" | "personal">("public");
  const [loading, setLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState("");
  // 精选外部插件清单（来自 /api/plugins/external，含 DB 覆盖层与社区插件）
  const [externalList, setExternalList] = useState<ExternalPlugin[]>([]);
  // 外部插件已安装状态（pluginId → installed）
  const [externalStatus, setExternalStatus] = useState<Record<string, boolean>>({});
  // 正在安装/停用中的插件标识（精选插件用 id，ClawHub 用 name，dev 用 manifest.id）
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [toast, setToast] = useState<{
    type: "success" | "error";
    message: string;
  } | null>(null);

  // ============================================================
  // Clawhub 技能市场（页内 fetch 模式：进入页面拉一次，支持手动刷新）
  // ============================================================
  const [clawhubSkills, setClawhubSkills] = useState<ClawhubSkillView[]>([]);
  const [clawhubLoading, setClawhubLoading] = useState(true);
  // D4 降级：Runtime 不可用时 API 返回 degraded，前端展示黄条并回退 DB 已同步清单
  const [clawhubDegraded, setClawhubDegraded] = useState(false);
  // 详情弹窗：打开的技能名 + 已加载的详情数据（按 name 缓存避免重复请求）
  const [clawhubDetailName, setClawhubDetailName] = useState<string | null>(null);
  const [clawhubDetail, setClawhubDetail] = useState<ClawhubSkillDetail | null>(null);
  const [clawhubDetailLoading, setClawhubDetailLoading] = useState(false);
  const clawhubDetailCache = useRef<Map<string, ClawhubSkillDetail>>(new Map());

  // 本地 dev 市场（插件创建器闭环：开发 → 校验 → 安装 → 试用 → 更新）
  const [devPlugins, setDevPlugins] = useState<DevMarketplaceEntry[]>([]);
  const [devLoading, setDevLoading] = useState(true);
  const [devBusy, setDevBusy] = useState<string | null>(null);

  // 官方办公应用（MCP）：并入「办公应用」分类渲染，不单独分区
  const {
    state: officialAppState,
    loading: officialLoading,
    busyId: officialBusyId,
    install: installOfficialApp,
    uninstall: uninstallOfficialApp,
    installWithBotToken: installOfficialAppWithToken,
  } = useOfficialOfficeApps();

  // 分类分区收起状态（分类键 → 是否收起）
  const [collapsedCats, setCollapsedCats] = useState<Record<string, boolean>>({});

  // 二次确认弹窗状态
  const [confirmModal, setConfirmModal] = useState<{
    title: string;
    message: string;
    confirmLabel: string;
    danger: boolean;
    onConfirm: () => void;
  } | null>(null);

  // Slack 安装：未配置渠道凭据时就地输入 Bot Token（2026-11-15）
  const [slackTokenModal, setSlackTokenModal] = useState<{
    app: OfficialOfficeApp;
    token: string;
    error: string | null;
    submitting: boolean;
  } | null>(null);

  const showToast = useCallback((type: "success" | "error", message: string) => {
    setToast({ type, message });
    setTimeout(() => setToast(null), 4000);
  }, []);

  // ============================================================
  // 数据拉取：外部插件清单与安装状态
  // ============================================================

  const fetchExternalStatus = useCallback(async () => {
    try {
      const extRes = await fetchWithWorkspace("/api/plugins/external");
      if (extRes.ok) {
        const extData = await extRes.json();
        const statusMap: Record<string, boolean> = {};
        const list: ExternalPlugin[] = [];
        for (const p of extData?.data?.plugins ?? []) {
          statusMap[p.id] = !!p.installed;
          // 社区插件（gh-*）与精选清单合并展示；ClawHub 条目走市场清单，
          // official: 条目（MCP 能力：官方办公应用 + 用户自注册 MCP 服务）
          // 走 useOfficialOfficeApps / MCP 管理各自卡片，均不在此渲染（避免重复卡）
          if (
            !String(p.id).startsWith("clawhub:") &&
            !String(p.id).startsWith("official:")
          ) {
            list.push(p as ExternalPlugin);
          }
        }
        setExternalStatus(statusMap);
        setExternalList(list);
      }
    } catch {
      // 静默失败：状态不可用时按未安装展示，不阻断市场浏览
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchExternalStatus();
  }, [fetchExternalStatus]);

  // ============================================================
  // 数据拉取：Clawhub 技能市场清单（GET /api/plugins/clawhub）
  // ============================================================

  const fetchClawhubSkills = useCallback(async () => {
    setClawhubLoading(true);
    try {
      const res = await fetchWithWorkspace("/api/plugins/clawhub");
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error || "清单获取失败");
      setClawhubSkills(data?.data?.skills ?? []);
      setClawhubDegraded(Boolean(data?.data?.degraded));
    } catch {
      // 静默失败：市场分区展示空态，不阻断其他市场浏览
      setClawhubSkills([]);
      setClawhubDegraded(false);
    } finally {
      setClawhubLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchClawhubSkills();
  }, [fetchClawhubSkills]);

  // ============================================================
  // 数据拉取：本地 dev 市场（GET /api/plugins/dev-marketplace）
  // ============================================================

  const fetchDevPlugins = useCallback(async () => {
    setDevLoading(true);
    try {
      const res = await fetchWithWorkspace("/api/plugins/dev-marketplace");
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error || "dev 市场列表获取失败");
      setDevPlugins(data?.data?.plugins ?? []);
    } catch {
      // 静默失败：dev 分区展示空态，不阻断其他市场浏览
      setDevPlugins([]);
    } finally {
      setDevLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchDevPlugins();
  }, [fetchDevPlugins]);

  // 手动刷新：三源清单一并重拉
  const refreshAll = useCallback(() => {
    void fetchExternalStatus();
    void fetchClawhubSkills();
    void fetchDevPlugins();
  }, [fetchExternalStatus, fetchClawhubSkills, fetchDevPlugins]);

  // dev 插件校验（POST validate，报告以 toast 反馈）
  const handleDevValidate = useCallback(async (id: string) => {
    setDevBusy(id);
    try {
      const res = await fetchWithWorkspace("/api/plugins/dev-marketplace/validate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id }),
        signal: AbortSignal.timeout(60_000),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error || "校验请求失败");
      const report = data?.data?.report as { valid: boolean; errors: string[]; warnings: string[] };
      if (report?.valid) {
        showToast("success", `插件「${id}」校验通过`);
      } else {
        showToast("error", `校验未通过：${report?.errors?.join("; ") || "未知错误"}`);
      }
    } catch (err: unknown) {
      showToast("error", err instanceof Error ? err.message : "校验失败");
    } finally {
      setDevBusy(null);
    }
  }, [showToast]);

  // dev 插件安装 / 更新（POST install，confirm=true 走 L2 门禁）
  const handleDevInstall = useCallback(async (id: string) => {
    setDevBusy(id);
    try {
      const res = await fetchWithWorkspace("/api/plugins/dev-marketplace/install", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, confirm: true }),
        signal: AbortSignal.timeout(60_000),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error || "安装失败");
      // 本地即时补丁：POST 成功即翻转卡片，不等全量清单 refetch（ClawHub 源最慢；
      // 显式「刷新」按钮保留对账通道）
      const result = (data?.data ?? {}) as { updated?: boolean; version?: string };
      setDevPlugins((prev) =>
        prev.map((p) =>
          p.manifest.id === id
            ? {
                ...p,
                installed: true,
                installedVersion: result.version ?? p.manifest.version,
                upgradable: false,
              }
            : p
        )
      );
      showToast(
        "success",
        `插件「${id}」已${result.updated ? `更新至 v${result.version ?? ""}` : "安装激活"}，新对话即可使用`
      );
    } catch (err: unknown) {
      showToast(
        "error",
        err instanceof Error
          ? err.name === "TimeoutError"
            ? "安装请求超时，请稍后重试"
            : err.message
          : "安装失败"
      );
    } finally {
      setDevBusy(null);
    }
  }, [showToast]);

  // dev 插件停用（复用 DELETE /api/plugins/external/dev:<id> 内建 dev 卸载分支，
  // 软下线对应 Skill，绑定守卫与产品既有口径一致）
  const handleDevUninstall = useCallback((id: string, name: string) => {
    setConfirmModal({
      title: "停用插件",
      message: `确认停用「${name}」？将从插件库软下线（不会物理删除数据），可随时重新安装。若技能正被智能体绑定，需先解除绑定。`,
      confirmLabel: "确认停用",
      danger: true,
      onConfirm: async () => {
        setConfirmModal(null);
        setDevBusy(id);
        try {
          const res = await fetchWithWorkspace(`/api/plugins/external/dev:${id}`, {
            method: "DELETE",
            signal: AbortSignal.timeout(60_000),
          });
          const data = await res.json();
          if (!res.ok) throw new Error(data?.error || "停用失败");
          // 本地即时补丁：停用成功即翻转卡片，不等全量清单 refetch
          setDevPlugins((prev) =>
            prev.map((p) =>
              p.manifest.id === id
                ? { ...p, installed: false, installedVersion: null, upgradable: false }
                : p
            )
          );
          showToast("success", `插件「${name}」已停用`);
        } catch (err: unknown) {
          showToast(
            "error",
            err instanceof Error
              ? err.name === "TimeoutError"
                ? "停用请求超时，请稍后重试"
                : err.message
              : "停用失败"
          );
        } finally {
          setDevBusy(null);
        }
      },
    });
  }, [showToast]);

  // ============================================================
  // 官方办公应用（MCP）安装 / 停用（并入「办公应用」分类的卡片动作）
  // ============================================================

  const handleOfficialInstall = useCallback(async (app: OfficialOfficeApp) => {
    const result = await installOfficialApp(app);
    if (result.ok) {
      showToast("success", `插件「${app.name}」已安装激活，新对话即可在「+」菜单勾选挂载使用`);
      return;
    }
    // 2026-11-15：Slack 未配置渠道凭据时服务端返回 409 → 就地弹出 Bot Token 输入框，
    // 校验通过后服务端加密落库并完成安装（免跳设置页）。
    if (result.status === 409 && app.pluginId === "slack-mcp") {
      setSlackTokenModal({ app, token: "", error: null, submitting: false });
      return;
    }
    showToast("error", `安装失败：${result.error}`);
  }, [installOfficialApp, showToast]);

  const handleSlackTokenSubmit = useCallback(async () => {
    if (!slackTokenModal || slackTokenModal.submitting) return;
    const token = slackTokenModal.token.trim();
    if (!token) {
      setSlackTokenModal((m) => (m ? { ...m, error: "请填写 Bot Token（xoxb-…）" } : m));
      return;
    }
    setSlackTokenModal((m) => (m ? { ...m, submitting: true, error: null } : m));
    const result = await installOfficialAppWithToken(slackTokenModal.app, token);
    if (result.ok) {
      const name = slackTokenModal.app.name;
      setSlackTokenModal(null);
      showToast("success", `插件「${name}」已安装激活，新对话即可在「+」菜单勾选挂载使用`);
    } else {
      setSlackTokenModal((m) => (m ? { ...m, submitting: false, error: result.error } : m));
    }
  }, [slackTokenModal, installOfficialAppWithToken, showToast]);

  // 停用与市场其他条目同口径走二次确认（移除 MCP 注册 + 软下架能力，可随时重装）
  const handleOfficialUninstall = useCallback((app: OfficialOfficeApp) => {
    setConfirmModal({
      title: "停用插件",
      message: `确认停用「${app.name}」？将移除官方 MCP 能力注册并软下线（不会物理删除数据），可随时重新安装。`,
      confirmLabel: "确认停用",
      danger: true,
      onConfirm: async () => {
        setConfirmModal(null);
        const result = await uninstallOfficialApp(app);
        if (result.ok) {
          showToast("success", `插件「${app.name}」已停用`);
        } else {
          showToast("error", `停用失败：${result.error}`);
        }
      },
    });
  }, [uninstallOfficialApp, showToast]);

  // ============================================================
  // 安装 / 停用动作（开关与安装按钮共用）
  // ============================================================

  // 精选外部插件：一键安装（POST /api/plugins/external/install）
  const handleExternalInstall = useCallback(async (plugin: ExternalPlugin) => {
    setBusyKey(plugin.id);
    try {
      const res = await fetchWithWorkspace("/api/plugins/external/install", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: plugin.id, confirm: true }),
        signal: AbortSignal.timeout(60_000),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error || "安装失败");
      // 本地即时补丁：POST 成功即翻转卡片，不等全量清单 refetch
      setExternalStatus((prev) => ({ ...prev, [plugin.id]: true }));
      showToast(
        "success",
        `插件「${plugin.name}」已安装激活，新对话即可在「+」菜单勾选挂载使用`
      );
    } catch (err: unknown) {
      showToast(
        "error",
        `安装失败：${err instanceof Error ? err.message : "未知错误"}`
      );
    } finally {
      setBusyKey(null);
    }
  }, [showToast]);

  // 外部插件停用（DELETE /api/plugins/external/[id]，软下线）
  const handleExternalUninstall = useCallback((plugin: ExternalPlugin) => {
    setConfirmModal({
      title: "停用插件",
      message: `确认停用「${plugin.name}」？将从插件库软下线（不会物理删除数据），可随时重新安装。若技能正被智能体绑定，需先解除绑定。`,
      confirmLabel: "确认停用",
      danger: true,
      onConfirm: async () => {
        setConfirmModal(null);
        setBusyKey(plugin.id);
        try {
          const res = await fetchWithWorkspace(`/api/plugins/external/${plugin.id}`, {
            method: "DELETE",
            signal: AbortSignal.timeout(60_000),
          });
          const data = await res.json();
          if (!res.ok) throw new Error(data?.error || "停用失败");
          // 本地即时补丁：停用成功即翻转卡片，不等全量清单 refetch
          setExternalStatus((prev) => ({ ...prev, [plugin.id]: false }));
          showToast("success", `插件「${plugin.name}」已停用`);
        } catch (err: unknown) {
          showToast(
            "error",
            `停用失败：${err instanceof Error ? err.message : "未知错误"}`
          );
        } finally {
          setBusyKey(null);
        }
      },
    });
  }, [showToast]);

  // 打开详情弹窗：缓存优先，未命中拉取 GET /api/plugins/clawhub/[name]
  const openClawhubDetail = useCallback(async (name: string, force = false) => {
    setClawhubDetailName(name);
    if (!force) {
      const cached = clawhubDetailCache.current.get(name);
      if (cached) {
        setClawhubDetail(cached);
        return;
      }
    }
    setClawhubDetailLoading(true);
    setClawhubDetail(null);
    try {
      const res = await fetchWithWorkspace(
        `/api/plugins/clawhub/${encodeURIComponent(name)}`
      );
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error || "详情获取失败");
      const skill = data?.data?.skill as ClawhubSkillDetail | undefined;
      if (skill) {
        // 详情接口只返回中文文档 + 安装状态；运行条件字段（eligible / missing / origin）
        // 以清单数据补齐 —— 否则弹窗里 `!detail.eligible` 恒为真（undefined），
        // 所有插件的安装按钮都会「永远置灰」，pptx 缺依赖的原因也无从展示。
        const listItem = clawhubSkills.find((s) => s.name === name);
        const merged: ClawhubSkillDetail = listItem
          ? {
              ...skill,
              eligible: skill.eligible ?? listItem.eligible,
              blockedByAllowlist: skill.blockedByAllowlist ?? listItem.blockedByAllowlist,
              missing: skill.missing ?? listItem.missing,
              origin: skill.origin ?? listItem.origin,
              source: skill.source ?? listItem.source,
              homepage: skill.homepage ?? listItem.homepage,
            }
          : skill;
        clawhubDetailCache.current.set(name, merged);
        setClawhubDetail(merged);
      }
    } catch {
      // 静默失败：弹窗内展示空态（列表数据仍可用于基础展示）
    } finally {
      setClawhubDetailLoading(false);
    }
  }, [clawhubSkills]);

  const handleClawhubInstall = useCallback(async (skill: Pick<ClawhubSkillView, "name" | "nameZh">) => {
    setBusyKey(skill.name);
    try {
      const res = await fetchWithWorkspace("/api/plugins/clawhub/install", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: skill.name, confirm: true }),
        signal: AbortSignal.timeout(60_000),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error || "安装失败");
      // 本地即时补丁：POST 成功即翻转卡片，不等全量清单 refetch（runtime 网关最慢）；
      // 显式「刷新」按钮保留对账通道
      const skillId = typeof data?.data?.skillId === "string" ? data.data.skillId : null;
      setClawhubSkills((prev) =>
        prev.map((s) =>
          s.name === skill.name
            ? { ...s, installed: true, installStatus: "active", skillId }
            : s
        )
      );
      showToast("success", `插件「${skill.nameZh || skill.name}」已安装激活，新对话即可使用`);
      clawhubDetailCache.current.delete(skill.name);
      // 详情弹窗打开中：同步刷新详情（安装状态翻转）
      if (clawhubDetailName === skill.name) void openClawhubDetail(skill.name, true);
    } catch (err: unknown) {
      showToast(
        "error",
        `安装失败：${err instanceof Error ? err.message : "未知错误"}`
      );
    } finally {
      setBusyKey(null);
    }
  }, [showToast, clawhubDetailName, openClawhubDetail]);

  const handleClawhubUninstall = useCallback((skill: Pick<ClawhubSkillView, "name" | "nameZh">) => {
    setConfirmModal({
      title: "停用插件",
      message: `确认停用「${skill.nameZh || skill.name}」？将从插件库软下线（不会物理删除数据），停用后对话中不再可用，可随时重新安装。若正被智能体绑定，需先解除绑定。`,
      confirmLabel: "确认停用",
      danger: true,
      onConfirm: async () => {
        setConfirmModal(null);
        setBusyKey(skill.name);
        try {
          const res = await fetchWithWorkspace(
            `/api/plugins/clawhub/${encodeURIComponent(skill.name)}`,
            { method: "DELETE", signal: AbortSignal.timeout(60_000) }
          );
          const data = await res.json();
          if (!res.ok) throw new Error(data?.error || "停用失败");
          // 本地即时补丁：停用成功即翻转卡片，不等全量清单 refetch
          setClawhubSkills((prev) =>
            prev.map((s) =>
              s.name === skill.name
                ? { ...s, installed: false, installStatus: "inactive", skillId: null }
                : s
            )
          );
          showToast("success", `插件「${skill.nameZh || skill.name}」已停用`);
          clawhubDetailCache.current.delete(skill.name);
          if (clawhubDetailName === skill.name) void openClawhubDetail(skill.name, true);
        } catch (err: unknown) {
          showToast(
            "error",
            `停用失败：${err instanceof Error ? err.message : "未知错误"}`
          );
        } finally {
          setBusyKey(null);
        }
      },
    });
  }, [showToast, clawhubDetailName, openClawhubDetail]);

  // ============================================================
  // 派生数据：三源归一 → 统一市场条目（公开 = 全量，个人 = 已安装过滤）
  // ============================================================

  const allItems = useMemo<MarketItem[]>(() => {
    const items: MarketItem[] = [];
    // 官方办公应用（MCP）：并入「办公应用」，与市场其他条目同风格（安装按钮 / 开关）
    for (const app of OFFICIAL_OFFICE_APPS) {
      items.push({
        key: `official:${app.pluginId}`,
        name: app.name,
        description: app.description,
        icon: app.icon,
        category: "office",
        installed: Boolean(officialAppState[app.pluginId]?.installed),
        busyId: app.pluginId,
        upgradable: false,
        skillMdValid: null,
        skillMdErrors: [],
        kind: "curated",
        personalOnly: false,
        repoOrigin: false,
        detailHref: null,
        openDetail: null,
        install: () => void handleOfficialInstall(app),
        uninstall: () => handleOfficialUninstall(app),
        validate: null,
      });
    }
    // 精选外部插件（官方货架）；社区 gh-* 插件（对话框 LLM 安装）仅进「个人」
    for (const p of externalList) {
      const isCommunity = p.id.startsWith("gh-");
      const installed = !!externalStatus[p.id];
      if (isCommunity && !installed) continue;
      items.push({
        key: `external:${p.id}`,
        name: p.name,
        description: p.description,
        icon: p.icon || "🧩",
        category: EXTERNAL_CATEGORY_TO_PLUGIN[p.category] ?? "other",
        installed,
        busyId: p.id,
        upgradable: false,
        skillMdValid: null,
        skillMdErrors: [],
        kind: isCommunity ? "community" : "curated",
        personalOnly: isCommunity,
        repoOrigin: false,
        detailHref: isCommunity ? null : `/plugins/external/${p.id}`,
        openDetail: null,
        install: () => void handleExternalInstall(p),
        uninstall: () => handleExternalUninstall(p),
        validate: null,
      });
    }
    // ClawHub 市场技能；仓库直装物化条目（origin=repo）属个人库，不进官方货架。
    // 不满足运行条件的条目仍然展示但置灰（让用户看到「缺什么」），
    // 仅被允许清单拦截的条目完全不展示（安全口径）。
    for (const s of clawhubSkills) {
      if (s.blockedByAllowlist) continue;
      items.push({
        key: `clawhub:${s.name}`,
        name: s.nameZh || s.name,
        description: s.description,
        icon: s.emoji || "🧩",
        category: (s.category as PluginCategoryKey) || "other",
        installed: s.installed,
        busyId: s.name,
        upgradable: false,
        skillMdValid: null,
        skillMdErrors: [],
        kind: "clawhub",
        // 2026-11-05 市场口径修正：ClawHub 目录条目一律不进「公开」货架（只在
        // /plugins/clawhub 仓库页呈现）；「个人」仅显示用户显式安装（installed）
        // 或仓库直装物化（repoOrigin）的条目，未安装的目录条目两边都不出现。
        personalOnly: true,
        repoOrigin: s.origin === "repo",
        detailHref: null,
        openDetail: () => void openClawhubDetail(s.name),
        install: () => void handleClawhubInstall(s),
        uninstall: () => handleClawhubUninstall(s),
        validate: null,
        // 缺运行依赖（如 pptx-generator 缺 python3）：卡片保留可见但安装置灰，
        // 让用户看到「缺什么」而不是插件凭空消失。
        installDisabled: !s.eligible,
        disabledReason: s.eligible
          ? null
          : s.missing || "当前运行环境未满足该插件的依赖条件",
      });
    }
    // 本地 dev 市场（官方货架；停用复用 DELETE /api/plugins/external/dev:<id> 内建分支）
    for (const p of devPlugins) {
      items.push({
        key: `dev:${p.manifest.id}`,
        name: p.manifest.name,
        description: p.manifest.description,
        icon: p.manifest.icon || "🧩",
        category: DEV_CATEGORY_TO_KEY[p.manifest.category?.trim()] ?? "other",
        installed: p.installed,
        busyId: p.manifest.id,
        upgradable: p.upgradable,
        skillMdValid: p.skillMdValid,
        skillMdErrors: p.skillMdErrors,
        kind: "dev",
        personalOnly: false,
        repoOrigin: false,
        detailHref: null,
        openDetail: null,
        install: () => void handleDevInstall(p.manifest.id),
        uninstall: () => handleDevUninstall(p.manifest.id, p.manifest.name),
        validate: () => void handleDevValidate(p.manifest.id),
      });
    }
    // 名称去重：dev / 精选 / ClawHub 市场可能收录同一插件（如 plugin-creator 同时
    // 出现在 dev 市场与 ClawHub 市场清单），合并为一张卡片（dev 优先保留——具备
    // 校验/更新通道），installed 取并集，详情通道择优保留，消除重复卡片。
    const byName = new Map<string, MarketItem>();
    for (const item of items) {
      const nameKey = item.name.trim().toLowerCase();
      const existing = byName.get(nameKey);
      if (!existing) {
        byName.set(nameKey, item);
        continue;
      }
      const keep = existing.kind === "dev" ? existing : item.kind === "dev" ? item : existing;
      const other = keep === existing ? item : existing;
      byName.set(nameKey, {
        ...keep,
        installed: keep.installed || other.installed,
        openDetail: keep.openDetail ?? other.openDetail,
        personalOnly: keep.personalOnly && other.personalOnly,
      });
    }
    return [...byName.values()];
  }, [
    externalList,
    externalStatus,
    clawhubSkills,
    devPlugins,
    officialAppState,
    handleExternalInstall,
    handleExternalUninstall,
    handleClawhubInstall,
    handleClawhubUninstall,
    handleDevInstall,
    handleDevUninstall,
    handleDevValidate,
    handleOfficialInstall,
    handleOfficialUninstall,
    openClawhubDetail,
  ]);

  const q = searchQuery.trim().toLowerCase();

  const matchItem = useCallback(
    (p: MarketItem) =>
      !q ||
      p.name.toLowerCase().includes(q) ||
      p.description.toLowerCase().includes(q) ||
      clawhubCategoryLabel(p.category).includes(searchQuery.trim()),
    [q, searchQuery]
  );

  // 公开 = 官方货架（精选外部插件 + 本地 dev 市场；ClawHub 目录条目只在
  // /plugins/clawhub 仓库页呈现，不进公开货架——2026-11-05 市场口径修正）；
  // 个人 = 我的库（用户显式安装的条目 + gh-* 社区插件 + 仓库直装物化的本地工作区技能）
  const isPersonalItem = useCallback(
    (p: MarketItem) =>
      p.installed || p.kind === "community" || (p.kind === "clawhub" && p.repoOrigin),
    []
  );
  const scopeItems = useMemo(
    () =>
      (scope === "public"
        ? allItems.filter((p) => !p.personalOnly && p.kind !== "clawhub")
        : allItems.filter((p) => isPersonalItem(p))
      ).filter(matchItem),
    [scope, allItems, matchItem, isPersonalItem]
  );

  const groupedItems = useMemo(() => {
    const byCat = new Map<string, MarketItem[]>();
    for (const p of scopeItems) {
      (byCat.get(p.category) ?? byCat.set(p.category, []).get(p.category)!).push(p);
    }
    return PLUGIN_CATEGORY_ORDER.map((cat) => ({
      cat,
      label: PLUGIN_CATEGORY_LABELS[cat] ?? cat,
      items: (byCat.get(cat) ?? []).sort((a, b) => a.name.localeCompare(b.name)),
    })).filter((g) => g.items.length > 0);
  }, [scopeItems]);

  // tab 角标计数（当前搜索词下；公开仅统计官方货架条目）
  const publicCount = useMemo(
    () => allItems.filter((p) => !p.personalOnly && p.kind !== "clawhub" && matchItem(p)).length,
    [allItems, matchItem]
  );
  const personalCount = useMemo(
    () => allItems.filter((p) => isPersonalItem(p) && matchItem(p)).length,
    [allItems, matchItem, isPersonalItem]
  );

  const pageLoading = loading || clawhubLoading || devLoading || officialLoading;

  // ============================================================
  // 渲染
  // ============================================================

  return (
    <PageTransition>
      <div className="p-6 max-w-7xl mx-auto space-y-6 pb-12">
        <PageHeader
          title="插件市场"
          description="开源插件一键安装即用，安装后自动激活；开关可随时停用或重新启用。对话中通过「+」菜单勾选挂载调用。"
          actions={
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={refreshAll}
                disabled={pageLoading}
                aria-label="刷新"
                title="刷新插件清单"
                className="inline-flex items-center justify-center rounded-lg border border-border size-8 text-muted-foreground hover:bg-accent hover:text-foreground transition-colors disabled:opacity-50"
              >
                <RefreshCw className={cn("size-3.5", pageLoading && "animate-spin")} />
              </button>
              <Link
                href="/plugins/clawhub"
                className="inline-flex items-center gap-1.5 rounded-lg border border-border px-3 py-1.5 text-xs text-muted-foreground hover:bg-accent hover:text-foreground transition-colors"
              >
                <Globe className="size-3.5" />
                ClawHub 插件仓库
              </Link>
              {isGlobalAdmin && (
                <Link
                  href="/plugins/admin"
                  className="inline-flex items-center gap-1.5 rounded-lg border border-border px-3 py-1.5 text-xs text-muted-foreground hover:bg-accent hover:text-foreground transition-colors"
                >
                  <ShieldCheck className="size-3.5" />
                  插件管理
                </Link>
              )}
            </div>
          }
        />

        {/* 公开 / 个人 分类导航 + 搜索 */}
        <div className="flex items-center gap-3 flex-wrap">
          <div role="tablist" aria-label="插件分类" className="flex items-center gap-1">
            <button
              type="button"
              role="tab"
              aria-selected={scope === "public"}
              data-testid="plugin-scope-public"
              onClick={() => setScope("public")}
              className={cn(
                "inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs transition-colors",
                scope === "public"
                  ? "bg-accent text-foreground font-medium"
                  : "text-muted-foreground hover:text-foreground"
              )}
            >
              <Globe className="size-3" />
              公开
              <span className="text-[10px] text-muted-foreground">{publicCount}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={scope === "personal"}
              data-testid="plugin-scope-personal"
              onClick={() => setScope("personal")}
              className={cn(
                "inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs transition-colors",
                scope === "personal"
                  ? "bg-accent text-foreground font-medium"
                  : "text-muted-foreground hover:text-foreground"
              )}
            >
              <User className="size-3" />
              个人
              <span className="text-[10px] text-muted-foreground">{personalCount}</span>
            </button>
          </div>

          {/* 搜索框（当前分类内过滤） */}
          <div className="relative flex-1 min-w-56 max-w-sm ml-auto">
            <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 size-4 text-muted-foreground pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={scope === "public" ? "搜索插件" : "搜索已安装插件"}
              aria-label="搜索插件"
              className="w-full rounded-md border border-border bg-card pl-10 pr-4 py-2 text-sm text-foreground placeholder:text-hint focus:outline-none focus:ring-2 focus:ring-brand/40 transition-shadow"
            />
          </div>
        </div>

        {/* Toast 通知 */}
        {toast && (
          <div
            className={cn(
              "flex items-center gap-2 rounded-lg border px-4 py-3 text-sm animate-in fade-in slide-in-from-top-2 duration-200",
              toast.type === "success" &&
                "border-success/20 bg-success/10 text-success",
              toast.type === "error" &&
                "border-destructive/20 bg-destructive/5 text-destructive"
            )}
          >
            {toast.type === "success" ? (
              <CheckCircle2 className="size-4 shrink-0" />
            ) : (
              <AlertTriangle className="size-4 shrink-0" />
            )}
            {toast.message}
          </div>
        )}

        {/* D4 降级提示：Runtime 暂不可用，回退 DB 已同步清单 */}
        {clawhubDegraded && (
          <div className="flex items-start gap-2 rounded-lg border border-warning/20 bg-warning/5 px-4 py-3 text-xs text-warning">
            <AlertTriangle className="size-3.5 shrink-0 mt-0.5" />
            <span>
              插件运行时暂不可用（可能正在冷启动），部分清单来自本地已同步数据，可能不完整；稍后可点击刷新恢复完整清单。
            </span>
          </div>
        )}

        {/* ============ 分类分区列表（公开 / 个人共用渲染，三源渐进加载） ============ */}
        {groupedItems.length === 0 ? (
          pageLoading ? (
            <div className="grid gap-4 md:grid-cols-2">
              {[1, 2, 3, 4].map((i) => (
                <div
                  key={i}
                  className="bg-card border-border animate-pulse rounded-lg border p-5 h-16"
                />
              ))}
            </div>
          ) : (
            <EmptyState
              icon={Store}
              title={scope === "personal" ? "还没有已启用的插件" : "未找到匹配的插件"}
              description={
                q
                  ? `没有与「${searchQuery}」匹配的插件，换个关键词试试。`
                  : scope === "personal"
                    ? "切换到「公开」分类，一键安装即可启用。"
                    : "暂无可安装的插件，可稍后刷新或前往 ClawHub 插件仓库。"
              }
            />
          )
        ) : (
          <div className="space-y-6">
            {groupedItems.map(({ cat, label, items }) => (
              <CategorySection
                key={cat}
                label={label}
                count={items.length}
                collapsed={!!collapsedCats[cat]}
                onToggleCollapsed={() =>
                  setCollapsedCats((prev) => ({ ...prev, [cat]: !prev[cat] }))
                }
              >
                {items.map((p) => (
                  <MarketCard
                    key={p.key}
                    item={p}
                    busy={busyKey === p.busyId || devBusy === p.busyId || officialBusyId === p.busyId}
                  />
                ))}
              </CategorySection>
            ))}
          </div>
        )}

        {/* Clawhub 技能详情弹窗（中文使用说明） */}
        {clawhubDetailName && (
          <ClawhubDetailModal
            name={clawhubDetailName}
            detail={clawhubDetail}
            loading={clawhubDetailLoading}
            busy={busyKey === clawhubDetailName}
            onClose={() => {
              setClawhubDetailName(null);
              setClawhubDetail(null);
            }}
            onInstall={handleClawhubInstall}
            onUninstall={handleClawhubUninstall}
          />
        )}

        {/* 二次确认弹窗（停用插件） */}
        {confirmModal && (
          <SharedConfirmModal
            open={true}
            title={confirmModal.title}
            message={confirmModal.message}
            confirmLabel={confirmModal.confirmLabel}
            danger={confirmModal.danger}
            onConfirm={confirmModal.onConfirm}
            onCancel={() => setConfirmModal(null)}
          />
        )}

        {/* Slack 安装：就地填写 Bot Token（缺省渠道凭据时） */}
        {slackTokenModal && (
          <div
            data-testid="slack-token-modal"
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm animate-in fade-in duration-200"
          >
            <div className="bg-card border border-border/80 rounded-lg p-6 max-w-md w-full mx-4 shadow-lg flex flex-col gap-4">
              <div className="flex items-center gap-3">
                <div className="size-10 rounded-full bg-brand/10 text-brand flex items-center justify-center shrink-0 text-lg">
                  #️⃣
                </div>
                <h3 className="text-foreground font-bold text-base">安装 Slack 官方办公应用</h3>
              </div>
              <p className="text-muted-foreground text-sm leading-relaxed">
                请输入 Slack App 的 Bot User OAuth Token（xoxb-…）。校验通过后会保存到工作区，
                并完成 MCP 插件安装。Signing Secret 仅入站事件需要，可稍后在「设置 → IM 渠道 → Slack」补充。
              </p>
              <input
                type="password"
                autoFocus
                value={slackTokenModal.token}
                onChange={(e) =>
                  setSlackTokenModal((m) => (m ? { ...m, token: e.target.value, error: null } : m))
                }
                onKeyDown={(e) => {
                  if (e.key === "Enter") void handleSlackTokenSubmit();
                }}
                placeholder="xoxb-..."
                className="w-full px-3 py-2.5 rounded-lg bg-background border border-border text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-brand/40"
              />
              {slackTokenModal.error && (
                <p className="text-destructive text-xs leading-relaxed">{slackTokenModal.error}</p>
              )}
              <div className="flex gap-3 mt-1">
                <button
                  type="button"
                  onClick={() => setSlackTokenModal(null)}
                  disabled={slackTokenModal.submitting}
                  className="flex-1 py-2.5 rounded-lg text-sm font-medium text-muted-foreground hover:bg-accent transition-colors border border-border disabled:opacity-60"
                >
                  取消
                </button>
                <button
                  type="button"
                  onClick={() => void handleSlackTokenSubmit()}
                  disabled={slackTokenModal.submitting}
                  className="flex-1 py-2.5 rounded-md text-sm font-semibold bg-brand hover:bg-brand/90 text-brand-foreground shadow-lg shadow-brand/20 transition-colors disabled:opacity-60"
                >
                  {slackTokenModal.submitting ? "校验中…" : "安装"}
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </PageTransition>
  );
}

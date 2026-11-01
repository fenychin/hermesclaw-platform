"use client";

import { useState, useEffect, useCallback, useRef, useMemo } from "react";
import Link from "next/link";
import { useSession } from "next-auth/react";
import {
  CheckCircle2,
  AlertTriangle,
  RefreshCw,
  ChevronRight,
  Search,
  Star,
  ExternalLink,
  Trash2,
  Store,
  BadgeCheck,
  ShieldCheck,
  X,
  BookOpen,
  Sparkles,
  Globe,
  User,
} from "lucide-react";
import { PageHeader } from "@/components/common/page-header";
import { EmptyState } from "@/components/common/empty-state";
import { PageTransition } from "@/components/common/PageTransition";
import { ConfirmModal as SharedConfirmModal } from "@/components/industry-packs/ConfirmModal";
import { cn } from "@/lib/utils";
import { fetchWithWorkspace } from "@/lib/api-client";
import {
  CLAWHUB_SKILL_CATEGORIES,
  clawhubCategoryLabel,
  mapUpstreamPluginCategory,
} from "@/data/clawhub-skill-meta";

// ============================================================
// 插件市场（2026-11-01 公开/个人两大分类 + 六大子分类改造）
//   公开 = 精选插件（可一键安装）+ ClawHub 外接仓库（排名榜 / 搜索 / 直装）
//   个人 = 已安装插件（精选外部插件 + ClawHub 市场插件 + 社区插件）
//   六大子分类：办公应用 / 实用工具 / 生产力 / 行业效率 / 内容创作 / 其他
// 行业包（/industry-packs）与行业情报大屏（/industry-intelligence）
// 均有独立入口，不在本页陈列。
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

/** 插件信任分级（与后端外部插件适配器返回结构一致） */
interface PluginTrustInfo {
  trust: "trusted" | "community";
  curated: boolean;
  label: string;
  hint: string;
}

/** 六大插件分类键（与 CLAWHUB_SKILL_CATEGORIES 键序一致） */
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

/** 将 star 数格式化为 k（如 29100 → 29.1k） */
function formatStars(n: number): string {
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
}

/** 外部插件分类中文名（详情页 tag 展示沿用） */
const CATEGORY_LABELS: Record<string, string> = {
  office: "办公应用",
  "memory-rag": "记忆 / RAG",
  skills: "技能",
  mcp: "MCP 集成",
  browser: "浏览器",
  tools: "工具",
};

// ============================================================
// Clawhub 技能市场（与精选外部插件同款管理卡片：中文文档层
// clawhub-skill-meta 提供中文名/说明/分类/使用指引，详情弹窗展示）
// ============================================================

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
  eligible: boolean;
  source: string | null;
  homepage: string | null;
  blockedByAllowlist: boolean;
  missing: string | null;
  installed: boolean;
  installStatus: string | null;
  skillId: string | null;
}

/** Clawhub 技能详情（GET /api/plugins/clawhub/[name] 返回项） */
interface ClawhubSkillDetail extends ClawhubSkillView {
  skillMdContent: string | null;
}

/** ClawHub 外接仓库插件项（默认排名榜 / 搜索结果共用结构，仓库排名序） */
interface ClawhubRepoPlugin {
  slug: string;
  rank: number;
  ref: string;
  name: string | null;
  summary: string;
  descZh: string | null;
  nameZh: string | null;
  icon: string | null;
  categories: string[];
  downloads: string | null;
  installs: string | null;
  stars: string | null;
  score: number | null;
  featured: boolean;
  official: boolean;
  ownerHandle: string | null;
  ownerName: string | null;
  updatedAt: string | null;
  trust: Record<string, unknown> | null;
  isSuspicious: boolean;
  installability: string | null;
  canonicalUrl: string | null;
  installed: boolean;
  skillId: string | null;
  uninstallable: boolean;
}

// ============================================================
// 已安装插件统一视图（个人分类数据源：外部精选 + ClawHub 市场 + 社区）
// ============================================================

interface InstalledPluginItem {
  /** 唯一键（external:<id> / clawhub:<name>） */
  key: string;
  /** 插件显示名 */
  name: string;
  description: string;
  icon: string;
  /** 六大插件分类键 */
  category: PluginCategoryKey;
  categoryZh: string;
  /** 触发方式 / 使用提示（ClawHub 市场插件提供） */
  trigger: string | null;
  /** 挂载用技能 ID（缺失时不可挂载，仅展示） */
  skillId: string | null;
  /** 来源形态：curated=精选外部插件 clawhub=ClawHub 市场 community=GitHub 社区直装 */
  kind: "curated" | "clawhub" | "community";
  /** 卸载通道 */
  onUninstall: () => void;
  /** 精选外部插件可打开详情页 */
  detailHref: string | null;
  trust?: PluginTrustInfo;
}

// ============================================================
// 精选外部插件卡片（名称进入详情页，详情页/卡片内安装；已安装显示徽章）
// ============================================================

function ExternalPluginCard({
  plugin,
  installed,
  trust,
  busy,
  onInstall,
  onUninstall,
}: {
  plugin: ExternalPlugin;
  installed: boolean;
  trust?: PluginTrustInfo;
  busy: boolean;
  onInstall: (plugin: ExternalPlugin) => void;
  onUninstall?: (plugin: ExternalPlugin) => void;
}) {
  const isCommunity = trust?.trust === "community";
  // MCP 数据接入类插件：安装只注入使用说明，真实读写需管理员完成「MCP 接入」
  const isMcpPlugin = Boolean(plugin.mcpSetup) || plugin.category === "mcp" || plugin.tags.some((t) => t.toLowerCase() === "mcp");
  return (
    <div className="bg-card border-border rounded-lg border p-5 flex flex-col gap-3 transition-all duration-200 hover:border-border/80">
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-start gap-3 min-w-0">
          <span className="text-2xl shrink-0 leading-none">{plugin.icon}</span>
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <Link
                href={`/plugins/external/${plugin.id}`}
                className="text-foreground font-semibold text-sm leading-tight truncate hover:text-brand transition-colors"
              >
                {plugin.name}
              </Link>
              {trust && (isCommunity ? (
                <span
                  className="inline-flex items-center gap-1 rounded-full bg-muted/50 border border-border/40 px-1.5 py-0.5 text-[10px] font-semibold text-muted-foreground shrink-0"
                  title={trust.hint}
                >
                  <AlertTriangle className="size-2.5" />
                  {trust.label}
                </span>
              ) : (
                <span
                  className="inline-flex items-center gap-1 rounded-full bg-info/10 border border-info/20 px-1.5 py-0.5 text-[10px] font-semibold text-info shrink-0"
                  title={trust.hint}
                >
                  <BadgeCheck className="size-2.5" />
                  {trust.label}
                </span>
              ))}
              <span className="inline-flex items-center gap-1 rounded-full bg-warning/10 border border-warning/20 px-1.5 py-0.5 text-[10px] font-semibold text-warning shrink-0">
                <Star className="size-2.5 fill-current" />
                {formatStars(plugin.stars)}
              </span>
              {isMcpPlugin && (
                <span
                  className="inline-flex items-center gap-1 rounded-full bg-warning/10 border border-warning/20 px-1.5 py-0.5 text-[10px] font-semibold text-warning shrink-0"
                  title="真实数据读写需按详情页指引完成「连接器 → MCP 接入」配置"
                >
                  需 MCP 接入
                </span>
              )}
              {installed && (
                <span className="inline-flex items-center gap-1 rounded-full bg-success/10 border border-success/20 px-1.5 py-0.5 text-[10px] font-semibold text-success shrink-0">
                  <CheckCircle2 className="size-2.5" />
                  已安装
                </span>
              )}
            </div>
            <a
              href={plugin.repoUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 text-[10px] text-muted-foreground hover:text-brand transition-colors mt-0.5 font-mono"
            >
              <ExternalLink className="size-2.5" />
              {plugin.repo}
            </a>
          </div>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          {installed && onUninstall && (
            <button
              type="button"
              onClick={() => onUninstall(plugin)}
              disabled={busy}
              className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-medium text-muted-foreground hover:bg-destructive/10 hover:text-destructive transition-colors"
            >
              <Trash2 className="size-3" />
              卸载
            </button>
          )}
          {!installed && (
            <button
              type="button"
              onClick={() => onInstall(plugin)}
              disabled={busy}
              className="inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold bg-brand text-brand-foreground hover:bg-brand/90 transition-colors disabled:opacity-50"
            >
              {busy ? (
                <RefreshCw className="size-3 animate-spin" />
              ) : (
                <CheckCircle2 className="size-3" />
              )}
              安装
            </button>
          )}
          {installed && (
            <Link
              href={`/plugins/external/${plugin.id}`}
              className="inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold shrink-0 transition-colors border border-border text-muted-foreground hover:bg-accent"
            >
              管理
            </Link>
          )}
        </div>
      </div>

      <p className="text-muted-foreground text-xs leading-relaxed line-clamp-2">
        {plugin.description}
      </p>

      <div className="flex items-center gap-1.5 flex-wrap border-t border-border/50 pt-3">
        <span className="inline-flex items-center rounded-md bg-brand/5 border border-brand/15 px-2 py-0.5 text-[10px] font-medium text-brand">
          {CATEGORY_LABELS[plugin.category] || plugin.category}
        </span>
        {plugin.tags.slice(0, 3).map((t) => (
          <span
            key={t}
            className="inline-flex items-center rounded-md bg-muted/40 px-2 py-0.5 text-[10px] text-muted-foreground"
          >
            {t}
          </span>
        ))}
      </div>
    </div>
  );
}

// ============================================================
// Clawhub 技能详情弹窗（中文使用说明；与精选插件详情页同信息结构）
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

              {/* 安装说明（未安装时） */}
              {!detail.installed && (
                <p className="text-xs text-muted-foreground leading-relaxed border-t border-border/40 pt-3">
                  安装即用：点击下方「安装」加入当前工作空间插件库，无需任何额外配置；
                  之后在对话中描述需求或说出触发语即可唤起，也可在输入框「+」菜单中勾选挂载完整说明。
                </p>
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
                      ? "该技能当前不可安装（未满足运行条件或不在允许清单内）"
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
// 分类分组渲染（六分类 section + 卡片网格）
// ============================================================

function CategorySection({
  categoryKey,
  count,
  children,
}: {
  categoryKey: string;
  count: number;
  children: React.ReactNode;
}) {
  return (
    <div className="space-y-4" data-category={categoryKey}>
      <div className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground px-1">
        <ChevronRight className="size-3" />
        {PLUGIN_CATEGORY_LABELS[categoryKey] ?? categoryKey}
        <span className="text-hint ml-auto">{count}</span>
      </div>
      <div className="grid gap-4 md:grid-cols-2">{children}</div>
    </div>
  );
}

// ============================================================
// 主页面组件
// ============================================================

export default function PluginsPage() {
  // 插件管理是插件市场的治理面（仅全局管理员），入口收敛在本页，避免独立导航项造成认知负担
  const { data: session } = useSession();
  const isGlobalAdmin = session?.user?.role === "admin";

  // 公开（市场可装）/ 个人（已安装）两大分类，默认公开（与技能板块 tab 范式对齐）
  const [scope, setScope] = useState<"public" | "personal">("public");
  const [loading, setLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState("");
  // 精选外部插件清单（来自 /api/plugins/external，含 DB 覆盖层与社区插件）
  const [externalList, setExternalList] = useState<ExternalPlugin[]>([]);
  // 外部插件已安装状态（pluginId → installed）
  const [externalStatus, setExternalStatus] = useState<Record<string, boolean>>({});
  // 外部插件信任分级（pluginId → trust）
  const [trustMap, setTrustMap] = useState<Record<string, PluginTrustInfo>>({});
  // 正在安装/卸载中的插件标识（精选插件用 id，ClawHub 用 slug/name）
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

  // ClawHub 外接仓库（动态）：默认排名榜（clawhub.ai 同源）+ 搜索 + 仓库直装
  const [repoQuery, setRepoQuery] = useState("");
  const [repoSearching, setRepoSearching] = useState(false);
  const [repoResults, setRepoResults] = useState<ClawhubRepoPlugin[] | null>(null);
  const [repoError, setRepoError] = useState<string | null>(null);
  const [repoMode, setRepoMode] = useState<"rank" | "search">("rank");
  const [repoSort, setRepoSort] = useState("downloads");
  const repoSearchSeq = useRef(0);

  // ── 本地 dev 市场（插件创建器闭环：开发 → 校验 → 安装 → 试用 → 更新）──
  // 插件源 = 仓库 plugins-dev/<id>/（plugin.json + SKILL.md），安装真源与外部
  // 插件同口径（Skill EXTERNAL + category=external:dev-<id>），详见 dev-marketplace.ts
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
  const [devPlugins, setDevPlugins] = useState<DevMarketplaceEntry[]>([]);
  const [devLoading, setDevLoading] = useState(true);
  const [devBusy, setDevBusy] = useState<string | null>(null);

  // 二次确认弹窗状态
  const [confirmModal, setConfirmModal] = useState<{
    title: string;
    message: string;
    confirmLabel: string;
    danger: boolean;
    onConfirm: () => void;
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
        const tMap: Record<string, PluginTrustInfo> = {};
        const list: ExternalPlugin[] = [];
        for (const p of extData?.data?.plugins ?? []) {
          statusMap[p.id] = !!p.installed;
          if (p.trust) tMap[p.id] = p.trust as PluginTrustInfo;
          // 社区插件（gh-*）与精选清单合并展示；ClawHub 条目走市场清单，不在此外渲染
          if (!String(p.id).startsWith("clawhub:")) {
            list.push(p as ExternalPlugin);
          }
        }
        setExternalStatus(statusMap);
        setTrustMap(tMap);
        setExternalList(list);
      }
    } catch {
      // 静默失败：状态不可用时按未安装展示，不阻断市场浏览
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchExternalStatus();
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
      // 静默失败：市场分区展示空态，不阻断外部插件市场浏览
      setClawhubSkills([]);
      setClawhubDegraded(false);
    } finally {
      setClawhubLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchClawhubSkills();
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
      // 静默失败：dev 市场分区展示空态，不阻断其他市场浏览
      setDevPlugins([]);
    } finally {
      setDevLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchDevPlugins();
  }, [fetchDevPlugins]);

  // dev 插件校验（POST validate，报告以 toast 反馈）
  const handleDevValidate = async (id: string) => {
    setDevBusy(id);
    try {
      const res = await fetchWithWorkspace("/api/plugins/dev-marketplace/validate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id }),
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
  };

  // dev 插件安装 / 更新（POST install，confirm=true 走 L2 门禁）
  const handleDevInstall = async (id: string) => {
    setDevBusy(id);
    try {
      const res = await fetchWithWorkspace("/api/plugins/dev-marketplace/install", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, confirm: true }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error || "安装失败");
      const entry = devPlugins.find((p) => p.manifest.id === id);
      showToast(
        "success",
        `插件「${entry?.manifest.name ?? id}」已${data?.data?.updated ? `更新至 v${data.data.version}` : "安装"}，新对话即可使用`,
      );
      await fetchDevPlugins();
    } catch (err: unknown) {
      showToast("error", err instanceof Error ? err.message : "安装失败");
    } finally {
      setDevBusy(null);
    }
  };

  // ============================================================
  // 安装 / 卸载动作
  // ============================================================

  // 精选外部插件：卡片内一键安装（POST /api/plugins/external/install）
  const handleExternalInstall = async (plugin: ExternalPlugin) => {
    setBusyKey(plugin.id);
    try {
      const res = await fetchWithWorkspace("/api/plugins/external/install", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: plugin.id, confirm: true }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error || "安装失败");
      showToast(
        "success",
        `插件「${plugin.name}」已安装为技能，新对话即可在「+」菜单勾选挂载使用`
      );
      await fetchExternalStatus();
    } catch (err: unknown) {
      showToast(
        "error",
        `安装失败：${err instanceof Error ? err.message : "未知错误"}`
      );
    } finally {
      setBusyKey(null);
    }
  };

  // 外部插件卸载（DELETE /api/plugins/external/[id]）
  const handleExternalUninstall = (plugin: ExternalPlugin) => {
    setConfirmModal({
      title: "确认卸载",
      message: `确认卸载外部插件「${plugin.name}」？将从技能库软下线对应技能（不会物理删除数据）。若技能正被智能体绑定，需先解除绑定。`,
      confirmLabel: "确认卸载",
      danger: true,
      onConfirm: async () => {
        setConfirmModal(null);
        setBusyKey(plugin.id);
        try {
          const res = await fetchWithWorkspace(`/api/plugins/external/${plugin.id}`, {
            method: "DELETE",
          });
          const data = await res.json();
          if (!res.ok) throw new Error(data?.error || "卸载失败");
          showToast("success", `外部插件「${plugin.name}」已卸载`);
          await fetchExternalStatus();
        } catch (err: unknown) {
          showToast(
            "error",
            `卸载失败：${err instanceof Error ? err.message : "未知错误"}`
          );
        } finally {
          setBusyKey(null);
        }
      },
    });
  };

  // 打开详情弹窗：缓存优先，未命中拉取 GET /api/plugins/clawhub/[name]
  const openClawhubDetail = async (name: string, force = false) => {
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
        clawhubDetailCache.current.set(name, skill);
        setClawhubDetail(skill);
      }
    } catch {
      // 静默失败：弹窗内展示空态（列表数据仍可用于基础展示）
    } finally {
      setClawhubDetailLoading(false);
    }
  };

  // ============================================================
  // ClawHub 外接仓库：默认排名榜 + 搜索（排名序）+ 仓库直装
  // ============================================================

  // 默认排名榜（clawhub.ai/plugins 同源数据，无需搜索）
  const loadRepoRankList = useCallback(async (sort: string) => {
    const seq = ++repoSearchSeq.current;
    setRepoSearching(true);
    setRepoError(null);
    try {
      const res = await fetchWithWorkspace(
        `/api/plugins/clawhub/repo?sort=${encodeURIComponent(sort)}&limit=20`
      );
      const data = await res.json().catch(() => null);
      if (seq !== repoSearchSeq.current) return;
      if (!res.ok) throw new Error(data?.error || "仓库列表获取失败");
      setRepoResults((data?.data?.plugins ?? []) as ClawhubRepoPlugin[]);
      setRepoMode("rank");
    } catch (err: unknown) {
      if (seq !== repoSearchSeq.current) return;
      setRepoResults([]);
      setRepoError(err instanceof Error ? err.message : "仓库列表获取失败");
    } finally {
      if (seq === repoSearchSeq.current) setRepoSearching(false);
    }
  }, []);

  // 页面进入即加载仓库排名榜（动态更新：每次进入实时拉取）
  useEffect(() => {
    void loadRepoRankList(repoSort);
  }, [loadRepoRankList, repoSort]);

  const handleRepoSearch = useCallback(async (raw: string) => {
    const q = raw.trim();
    const seq = ++repoSearchSeq.current;
    if (!q) {
      // 清空搜索 → 回到默认排名榜
      void loadRepoRankList(repoSort);
      return;
    }
    setRepoSearching(true);
    setRepoError(null);
    try {
      const res = await fetchWithWorkspace(
        `/api/plugins/clawhub/search?q=${encodeURIComponent(q)}&limit=20`
      );
      const data = await res.json().catch(() => null);
      if (seq !== repoSearchSeq.current) return; // 已有更新的搜索，丢弃过期结果
      if (!res.ok) throw new Error(data?.error || "仓库搜索失败");
      setRepoResults((data?.data?.plugins ?? []) as ClawhubRepoPlugin[]);
      setRepoMode("search");
    } catch (err: unknown) {
      if (seq !== repoSearchSeq.current) return;
      setRepoResults([]);
      setRepoError(err instanceof Error ? err.message : "仓库搜索失败");
    } finally {
      if (seq === repoSearchSeq.current) setRepoSearching(false);
    }
  }, [loadRepoRankList, repoSort]);

  const handleRepoInstall = async (plugin: ClawhubRepoPlugin) => {
    if (plugin.isSuspicious) return;
    setBusyKey(plugin.slug);
    try {
      const res = await fetchWithWorkspace("/api/plugins/clawhub/install", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: plugin.slug, confirm: true, fromRepo: { ref: plugin.ref } }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error || "安装失败");
      showToast("success", `插件「${plugin.nameZh || plugin.name || plugin.slug}」已从仓库安装，新对话即可使用`);
      clawhubDetailCache.current.delete(plugin.slug);
      await fetchClawhubSkills();
      // 就地更新仓库结果的安装状态
      setRepoResults(
        (prev) =>
          prev?.map((p) =>
            p.slug === plugin.slug ? { ...p, installed: true, uninstallable: true } : p
          ) ?? prev
      );
    } catch (err: unknown) {
      showToast(
        "error",
        `仓库安装失败：${err instanceof Error ? err.message : "未知错误"}`
      );
    } finally {
      setBusyKey(null);
    }
  };

  const handleClawhubInstall = async (skill: Pick<ClawhubSkillView, "name" | "nameZh">) => {
    setBusyKey(skill.name);
    try {
      const res = await fetchWithWorkspace("/api/plugins/clawhub/install", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: skill.name, confirm: true }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error || "安装失败");
      showToast("success", `插件「${skill.nameZh || skill.name}」已安装，新对话即可使用`);
      clawhubDetailCache.current.delete(skill.name);
      await fetchClawhubSkills();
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
  };

  const handleClawhubUninstall = (skill: Pick<ClawhubSkillView, "name" | "nameZh">) => {
    setConfirmModal({
      title: "确认卸载",
      message: `确认卸载插件「${skill.nameZh || skill.name}」？将从插件库软下线（不会物理删除数据），卸载后对话中不再可用，可随时重新安装。若正被智能体绑定，需先解除绑定。`,
      confirmLabel: "确认卸载",
      danger: true,
      onConfirm: async () => {
        setConfirmModal(null);
        setBusyKey(skill.name);
        try {
          const res = await fetchWithWorkspace(
            `/api/plugins/clawhub/${encodeURIComponent(skill.name)}`,
            { method: "DELETE" }
          );
          const data = await res.json();
          if (!res.ok) throw new Error(data?.error || "卸载失败");
          showToast("success", `插件「${skill.nameZh || skill.name}」已卸载`);
          clawhubDetailCache.current.delete(skill.name);
          await fetchClawhubSkills();
          if (clawhubDetailName === skill.name) void openClawhubDetail(skill.name, true);
        } catch (err: unknown) {
          showToast(
            "error",
            `卸载失败：${err instanceof Error ? err.message : "未知错误"}`
          );
        } finally {
          setBusyKey(null);
        }
      },
    });
  };

  // ============================================================
  // 派生数据：公开 / 个人两大分类 + 六大子分类分组
  // ============================================================

  const q = searchQuery.trim().toLowerCase();

  // —— 个人：已安装插件统一视图（精选 + ClawHub 市场 + 社区），六分类分组 ——
  const installedItems = useMemo<InstalledPluginItem[]>(() => {
    const items: InstalledPluginItem[] = [];
    for (const p of externalList) {
      if (!externalStatus[p.id]) continue;
      const isCommunity = p.id.startsWith("gh-");
      items.push({
        key: `external:${p.id}`,
        name: p.name,
        description: p.description,
        icon: p.icon || "🧩",
        category: EXTERNAL_CATEGORY_TO_PLUGIN[p.category] ?? "other",
        categoryZh: clawhubCategoryLabel(EXTERNAL_CATEGORY_TO_PLUGIN[p.category]),
        trigger: null,
        skillId: null,
        kind: isCommunity ? "community" : "curated",
        detailHref: isCommunity ? null : `/plugins/external/${p.id}`,
        onUninstall: () => handleExternalUninstall(p),
        trust: trustMap[p.id],
      });
    }
    for (const s of clawhubSkills) {
      if (!s.installed) continue;
      items.push({
        key: `clawhub:${s.name}`,
        name: s.nameZh || s.name,
        description: s.description,
        icon: s.emoji || "🧩",
        category: (s.category as PluginCategoryKey) || "other",
        categoryZh: s.categoryZh || clawhubCategoryLabel(s.category),
        trigger: s.trigger,
        skillId: s.skillId,
        kind: "clawhub",
        detailHref: null,
        onUninstall: () => handleClawhubUninstall(s),
      });
    }
    return items;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [externalList, externalStatus, trustMap, clawhubSkills]);

  const installedFiltered = useMemo(
    () =>
      q
        ? installedItems.filter(
            (p) =>
              p.name.toLowerCase().includes(q) ||
              p.description.toLowerCase().includes(q) ||
              p.categoryZh.includes(searchQuery.trim())
          )
        : installedItems,
    [installedItems, q, searchQuery]
  );

  const installedGroups = useMemo(() => {
    const byCat = new Map<string, InstalledPluginItem[]>();
    for (const p of installedFiltered) {
      (byCat.get(p.category) ?? byCat.set(p.category, []).get(p.category)!).push(p);
    }
    return PLUGIN_CATEGORY_ORDER.map((cat) => ({
      cat,
      items: (byCat.get(cat) ?? []).sort((a, b) => a.name.localeCompare(b.name)),
    })).filter((g) => g.items.length > 0);
  }, [installedFiltered]);

  // —— 公开：精选插件六分类分组（含未安装，可直接安装）——
  const publicFiltered = useMemo(() => {
    if (!q) return externalList.filter((p) => !p.id.startsWith("gh-"));
    return externalList.filter(
      (p) =>
        !p.id.startsWith("gh-") &&
        (p.name.toLowerCase().includes(q) ||
          p.repo.toLowerCase().includes(q) ||
          p.description.toLowerCase().includes(q) ||
          (CATEGORY_LABELS[p.category] || p.category).includes(searchQuery.trim()) ||
          p.tags.some((t) => t.toLowerCase().includes(q)))
    );
  }, [externalList, q, searchQuery]);

  const publicGroups = useMemo(() => {
    const byCat = new Map<string, ExternalPlugin[]>();
    for (const p of publicFiltered) {
      const cat = EXTERNAL_CATEGORY_TO_PLUGIN[p.category] ?? "other";
      (byCat.get(cat) ?? byCat.set(cat, []).get(cat)!).push(p);
    }
    return PLUGIN_CATEGORY_ORDER.map((cat) => ({
      cat,
      items: (byCat.get(cat) ?? []).sort((a, b) => b.stars - a.stars),
    })).filter((g) => g.items.length > 0);
  }, [publicFiltered]);

  // tab 角标计数
  const publicCount = publicFiltered.length;
  const personalCount = installedFiltered.length;

  // ClawHub 仓库入口：切到公开 tab 并滚动到仓库区块
  const gotoClawhubRepo = useCallback(() => {
    setScope("public");
    requestAnimationFrame(() => {
      document.getElementById("clawhub-repo")?.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  }, []);

  // ============================================================
  // 渲染
  // ============================================================

  return (
    <PageTransition>
      <div className="p-6 max-w-7xl mx-auto space-y-6 pb-12">
        <PageHeader
          title="插件"
          description="公开分类浏览精选插件与 ClawHub 外接仓库，一键安装即用；个人分类管理已安装插件。已安装插件可在对话框「+」菜单随时勾选挂载调用。"
          actions={
            <div className="flex items-center gap-2">
              {/* ClawHub 插件仓库入口（定位到公开分类下的仓库区块） */}
              <button
                type="button"
                onClick={gotoClawhubRepo}
                className="inline-flex items-center gap-1.5 rounded-lg bg-brand px-3 py-1.5 text-xs font-semibold text-brand-foreground hover:bg-brand/90 transition-colors"
              >
                <Globe className="size-3.5" />
                ClawHub 插件仓库
              </button>
              {isGlobalAdmin && (
                <Link
                  href="/plugins/admin"
                  className="inline-flex items-center gap-1.5 rounded-lg border border-border px-3 py-1.5 text-xs text-muted-foreground hover:bg-accent transition-colors"
                >
                  <ShieldCheck className="size-3.5" />
                  管理
                </Link>
              )}
              <button
                type="button"
                onClick={() => {
                  fetchExternalStatus();
                  fetchClawhubSkills();
                  fetchDevPlugins();
                }}
                disabled={loading || clawhubLoading || devLoading}
                className="inline-flex items-center gap-1.5 rounded-lg border border-border px-3 py-1.5 text-xs text-muted-foreground hover:bg-accent transition-colors disabled:opacity-50"
              >
                <RefreshCw className={cn("size-3.5", (loading || clawhubLoading) && "animate-spin")} />
                刷新
              </button>
            </div>
          }
        />

        {/* 公开 / 个人 分类导航（对齐技能板块 tab 范式） */}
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
              <span className="text-[10px] text-muted-foreground">{installedItems.length}</span>
            </button>
          </div>

          {/* 搜索框（当前分类内过滤） */}
          <div className="relative flex-1 min-w-56 max-w-sm">
            <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 size-4 text-muted-foreground pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={scope === "public" ? "搜索精选插件" : "搜索已安装插件"}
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

        {/* ============ 公开分类：精选插件 + ClawHub 仓库 ============ */}
        {scope === "public" && (
          <div className="space-y-8">
            {loading ? (
              <div className="grid gap-4 md:grid-cols-2">
                {[1, 2, 3, 4].map((i) => (
                  <div
                    key={i}
                    className="bg-card border-border animate-pulse rounded-lg border p-5 h-36"
                  />
                ))}
              </div>
            ) : publicGroups.length === 0 ? (
              <EmptyState
                icon={Store}
                title="未找到匹配的插件"
                description={`没有与「${searchQuery}」匹配的精选插件，可到下方 ClawHub 仓库搜索安装。`}
              />
            ) : (
              publicGroups.map(({ cat, items }) => (
                <CategorySection key={cat} categoryKey={cat} count={items.length}>
                  {items.map((p) => (
                    <ExternalPluginCard
                      key={p.id}
                      plugin={p}
                      installed={!!externalStatus[p.id]}
                      trust={trustMap[p.id]}
                      busy={busyKey === p.id}
                      onInstall={handleExternalInstall}
                      onUninstall={handleExternalUninstall}
                    />
                  ))}
                </CategorySection>
              ))
            )}

            {/* ============================================================ */}
            {/* 本地 dev 市场（插件创建器闭环：开发 → 校验 → 安装 → 试用 → 更新） */}
            {/* ============================================================ */}
            {!q && (
              <div className="space-y-4" id="dev-marketplace">
                <div className="flex items-center gap-2 flex-wrap">
                  <div className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground px-1">
                    <ChevronRight className="size-3" />
                    本地 dev 市场
                  </div>
                  <span className="inline-flex items-center gap-1 rounded-full bg-brand/10 border border-brand/20 px-2 py-0.5 text-[10px] font-semibold text-brand">
                    插件创建器 · 仓库 plugins-dev/
                  </span>
                </div>
                <p className="text-xs text-muted-foreground leading-relaxed px-1 -mt-2">
                  开发、校验 ORRIX 插件，完成本地 dev 市场安装、试用与更新。插件源位于仓库
                  plugins-dev/&lt;id&gt;/（plugin.json + SKILL.md），安装后与外部插件同链路：
                  对话 load_skill、输入框「+」菜单挂载、技能库绑定全量可用。
                </p>

                {devLoading ? (
                  <div className="grid gap-4 md:grid-cols-2">
                    {[1, 2].map((i) => (
                      <div key={i} className="bg-card border-border animate-pulse rounded-lg border p-5 h-28" />
                    ))}
                  </div>
                ) : devPlugins.length === 0 ? (
                  <div className="rounded-lg border border-dashed border-border py-6 text-center text-xs text-muted-foreground">
                    本地 dev 市场暂无插件 —— 在仓库 plugins-dev/ 下创建 plugin.json + SKILL.md 后刷新
                  </div>
                ) : (
                  <div className="grid gap-4 md:grid-cols-2">
                    {devPlugins.map((p) => {
                      const busy = devBusy === p.manifest.id;
                      return (
                        <div
                          key={p.manifest.id}
                          className={cn(
                            "bg-card border-border rounded-lg border p-5 flex flex-col gap-3 transition-all duration-200",
                            p.upgradable
                              ? "border-warning/40 hover:border-warning/60"
                              : "hover:border-border/80",
                          )}
                          data-testid={`dev-plugin-${p.manifest.id}`}
                        >
                          <div className="flex items-start justify-between gap-3">
                            <div className="flex items-start gap-3 min-w-0">
                              <span className="text-2xl shrink-0 leading-none">{p.manifest.icon || "🧩"}</span>
                              <div className="min-w-0">
                                <div className="flex items-center gap-2 flex-wrap">
                                  <span className="text-foreground font-semibold text-sm leading-tight truncate">
                                    {p.manifest.name}
                                  </span>
                                  <span className="inline-flex items-center rounded-md bg-muted/40 px-1.5 py-0.5 text-[10px] font-mono text-muted-foreground">
                                    v{p.manifest.version}
                                  </span>
                                  {!p.skillMdValid && (
                                    <span
                                      className="inline-flex items-center gap-1 rounded-full bg-warning/10 border border-warning/20 px-1.5 py-0.5 text-[10px] font-semibold text-warning shrink-0"
                                      title={p.skillMdErrors.join("; ")}
                                    >
                                      <AlertTriangle className="size-2.5" />
                                      校验未通过
                                    </span>
                                  )}
                                  {p.installed && (
                                    <span className="inline-flex items-center gap-1 rounded-full bg-success/10 border border-success/20 px-1.5 py-0.5 text-[10px] font-semibold text-success shrink-0">
                                      <CheckCircle2 className="size-2.5" />
                                      已安装 v{p.installedVersion}
                                    </span>
                                  )}
                                  {p.upgradable && (
                                    <span className="inline-flex items-center gap-1 rounded-full bg-warning/10 border border-warning/20 px-1.5 py-0.5 text-[10px] font-semibold text-warning shrink-0">
                                      可更新 v{p.installedVersion} → v{p.manifest.version}
                                    </span>
                                  )}
                                </div>
                                <span className="inline-flex items-center text-[10px] text-muted-foreground mt-0.5 font-mono truncate">
                                  {p.manifest.category} · {p.manifest.author}
                                </span>
                              </div>
                            </div>
                            <div className="flex items-center gap-1.5 shrink-0">
                              <button
                                type="button"
                                onClick={() => void handleDevValidate(p.manifest.id)}
                                disabled={busy}
                                className="inline-flex items-center gap-1 rounded-lg border border-border px-2.5 py-1.5 text-xs text-muted-foreground hover:bg-accent transition-colors disabled:opacity-50"
                              >
                                {busy ? <RefreshCw className="size-3 animate-spin" /> : <ShieldCheck className="size-3" />}
                                校验
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleDevInstall(p.manifest.id)}
                                disabled={busy || !p.skillMdValid}
                                title={!p.skillMdValid ? "SKILL.md 校验未通过，请先修复后再安装" : undefined}
                                className={cn(
                                  "inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors disabled:opacity-50",
                                  p.upgradable
                                    ? "bg-warning text-warning-foreground hover:bg-warning/90"
                                    : "bg-brand text-brand-foreground hover:bg-brand/90",
                                )}
                              >
                                {busy ? <RefreshCw className="size-3 animate-spin" /> : <CheckCircle2 className="size-3" />}
                                {p.installed ? (p.upgradable ? `更新 v${p.installedVersion} → v${p.manifest.version}` : "重装") : "安装"}
                              </button>
                            </div>
                          </div>
                          <p className="text-muted-foreground text-xs leading-relaxed line-clamp-2">
                            {p.manifest.description}
                          </p>
                          <div className="flex items-center gap-1.5 flex-wrap border-t border-border/50 pt-3">
                            {p.manifest.capabilities.slice(0, 3).map((c) => (
                              <span
                                key={c}
                                className="inline-flex items-center rounded-md bg-muted/40 px-2 py-0.5 text-[10px] text-muted-foreground"
                              >
                                {c}
                              </span>
                            ))}
                            {p.manifest.capabilities.length > 3 && (
                              <span className="text-[10px] text-hint">+{p.manifest.capabilities.length - 3}</span>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            {/* ============================================================ */}
            {/* ClawHub 外接仓库（实时同步 · 上游安全初审 · 搜索排名直装） */}
            {/* ============================================================ */}
            {!q && (
              <div className="space-y-4" id="clawhub-repo">
                <div className="flex items-center gap-2 flex-wrap">
                  <div className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground px-1">
                    <ChevronRight className="size-3" />
                    ClawHub 插件仓库
                  </div>
                  <span className="inline-flex items-center gap-1 rounded-full bg-info/10 border border-info/20 px-2 py-0.5 text-[10px] font-semibold text-info">
                    外接仓库 · 实时同步
                  </span>
                </div>
                <p className="text-xs text-muted-foreground leading-relaxed px-1 -mt-2">
                  外接仓库 clawhub.ai（与官方插件市场同源），打开即展示实时排名榜（动态更新）。
                  插件均经 ClawHub 上游安全初审（第一道审查），排名最高的可直接一键安装加入个人插件库，无需任何额外配置。
                </p>

                {/* 仓库搜索（排名序结果，直接安装） */}
                <div className="rounded-lg border border-border bg-card p-4 space-y-3">
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      void handleRepoSearch(repoQuery);
                    }}
                    className="flex items-center gap-2"
                  >
                    <div className="relative flex-1">
                      <Search className="absolute left-3 top-1/2 -translate-y-1/2 size-3.5 text-muted-foreground pointer-events-none" />
                      <input
                        type="text"
                        value={repoQuery}
                        onChange={(e) => setRepoQuery(e.target.value)}
                        placeholder="搜索 ClawHub 仓库（如 notion、github、excel…），清空回车恢复排名榜"
                        aria-label="搜索 ClawHub 插件仓库"
                        className="w-full rounded-md border border-border bg-background pl-9 pr-3 py-2 text-sm text-foreground placeholder:text-hint focus:outline-none focus:ring-2 focus:ring-brand/40 transition-shadow"
                      />
                    </div>
                    <select
                      value={repoSort}
                      onChange={(e) => {
                        setRepoSort(e.target.value);
                        setRepoQuery("");
                        void loadRepoRankList(e.target.value);
                      }}
                      aria-label="仓库排名方式"
                      className="rounded-md border border-border bg-background px-2 py-2 text-xs text-foreground focus:outline-none focus:ring-2 focus:ring-brand/40 shrink-0"
                    >
                      <option value="downloads">按下载量</option>
                      <option value="installs">按安装量</option>
                      <option value="stars">按收藏</option>
                      <option value="updatedAt">按最近更新</option>
                    </select>
                    <button
                      type="submit"
                      disabled={repoSearching || !repoQuery.trim()}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-brand px-4 py-2 text-xs font-semibold text-brand-foreground hover:bg-brand/90 transition-colors disabled:opacity-50 shrink-0"
                    >
                      <RefreshCw className={cn("size-3.5", repoSearching && "animate-spin")} />
                      {repoSearching ? "搜索中…" : "搜索"}
                    </button>
                  </form>

                  {repoError && (
                    <div className="flex items-start gap-2 rounded-lg border border-destructive/20 bg-destructive/5 px-3 py-2 text-xs text-destructive">
                      <AlertTriangle className="size-3.5 shrink-0 mt-0.5" />
                      {repoError}
                    </div>
                  )}

                  {repoSearching && !repoResults && (
                    <div className="space-y-2">
                      {[1, 2, 3].map((i) => (
                        <div key={i} className="rounded-lg border border-border/60 p-3 h-16 bg-card animate-pulse" />
                      ))}
                    </div>
                  )}

                  {repoResults && !repoSearching && (
                    <div className="space-y-2">
                      <div className="text-[11px] text-muted-foreground">
                        {repoMode === "rank"
                          ? `仓库排名榜（按${repoSort === "downloads" ? "下载量" : repoSort === "installs" ? "安装量" : repoSort === "stars" ? "收藏" : "最近更新"}，实时同步自 clawhub.ai，共 ${repoResults.length} 条）`
                          : `搜索「${repoQuery}」结果（按 ClawHub 排名排序，共 ${repoResults.length} 条）`}
                      </div>
                      {repoResults.length === 0 ? (
                        <div className="rounded-lg border border-dashed border-border py-6 text-center text-xs text-muted-foreground">
                          {repoMode === "rank"
                            ? "仓库列表暂为空，稍后刷新重试"
                            : `仓库中没有匹配「${repoQuery}」的插件，换个关键词试试`}
                        </div>
                      ) : (
                        <div className="space-y-2 max-h-[480px] overflow-y-auto pr-1">
                          {repoResults.map((p) => {
                            const busy = busyKey === p.slug;
                            const blocked = p.isSuspicious || (p.installability && p.installability !== "installable");
                            const upstreamCat = mapUpstreamPluginCategory(p.categories);
                            return (
                              <div
                                key={p.slug}
                                className={cn(
                                  "rounded-lg border p-3 flex items-start gap-3 transition-colors",
                                  p.installed
                                    ? "border-success/30 bg-success/5"
                                    : "border-border/60 hover:border-border"
                                )}
                              >
                                {/* 排名徽章 */}
                                <span
                                  className={cn(
                                    "inline-flex size-6 shrink-0 items-center justify-center rounded-md text-[10px] font-bold",
                                    p.rank <= 3
                                      ? "bg-brand text-brand-foreground"
                                      : "bg-muted/60 text-muted-foreground"
                                  )}
                                  title={`仓库排名 #${p.rank}`}
                                >
                                  {p.rank}
                                </span>
                                <div className="min-w-0 flex-1">
                                  <div className="flex items-center gap-2 flex-wrap">
                                    <span className="text-sm font-semibold text-foreground truncate">
                                      {p.icon || "🧩"} {p.nameZh || p.name || p.slug}
                                    </span>
                                    <span className="inline-flex items-center rounded-md bg-brand/5 border border-brand/15 px-1.5 py-0.5 text-[10px] font-medium text-brand shrink-0">
                                      {clawhubCategoryLabel(upstreamCat)}
                                    </span>
                                    {p.official && (
                                      <span className="inline-flex items-center gap-1 rounded-full bg-info/10 border border-info/20 px-1.5 py-0.5 text-[10px] font-semibold text-info shrink-0">
                                        <BadgeCheck className="size-2.5" />
                                        官方
                                      </span>
                                    )}
                                    {p.isSuspicious && (
                                      <span className="inline-flex items-center gap-1 rounded-full bg-destructive/10 border border-destructive/20 px-1.5 py-0.5 text-[10px] font-semibold text-destructive shrink-0">
                                        <AlertTriangle className="size-2.5" />
                                        上游安全警示
                                      </span>
                                    )}
                                    {p.installed && (
                                      <span className="inline-flex items-center gap-1 rounded-full bg-success/10 border border-success/20 px-1.5 py-0.5 text-[10px] font-semibold text-success shrink-0">
                                        <CheckCircle2 className="size-2.5" />
                                        已加入
                                      </span>
                                    )}
                                  </div>
                                  <p className="mt-1 text-xs text-muted-foreground leading-relaxed line-clamp-2">
                                    {p.descZh || p.summary || "（暂无简介）"}
                                  </p>
                                  <div className="mt-1.5 flex items-center gap-2.5 flex-wrap text-[10px] text-hint">
                                    <span className="font-mono">{p.ref}</span>
                                    {p.downloads && <span>⬇ {p.downloads} 下载</span>}
                                    {p.installs && <span>· {p.installs} 安装</span>}
                                    {p.stars && <span>· ★ {p.stars}</span>}
                                    {p.ownerName && <span>· 作者 {p.ownerName}</span>}
                                    {p.updatedAt && (
                                      <span>· 更新于 {new Date(p.updatedAt).toLocaleDateString("zh-CN")}</span>
                                    )}
                                  </div>
                                </div>
                                <div className="shrink-0">
                                  {p.installed ? (
                                    <span className="inline-flex items-center rounded-lg border border-border px-3 py-1.5 text-xs text-muted-foreground">
                                      已在插件库
                                    </span>
                                  ) : (
                                    <button
                                      type="button"
                                      onClick={() => void handleRepoInstall(p)}
                                      disabled={busy || Boolean(blocked)}
                                      title={
                                        p.isSuspicious
                                          ? "上游安全初审标记为可疑，已禁止安装"
                                          : blocked
                                            ? `上游初审状态：${p.installability}，暂不可安装`
                                            : `从仓库安装 ${p.ref}`
                                      }
                                      className="inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold bg-brand text-brand-foreground hover:bg-brand/90 transition-colors disabled:opacity-50"
                                    >
                                      {busy ? (
                                        <RefreshCw className="size-3 animate-spin" />
                                      ) : (
                                        <CheckCircle2 className="size-3" />
                                      )}
                                      安装
                                    </button>
                                  )}
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  )}

                  {!repoError && !repoSearching && !repoResults && (
                    <p className="text-xs text-hint">正在加载仓库排名榜…</p>
                  )}
                </div>
              </div>
            )}

            {/* 对话框安装提示 */}
            <div className="flex items-center justify-center gap-2 rounded-lg border border-brand/20 bg-brand/5 py-3 text-xs text-muted-foreground">
              <span className="size-1.5 rounded-full bg-brand animate-pulse" />
              没找到想要的插件？在对话框中直接发送 GitHub 仓库链接，AI 将读取安装说明并自动完成安装
            </div>
          </div>
        )}

        {/* ============ 个人分类：已安装插件（六分类分组） ============ */}
        {scope === "personal" && (
          <div className="space-y-8">
            {/* D4 降级提示：Runtime 暂不可用，回退 DB 已同步清单 */}
            {clawhubDegraded && (
              <div className="flex items-start gap-2 rounded-lg border border-warning/20 bg-warning/5 px-4 py-3 text-xs text-warning">
                <AlertTriangle className="size-3.5 shrink-0 mt-0.5" />
                <span>
                  插件运行时暂不可用（可能正在冷启动），以下清单来自本地已同步数据，可能不完整；稍后可点击顶部刷新恢复完整清单。
                </span>
              </div>
            )}

            {clawhubLoading && loading ? (
              <div className="grid gap-4 md:grid-cols-2">
                {[1, 2, 3].map((i) => (
                  <div
                    key={i}
                    className="bg-card border-border animate-pulse rounded-lg border p-5 h-28"
                  />
                ))}
              </div>
            ) : installedGroups.length === 0 ? (
              <div className="rounded-lg border border-dashed border-border py-10 text-center space-y-3">
                <Store className="size-6 mx-auto text-muted-foreground" />
                <p className="text-sm text-muted-foreground">
                  {q
                    ? `没有与「${searchQuery}」匹配的已安装插件`
                    : "还没有已安装的插件"}
                </p>
                {!q && (
                  <button
                    type="button"
                    onClick={() => setScope("public")}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-brand px-4 py-2 text-xs font-semibold text-brand-foreground hover:bg-brand/90 transition-colors"
                  >
                    <Globe className="size-3.5" />
                    去公开分类安装插件
                  </button>
                )}
              </div>
            ) : (
              installedGroups.map(({ cat, items }) => (
                <CategorySection key={cat} categoryKey={cat} count={items.length}>
                  {items.map((p) => {
                    const busy =
                      busyKey === p.key.replace("external:", "") ||
                      busyKey === p.key.replace("clawhub:", "");
                    return (
                      <div
                        key={p.key}
                        className="bg-card border-border rounded-lg border p-5 flex flex-col gap-3 transition-all duration-200 hover:border-border/80"
                      >
                        <div className="flex items-start justify-between gap-3">
                          <div className="flex items-start gap-3 min-w-0">
                            <span className="text-2xl shrink-0 leading-none">{p.icon}</span>
                            <div className="min-w-0">
                              <div className="flex items-center gap-2 flex-wrap">
                                {p.detailHref ? (
                                  <Link
                                    href={p.detailHref}
                                    className="text-foreground font-semibold text-sm leading-tight truncate hover:text-brand transition-colors"
                                  >
                                    {p.name}
                                  </Link>
                                ) : p.kind === "clawhub" ? (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      void openClawhubDetail(p.key.replace("clawhub:", ""))
                                    }
                                    className="text-foreground font-semibold text-sm leading-tight truncate hover:text-brand transition-colors text-left"
                                    title="查看中文使用说明"
                                  >
                                    {p.name}
                                  </button>
                                ) : (
                                  <span className="text-foreground font-semibold text-sm leading-tight truncate">
                                    {p.name}
                                  </span>
                                )}
                                <span className="inline-flex items-center gap-1 rounded-full bg-success/10 border border-success/20 px-1.5 py-0.5 text-[10px] font-semibold text-success shrink-0">
                                  <CheckCircle2 className="size-2.5" />
                                  已安装
                                </span>
                                {p.kind === "community" && (
                                  <span
                                    className="inline-flex items-center gap-1 rounded-full bg-muted/50 border border-border/40 px-1.5 py-0.5 text-[10px] font-semibold text-muted-foreground shrink-0"
                                    title={p.trust?.hint}
                                  >
                                    <AlertTriangle className="size-2.5" />
                                    未验证
                                  </span>
                                )}
                              </div>
                              {p.kind === "clawhub" && (
                                <span className="inline-flex items-center text-[10px] text-muted-foreground mt-0.5 font-mono truncate">
                                  {p.key.replace("clawhub:", "")}
                                </span>
                              )}
                            </div>
                          </div>
                          <div className="flex items-center gap-1.5 shrink-0">
                            <button
                              type="button"
                              onClick={p.onUninstall}
                              disabled={busy}
                              className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-medium text-muted-foreground hover:bg-destructive/10 hover:text-destructive transition-colors disabled:opacity-50"
                            >
                              {busy ? (
                                <RefreshCw className="size-3 animate-spin" />
                              ) : (
                                <Trash2 className="size-3" />
                              )}
                              卸载
                            </button>
                          </div>
                        </div>
                        <p className="text-muted-foreground text-xs leading-relaxed line-clamp-2">
                          {p.description || "（暂无描述）"}
                        </p>
                        <div className="flex items-center gap-1.5 flex-wrap border-t border-border/50 pt-3">
                          <span className="inline-flex items-center rounded-md bg-brand/5 border border-brand/15 px-2 py-0.5 text-[10px] font-medium text-brand">
                            {p.categoryZh}
                          </span>
                          {p.trigger && (
                            <span
                              className="inline-flex items-center rounded-md bg-muted/40 px-2 py-0.5 text-[10px] text-muted-foreground truncate max-w-[75%]"
                              title={`触发方式：${p.trigger}`}
                            >
                              {p.trigger}
                            </span>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </CategorySection>
              ))
            )}

            <div className="flex items-center justify-center gap-2 rounded-lg border border-brand/20 bg-brand/5 py-3 text-xs text-muted-foreground">
              <span className="size-1.5 rounded-full bg-brand animate-pulse" />
              已安装插件可在对话框「+」菜单的「插件」中随时勾选挂载，本轮对话即注入完整能力说明
            </div>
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

        {/* 二次确认弹窗 */}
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
      </div>
    </PageTransition>
  );
}

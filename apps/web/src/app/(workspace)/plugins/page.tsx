"use client";

import { useState, useEffect, useCallback } from "react";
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
} from "lucide-react";
import { PageHeader } from "@/components/common/page-header";
import { EmptyState } from "@/components/common/empty-state";
import { PageTransition } from "@/components/common/PageTransition";
import { ConfirmModal as SharedConfirmModal } from "@/components/industry-packs/ConfirmModal";
import { cn } from "@/lib/utils";
import { fetchWithWorkspace } from "@/lib/api-client";
import EXTERNAL_PLUGINS from "@/data/external-plugins.json";

// ============================================================
// 外部插件市场（GitHub agent-plugins 精选 + 对话框 GitHub 链接安装）
// 与「行业包」（/industry-packs，自研 Industry Pack）为两个独立入口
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
}

/** 插件信任分级（与后端外部插件适配器返回结构一致） */
interface PluginTrustInfo {
  trust: "trusted" | "community";
  curated: boolean;
  label: string;
  hint: string;
}

/** 将 star 数格式化为 k（如 29100 → 29.1k） */
function formatStars(n: number): string {
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
}

/** 外部插件分类中文名 */
const CATEGORY_LABELS: Record<string, string> = {
  office: "办公提效",
  "memory-rag": "记忆 / RAG",
  skills: "技能",
  mcp: "MCP 集成",
  browser: "浏览器",
  tools: "工具",
};

// ============================================================
// 外部插件卡片（名称进入详情页，详情页内安装；已安装显示徽章）
// ============================================================

function ExternalPluginCard({
  plugin,
  installed,
  trust,
  onUninstall,
}: {
  plugin: ExternalPlugin;
  installed: boolean;
  trust?: PluginTrustInfo;
  onUninstall?: (plugin: ExternalPlugin) => void;
}) {
  const isCommunity = trust?.trust === "community";
  return (
    <div className="bg-card border-border rounded-2xl border p-5 flex flex-col gap-3 transition-all duration-200 hover:border-border/80">
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <span className="text-2xl shrink-0">{plugin.icon}</span>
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
                  className="inline-flex items-center gap-1 rounded-full bg-slate-500/10 border border-slate-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-slate-500 shrink-0"
                  title={trust.hint}
                >
                  <AlertTriangle className="size-2.5" />
                  {trust.label}
                </span>
              ) : (
                <span
                  className="inline-flex items-center gap-1 rounded-full bg-sky-500/10 border border-sky-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-sky-500 shrink-0"
                  title={trust.hint}
                >
                  <BadgeCheck className="size-2.5" />
                  {trust.label}
                </span>
              ))}
              <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/10 border border-amber-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-amber-500 shrink-0">
                <Star className="size-2.5 fill-current" />
                {formatStars(plugin.stars)}
              </span>
              {installed && (
                <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/10 border border-emerald-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-500 shrink-0">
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
              className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-medium text-muted-foreground hover:bg-red-500/10 hover:text-red-500 transition-colors"
            >
              <Trash2 className="size-3" />
              卸载
            </button>
          )}
          <Link
            href={`/plugins/external/${plugin.id}`}
            className={cn(
              "inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold shrink-0 transition-colors",
              installed
                ? "border border-border text-muted-foreground hover:bg-accent"
                : "bg-brand text-white hover:bg-brand/90"
            )}
          >
            {installed ? "管理" : "安装"}
          </Link>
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
// 主页面组件
// ============================================================

export default function PluginsPage() {
  // 插件管理是插件市场的治理面（仅全局管理员），入口收敛在本页，避免独立导航项造成认知负担
  const { data: session } = useSession();
  const isGlobalAdmin = session?.user?.role === "admin";

  const [loading, setLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState("");
  // 外部插件已安装状态（pluginId → installed），来自 /api/plugins/external
  const [externalStatus, setExternalStatus] = useState<Record<string, boolean>>({});
  // 外部插件信任分级（pluginId → trust），来自 /api/plugins/external
  const [trustMap, setTrustMap] = useState<Record<string, PluginTrustInfo>>({});
  const [toast, setToast] = useState<{
    type: "success" | "error";
    message: string;
  } | null>(null);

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
  // 数据拉取：外部插件安装状态
  // ============================================================

  const fetchExternalStatus = useCallback(async () => {
    try {
      const extRes = await fetchWithWorkspace("/api/plugins/external");
      if (extRes.ok) {
        const extData = await extRes.json();
        const statusMap: Record<string, boolean> = {};
        const tMap: Record<string, PluginTrustInfo> = {};
        for (const p of extData?.data?.plugins ?? []) {
          statusMap[p.id] = !!p.installed;
          if (p.trust) tMap[p.id] = p.trust as PluginTrustInfo;
        }
        setExternalStatus(statusMap);
        setTrustMap(tMap);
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
  // 外部插件卸载（DELETE /api/plugins/external/[id]）
  // ============================================================

  const handleExternalUninstall = (plugin: ExternalPlugin) => {
    setConfirmModal({
      title: "确认卸载",
      message: `确认卸载外部插件「${plugin.name}」？将从技能库软下线对应技能（不会物理删除数据）。若技能正被智能体绑定，需先解除绑定。`,
      confirmLabel: "确认卸载",
      danger: true,
      onConfirm: async () => {
        setConfirmModal(null);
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
        }
      },
    });
  };

  // ============================================================
  // 搜索 / 派生数据
  // ============================================================

  const q = searchQuery.trim().toLowerCase();

  const filteredExternal = q
    ? (EXTERNAL_PLUGINS as ExternalPlugin[]).filter(
        (p) =>
          p.name.toLowerCase().includes(q) ||
          p.repo.toLowerCase().includes(q) ||
          p.description.toLowerCase().includes(q) ||
          (CATEGORY_LABELS[p.category] || p.category).includes(searchQuery.trim()) ||
          p.tags.some((t) => t.toLowerCase().includes(q))
      )
    : (EXTERNAL_PLUGINS as ExternalPlugin[]);

  // 已安装分区：installed=true 的插件
  const installedExternal = filteredExternal.filter((p) => externalStatus[p.id]);

  // 精选 = star 最高的前 4 个；其余按分类分组
  const externalFeatured = [...filteredExternal]
    .sort((a, b) => b.stars - a.stars)
    .slice(0, 4);
  const externalByCategory = filteredExternal.reduce<Record<string, ExternalPlugin[]>>(
    (acc, p) => {
      (acc[p.category] ||= []).push(p);
      return acc;
    },
    {}
  );

  // ============================================================
  // 渲染
  // ============================================================

  return (
    <PageTransition>
      <div className="p-6 max-w-7xl mx-auto space-y-6 pb-12">
        <PageHeader
          title="插件"
          description="外部插件市场：精选办公提效插件，点击名称查看中文介绍后一键安装为技能；也可在对话框中直接发送 GitHub 仓库链接，由 AI 自动完成安装。"
          actions={
            <div className="flex items-center gap-2">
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
                onClick={fetchExternalStatus}
                disabled={loading}
                className="inline-flex items-center gap-1.5 rounded-lg border border-border px-3 py-1.5 text-xs text-muted-foreground hover:bg-accent transition-colors disabled:opacity-50"
              >
                <RefreshCw className={cn("size-3.5", loading && "animate-spin")} />
                刷新
              </button>
            </div>
          }
        />

        {/* 搜索框 */}
        <div className="relative">
          <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 size-4 text-muted-foreground pointer-events-none" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="搜索插件"
            aria-label="搜索插件"
            className="w-full rounded-xl border border-border bg-card pl-10 pr-4 py-2.5 text-sm text-foreground placeholder:text-hint focus:outline-none focus:ring-2 focus:ring-brand/40 transition-shadow"
          />
        </div>

        {/* Toast 通知 */}
        {toast && (
          <div
            className={cn(
              "flex items-center gap-2 rounded-xl border px-4 py-3 text-sm animate-in fade-in slide-in-from-top-2 duration-200",
              toast.type === "success" &&
                "border-emerald-500/20 bg-emerald-500/10 text-emerald-500",
              toast.type === "error" &&
                "border-red-500/20 bg-red-500/5 text-red-500"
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

        {/* 加载骨架 */}
        {loading ? (
          <div className="grid gap-4 md:grid-cols-2">
            {[1, 2, 3, 4].map((i) => (
              <div
                key={i}
                className="bg-card border-border animate-pulse rounded-2xl border p-5 h-36"
              />
            ))}
          </div>
        ) : filteredExternal.length === 0 ? (
          <EmptyState
            icon={Store}
            title="未找到匹配的插件"
            description={`没有与「${searchQuery}」匹配的插件，请更换关键词。`}
          />
        ) : (
          <div className="space-y-8">
            {/* 已安装分区（搜索时隐藏避免重复） */}
            {installedExternal.length > 0 && !q && (
              <div className="space-y-4">
                <div className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground px-1">
                  <ChevronRight className="size-3" />
                  已安装
                  <span className="text-hint ml-auto">{installedExternal.length}</span>
                </div>
                <div className="grid gap-4 md:grid-cols-2">
                  {installedExternal.map((p) => (
                    <ExternalPluginCard
                      key={p.id}
                      plugin={p}
                      installed={true}
                      trust={trustMap[p.id]}
                      onUninstall={handleExternalUninstall}
                    />
                  ))}
                </div>
              </div>
            )}

            {/* 精选（star 最高的前 4 个） */}
            <div className="space-y-4">
              <div className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground px-1">
                <ChevronRight className="size-3" />
                精选
                <span className="text-hint ml-auto">{externalFeatured.length}</span>
              </div>
              <div className="grid gap-4 md:grid-cols-2">
                {externalFeatured.map((p) => (
                  <ExternalPluginCard
                    key={p.id}
                    plugin={p}
                    installed={!!externalStatus[p.id]}
                    trust={trustMap[p.id]}
                    onUninstall={handleExternalUninstall}
                  />
                ))}
              </div>
            </div>

            {/* 分类分组 */}
            {Object.entries(externalByCategory).map(([cat, plugins]) => (
              <div key={cat} className="space-y-4">
                <div className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground px-1">
                  <ChevronRight className="size-3" />
                  {CATEGORY_LABELS[cat] || cat}
                  <span className="text-hint ml-auto">{plugins.length}</span>
                </div>
                <div className="grid gap-4 md:grid-cols-2">
                  {plugins.map((p) => (
                    <ExternalPluginCard
                      key={p.id}
                      plugin={p}
                      installed={!!externalStatus[p.id]}
                      trust={trustMap[p.id]}
                      onUninstall={handleExternalUninstall}
                    />
                  ))}
                </div>
              </div>
            ))}

            {/* 对话框安装提示 */}
            <div className="flex items-center justify-center gap-2 rounded-xl border border-brand/20 bg-brand/5 py-3 text-xs text-muted-foreground">
              <span className="size-1.5 rounded-full bg-brand animate-pulse" />
              没找到想要的插件？在对话框中直接发送 GitHub 仓库链接，AI 将读取安装说明并自动完成安装
            </div>

            {/* 查看更多入口（跳转 GitHub topic 市场） */}
            <a
              href="https://github.com/topics/agent-plugins"
              target="_blank"
              rel="noopener noreferrer"
              className="flex items-center justify-center gap-2 rounded-xl border border-dashed border-border py-3 text-xs text-muted-foreground hover:text-brand hover:border-brand/40 transition-colors"
            >
              <ExternalLink className="size-3.5" />
              查看 GitHub agent-plugins 市场的更多插件
            </a>
          </div>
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

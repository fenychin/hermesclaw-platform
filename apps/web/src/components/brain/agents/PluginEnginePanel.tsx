"use client";

import { useState, useEffect, useCallback, useMemo } from "react";
import { toast } from "sonner";
import {
  Puzzle,
  Star,
  BadgeCheck,
  AlertTriangle,
  ExternalLink,
  CheckCircle2,
  RefreshCw,
  Search,
  Trash2,
  Loader2,
  Download,
  Plug,
  Store,
  Sparkles,
  ShieldCheck,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/common/empty-state";
import { ConfirmModal as SharedConfirmModal } from "@/components/industry-packs/ConfirmModal";
import { cn } from "@/lib/utils";
import { fetchWithWorkspace } from "@/lib/api-client";
import type { Agent, ExternalPluginHook } from "@/types";

interface PluginTrustInfo {
  trust: "trusted" | "community";
  curated: boolean;
  label: string;
  hint: string;
}

interface MarketPlugin {
  id: string;
  name: string;
  description: string;
  repo: string;
  repoUrl: string;
  stars: number;
  category: string;
  tags: string[];
  icon: string;
  installed: boolean;
  skillId: string | null;
  trust?: PluginTrustInfo | null;
}

const CATEGORY_LABELS: Record<string, string> = {
  office: "办公提效",
  "memory-rag": "记忆 / RAG",
  skills: "技能",
  mcp: "MCP 集成",
  browser: "浏览器",
  tools: "工具",
};

const AUTONOMY_LABELS: Record<ExternalPluginHook["autonomyLevel"], string> = {
  auto: "自动",
  suggest: "建议",
  approve: "确认",
};

function formatStars(n: number): string {
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
}

/**
 * MCP 类插件判定（2026-10-12 文案修正）：名称含 MCP 或标签/分类为 mcp。
 * 这类插件安装产物只是「使用说明技能」，真实数据读写还必须由管理员在
 * /brain/mcp 注册对应 MCP Server 并配置凭据后，对话工具循环才能调用。
 */
function isMcpPlugin(p: { name: string; tags: string[]; category: string }): boolean {
  return p.category === "mcp" || p.tags.some((t) => t.toLowerCase() === "mcp") || /\bmcp\b/i.test(p.name);
}

function PluginCard({
  plugin,
  bound,
  pending,
  busy,
  onInstall,
  onBind,
  onUnbind,
  onUninstall,
}: {
  plugin: MarketPlugin;
  bound: boolean;
  pending?: boolean;
  busy: boolean;
  onInstall: (p: MarketPlugin) => void;
  onBind: (p: MarketPlugin) => void;
  onUnbind: (p: MarketPlugin) => void;
  onUninstall: (p: MarketPlugin) => void;
}) {
  const isCommunity = plugin.trust?.trust === "community";
  return (
    <div className="bg-card border-border rounded-lg border p-4 flex flex-col gap-3 transition-all duration-200 hover:border-border/80">
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <span className="text-3xl shrink-0">{plugin.icon}</span>
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 flex-wrap">
              <span className="text-foreground font-semibold text-sm leading-tight truncate">
                {plugin.name}
              </span>
              {isMcpPlugin(plugin) && (
                <span
                  className="inline-flex items-center gap-1 rounded-full bg-warning/10 border border-warning/20 px-1.5 py-0.5 text-[10px] font-semibold text-warning shrink-0"
                  title="安装产物为使用说明技能；真实数据读写需管理员在「脑中枢 → MCP」注册对应服务并配置凭据"
                >
                  <Plug className="size-2.5" />
                  需 MCP 接入
                </span>
              )}
              {plugin.trust &&
                (isCommunity ? (
                  <span
                    className="inline-flex items-center gap-1 rounded-full bg-muted/50 border border-border/40 px-1.5 py-0.5 text-[10px] font-semibold text-muted-foreground shrink-0"
                    title={plugin.trust.hint}
                  >
                    <AlertTriangle className="size-2.5" />
                    {plugin.trust.label}
                  </span>
                ) : (
                  <span
                    className="inline-flex items-center gap-1 rounded-full bg-info/10 border border-info/20 px-1.5 py-0.5 text-[10px] font-semibold text-info shrink-0"
                    title={plugin.trust.hint}
                  >
                    <BadgeCheck className="size-2.5" />
                    {plugin.trust.label}
                  </span>
                ))}
              {plugin.stars > 0 && (
                <span className="inline-flex items-center gap-1 rounded-full bg-warning/10 border border-warning/20 px-1.5 py-0.5 text-[10px] font-semibold text-warning shrink-0">
                  <Star className="size-2.5 fill-current" />
                  {formatStars(plugin.stars)}
                </span>
              )}
            </div>
            <span className="inline-flex items-center rounded-md bg-brand/5 border border-brand/15 px-2 py-0.5 text-[10px] font-medium text-brand mt-1 whitespace-nowrap shrink-0">
              {CATEGORY_LABELS[plugin.category] || plugin.category}
            </span>
          </div>
        </div>
        {plugin.repoUrl && (
          <a
            href={plugin.repoUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 text-[10px] text-muted-foreground hover:text-brand transition-colors font-mono shrink-0"
            title={plugin.repo}
          >
            <ExternalLink className="size-2.5" />
            {plugin.repo}
          </a>
        )}
      </div>

      <p className="text-muted-foreground text-xs leading-relaxed line-clamp-2">
        {plugin.description}
      </p>

      <div className="flex items-center gap-1.5 flex-wrap">
        {plugin.tags.slice(0, 3).map((t) => (
          <span
            key={t}
            className="inline-flex items-center rounded-md bg-muted/40 px-2 py-0.5 text-[10px] text-muted-foreground"
          >
            {t}
          </span>
        ))}
      </div>

      <div className="flex items-center justify-between gap-2 border-t border-border/50 pt-3 mt-auto">
        {bound ? (
          <>
            <span
              className={cn(
                "inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold",
                pending
                  ? "bg-warning/10 border border-warning/20 text-warning"
                  : "bg-success/10 border border-success/20 text-success",
              )}
            >
              {pending ? (
                <Loader2 className="size-2.5" />
              ) : (
                <CheckCircle2 className="size-2.5" />
              )}
              {pending ? "挂载待审批" : "已挂载"}
            </span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => onUnbind(plugin)}
                disabled={busy}
                className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-medium text-muted-foreground hover:bg-destructive/10 hover:text-destructive transition-colors disabled:opacity-50"
              >
                {busy ? <Loader2 className="size-3 animate-spin" /> : <Plug className="size-3" />}
                解除挂载
              </button>
            </div>
          </>
        ) : plugin.installed ? (
          <>
            <span className="inline-flex items-center gap-1 rounded-full bg-brand/10 border border-brand/20 px-2 py-0.5 text-[10px] font-semibold text-brand">
              可挂载
            </span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => onUninstall(plugin)}
                disabled={busy}
                className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-medium text-muted-foreground hover:bg-destructive/10 hover:text-destructive transition-colors disabled:opacity-50"
              >
                <Trash2 className="size-3" />
                卸载
              </button>
              <Button size="sm" className="h-8 text-xs" onClick={() => onBind(plugin)} disabled={busy}>
                {busy ? <Loader2 className="size-3.5 animate-spin" /> : <Plug className="size-3.5" />}
                挂载
              </Button>
            </div>
          </>
        ) : (
          <Button size="sm" className="h-8 text-xs" onClick={() => onInstall(plugin)} disabled={busy}>
            {busy ? <Loader2 className="size-3.5 animate-spin" /> : <Download className="size-3.5" />}
            安装
          </Button>
        )}
      </div>
    </div>
  );
}

interface BindingRecord {
  id: string;
  skillId: string;
  approvalStatus: string;
}

export function PluginEnginePanel({ agent }: { agent: Agent }) {
  const [plugins, setPlugins] = useState<MarketPlugin[]>([]);
  const [bindings, setBindings] = useState<BindingRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState("");
  const [category, setCategory] = useState("all");
  const [mountedOnly, setMountedOnly] = useState(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [confirmInstall, setConfirmInstall] = useState<MarketPlugin | null>(null);

  const hooks: ExternalPluginHook[] = agent.externalPluginHooks ?? [];
  // 挂载状态以 SkillBinding 表为权威（含审批状态），不再仅依赖 agent.bindSkills
  const boundSkillIds = useMemo(
    () =>
      new Set(
        bindings
          .filter((b) => b.approvalStatus === "approved" || b.approvalStatus === "pending")
          .map((b) => b.skillId),
      ),
    [bindings],
  );
  const pendingSkillIds = useMemo(
    () => new Set(bindings.filter((b) => b.approvalStatus === "pending").map((b) => b.skillId)),
    [bindings],
  );
  // v3.44.10-dev 修复：hook id（岗位外挂声明域）与 Skill UUID（SkillBinding 域）是两个
  // 不相交的 id 空间，原实现直接 boundSkillIds.has(h.id) 永远为 false，「已挂载」标记
  // 永不点亮。改为经插件市场条目桥接：hook 与 plugin 按 id 或名称匹配，再查其 skillId 是否绑定。
  const hookBound = (hook: ExternalPluginHook) =>
    plugins.some(
      (p) =>
        (p.id === hook.id || p.name === hook.name) &&
        !!p.skillId &&
        boundSkillIds.has(p.skillId),
    );

  const fetchPlugins = useCallback(async () => {
    try {
      const res = await fetchWithWorkspace("/api/plugins/external");
      const j = await res.json();
      // official: 条目（MCP 能力：官方办公应用 + 用户自注册 MCP 服务，skillId=null）
      // 无技能可挂载，不进引擎列表（工具随对话自动装配；管理入口在插件市场/MCP 管理页）
      setPlugins((j?.data?.plugins ?? []).filter(
        (p: { id: string }) => !String(p.id).startsWith("official:"),
      ));
    } catch {
      toast.error("插件市场加载失败");
    } finally {
      setLoading(false);
    }
  }, []);

  const fetchBindings = useCallback(async () => {
    try {
      const res = await fetchWithWorkspace("/api/brain/agents/" + agent.id + "/skill-bindings");
      const j = await res.json();
      setBindings(j?.data ?? []);
    } catch {
      // 挂载状态获取失败不阻断插件市场加载
    }
  }, [agent.id]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    fetchPlugins();
  }, [fetchPlugins]);

  useEffect(() => {
    // 审批即时反馈：bindings 是本组件 local state，父页 ["agent"] 查询重校验
    // （refetchOnMount:"always" / 窗口聚焦重拉）会替换 agent 对象引用，借此重拉
    // SkillBinding 状态，保证 /approvals 批准后免手动刷新即可见「已挂载」。
    // eslint-disable-next-line react-hooks/set-state-in-effect
    fetchBindings();
  }, [fetchBindings, agent]);

  const installedCount = plugins.filter((p) => p.installed).length;
  const boundCount = plugins.filter((p) => p.skillId && boundSkillIds.has(p.skillId)).length;

  const categories = useMemo(() => Array.from(new Set(plugins.map((p) => p.category))), [plugins]);

  const q = searchQuery.trim().toLowerCase();
  const filteredPlugins = plugins.filter((p) => {
    if (mountedOnly && !(p.skillId && boundSkillIds.has(p.skillId))) return false;
    if (category !== "all" && p.category !== category) return false;
    if (!q) return true;
    return (
      p.name.toLowerCase().includes(q) ||
      p.description.toLowerCase().includes(q) ||
      p.repo.toLowerCase().includes(q) ||
      (CATEGORY_LABELS[p.category] || p.category).includes(searchQuery.trim()) ||
      p.tags.some((t) => t.toLowerCase().includes(q))
    );
  });

  async function doInstall(plugin: MarketPlugin) {
    setBusyKey(`install:${plugin.id}`);
    try {
      const res = await fetchWithWorkspace("/api/plugins/external/install", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: plugin.id, confirm: true }),
      });
      const j = await res.json();
      if (!res.ok) throw new Error(j?.error || "安装失败");
      const skillId: string | undefined = j?.data?.skillId;
      // v3.44.10-dev 闭环修复：在本智能体的插件 tab 里「安装」语义 = 安装为技能并添加到当前
      // 智能体。安装成功后立即提交挂载提案（走治理审批），消除「装完停留在可挂载态、
      // 与智能体无关联」的断层。挂载提案失败不阻断安装本身（卡片回退为可挂载态，可手动挂载）。
      let mountSubmitted = false;
      if (skillId) {
        try {
          const bindRes = await fetchWithWorkspace(`/api/brain/agents/${agent.id}/skill-bindings`, {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ skillBindings: [{ skillId, enabled: true }] }),
          });
          const bindJson = await bindRes.json();
          mountSubmitted = bindRes.ok && bindJson?.success;
        } catch {
          mountSubmitted = false;
        }
      }
      if (mountSubmitted) {
        toast.success(`「${plugin.name}」已安装并提交挂载提案`, {
          description: "治理审批通过后即添加到当前智能体",
        });
      } else {
        toast.success(`「${plugin.name}」已安装为技能`, {
          description: "可点击「挂载」提交治理审批后添加到当前智能体",
        });
      }
      await fetchPlugins();
      await fetchBindings();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "安装失败");
    } finally {
      setBusyKey(null);
      setConfirmInstall(null);
    }
  }

  async function doBind(plugin: MarketPlugin) {
    if (!plugin.skillId) return;
    setBusyKey(`bind:${plugin.id}`);
    try {
      const res = await fetchWithWorkspace(`/api/brain/agents/${agent.id}/skill-bindings`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ skillBindings: [{ skillId: plugin.skillId, enabled: true }] }),
      });
      const j = await res.json();
      if (!res.ok || !j.success) throw new Error(j?.error || `HTTP ${res.status}`);
      toast.success(`已提交「${plugin.name}」挂载提案，治理审批后生效`);
      // 局部刷新替代整页 reload：立即反映「挂载待审批」态，且不再丢失页面滚动/输入位置
      await fetchPlugins();
      await fetchBindings();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "挂载失败");
    } finally {
      setBusyKey(null);
    }
  }

  async function doUnbind(plugin: MarketPlugin) {
    if (!plugin.skillId) return;
    setBusyKey(`unbind:${plugin.id}`);
    try {
      const res = await fetchWithWorkspace(`/api/brain/agents/${agent.id}/skill-bindings`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ skillBindings: [{ skillId: plugin.skillId, enabled: false }] }),
      });
      const j = await res.json();
      if (!res.ok || !j.success) throw new Error(j?.error || `HTTP ${res.status}`);
      toast.success(`已提交「${plugin.name}」解除挂载，治理审批后生效`);
      await fetchPlugins();
      await fetchBindings();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "解除失败");
    } finally {
      setBusyKey(null);
    }
  }

  async function doUninstall(plugin: MarketPlugin) {
    setBusyKey(`uninstall:${plugin.id}`);
    try {
      const res = await fetchWithWorkspace(`/api/plugins/external/${plugin.id}`, {
        method: "DELETE",
      });
      const j = await res.json();
      if (!res.ok) throw new Error(j?.error || "卸载失败");
      toast.success(`「${plugin.name}」已卸载`);
      await fetchPlugins();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "卸载失败");
    } finally {
      setBusyKey(null);
    }
  }

  return (
    <div className="space-y-5">
      <div className="bg-card border-border rounded-lg border p-5">
        <div className="flex items-center justify-between mb-4">
          <h3 className="text-foreground text-sm font-semibold flex items-center gap-2">
            <Puzzle className="text-muted-foreground size-4" />
            插件外挂引擎 · {agent.name}
          </h3>
          <div className="flex items-center gap-3">
            <div className="flex items-center gap-3 text-xs">
              <span className="inline-flex items-center gap-1 text-muted-foreground">
                <Download className="size-3.5" />
                已安装<span className="text-foreground font-semibold">{installedCount}</span>
              </span>
              <span className="inline-flex items-center gap-1 text-muted-foreground">
                <Plug className="size-3.5" />
                已挂载<span className="text-foreground font-semibold">{boundCount}</span>
              </span>
            </div>
            <Button
              size="sm"
              variant="outline"
              className="h-8 text-xs"
              onClick={() => {
                setLoading(true);
                fetchPlugins();
                // 审批即时反馈：刷新必须同时拉挂载状态（SkillBinding 表权威），
                // 否则审批通过后停在插件 tab 点「刷新」永远看不到「已挂载」翻转
                fetchBindings();
              }}
              disabled={loading}
            >
              <RefreshCw className={cn("size-3.5", loading && "animate-spin")} />
              刷新
            </Button>
          </div>
        </div>

        <div className="mb-5 rounded-lg border border-brand/20 bg-brand/5 p-3">
          <p className="text-foreground text-xs font-semibold mb-2 flex items-center gap-1.5">
            <Sparkles className="size-3.5 text-brand" />
            三步上手 · 挂载后如何确定与使用
          </p>
          <div className="grid grid-cols-1 gap-2 md:grid-cols-3">
            <div className="flex items-start gap-2 rounded-lg bg-card border border-border/60 p-2.5">
              <Download className="size-4 text-muted-foreground mt-0.5 shrink-0" />
              <div className="min-w-0">
                <p className="text-foreground text-xs font-medium">① 安装</p>
                <p className="text-muted-foreground text-[11px] leading-relaxed">点击「安装」，插件注入技能库并自动提交挂载提案</p>
              </div>
            </div>
            <div className="flex items-start gap-2 rounded-lg bg-card border border-border/60 p-2.5">
              <Plug className="size-4 text-muted-foreground mt-0.5 shrink-0" />
              <div className="min-w-0">
                <p className="text-foreground text-xs font-medium">② 挂载</p>
                <p className="text-muted-foreground text-[11px] leading-relaxed">点击「挂载」，卡片右下角变绿色「已挂载」</p>
              </div>
            </div>
            <div className="flex items-start gap-2 rounded-lg bg-card border border-border/60 p-2.5">
              <Sparkles className="size-4 text-muted-foreground mt-0.5 shrink-0" />
              <div className="min-w-0">
                <p className="text-foreground text-xs font-medium">③ 对话调用</p>
                <p className="text-muted-foreground text-[11px] leading-relaxed">智能体在对话中按需自动调用，可在「技能绑定」Tab 管理</p>
              </div>
            </div>
          </div>
          {boundCount > 0 && (
            <p className="mt-2 flex items-center gap-1 text-xs text-brand">
              <CheckCircle2 className="size-3.5" />
              当前已挂载 {boundCount} 个外挂，卡片绿色「已挂载」标记与顶部计数同步显示。
            </p>
          )}
        </div>

        {hooks.length > 0 && (
          <div className="mb-5">
            <p className="text-hint text-xs font-medium mb-2">该岗位推荐外挂能力</p>
            <div className="flex items-center gap-2 flex-wrap">
              {hooks.map((h) => (
                <div
                  key={h.id}
                  className="inline-flex items-center gap-2 rounded-full border border-border bg-accent/30 px-3 py-1.5"
                >
                  <Sparkles className="size-3.5 text-warning" />
                  <span className="text-foreground text-xs font-medium">{h.name}</span>
                  <span
                    className={cn(
                      "text-[10px] rounded px-1.5 py-0.5",
                      h.autonomyLevel === "approve"
                        ? "bg-warning/10 text-warning"
                        : h.autonomyLevel === "suggest"
                          ? "bg-primary/10 text-primary"
                          : "bg-success/10 text-success",
                    )}
                  >
                    {AUTONOMY_LABELS[h.autonomyLevel]}
                  </span>
                  {hookBound(h) && (
                    <span className="inline-flex items-center gap-0.5 text-[10px] text-success">
                      <CheckCircle2 className="size-3" />
                      已挂载
                    </span>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}

        <div className="flex items-center gap-2 mb-4 flex-wrap">
          <div className="relative flex-1 min-w-[200px] max-w-sm">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 size-4 text-muted-foreground pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="搜索插件"
              aria-label="搜索插件"
              className="w-full rounded-md border border-border bg-card pl-9 pr-4 py-2 text-sm text-foreground placeholder:text-hint focus:outline-none focus:ring-2 focus:ring-brand/40 transition-shadow"
            />
          </div>
          <div className="flex items-center gap-1.5 flex-wrap">
            <button
              type="button"
              onClick={() => setCategory("all")}
              className={cn(
                "inline-flex items-center rounded-lg px-2.5 py-1.5 text-xs font-medium border transition-colors",
                category === "all" ? "border-brand/40 bg-brand/10 text-brand" : "border-border text-muted-foreground hover:bg-accent",
              )}
            >
              全部
            </button>
            {categories.map((c) => (
              <button
                key={c}
                type="button"
                onClick={() => setCategory(c)}
                className={cn(
                  "inline-flex items-center rounded-lg px-2.5 py-1.5 text-xs font-medium border transition-colors",
                  category === c ? "border-brand/40 bg-brand/10 text-brand" : "border-border text-muted-foreground hover:bg-accent",
                )}
              >
                {CATEGORY_LABELS[c] || c}
              </button>
            ))}
            {/* v3.44.10-dev：新增「已挂载」筛选 —— 直接查看已添加到当前智能体的外挂 */}
            <button
              type="button"
              onClick={() => setMountedOnly((v) => !v)}
              className={cn(
                "inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-medium border transition-colors",
                mountedOnly ? "border-success/40 bg-success/10 text-success" : "border-border text-muted-foreground hover:bg-accent",
              )}
            >
              <Plug className="size-3" />
              已挂载 ({boundCount})
            </button>
          </div>
        </div>

        {loading ? (
          <div className="grid gap-4 md:grid-cols-2">
            {[1, 2, 3, 4, 5, 6].map((i) => (
              <div key={i} className="bg-card border-border animate-pulse rounded-lg border p-4 h-44" />
            ))}
          </div>
        ) : filteredPlugins.length === 0 ? (
          <EmptyState
            icon={Store}
            title="未找到匹配插件"
            description={q ? `没有与「${searchQuery}」匹配的插件` : "该岗位暂无可用外挂插件"}
          />
        ) : (
          <div className="grid gap-4 md:grid-cols-2">
            {filteredPlugins.map((p) => (
              <PluginCard
                key={p.id}
                plugin={p}
                bound={!!p.skillId && boundSkillIds.has(p.skillId)}
                pending={!!p.skillId && pendingSkillIds.has(p.skillId)}
                busy={
                  busyKey === `install:${p.id}` ||
                  busyKey === `bind:${p.id}` ||
                  busyKey === `unbind:${p.id}` ||
                  busyKey === `uninstall:${p.id}`
                }
                onInstall={(pl) => setConfirmInstall(pl)}
                onBind={doBind}
                onUnbind={doUnbind}
                onUninstall={doUninstall}
              />
            ))}
          </div>
        )}

        <div className="flex items-center justify-center gap-2 rounded-lg border border-brand/20 bg-brand/5 py-2.5 text-xs text-muted-foreground mt-4">
          <ShieldCheck className="size-3.5" />
          未找到合适的？可前往完整插件市场挑选，或直接在对话框中发送 GitHub 仓库链接安装
        </div>
      </div>

      {confirmInstall && (
        <SharedConfirmModal
          open={true}
          title="确认安装"
          message={
            isMcpPlugin(confirmInstall)
              ? `即将安装插件「${confirmInstall.name}」。注意：安装产物是该工具的「使用说明技能」，安装挂载后智能体知道如何使用它，但不能直接读写外部数据。真实接入需要管理员前往「脑中枢 → MCP」注册 ${confirmInstall.name.replace(/\s*MCP\s*/i, " ")} 服务并配置凭据（如 Notion Integration Token），完成后对话中即可真实调用。确认继续安装？`
              : confirmInstall.trust?.trust === "community"
              ? `即将安装社区插件「${confirmInstall.name}」。${confirmInstall.trust.hint}它将注入当前工作空间技能库（可插拔、可卸载），确认继续？`
              : `即将安装插件「${confirmInstall.name}」。它将注入当前工作空间技能库（可插拔、可卸载），供智能体调用，确认继续？`
          }
          confirmLabel="确认安装"
          danger={false}
          onConfirm={() => doInstall(confirmInstall)}
          onCancel={() => setConfirmInstall(null)}
        />
      )}
    </div>
  );
}

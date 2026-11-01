"use client";

import { useState, useEffect, useCallback } from "react";
import { useParams, useRouter } from "next/navigation";
import {
  ArrowLeft,
  Star,
  ExternalLink,
  CheckCircle2,
  AlertTriangle,
  Loader2,
  Package,
  Trash2,
  Download,
  Sparkles,
  BadgeCheck,
  Cable,
} from "lucide-react";
import { PageTransition } from "@/components/common/PageTransition";
import { ConfirmModal as SharedConfirmModal } from "@/components/industry-packs/ConfirmModal";
import { cn } from "@/lib/utils";
import { fetchWithWorkspace } from "@/lib/api-client";

interface PluginMcpSetup {
  serverName: string;
  command: string;
  args: string[];
  env: Array<{ name: string; desc: string }>;
  steps: string[];
}

interface PluginDetail {
  id: string;
  name: string;
  description: string;
  introZh: string;
  capabilities: string[];
  repo: string;
  repoUrl: string;
  stars: number;
  category: string;
  tags: string[];
  icon: string;
  installed: boolean;
  skillId: string | null;
  /** 本地 dev 市场插件附加字段（dev:<id> 详情返回） */
  version?: string;
  author?: string;
  sourceDir?: string;
  upgradable?: boolean;
  installedVersion?: string | null;
  mcpSetup?: PluginMcpSetup;
  trust?: {
    trust: "trusted" | "community";
    curated: boolean;
    label: string;
    hint: string;
  };
}

const CATEGORY_LABELS: Record<string, string> = {
  office: "办公提效",
  "memory-rag": "记忆 / RAG",
  skills: "技能",
  mcp: "MCP 集成",
  browser: "浏览器",
  tools: "工具",
};

function formatStars(n: number): string {
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
}

export default function ExternalPluginDetailPage() {
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const id = params?.id ?? "";

  const [plugin, setPlugin] = useState<PluginDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [notFound, setNotFound] = useState(false);
  const [operating, setOperating] = useState(false);
  const [toast, setToast] = useState<{ type: "success" | "error"; message: string } | null>(null);
  const [confirmModal, setConfirmModal] = useState<{
    title: string;
    message: string;
    confirmLabel: string;
    danger: boolean;
    onConfirm: () => void;
  } | null>(null);

  const fetchDetail = useCallback(async () => {
    try {
      const res = await fetchWithWorkspace(`/api/plugins/external/${id}`);
      if (res.status === 404) {
        setNotFound(true);
        return;
      }
      if (!res.ok) throw new Error("加载失败");
      const data = await res.json();
      setPlugin(data?.data?.plugin ?? null);
    } catch {
      setNotFound(true);
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    fetchDetail();
  }, [fetchDetail]);

  const showToast = (type: "success" | "error", message: string) => {
    setToast({ type, message });
    setTimeout(() => setToast(null), 5000);
  };

  // 用户阅读介绍后点击【安装】→ 确认 → 调用安装 API（confirm: true 过 L2 门禁）
  const handleInstall = () => {
    if (!plugin) return;
    setConfirmModal({
      title: "确认安装",
      message:
        plugin.trust?.trust === "community"
          ? `即将安装社区插件「${plugin.name}」。${plugin.trust.hint}它将以技能形式注入到当前工作空间的技能库（可插拔、可卸载）。请确认已核对仓库来源与代码可靠后继续安装？`
          : `即将安装外部插件「${plugin.name}」。它将以技能形式注入到当前工作空间的技能库（可插拔、可卸载），供智能体在对话与任务中调用。确认继续？`,
      confirmLabel: "确认安装",
      danger: false,
      onConfirm: async () => {
        setConfirmModal(null);
        setOperating(true);
        try {
          const res = await fetchWithWorkspace("/api/plugins/external/install", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ id: plugin.id, confirm: true }),
          });
          const data = await res.json();
          if (!res.ok) throw new Error(data?.error || "安装失败");
          showToast(
            "success",
            data?.data?.alreadyInstalled
              ? `「${plugin.name}」已安装，无需重复操作`
              : `「${plugin.name}」安装成功，已注入技能库`
          );
          await fetchDetail();
        } catch (err) {
          showToast("error", `安装失败：${err instanceof Error ? err.message : "未知错误"}`);
        } finally {
          setOperating(false);
        }
      },
    });
  };

  const handleUninstall = () => {
    if (!plugin) return;
    setConfirmModal({
      title: "确认卸载",
      message: `确认卸载外部插件「${plugin.name}」？将从技能库软下线对应技能（不会物理删除数据）。若技能正被智能体绑定，需先解除绑定。`,
      confirmLabel: "确认卸载",
      danger: true,
      onConfirm: async () => {
        setConfirmModal(null);
        setOperating(true);
        try {
          const res = await fetchWithWorkspace(`/api/plugins/external/${plugin.id}`, {
            method: "DELETE",
          });
          const data = await res.json();
          if (!res.ok) throw new Error(data?.error || "卸载失败");
          showToast("success", `「${plugin.name}」已卸载`);
          await fetchDetail();
        } catch (err) {
          showToast("error", `卸载失败：${err instanceof Error ? err.message : "未知错误"}`);
        } finally {
          setOperating(false);
        }
      },
    });
  };

  if (loading) {
    return (
      <PageTransition>
        <div className="p-6 max-w-3xl mx-auto space-y-4">
          <div className="h-5 w-24 bg-accent animate-pulse rounded" />
          <div className="h-9 w-64 bg-accent animate-pulse rounded" />
          <div className="h-40 bg-accent animate-pulse rounded-lg" />
        </div>
      </PageTransition>
    );
  }

  if (notFound || !plugin) {
    return (
      <PageTransition>
        <div className="p-6 max-w-3xl mx-auto">
          <button
            type="button"
            onClick={() => router.push("/plugins")}
            className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground transition-colors mb-6"
          >
            <ArrowLeft className="size-4" />
            返回插件市场
          </button>
          <div className="bg-card border border-border rounded-lg p-10 text-center">
            <AlertTriangle className="size-10 text-muted-foreground mx-auto mb-3" />
            <p className="text-foreground font-semibold">外部插件不存在</p>
            <p className="text-sm text-muted-foreground mt-1">未找到 id 为「{id}」的插件</p>
          </div>
        </div>
      </PageTransition>
    );
  }

  return (
    <PageTransition>
      <div className="p-6 max-w-3xl mx-auto space-y-6 pb-12">
        {/* 返回 */}
        <button
          type="button"
          onClick={() => router.push("/plugins")}
          className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground transition-colors"
        >
          <ArrowLeft className="size-4" />
          返回插件市场
        </button>

        {/* Toast */}
        {toast && (
          <div
            className={cn(
              "flex items-center gap-2 rounded-lg border px-4 py-3 text-sm animate-in fade-in slide-in-from-top-2 duration-200",
              toast.type === "success"
                ? "border-success/20 bg-success/10 text-success"
                : "border-destructive/20 bg-destructive/5 text-destructive"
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

        {/* 头部卡片 */}
        <div className="bg-card border border-border rounded-lg p-6 flex flex-col gap-4">
          <div className="flex items-start justify-between gap-4 flex-wrap">
            <div className="flex items-center gap-4 min-w-0">
              <span className="text-5xl shrink-0">{plugin.icon}</span>
              <div className="min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <h1 className="text-foreground font-bold text-xl leading-tight">{plugin.name}</h1>
                  {plugin.stars > 0 && (
                    <span className="inline-flex items-center gap-1 rounded-full bg-warning/10 border border-warning/20 px-2 py-0.5 text-xs font-semibold text-warning">
                      <Star className="size-3 fill-current" />
                      {formatStars(plugin.stars)}
                    </span>
                  )}
                  {plugin.version && (
                    <span className="inline-flex items-center rounded-md bg-muted/40 border border-border/40 px-2 py-0.5 text-xs font-mono text-muted-foreground">
                      v{plugin.version}
                    </span>
                  )}
                  {plugin.trust?.trust === "community" ? (
                    <span
                      className="inline-flex items-center gap-1 rounded-full bg-muted/50 border border-border/40 px-2 py-0.5 text-xs font-semibold text-muted-foreground"
                      title={plugin.trust.hint}
                    >
                      <AlertTriangle className="size-3" />
                      {plugin.trust.label}
                    </span>
                  ) : (
                    <span
                      className="inline-flex items-center gap-1 rounded-full bg-info/10 border border-info/20 px-2 py-0.5 text-xs font-semibold text-info"
                      title={plugin.trust?.hint}
                    >
                      <BadgeCheck className="size-3" />
                      {plugin.trust?.label}
                    </span>
                  )}
                  {plugin.installed && (
                    <span className="inline-flex items-center gap-1 rounded-full bg-success/10 border border-success/20 px-2 py-0.5 text-xs font-semibold text-success">
                      <CheckCircle2 className="size-3" />
                      已安装{plugin.installedVersion ? ` v${plugin.installedVersion}` : ""}
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-2 mt-1.5 flex-wrap">
                  <span className="inline-flex items-center rounded-md bg-brand/5 border border-brand/15 px-2 py-0.5 text-[11px] font-medium text-brand">
                    {CATEGORY_LABELS[plugin.category] || plugin.category}
                  </span>
                  {plugin.repoUrl ? (
                    <a
                      href={plugin.repoUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-brand transition-colors font-mono"
                    >
                      <ExternalLink className="size-3" />
                      {plugin.repo}
                    </a>
                  ) : (
                    <span className="inline-flex items-center gap-1 text-xs text-muted-foreground font-mono">
                      <Package className="size-3" />
                      {plugin.repo}
                    </span>
                  )}
                </div>
              </div>
            </div>

            {/* 安装 / 卸载按钮 */}
            <div className="shrink-0">
              {plugin.installed ? (
                <button
                  type="button"
                  onClick={handleUninstall}
                  disabled={operating}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-border px-4 py-2 text-sm font-medium text-muted-foreground hover:bg-destructive/10 hover:text-destructive hover:border-destructive/30 transition-colors disabled:opacity-50"
                >
                  {operating ? <Loader2 className="size-4 animate-spin" /> : <Trash2 className="size-4" />}
                  卸载
                </button>
              ) : (
                <button
                  type="button"
                  onClick={handleInstall}
                  disabled={operating}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-brand px-5 py-2 text-sm font-semibold text-brand-foreground hover:bg-brand/90 transition-colors disabled:opacity-50"
                >
                  {operating ? <Loader2 className="size-4 animate-spin" /> : <Download className="size-4" />}
                  安装
                </button>
              )}
            </div>
          </div>

          <p className="text-muted-foreground text-sm leading-relaxed border-t border-border/50 pt-4">
            {plugin.description}
          </p>

          {plugin.upgradable && (
            <div className="flex items-start gap-2 rounded-lg border border-warning/20 bg-warning/5 px-3 py-2.5 text-xs text-warning">
              <AlertTriangle className="size-4 shrink-0 mt-0.5" />
              <span className="leading-relaxed">
                本地源已有新版本 v{plugin.version}（当前已安装 v{plugin.installedVersion}）。回到「插件市场 → 本地 dev 市场」点击「更新」，或直接点击上方「安装」按钮完成升级（保留智能体绑定）。
              </span>
            </div>
          )}

          {plugin.trust?.trust === "community" && plugin.trust.hint && (
            <div className="flex items-start gap-2 rounded-lg border border-warning/20 bg-warning/5 px-3 py-2.5 text-xs text-warning">
              <AlertTriangle className="size-4 shrink-0 mt-0.5" />
              <span className="leading-relaxed">{plugin.trust.hint}</span>
            </div>
          )}
        </div>

        {/* 数据接入（安装即用闭环）：仅对声明了 mcpSetup 的插件展示 */}
        {plugin.mcpSetup && (
          <div className="bg-card border border-border rounded-lg p-6 space-y-4">
            <div className="flex items-center justify-between gap-3 flex-wrap">
              <h2 className="text-foreground font-semibold text-sm flex items-center gap-1.5">
                <Cable className="size-4 text-brand" />
                数据接入（安装即用）
              </h2>
              <a
                href="/brain/mcp"
                className="inline-flex items-center gap-1.5 rounded-lg border border-border px-3 py-1.5 text-xs text-muted-foreground hover:text-brand hover:border-brand/30 transition-colors"
              >
                <Cable className="size-3" />
                打开 MCP 接入（管理员）
              </a>
            </div>
            <p className="text-xs text-muted-foreground leading-relaxed">
              本插件安装后注入「使用说明」技能；真实数据读写需在下方注册 stdio MCP Server
              （执行面仅支持 stdio 传输）。完成一次接入后，新对话即可直接调用，无需重复配置。
            </p>
            <div className="space-y-2">
              <div className="text-[11px] text-muted-foreground">启动命令</div>
              <code className="block rounded-lg bg-muted/60 border border-border/40 px-3 py-2 font-mono text-xs text-foreground/90 overflow-x-auto">
                {plugin.mcpSetup.command} {plugin.mcpSetup.args.join(" ")}
              </code>
            </div>
            {plugin.mcpSetup.env.length > 0 && (
              <div className="space-y-2">
                <div className="text-[11px] text-muted-foreground">所需凭据（仅从环境变量读取，系统不存储明文）</div>
                <ul className="space-y-1.5">
                  {plugin.mcpSetup.env.map((e) => (
                    <li
                      key={e.name}
                      className="rounded-lg bg-accent/30 border border-border/20 px-3 py-2 text-xs text-foreground/90"
                    >
                      <span className="font-mono font-semibold text-brand">{e.name}</span>
                      <span className="text-muted-foreground"> — {e.desc}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            <div className="space-y-2">
              <div className="text-[11px] text-muted-foreground">接入步骤</div>
              <ol className="space-y-1.5">
                {plugin.mcpSetup.steps.map((s, i) => (
                  <li key={i} className="flex items-start gap-2 text-xs text-foreground/90">
                    <span className="mt-0.5 inline-flex size-4 shrink-0 items-center justify-center rounded-full bg-brand/10 text-[10px] font-semibold text-brand">
                      {i + 1}
                    </span>
                    {s}
                  </li>
                ))}
              </ol>
            </div>
          </div>
        )}

        {/* 中文介绍 */}
        <div className="bg-card border border-border rounded-lg p-6">
          <h2 className="text-foreground font-semibold text-sm mb-3 flex items-center gap-1.5">
            <Package className="size-4 text-brand" />
            插件介绍
          </h2>
          <p className="text-foreground/90 text-sm leading-relaxed">{plugin.introZh}</p>
        </div>

        {/* 能力清单 */}
        <div className="bg-card border border-border rounded-lg p-6">
          <h2 className="text-foreground font-semibold text-sm mb-3 flex items-center gap-1.5">
            <Sparkles className="size-4 text-warning" />
            核心能力
          </h2>
          <ul className="grid gap-2 sm:grid-cols-2">
            {plugin.capabilities.map((cap) => (
              <li
                key={cap}
                className="flex items-start gap-2 rounded-lg bg-accent/30 border border-border/20 px-3 py-2 text-sm text-foreground/90"
              >
                <CheckCircle2 className="size-4 text-success shrink-0 mt-0.5" />
                {cap}
              </li>
            ))}
          </ul>
        </div>

        {/* 标签 + 说明 */}
        <div className="bg-card border border-border rounded-lg p-6 space-y-3">
          <div className="flex items-center gap-1.5 flex-wrap">
            {plugin.tags.map((t) => (
              <span
                key={t}
                className="inline-flex items-center rounded-md bg-muted/40 px-2 py-0.5 text-[11px] text-muted-foreground"
              >
                #{t}
              </span>
            ))}
          </div>
          <p className="text-xs text-muted-foreground leading-relaxed border-t border-border/40 pt-3">
            安装方式：本插件以「技能提示词」形式注入当前工作空间的技能库（SkillRegistry），
            供智能体在对话与任务中调用其能力说明。可随时卸载，不会修改或删除你的业务数据。
            声明「数据接入」的插件需按上方指引完成一次 MCP 接入（管理员操作），之后即装即用。
          </p>
        </div>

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

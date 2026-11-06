"use client";

/**
 * 插件市场管理（P3）
 * —— 全局管理员，包含三个面板：
 *   1. 入驻审核：社区插件晋升精选申请列表 / 通过（填写中文介绍） / 驳回。
 *   2. 精选维护：精选清单（seed + DB 覆盖层）新增、归档。
 *   3. 已安装总览：跨工作空间已安装外部插件。
 */
import { useState, useEffect, useCallback } from "react";
import Link from "next/link";
import {
  CheckCircle2,
  AlertTriangle,
  RefreshCw,
  ChevronRight,
  ExternalLink,
  BadgeCheck,
  Inbox,
  Save,
  X,
  Archive,
  Plus,
  ShieldCheck,
  Boxes,
  Package,
  Store,
} from "lucide-react";
import { PageHeader } from "@/components/common/page-header";
import { EmptyState } from "@/components/common/empty-state";
import { PageTransition } from "@/components/common/PageTransition";
import { ConfirmModal as SharedConfirmModal } from "@/components/industry-packs/ConfirmModal";
import { cn } from "@/lib/utils";
import { fetchWithWorkspace } from "@/lib/api-client";

// ============================================================
// 类型
// ============================================================

type ApplicationStatus = "PENDING" | "APPROVED" | "REJECTED";
type DbStatus = "seed" | "active" | "archived";

interface PromotionApplication {
  id: string;
  pluginId: string;
  name: string;
  description: string;
  repoUrl: string;
  source: string;
  reason?: string | null;
  status: ApplicationStatus;
  introZh?: string | null;
  category?: string | null;
  icon?: string | null;
  capabilitiesJson: string;
  tagsJson: string;
  reviewedBy?: string | null;
  reviewedAt?: string | null;
  reviewNote?: string | null;
  createdBy?: string | null;
  createdAt: string;
}

interface CuratedPlugin {
  id: string;
  name: string;
  description: string;
  repo: string;
  repoUrl: string;
  stars: number;
  category: string;
  tags: string[];
  icon: string;
  dbStatus: DbStatus;
}

interface InstalledItem {
  skillId: string;
  skillName: string;
  pluginId: string;
  description: string;
  workspaceId: string;
  /** P2-5：工作空间显示名（解析失败回退 id） */
  workspaceName?: string;
  installedAt: string;
  /** P2-5：目录归属分类（dev 市场 / 目录内 / 孤儿） */
  catalogStatus?: "dev-market" | "in-catalog" | "orphan";
  /** P2-5：目录条目是否声明 MCP 数据接入（false = 仅提示词注入） */
  mcpBacked?: boolean;
}

type InstalledStatusFilter = "all" | "in-catalog" | "dev-market" | "orphan";

const CATALOG_STATUS_META: Record<
  NonNullable<InstalledItem["catalogStatus"]>,
  { label: string; cls: string }
> = {
  "in-catalog": { label: "目录内", cls: "bg-success/10 text-success border-success/20" },
  "dev-market": { label: "dev 市场", cls: "bg-info/10 text-info border-info/20" },
  orphan: { label: "孤儿 · 目录已移除", cls: "bg-warning/10 text-warning border-warning/20" },
};

type TabKey = "applications" | "curated" | "installed";

const STATUS_LABELS: Record<ApplicationStatus, string> = {
  PENDING: "待审核",
  APPROVED: "已通过",
  REJECTED: "已驳回",
};

const STATUS_STYLES: Record<ApplicationStatus, string> = {
  PENDING: "bg-warning/10 text-warning border-warning/20",
  APPROVED: "bg-success/10 text-success border-success/20",
  REJECTED: "bg-destructive/10 text-destructive border-destructive/20",
};

const CATEGORY_LABELS: Record<string, string> = {
  office: "办公提效",
  "memory-rag": "记忆 / RAG",
  skills: "技能",
  mcp: "MCP 集成",
  browser: "浏览器",
  tools: "工具",
};

function safeList(s: string): string[] {
  try {
    const v = JSON.parse(s ?? "[]");
    return Array.isArray(v) ? v.map(String) : [];
  } catch {
    return [];
  }
}

function fmtDate(iso?: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleString("zh-CN", { hour12: false });
}

function prettyRepo(url: string): string {
  try {
    const u = new URL(url);
    return u.pathname.replace(/^\//, "").replace(/\.git$/, "");
  } catch {
    return url;
  }
}

// ============================================================
// 通用小部件
// ============================================================

function Toast({
  toast,
}: {
  toast: { type: "success" | "error"; message: string } | null;
}) {
  if (!toast) return null;
  return (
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
  );
}

function Field({
  label,
  required,
  children,
}: {
  label: string;
  required?: boolean;
  children: React.ReactNode;
}) {
  return (
    <label className="flex flex-col gap-1.5">
      <span className="text-xs font-medium text-muted-foreground">
        {label}
        {required && <span className="text-destructive"> *</span>}
      </span>
      {children}
    </label>
  );
}

const inputCls =
  "w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground placeholder:text-hint focus:outline-none focus:ring-2 focus:ring-brand/40 transition-shadow";

// ============================================================
// 面板一：入驻审核
// ============================================================

function ApplicationsPanel({
  applications,
  loading,
  onReview,
}: {
  applications: PromotionApplication[];
  loading: boolean;
  onReview: (app: PromotionApplication) => void;
}) {
  const [filter, setFilter] = useState<ApplicationStatus | "ALL">("ALL");
  const visible =
    filter === "ALL"
      ? applications
      : applications.filter((a) => a.status === filter);

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-1.5 flex-wrap">
        {(["ALL", "PENDING", "APPROVED", "REJECTED"] as const).map((s) => (
          <button
            key={s}
            type="button"
            onClick={() => setFilter(s)}
            className={cn(
              "rounded-full px-3 py-1 text-xs font-medium border transition-colors",
              filter === s
                ? "bg-brand border-brand text-brand-foreground"
                : "border-border text-muted-foreground hover:bg-accent"
            )}
          >
            {s === "ALL"
              ? "全部"
              : `${STATUS_LABELS[s]}（${applications.filter((a) => a.status === s).length}）`}
          </button>
        ))}
      </div>

      {loading ? (
        <div className="grid gap-4 md:grid-cols-2">
          {[1, 2, 3, 4].map((i) => (
            <div
              key={i}
              className="bg-card border-border animate-pulse rounded-lg border p-5 h-40"
            />
          ))}
        </div>
      ) : visible.length === 0 ? (
        <EmptyState
          icon={Inbox}
          title="暂无入驻申请"
          description={
            filter === "ALL"
              ? "社区插件提交晋升精选的申请会显示在这里。"
              : "当前筛选条件下没有申请。"
          }
        />
      ) : (
        <div className="grid gap-3 md:grid-cols-2">
          {visible.map((app) => {
            const caps = safeList(app.capabilitiesJson);
            return (
              <div
                key={app.id}
                className="bg-card border-border rounded-lg border p-4 flex flex-col gap-3"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-lg">{app.icon ?? "🧩"}</span>
                      <span className="text-sm font-semibold">{app.name}</span>
                      <span
                        className={cn(
                          "inline-flex items-center rounded-full border px-1.5 py-0.5 text-[10px] font-semibold",
                          STATUS_STYLES[app.status]
                        )}
                      >
                        {STATUS_LABELS[app.status]}
                      </span>
                    </div>
                    <div className="mt-1 flex items-center gap-1 text-[11px] text-muted-foreground font-mono">
                      <span className="max-w-[260px] truncate">{app.pluginId}</span>
                    </div>
                    <a
                      href={app.repoUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="mt-1 inline-flex items-center gap-1 text-[11px] text-muted-foreground hover:text-brand transition-colors font-mono"
                    >
                      <ExternalLink className="size-2.5" />
                      {prettyRepo(app.repoUrl)}
                    </a>
                  </div>
                  {app.status === "PENDING" && (
                    <button
                      type="button"
                      onClick={() => onReview(app)}
                      className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-brand px-3 py-1.5 text-xs font-semibold text-brand-foreground hover:bg-brand/90 transition-colors"
                    >
                      审核
                    </button>
                  )}
                </div>

                <p className="text-xs text-muted-foreground line-clamp-2">
                  {app.description}
                </p>

                {app.reason && (
                  <p className="rounded-lg bg-muted/40 px-3 py-2 text-xs text-muted-foreground line-clamp-3 border border-border/40">
                    <span className="font-medium">申请理由：</span>
                    {app.reason}
                  </p>
                )}

                {caps.length > 0 && (
                  <div className="flex items-center gap-1.5 flex-wrap">
                    {caps.slice(0, 4).map((c) => (
                      <span
                        key={c}
                        className="rounded-md bg-brand/5 border border-brand/15 px-2 py-0.5 text-[10px] font-medium text-brand"
                      >
                        {c}
                      </span>
                    ))}
                  </div>
                )}

                <div className="border-t border-border/50 pt-2 text-[11px] text-muted-foreground">
                  <span>提交于 {fmtDate(app.createdAt)}</span>
                  {app.status !== "PENDING" && app.reviewedAt && (
                    <>
                      <span className="mx-1.5">·</span>
                      <span>
                        {app.status === "APPROVED" ? "审批人" : "处理人"}{" "}
                        {app.reviewedBy ?? "—"}，{fmtDate(app.reviewedAt)}
                      </span>
                    </>
                  )}
                  {app.reviewNote && (
                    <>
                      <span className="mx-1.5">·</span>
                      <span className="italic">{app.reviewNote}</span>
                    </>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

// ============================================================
// 面板二：精选维护
// ============================================================

function CuratedPanel({
  curated,
  loading,
  onAdd,
  onArchive,
}: {
  curated: CuratedPlugin[];
  loading: boolean;
  onAdd: () => void;
  onArchive: (p: CuratedPlugin) => void;
}) {
  const [q, setQ] = useState("");
  const query = q.trim().toLowerCase();
  const visible = query
    ? curated.filter(
        (p) =>
          p.name.toLowerCase().includes(query) ||
          p.id.toLowerCase().includes(query) ||
          p.repo.toLowerCase().includes(query)
      )
    : curated;

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2">
        <input
          type="text"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="搜索精选清单…"
          aria-label="搜索精选清单"
          className={cn(inputCls, "max-w-xs")}
        />
        <button
          type="button"
          onClick={onAdd}
          className="ml-auto inline-flex items-center gap-1.5 rounded-lg bg-brand px-3 py-2 text-xs font-semibold text-brand-foreground hover:bg-brand/90 transition-colors"
        >
          <Plus className="size-3.5" />
          新增精选
        </button>
      </div>

      {loading ? (
        <div className="grid gap-3 md:grid-cols-2">
          {[1, 2, 3, 4].map((i) => (
            <div
              key={i}
              className="bg-card border-border animate-pulse rounded-lg border p-5 h-28"
            />
          ))}
        </div>
      ) : visible.length === 0 ? (
        <EmptyState
          icon={ShieldCheck}
          title="精选清单为空"
          description="可通过右上角「新增精选」添加人工打磨中文介绍的精选插件。"
        />
      ) : (
        <div className="grid gap-3 md:grid-cols-2">
          {visible.map((p) => (
            <div
              key={p.id}
              className="bg-card border-border rounded-lg border p-4 flex flex-col gap-2"
            >
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0">
                  <span className="text-lg shrink-0">{p.icon}</span>
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-sm font-semibold">{p.name}</span>
                      <span
                        className={cn(
                          "inline-flex items-center gap-1 rounded-full border px-1.5 py-0.5 text-[10px] font-semibold",
                          p.dbStatus === "seed"
                            ? "bg-info/10 text-info border-info/20"
                            : p.dbStatus === "active"
                              ? "bg-success/10 text-success border-success/20"
                              : "bg-muted/50 text-muted-foreground border-border/40"
                        )}
                        title={
                          p.dbStatus === "seed"
                            ? "内置静态清单插件"
                            : p.dbStatus === "active"
                              ? "DB 覆盖层新增/覆盖"
                              : "已归档（从精选剔除）"
                        }
                      >
                        {p.dbStatus === "active" ? (
                          <BadgeCheck className="size-2.5" />
                        ) : null}
                        {p.dbStatus === "seed"
                          ? "内置"
                          : p.dbStatus === "active"
                            ? "DB 覆盖"
                            : "已归档"}
                      </span>
                    </div>
                    <div className="text-[11px] text-muted-foreground font-mono truncate">
                      {p.id}
                    </div>
                  </div>
                </div>
                {p.dbStatus !== "archived" && (
                  <button
                    type="button"
                    onClick={() => onArchive(p)}
                    className="inline-flex shrink-0 items-center gap-1 rounded-lg px-2 py-1.5 text-xs text-muted-foreground hover:bg-destructive/10 hover:text-destructive transition-colors"
                    title="从精选剔除（archived 覆盖同名 seed）"
                  >
                    <Archive className="size-3.5" />
                    剔除
                  </button>
                )}
              </div>
              <p className="text-xs text-muted-foreground line-clamp-2">
                {p.description}
              </p>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ============================================================
// 面板三：已安装总览
// ============================================================

function InstalledPanel({
  installed,
  loading,
}: {
  installed: InstalledItem[];
  loading: boolean;
}) {
  const [q, setQ] = useState("");
  const [statusFilter, setStatusFilter] = useState<InstalledStatusFilter>("all");
  const query = q.trim().toLowerCase();
  const visible = installed.filter((i) => {
    // P2-5：目录归属过滤（孤儿 = 目录收缩遗留，建议清理）
    if (statusFilter !== "all" && (i.catalogStatus ?? "orphan") !== statusFilter) return false;
    if (!query) return true;
    return (
      i.pluginId.toLowerCase().includes(query) ||
      (i.skillName ?? "").toLowerCase().includes(query) ||
      i.workspaceId.toLowerCase().includes(query) ||
      (i.workspaceName ?? "").toLowerCase().includes(query) ||
      (i.description ?? "").toLowerCase().includes(query)
    );
  });

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2 flex-wrap">
        <input
          type="text"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="搜索插件 / 工作空间…"
          aria-label="搜索已安装插件"
          className={cn(inputCls, "max-w-xs")}
        />
        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value as InstalledStatusFilter)}
          aria-label="按目录归属过滤"
          className={cn(inputCls, "max-w-[180px]")}
        >
          <option value="all">全部来源</option>
          <option value="in-catalog">目录内</option>
          <option value="dev-market">dev 市场</option>
          <option value="orphan">孤儿（目录已移除）</option>
        </select>
        <span className="ml-auto text-xs text-muted-foreground">
          共 {installed.length} 条{statusFilter !== "all" ? ` · 筛选后 ${visible.length} 条` : ""}
        </span>
      </div>

      {loading ? (
        <div className="bg-card border-border animate-pulse rounded-lg border p-8 h-40" />
      ) : visible.length === 0 ? (
        <EmptyState
          icon={Package}
          title="暂无已安装插件"
          description="全局范围内尚未安装任何外部插件。"
        />
      ) : (
        <div className="bg-card border-border overflow-hidden rounded-lg border">
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="border-b border-border text-xs text-muted-foreground">
                <th className="px-4 py-3 font-medium">插件</th>
                <th className="px-4 py-3 font-medium">pluginId</th>
                <th className="px-4 py-3 font-medium">技能</th>
                <th className="px-4 py-3 font-medium">类型</th>
                <th className="px-4 py-3 font-medium">工作空间</th>
                <th className="px-4 py-3 font-medium">安装时间</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border/60">
              {visible.map((i) => {
                const status = i.catalogStatus ?? "orphan";
                const meta = CATALOG_STATUS_META[status];
                return (
                  <tr key={i.skillId}>
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-2">
                        <span className="text-base">{status === "orphan" ? "⚠️" : "🧩"}</span>
                        <span className="font-medium truncate max-w-[180px]">
                          {i.pluginId.replace(/^ext-|^gh-/, "")}
                        </span>
                      </div>
                    </td>
                    <td className="px-4 py-3 font-mono text-xs text-muted-foreground">
                      {i.pluginId}
                    </td>
                    <td className="px-4 py-3 font-mono text-xs text-muted-foreground">
                      {i.skillName}
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span
                          className={cn(
                            "inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-semibold",
                            meta.cls
                          )}
                        >
                          {meta.label}
                        </span>
                        {status !== "dev-market" && (
                          <span className="inline-flex items-center rounded-full border border-border/40 bg-muted/40 px-2 py-0.5 text-[11px] text-muted-foreground">
                            {i.mcpBacked ? "MCP 接入" : "仅提示词"}
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="px-4 py-3 text-xs text-muted-foreground">
                      <div className="truncate max-w-[200px]" title={i.workspaceId}>
                        {i.workspaceName ?? i.workspaceId}
                      </div>
                    </td>
                    <td className="px-4 py-3 text-xs text-muted-foreground">
                      {fmtDate(i.installedAt)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

// ============================================================
// 审核弹窗
// ============================================================

function ReviewModal({
  app,
  onClose,
  onDone,
}: {
  app: PromotionApplication;
  onClose: () => void;
  onDone: (msg: string) => void;
}) {
  const [button, setButton] = useState<"approve" | "reject" | null>(null);
  const [introZh, setIntroZh] = useState(app.introZh ?? app.description);
  const [capabilities, setCapabilities] = useState(
    safeList(app.capabilitiesJson).join("，")
  );
  const [tags, setTags] = useState(safeList(app.tagsJson).join("，"));
  const [category, setCategory] = useState(app.category ?? "tools");
  const [icon, setIcon] = useState(app.icon ?? "🧩");
  const [note, setNote] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    if (button === "approve" && !introZh.trim()) {
      setError("通过入驻需填写中文介绍 introZh");
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const res = await fetchWithWorkspace(
        `/api/plugins/admin/applications/${app.id}/review`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            approve: button === "approve",
            introZh: button === "approve" ? introZh.trim() : undefined,
            capabilities: capabilities
              .split(/[,，]/)
              .map((s) => s.trim())
              .filter(Boolean),
            tags: tags.split(/[,，]/).map((s) => s.trim()).filter(Boolean),
            category: category || undefined,
            icon: icon || undefined,
            reviewNote: note || undefined,
          }),
        }
      );
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || "审核失败");
      onDone(
        button === "approve"
          ? `已通过「${app.name}」并晋升为精选`
          : `已驳回「${app.name}」`
      );
      onClose();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "审核失败");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <div className="w-full max-w-lg rounded-lg border border-border bg-card p-6 shadow-lg animate-in fade-in zoom-in-95 duration-200">
        <div className="mb-4 flex items-start justify-between">
          <div>
            <h2 className="text-base font-semibold">
              审核入驻申请：{app.name}
            </h2>
            <p className="mt-0.5 text-xs text-muted-foreground font-mono">
              {app.pluginId}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1 text-muted-foreground hover:bg-accent transition-colors"
            aria-label="关闭"
          >
            <X className="size-4" />
          </button>
        </div>

        <div className="space-y-3">
          <Field label="中文介绍（通过时必填，将展示在插件市场）" required>
            <textarea
              value={introZh}
              onChange={(e) => setIntroZh(e.target.value)}
              rows={3}
              placeholder="人工打磨的中文能力介绍…"
              className={cn(inputCls, "resize-none")}
            />
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="分类">
              <select
                value={category}
                onChange={(e) => setCategory(e.target.value)}
                className={inputCls}
              >
                <option value="tools">工具</option>
                <option value="office">办公提效</option>
                <option value="memory-rag">记忆 / RAG</option>
                <option value="skills">技能</option>
                <option value="mcp">MCP 集成</option>
                <option value="browser">浏览器</option>
              </select>
            </Field>
            <Field label="图标（emoji）">
              <input
                value={icon}
                onChange={(e) => setIcon(e.target.value)}
                className={inputCls}
              />
            </Field>
          </div>
          <Field label="能力清单（逗号分隔）">
            <input
              value={capabilities}
              onChange={(e) => setCapabilities(e.target.value)}
              className={inputCls}
            />
          </Field>
          <Field label="标签（逗号分隔）">
            <input
              value={tags}
              onChange={(e) => setTags(e.target.value)}
              className={inputCls}
            />
          </Field>
          <Field label="审核备注">
            <input
              value={note}
              onChange={(e) => setNote(e.target.value)}
              className={inputCls}
              placeholder="记录审核理由，申请人可见"
            />
          </Field>
        </div>

        {error && (
          <div className="mt-3 flex items-center gap-2 rounded-lg border border-destructive/20 bg-destructive/5 px-3 py-2 text-xs text-destructive">
            <AlertTriangle className="size-3.5 shrink-0" />
            {error}
          </div>
        )}

        <div className="mt-5 flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={() => setButton("reject")}
            disabled={submitting}
            className="inline-flex items-center gap-1.5 rounded-lg border border-destructive/30 px-3 py-2 text-xs font-semibold text-destructive hover:bg-destructive/10 transition-colors disabled:opacity-50"
          >
            <X className="size-3.5" />
            驳回
          </button>
          <button
            type="button"
            onClick={() => setButton("approve")}
            disabled={submitting}
            className="inline-flex items-center gap-1.5 rounded-lg bg-success px-3 py-2 text-xs font-semibold text-success-foreground hover:bg-success/90 transition-colors disabled:opacity-50"
          >
            <CheckCircle2 className="size-3.5" />
            {submitting ? "处理中…" : "通过并晋升精选"}
          </button>
        </div>
      </div>
    </div>
  );
}

// ============================================================
// 新增精选弹窗
// ============================================================

function AddCuratedModal({
  onClose,
  onDone,
}: {
  onClose: () => void;
  onDone: (msg: string) => void;
}) {
  const [form, setForm] = useState({
    pluginId: "",
    name: "",
    description: "",
    introZh: "",
    repoUrl: "",
    category: "tools",
    icon: "🧩",
    tags: "",
    capabilities: "",
  });
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const set = (k: keyof typeof form) => (v: string) => setForm((f) => ({ ...f, [k]: v }));

  const submit = async () => {
    if (!form.pluginId.trim() || !form.name.trim() || !form.repoUrl.trim()) {
      setError("pluginId / name / repoUrl 必填");
      return;
    }
    if (!form.introZh.trim()) {
      setError("精选插件需填写中文介绍 introZh");
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const res = await fetchWithWorkspace("/api/plugins/admin/curated", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          pluginId: form.pluginId.trim(),
          name: form.name.trim(),
          description: form.description.trim() || form.introZh.trim(),
          introZh: form.introZh.trim(),
          repoUrl: form.repoUrl.trim(),
          category: form.category,
          icon: form.icon || "🧩",
          tags: form.tags.split(/[,，]/).map((s) => s.trim()).filter(Boolean),
          capabilities: form.capabilities
            .split(/[,，]/)
            .map((s) => s.trim())
            .filter(Boolean),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || "保存失败");
      onDone(`已新增精选插件「${form.name.trim()}」`);
      onClose();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "保存失败");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <div className="w-full max-w-lg rounded-lg border border-border bg-card p-6 shadow-lg animate-in fade-in zoom-in-95 duration-200">
        <div className="mb-4 flex items-start justify-between">
          <h2 className="text-base font-semibold">新增精选插件</h2>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1 text-muted-foreground hover:bg-accent transition-colors"
            aria-label="关闭"
          >
            <X className="size-4" />
          </button>
        </div>

        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-3">
            <Field label="pluginId" required>
              <input
                value={form.pluginId}
                onChange={(e) => set("pluginId")(e.target.value)}
                className={inputCls}
                placeholder="如 notion-mcp"
              />
            </Field>
            <Field label="名称" required>
              <input
                value={form.name}
                onChange={(e) => set("name")(e.target.value)}
                className={inputCls}
              />
            </Field>
          </div>
          <Field label="GitHub 仓库 URL" required>
            <input
              value={form.repoUrl}
              onChange={(e) => set("repoUrl")(e.target.value)}
              className={inputCls}
              placeholder="https://github.com/owner/repo"
            />
          </Field>
          <Field label="中文介绍（展示在插件市场）" required>
            <textarea
              value={form.introZh}
              onChange={(e) => set("introZh")(e.target.value)}
              rows={3}
              className={cn(inputCls, "resize-none")}
              placeholder="人工打磨的中文能力介绍…"
            />
          </Field>
          <Field label="简介（英文一行的原始描述，缺省用中文介绍）">
            <input
              value={form.description}
              onChange={(e) => set("description")(e.target.value)}
              className={inputCls}
            />
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="分类">
              <select
                value={form.category}
                onChange={(e) => set("category")(e.target.value)}
                className={inputCls}
              >
                <option value="tools">工具</option>
                <option value="office">办公提效</option>
                <option value="memory-rag">记忆 / RAG</option>
                <option value="skills">技能</option>
                <option value="mcp">MCP 集成</option>
                <option value="browser">浏览器</option>
              </select>
            </Field>
            <Field label="图标">
              <input
                value={form.icon}
                onChange={(e) => set("icon")(e.target.value)}
                className={inputCls}
              />
            </Field>
          </div>
          <Field label="能力清单（逗号分隔）">
            <input
              value={form.capabilities}
              onChange={(e) => set("capabilities")(e.target.value)}
              className={inputCls}
            />
          </Field>
          <Field label="标签（逗号分隔）">
            <input
              value={form.tags}
              onChange={(e) => set("tags")(e.target.value)}
              className={inputCls}
            />
          </Field>
        </div>

        {error && (
          <div className="mt-3 flex items-center gap-2 rounded-lg border border-destructive/20 bg-destructive/5 px-3 py-2 text-xs text-destructive">
            <AlertTriangle className="size-3.5 shrink-0" />
            {error}
          </div>
        )}

        <div className="mt-5 flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            disabled={submitting}
            className="rounded-lg border border-border px-3 py-2 text-xs font-medium text-muted-foreground hover:bg-accent transition-colors disabled:opacity-50"
          >
            取消
          </button>
          <button
            type="button"
            onClick={submit}
            disabled={submitting}
            className="inline-flex items-center gap-1.5 rounded-lg bg-brand px-3 py-2 text-xs font-semibold text-brand-foreground hover:bg-brand/90 transition-colors disabled:opacity-50"
          >
            <Save className="size-3.5" />
            {submitting ? "保存中…" : "保存"}
          </button>
        </div>
      </div>
    </div>
  );
}

// ============================================================
// 主页面
// ============================================================

export default function PluginsAdminPage() {
  const [tab, setTab] = useState<TabKey>("applications");
  const [toast, setToast] = useState<{
    type: "success" | "error";
    message: string;
  } | null>(null);

  const [applications, setApplications] = useState<PromotionApplication[]>([]);
  const [curated, setCurated] = useState<CuratedPlugin[]>([]);
  const [installed, setInstalled] = useState<InstalledItem[]>([]);
  const [loading, setLoading] = useState(true);

  const [reviewApp, setReviewApp] = useState<PromotionApplication | null>(null);
  const [showAddCurated, setShowAddCurated] = useState(false);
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

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [appRes, curRes, insRes] = await Promise.all([
        fetchWithWorkspace("/api/plugins/admin/applications"),
        fetchWithWorkspace("/api/plugins/admin/curated"),
        fetchWithWorkspace("/api/plugins/admin/installed"),
      ]);
      const appData = await appRes.json().catch(() => null);
      const curData = await curRes.json().catch(() => null);
      const insData = await insRes.json().catch(() => null);
      if (appRes.ok) setApplications(appData?.data?.applications ?? []);
      if (curRes.ok) setCurated(curData?.data?.curated ?? []);
      if (insRes.ok) setInstalled(insData?.data?.installed ?? []);
      if (!appRes.ok || !curRes.ok || !insRes.ok) {
        showToast(
          "error",
          `部分数据加载失败：${[appRes, curRes, insRes]
            .filter((r) => !r.ok)
            .map((r) => `${r.status}`)
            .join("、")}`
        );
      }
    } catch (err: unknown) {
      showToast("error", err instanceof Error ? err.message : "数据加载失败");
    } finally {
      setLoading(false);
    }
  }, [showToast]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const handleArchive = (p: CuratedPlugin) => {
    setConfirmModal({
      title: "确认剔除精选",
      message: `确认将「${p.name}」（${p.id}）从精选清单剔除？将写入 archived 覆盖同名 seed。已安装实例不受影响，但将不再作为「已验证插件」展示。`,
      confirmLabel: "确认剔除",
      danger: true,
      onConfirm: async () => {
        setConfirmModal(null);
        try {
          const res = await fetchWithWorkspace(
            `/api/plugins/admin/curated/${encodeURIComponent(p.id)}`,
            { method: "DELETE" }
          );
          const data = await res.json();
          if (!res.ok) throw new Error(data?.error || "剔除失败");
          showToast("success", `已从精选剔除「${p.name}」`);
          await loadAll();
        } catch (err: unknown) {
          showToast(
            "error",
            `剔除失败：${err instanceof Error ? err.message : "未知错误"}`
          );
        }
      },
    });
  };

  const TABS: { key: TabKey; label: string; icon: React.ReactNode }[] = [
    {
      key: "applications",
      label: `入驻审核（${applications.filter((a) => a.status === "PENDING").length}）`,
      icon: <Inbox className="size-4" />,
    },
    { key: "curated", label: "精选维护", icon: <ShieldCheck className="size-4" /> },
    { key: "installed", label: "已安装总览", icon: <Boxes className="size-4" /> },
  ];

  return (
    <PageTransition>
      <div className="p-6 max-w-6xl mx-auto space-y-6 pb-12">
        <PageHeader
          title="插件市场管理"
          description="管理外部插件生态：审核社区插件的精选晋升申请、维护精选清单、查看全局已安装情况。仅全局管理员可见。"
          actions={
            <div className="flex items-center gap-2">
              <Link
                href="/plugins"
                className="inline-flex items-center gap-1.5 rounded-lg border border-border px-3 py-1.5 text-xs text-muted-foreground hover:bg-accent transition-colors"
              >
                <Store className="size-3.5" />
                返回插件市场
              </Link>
              <button
                type="button"
                onClick={loadAll}
                disabled={loading}
                className="inline-flex items-center gap-1.5 rounded-lg border border-border px-3 py-1.5 text-xs text-muted-foreground hover:bg-accent transition-colors disabled:opacity-50"
              >
                <RefreshCw className={cn("size-3.5", loading && "animate-spin")} />
                刷新
              </button>
            </div>
          }
        />

        <Toast toast={toast} />

        {/* 页签 */}
        <div className="flex items-center gap-1 border-b border-border">
          {TABS.map((t) => (
            <button
              key={t.key}
              type="button"
              onClick={() => setTab(t.key)}
              className={cn(
                "relative -mb-px inline-flex items-center gap-1.5 rounded-t-lg px-3 py-2.5 text-xs font-medium transition-colors",
                tab === t.key
                  ? "text-brand border-b-2 border-brand"
                  : "text-muted-foreground hover:text-foreground hover:bg-accent/50"
              )}
            >
              {t.icon}
              {t.label}
            </button>
          ))}
        </div>

        {/* 面板 */}
        <div className="pt-2">
          {tab === "applications" && (
            <ApplicationsPanel
              applications={applications}
              loading={loading}
              onReview={setReviewApp}
            />
          )}
          {tab === "curated" && (
            <CuratedPanel
              curated={curated}
              loading={loading}
              onAdd={() => setShowAddCurated(true)}
              onArchive={handleArchive}
            />
          )}
          {tab === "installed" && (
            <InstalledPanel installed={installed} loading={loading} />
          )}
        </div>

        {/* 审核弹窗 */}
        {reviewApp && (
          <ReviewModal
            app={reviewApp}
            onClose={() => setReviewApp(null)}
            onDone={(msg) => {
              showToast("success", msg);
              loadAll();
            }}
          />
        )}

        {/* 新增精选弹窗 */}
        {showAddCurated && (
          <AddCuratedModal
            onClose={() => setShowAddCurated(false)}
            onDone={(msg) => {
              showToast("success", msg);
              loadAll();
            }}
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
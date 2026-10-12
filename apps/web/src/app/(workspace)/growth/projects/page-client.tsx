"use client";

/**
 * 【项目管理】浏览页（v2 三入口）
 *
 * 每轮生产运行 = 一个项目条目（真实管线领域表聚合，projects-service）：
 *   - KPI 行：总轮次 / 进行中 / 已完成 / 失败 / 累计成本 / 已发布
 *   - 项目表格：状态 · CTA · 分镜（选/总）· 成片 · 成本 · 发布平台 · 浏览 · 创建时间
 * 空态引导回工作台开始创作。
 */
import { useCallback, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import AssetsClient from "../assets/page-client";
import GenerationJobsClient from "../generation-jobs/page-client";
import { BillingPanel } from "./billing-panel";
import {
  Clapperboard, FolderKanban, Loader2, RotateCcw,
  AlertTriangle, CheckCircle2, PlayCircle, Ban, ChevronRight,
  Library, ListChecks, Coins,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { useUser } from "@/hooks/use-user";
import { cnyFromUsdBase, formatCny } from "@/lib/studio-billing";
import type { FactoryProjectsOverview, FactoryProjectRow } from "@/lib/server/growth/projects-service";

/** 内部页签（2026-09-30 重组）：素材库 / 生成队列 并入项目管理 */
const PROJECT_TABS = [
  { key: "projects", label: "项目列表", icon: FolderKanban },
  { key: "assets", label: "素材库", icon: Library },
  { key: "jobs", label: "生成队列", icon: ListChecks },
  { key: "billing", label: "消耗核算", icon: Coins },
] as const;

type ProjectTab = (typeof PROJECT_TABS)[number]["key"];

function ProjectsTabBar({ tab }: { tab: ProjectTab }) {
  const router = useRouter();
  return (
    <div className="mt-4 flex items-center gap-1 rounded-lg bg-accent/40 p-1">
      {PROJECT_TABS.map((item) => {
        const active = tab === item.key;
        const Icon = item.icon;
        return (
          <button
            key={item.key}
            type="button"
            onClick={() =>
              router.replace(item.key === "projects" ? "/growth/projects" : `/growth/projects?tab=${item.key}`)
            }
            className={cn(
              "flex flex-1 items-center justify-center gap-1.5 rounded-md px-3 py-1.5 text-xs transition-colors",
              active
                ? "bg-background font-medium text-foreground shadow-sm"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            <Icon className="size-3.5" />
            {item.label}
          </button>
        );
      })}
    </div>
  );
}

export default function ProjectsClient() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const tab = (searchParams.get("tab") ?? "projects") as ProjectTab;


  const workspaceId = useUser((s) => s.workspaceId);
  const [data, setData] = useState<FactoryProjectsOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!workspaceId) return;
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/growth/factory/projects", {
        headers: { "x-workspace-id": workspaceId },
      });
      const json = await res.json().catch(() => ({ success: false, error: `HTTP ${res.status}` }));
      if (!res.ok || json.success === false) throw new Error(json.error ?? `HTTP ${res.status}`);
      setData(json.data as FactoryProjectsOverview);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }, [workspaceId]);

  useEffect(() => { void load(); }, [load]);

  // 并入页签（hooks 之后条件渲染，避免 rules-of-hooks 违规）：
  // 素材库 / 生成队列整页复用既有客户端，顶部页签条统一导航
  if (tab === "assets") {
    return (
      <>
        <ProjectsTabBar tab="assets" />
        <AssetsClient />
      </>
    );
  }
  if (tab === "jobs") {
    return (
      <>
        <ProjectsTabBar tab="jobs" />
        <GenerationJobsClient />
      </>
    );
  }
  if (tab === "billing") {
    return (
      <>
        <ProjectsTabBar tab="billing" />
        <BillingPanel />
      </>
    );
  }

  return (
    <div className="mx-auto flex h-full w-full max-w-5xl flex-col px-4 py-6">
      {/* 顶栏：标题 + 刷新（导航已下沉到侧边栏） */}
      <div className="flex items-center justify-between">
        <h1 className="text-lg font-semibold">项目管理</h1>
        <Button variant="outline" size="sm" onClick={() => void load()} disabled={loading}>
          {loading ? <Loader2 className="mr-1 size-4 animate-spin" /> : <RotateCcw className="mr-1 size-4" />} 刷新
        </Button>
      </div>
      <ProjectsTabBar tab="projects" />

      {loading && !data ? (
        <div className="flex flex-1 items-center justify-center text-sm text-muted-foreground">
          <Loader2 className="mr-2 size-4 animate-spin" /> 加载项目列表…
        </div>
      ) : error ? (
        <div className="mt-6 rounded-lg border border-danger/30 bg-danger/5 p-4 text-sm text-danger">{error}</div>
      ) : !data || data.total === 0 ? (
        <EmptyState />
      ) : (
        <div className="mt-5 space-y-5 overflow-y-auto pb-6">
          {/* KPI 行 */}
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-6">
            <KpiCard label="生产轮次" value={String(data.total)} />
            <KpiCard label="进行中" value={String(data.running)} tone="warning" />
            <KpiCard label="已完成" value={String(data.completed)} tone="success" />
            <KpiCard label="失败" value={String(data.failed)} tone={data.failed > 0 ? "danger" : "muted"} />
            <KpiCard label="已发布" value={String(data.publishedCount)} />
            <KpiCard label="累计成本" value={formatCny(cnyFromUsdBase(data.totalCost))} />
          </div>

          {/* 项目表格 */}
          <div className="overflow-hidden rounded-lg border border-border bg-card">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-border text-muted-foreground">
                  <th className="px-3 py-2.5 font-medium">状态</th>
                  <th className="px-3 py-2.5 font-medium">CTA / 轮次</th>
                  <th className="hidden px-3 py-2.5 font-medium sm:table-cell">分镜</th>
                  <th className="hidden px-3 py-2.5 font-medium sm:table-cell">成片</th>
                  <th className="hidden px-3 py-2.5 font-medium sm:table-cell">成本</th>
                  <th className="hidden px-3 py-2.5 font-medium md:table-cell">发布</th>
                  <th className="hidden px-3 py-2.5 font-medium md:table-cell">浏览</th>
                  <th className="px-3 py-2.5 font-medium">创建时间</th>
                </tr>
              </thead>
              <tbody>
                {data.projects.map((p) => (
                  <ProjectRow key={p.workflowRunId} row={p} onOpen={() => router.push(`/growth/projects/${encodeURIComponent(p.workflowRunId)}`)} />
                ))}
              </tbody>
            </table>
          </div>
          <p className="text-[11px] text-muted-foreground">最多展示最近 50 轮生产运行。</p>
        </div>
      )}
    </div>
  );
}

/** P2-2：行可点击钻入单轮运行详情（键盘可达） */
function ProjectRow({ row, onOpen }: { row: FactoryProjectRow; onOpen: () => void }) {
  const status = statusMeta(row.runStatus);
  return (
    <tr
      role="button"
      tabIndex={0}
      onClick={onOpen}
      onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onOpen(); } }}
      className="cursor-pointer border-b border-border/60 align-middle last:border-b-0 hover:bg-accent/40"
    >
      <td className="px-3 py-2.5">
        <span className={cn("inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px]", status.cls)}>
          <status.icon className="size-3" /> {status.label}
        </span>
      </td>
      <td className="max-w-[260px] px-3 py-2.5">
        <div className="truncate" title={row.cta || undefined}>{row.cta || "—"}</div>
        <div className="min-w-0">
          {row.source === "studio" ? (
            <>
              <span className="block truncate text-[11px] font-medium text-brand" title={row.label}>
                {row.label ?? "营销工作室战役"}
              </span>
              <span className="block truncate font-mono text-[10px] text-muted-foreground">{row.scriptId?.slice(0, 14)}…</span>
            </>
          ) : (
            <span className="block font-mono text-[10px] text-muted-foreground">{row.workflowRunId.slice(0, 18)}…</span>
          )}
        </div>
        {row.errorMessage && (
          <div className="mt-0.5 truncate text-[10px] text-danger" title={row.errorMessage}>{row.errorMessage}</div>
        )}
      </td>
      <td className="hidden px-3 py-2.5 tabular-nums sm:table-cell">
        {row.selectedShots}/{row.shots}
        {row.candidates > 0 && <span className="ml-1 text-muted-foreground">({row.candidates} 候选)</span>}
      </td>
      <td className="hidden px-3 py-2.5 tabular-nums sm:table-cell">
        {row.masterDurationSec != null ? `${Math.round(row.masterDurationSec)}s` : "—"}
      </td>
      <td className="hidden px-3 py-2.5 tabular-nums sm:table-cell">{formatCny(cnyFromUsdBase(row.cost))}</td>
      <td className="hidden px-3 py-2.5 md:table-cell">
        {row.publishedPlatforms.length > 0
          ? <span className="text-success">{row.publishedPlatforms.join(" · ")}</span>
          : <span className="text-muted-foreground">未发布</span>}
      </td>
      <td className="hidden px-3 py-2.5 tabular-nums md:table-cell">{fmtNum(row.totalViews)}</td>
      <td className="whitespace-nowrap px-3 py-2.5 text-muted-foreground">
        <span className="inline-flex items-center gap-1">
          {fmtDate(row.createdAt)}
          <ChevronRight className="size-3.5 text-muted-foreground/60" />
        </span>
      </td>
    </tr>
  );
}

function statusMeta(status: string): { label: string; cls: string; icon: typeof PlayCircle } {
  switch (status) {
    case "pending":
    case "running":
    case "waiting":
      return { label: status === "waiting" ? "待审批" : "进行中", cls: "border-warning/40 text-warning", icon: PlayCircle };
    case "completed":
      return { label: "已完成", cls: "border-success/40 text-success", icon: CheckCircle2 };
    case "failed":
      return { label: "失败", cls: "border-danger/40 text-danger", icon: AlertTriangle };
    case "cancelled":
      return { label: "已取消", cls: "border-border text-muted-foreground", icon: Ban };
    default:
      return { label: status, cls: "border-border text-muted-foreground", icon: PlayCircle };
  }
}

function KpiCard({ label, value, tone = "muted" }: { label: string; value: string; tone?: "muted" | "success" | "warning" | "danger" }) {
  return (
    <div className="rounded-lg border border-border bg-card px-3 py-2.5">
      <div className="text-[11px] text-muted-foreground">{label}</div>
      <div className={cn(
        "mt-1 text-lg font-semibold tabular-nums",
        tone === "success" && "text-success",
        tone === "warning" && "text-warning",
        tone === "danger" && "text-danger",
      )}>{value}</div>
    </div>
  );
}

function EmptyState() {
  return (
    <div className="mt-10 flex flex-col items-center text-center">
      <FolderKanban className="size-10 text-muted-foreground" />
      <p className="mt-3 text-sm font-medium">还没有生产项目</p>
      <p className="mt-1 text-xs text-muted-foreground">去工作台开始第一次创作，每轮生产会自动归档到此处。</p>
      <a
        href="/growth"
        className="mt-4 inline-flex items-center gap-1.5 rounded-lg border border-border bg-card px-3 py-1.5 text-xs transition-colors hover:bg-accent"
      >
        <Clapperboard className="size-3.5" /> 前往工作台 →
      </a>
    </div>
  );
}

function fmtNum(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(n);
}

function fmtDate(iso: string): string {
  const d = new Date(iso);
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  const hh = String(d.getHours()).padStart(2, "0");
  const mi = String(d.getMinutes()).padStart(2, "0");
  return `${mm}-${dd} ${hh}:${mi}`;
}

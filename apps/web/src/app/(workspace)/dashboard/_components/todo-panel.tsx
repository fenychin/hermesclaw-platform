"use client";

import { useSyncExternalStore, useCallback } from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import {
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ClipboardCheck,
  AlertTriangle,
  Loader2,
  Clock,
  Calendar,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { EmptyState } from "@/components/common/empty-state";

const EXPANDED_STORAGE_KEY = "hermesclaw:dashboard:todoExpanded";

/** 审批待办项 */
interface ApprovalTodo {
  id: string;
  checkpointId: string;
  actionSummary: string | null;
  riskLevel: string;
  remainingMs: number;
}

/** 工作流运行待办项 */
interface RunTodo {
  id: string;
  runId: string;
  status: string;
  createdAt: string;
}

/** 定时任务待办项 */
interface ScheduleTodo {
  id: string;
  name: string;
  cronExpression: string;
  nextRunAt: string | null;
  enabled: boolean;
}

/** 统一的 API 响应解析 */
async function fetchJson<T>(url: string): Promise<T> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`请求失败: ${res.status}`);
  const json = (await res.json()) as Record<string, unknown>;
  if (json.success === false) {
    throw new Error(typeof json.error === "string" ? json.error : "请求失败");
  }
  return (json.data ?? json) as T;
}

/** 读取/写入 localStorage 的展开态，默认展开（useSyncExternalStore 避免在 effect 中 setState） */
function getExpandedSnapshot() {
  try {
    return localStorage.getItem(EXPANDED_STORAGE_KEY) !== "false";
  } catch {
    return true;
  }
}

function getExpandedServerSnapshot() {
  return true;
}

function subscribeToExpanded(callback: () => void) {
  const handler = () => callback();
  window.addEventListener("storage", handler);
  window.addEventListener("hermesclaw:todoExpandedChanged", handler);
  return () => {
    window.removeEventListener("storage", handler);
    window.removeEventListener("hermesclaw:todoExpandedChanged", handler);
  };
}

function useTodoPanelExpanded() {
  const expanded = useSyncExternalStore(
    subscribeToExpanded,
    getExpandedSnapshot,
    getExpandedServerSnapshot,
  );

  const setExpanded = useCallback((value: boolean) => {
    try {
      localStorage.setItem(EXPANDED_STORAGE_KEY, String(value));
      window.dispatchEvent(new Event("hermesclaw:todoExpandedChanged"));
    } catch {
      // 忽略隐私模式/localStorage 不可用
    }
  }, []);

  return [expanded, setExpanded] as const;
}

/** 聚合三类待办数据源 */
function useDashboardTodos() {
  const approvalsQuery = useQuery<{
    checkpoints: ApprovalTodo[];
    total: number;
  }>({
    queryKey: ["dashboard-todos", "approvals"],
    queryFn: () => fetchJson("/api/approvals?status=pending&limit=5"),
  });

  const runsQuery = useQuery<RunTodo[]>({
    queryKey: ["dashboard-todos", "runs"],
    queryFn: () => fetchJson("/api/workflow-runs?limit=20"),
    select: (data) =>
      data
        .filter((r) => ["running", "failed"].includes(r.status))
        .slice(0, 5),
  });

  const schedulesQuery = useQuery<ScheduleTodo[]>({
    queryKey: ["dashboard-todos", "schedules"],
    queryFn: () => fetchJson("/api/schedules?limit=20"),
    select: (data) =>
      data
        .filter((s) => s.enabled)
        .sort((a, b) => {
          if (!a.nextRunAt && !b.nextRunAt) return 0;
          if (!a.nextRunAt) return 1;
          if (!b.nextRunAt) return -1;
          return (
            new Date(a.nextRunAt).getTime() - new Date(b.nextRunAt).getTime()
          );
        })
        .slice(0, 5),
  });

  const isLoading =
    approvalsQuery.isLoading || runsQuery.isLoading || schedulesQuery.isLoading;

  const approvals = approvalsQuery.data?.checkpoints ?? [];
  const runs = runsQuery.data ?? [];
  const schedules = schedulesQuery.data ?? [];

  return {
    approvals,
    runs,
    schedules,
    isLoading,
  };
}

/** 风险等级徽标 */
function RiskBadge({ level }: { level: string }) {
  const normalized = level?.toLowerCase() ?? "low";
  const style =
    normalized === "high"
      ? "bg-danger/10 text-danger border-danger/20"
      : normalized === "medium"
        ? "bg-warning/10 text-warning border-warning/20"
        : "bg-success/10 text-success border-success/20";

  return (
    <span
      className={cn(
        "text-[10px] px-1.5 py-0.5 rounded border font-semibold uppercase",
        style,
      )}
    >
      {level || "low"}
    </span>
  );
}

/** 审批超时剩余时间 */
function formatRemaining(ms: number): string {
  if (ms <= 0) return "已超时";
  const minutes = Math.ceil(ms / 60_000);
  if (minutes < 60) return `${minutes} 分钟后超时`;
  const hours = Math.ceil(ms / 3_600_000);
  if (hours < 24) return `${hours} 小时后超时`;
  return `${Math.ceil(hours / 24)} 天后超时`;
}

/** 工作流状态中文标签 */
function runStatusLabel(status: string): string {
  const map: Record<string, string> = {
    running: "运行中",
    failed: "失败",
    completed: "已完成",
    cancelled: "已取消",
    pending: "排队中",
  };
  return map[status] ?? status;
}

/** 工作流状态色 */
function runStatusColor(status: string): string {
  if (status === "failed") return "text-danger";
  if (status === "running") return "text-primary";
  return "text-muted-foreground";
}

/** 格式化定时任务下次执行时间 */
function formatNextRun(at: string | null): string {
  if (!at) return "执行时间待定";
  const d = new Date(at);
  return d.toLocaleString("zh-CN", {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/** 单个待办条目 */
function TodoItem({
  icon: Icon,
  title,
  meta,
  badge,
  href,
}: {
  icon: React.ElementType;
  title: string;
  meta: React.ReactNode;
  badge?: React.ReactNode;
  href?: string;
}) {
  const content = (
    <div className="flex items-center justify-between gap-3 py-2 px-3 rounded-lg bg-accent/30 hover:bg-accent/50 transition-colors">
      <div className="flex items-center gap-2.5 min-w-0">
        <Icon className="size-3.5 text-muted-foreground shrink-0" />
        <div className="min-w-0">
          <p
            className="text-xs text-foreground truncate font-medium"
            title={title}
          >
            {title}
          </p>
          <p className="text-[10px] text-muted-foreground mt-0.5">{meta}</p>
        </div>
      </div>
      {badge && <div className="shrink-0">{badge}</div>}
    </div>
  );

  if (href) {
    return (
      <Link href={href} className="block">
        {content}
      </Link>
    );
  }

  return content;
}

/** 待办分组 */
function TodoGroup({
  title,
  count,
  children,
}: {
  title: string;
  count: number;
  children: React.ReactNode;
}) {
  if (count === 0) return null;
  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between px-1">
        <h4 className="text-xs font-semibold text-foreground">{title}</h4>
        <span className="text-[10px] text-muted-foreground">{count} 项</span>
      </div>
      <div className="space-y-1">{children}</div>
    </div>
  );
}

/** Dashboard 默认待办面板 */
export function TodoPanel() {
  const [expanded, setExpanded] = useTodoPanelExpanded();
  const { approvals, runs, schedules, isLoading } = useDashboardTodos();

  const totalCount = approvals.length + runs.length + schedules.length;

  return (
    <div className="bg-card border border-border rounded-lg overflow-hidden">
      <button
        type="button"
        onClick={() => setExpanded(!expanded)}
        aria-expanded={expanded}
        className="w-full flex items-center justify-between p-4 text-left hover:bg-accent/30 transition-colors"
      >
        <div className="flex items-center gap-3">
          <div className="size-9 rounded-lg bg-primary/10 border border-primary/20 flex items-center justify-center shrink-0">
            <CheckCircle2 className="size-4 text-primary" />
          </div>
          <div>
            <h3 className="text-sm font-semibold text-foreground">待办事项</h3>
            <p className="text-xs text-muted-foreground">
              {isLoading
                ? "加载中..."
                : totalCount === 0
                  ? "暂无待办"
                  : `${totalCount} 项待处理`}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          {!expanded && totalCount > 0 && (
            <span className="hidden sm:inline-flex items-center gap-1.5 text-[10px] text-muted-foreground">
              {approvals.length > 0 && (
                <span>{approvals.length} 项待审批</span>
              )}
              {runs.length > 0 && <span>{runs.length} 项运行中</span>}
              {schedules.length > 0 && (
                <span>{schedules.length} 项定时任务</span>
              )}
            </span>
          )}
          {expanded ? (
            <ChevronUp className="size-4 text-muted-foreground" />
          ) : (
            <ChevronDown className="size-4 text-muted-foreground" />
          )}
        </div>
      </button>

      {expanded && (
        <div className="px-4 pb-4">
          {isLoading ? (
            <div className="h-24 flex items-center justify-center gap-2 text-muted-foreground text-xs">
              <Loader2 className="size-3.5 animate-spin" />
              加载待办数据中…
            </div>
          ) : totalCount === 0 ? (
            <EmptyState
              icon={CheckCircle2}
              title="暂无待办"
              description="当前没有需要关注的高危审批、运行中任务或即将执行的定时任务。"
            />
          ) : (
            <div className="space-y-4 pt-1">
              <TodoGroup title="待审批" count={approvals.length}>
                {approvals.map((item) => (
                  <TodoItem
                    key={item.id}
                    icon={ClipboardCheck}
                    title={item.actionSummary ?? item.checkpointId}
                    meta={formatRemaining(item.remainingMs)}
                    badge={<RiskBadge level={item.riskLevel} />}
                    href={`/approvals?checkpoint=${encodeURIComponent(item.checkpointId)}`}
                  />
                ))}
              </TodoGroup>

              <TodoGroup title="运行中 / 失败" count={runs.length}>
                {runs.map((item) => (
                  <TodoItem
                    key={item.id}
                    icon={AlertTriangle}
                    title={item.runId}
                    meta={
                      <span className={runStatusColor(item.status)}>
                        {runStatusLabel(item.status)} · {formatNextRun(item.createdAt)}
                      </span>
                    }
                  />
                ))}
              </TodoGroup>

              <TodoGroup title="即将执行" count={schedules.length}>
                {schedules.map((item) => (
                  <TodoItem
                    key={item.id}
                    icon={Calendar}
                    title={item.name}
                    meta={
                      <span className="flex items-center gap-1">
                        <Clock className="size-3" />
                        {formatNextRun(item.nextRunAt)}
                      </span>
                    }
                    href="/foreign-trade/schedules"
                  />
                ))}
              </TodoGroup>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

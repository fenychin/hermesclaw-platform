"use client";

import { useState, useEffect, useCallback } from "react";
import { useRouter } from "next/navigation";
import { motion, AnimatePresence } from "framer-motion";
import {
  Columns2,
  RefreshCw,
  ChevronLeft,
  Play,
  CheckCircle,
  XCircle,
  Clock,
  AlertTriangle,
  SkipForward,
  Loader2,
  Users,
  Cpu,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { fetchWithWorkspace } from "@/lib/api-client";
import type { OrchestrationSessionItem } from "./page";
import { ExecutionStatusBar } from "@/components/common/execution-status-bar";
import { useEventStreamStatus } from "@/components/common/evidence-badges";
import { useActionReceipts } from "@/hooks/use-action-receipts";

// ----- 类型 -----

interface KanbanColumn {
  agentId: string;
  agentName: string;
  tasks: KanbanTask[];
  byStatus: Record<string, KanbanTask[]>;
}

interface KanbanTask {
  id: string;
  taskId: string;
  agentId: string;
  status: string;
  instruction: string;
  createdAt: string;
}

interface KanbanData {
  sessionId: string;
  sessionStatus: string;
  columns: KanbanColumn[];
  summary: {
    pending: number;
    running: number;
    completed: number;
    failed: number;
    skipped: number;
    total: number;
  };
  /** v3.44 治理元数据（可选，从 envelopeSnapshot 提取） */
  automationLevel?: string;
  riskLevel?: string;
  approvalStatus?: string;
  workflowRunId?: string;
  traceId?: string;
}

// ----- 状态颜色映射 -----

const STATUS_CONFIG: Record<string, { label: string; color: string; bg: string; icon: typeof Clock }> = {
  pending: { label: "待执行", color: "text-amber-400", bg: "bg-amber-400/10 border-amber-400/20", icon: Clock },
  running: { label: "执行中", color: "text-blue-400", bg: "bg-blue-400/10 border-blue-400/20", icon: Loader2 },
  completed: { label: "已完成", color: "text-emerald-400", bg: "bg-emerald-400/10 border-emerald-400/20", icon: CheckCircle },
  failed: { label: "失败", color: "text-red-400", bg: "bg-red-400/10 border-red-400/20", icon: XCircle },
  skipped: { label: "已跳过", color: "text-gray-400", bg: "bg-gray-400/10 border-gray-400/20", icon: SkipForward },
};

// ----- 组件 -----

export default function KanbanPageClient({ sessions }: { sessions: OrchestrationSessionItem[] }) {
  const router = useRouter();
  const [selectedSessionId, setSelectedSessionId] = useState<string | null>(null);
  const [kanbanData, setKanbanData] = useState<KanbanData | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // v3.44 SSE 状态 + ActionReceipt 查询
  const sseStatus = useEventStreamStatus();
  const { data: receipts } = useActionReceipts(kanbanData?.workflowRunId, {
    enabled: !!kanbanData?.workflowRunId,
  });
  const receiptCount = receipts?.filter((r) => r.outcome === "success").length ?? 0;
  const totalReceipts = receipts?.length ?? 0;

  const fetchKanban = useCallback(async (sessionId: string) => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetchWithWorkspace(`/api/orchestration/${sessionId}/kanban`);
      const json = await res.json();
      if (json.success) {
        setKanbanData(json.data);
      } else {
        setError(json.error ?? "获取看板数据失败");
      }
    } catch {
      setError("网络请求失败");
    } finally {
      setLoading(false);
    }
  }, []);

  const handleSelectSession = useCallback((sessionId: string) => {
    setSelectedSessionId(sessionId);
    fetchKanban(sessionId);
  }, [fetchKanban]);

  const handleBack = useCallback(() => {
    setSelectedSessionId(null);
    setKanbanData(null);
  }, []);

  // 状态标签
  const statusBadge = (status: string | undefined | null) => {
    const s = (status ?? "unknown").toLowerCase();
    const colors: Record<string, string> = {
      initializing: "bg-gray-400/10 text-gray-400 border-gray-400/20",
      running: "bg-blue-400/10 text-blue-400 border-blue-400/20",
      completed: "bg-emerald-400/10 text-emerald-400 border-emerald-400/20",
      failed: "bg-red-400/10 text-red-400 border-red-400/20",
      paused: "bg-amber-400/10 text-amber-400 border-amber-400/20",
    };
    return (
      <span className={cn("inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-medium border", colors[s] ?? colors.initializing)}>
        {s}
      </span>
    );
  };

  // ----- 看板视图 -----
  if (selectedSessionId && kanbanData) {
    return (
      <div className="h-full flex flex-col">
        {/* 顶部栏 */}
        <div className="flex items-center gap-3 px-6 py-4 border-b border-border shrink-0">
          <button
            onClick={handleBack}
            className="flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground transition-colors"
          >
            <ChevronLeft className="size-4" />
            返回列表
          </button>
          <div className="h-4 w-px bg-border" />
          <span className="text-sm font-medium text-foreground">
            编排会话
          </span>
          <code className="text-xs text-muted-foreground bg-muted px-2 py-0.5 rounded">
            {kanbanData.sessionId}
          </code>
          {statusBadge(kanbanData.sessionStatus)}
          <div className="flex-1" />
          <button
            onClick={() => fetchKanban(selectedSessionId)}
            className="flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground transition-colors"
          >
            <RefreshCw className={cn("size-3.5", loading && "animate-spin")} />
            刷新
          </button>
        </div>

        {/* 摘要栏 */}
        <div className="flex items-center gap-4 px-6 py-3 border-b border-border shrink-0">
          <span className="text-xs text-muted-foreground">总计 <strong className="text-foreground">{kanbanData.summary.total}</strong> 个任务</span>
          <span className="flex items-center gap-1 text-xs text-amber-400"><Clock className="size-3" />{kanbanData.summary.pending}</span>
          <span className="flex items-center gap-1 text-xs text-blue-400"><Loader2 className="size-3 animate-spin" />{kanbanData.summary.running}</span>
          <span className="flex items-center gap-1 text-xs text-emerald-400"><CheckCircle className="size-3" />{kanbanData.summary.completed}</span>
          <span className="flex items-center gap-1 text-xs text-red-400"><XCircle className="size-3" />{kanbanData.summary.failed}</span>
          <span className="flex items-center gap-1 text-xs text-gray-400"><SkipForward className="size-3" />{kanbanData.summary.skipped}</span>
        </div>

        {/* v3.44 执行状态栏：6 字段统一展示 */}
        {(kanbanData.automationLevel || kanbanData.riskLevel || kanbanData.approvalStatus || kanbanData.traceId || kanbanData.workflowRunId) && (
          <div className="px-6 py-2 border-b border-border bg-muted/50">
            <ExecutionStatusBar
              automationLevel={kanbanData.automationLevel}
              riskLevel={kanbanData.riskLevel}
              approvalStatus={kanbanData.approvalStatus}
              sseStatus={sseStatus}
              receiptCount={receiptCount}
              totalReceipts={totalReceipts}
              traceId={kanbanData.traceId}
            />
          </div>
        )}

        {/* 看板列 */}
        <div className="flex-1 overflow-x-auto overflow-y-auto p-4">
          {kanbanData.columns.length === 0 ? (
            <div className="flex flex-col items-center justify-center h-full text-muted-foreground gap-2">
              <Columns2 className="size-10 opacity-30" />
              <p className="text-sm">该会话暂无子 Agent 任务</p>
            </div>
          ) : (
            <div className="flex gap-4 h-full min-w-max">
              {kanbanData.columns.map((col) => (
                <div key={col.agentId} className="flex flex-col w-72 shrink-0">
                  {/* 列头 */}
                  <div className="flex items-center gap-2 mb-3 px-2">
                    <Cpu className="size-4 text-brand" />
                    <span className="text-sm font-medium text-foreground truncate">{col.agentName}</span>
                    <span className="text-xs text-muted-foreground">({col.tasks.length})</span>
                  </div>

                  {/* 任务卡片 */}
                  <div className="flex-1 space-y-2 min-h-[200px]">
                    {col.tasks.length === 0 ? (
                      <div className="flex items-center justify-center h-20 text-xs text-muted-foreground/50 border border-dashed border-border rounded-lg">
                        暂无任务
                      </div>
                    ) : (
                      col.tasks.map((task) => {
                        const cfg = STATUS_CONFIG[task.status] ?? STATUS_CONFIG.pending;
                        const StatusIcon = cfg.icon;
                        return (
                          <div
                            key={task.id}
                            className={cn(
                              "p-3 rounded-lg border text-xs space-y-1.5 transition-colors",
                              cfg.bg,
                            )}
                          >
                            <div className="flex items-center gap-1.5">
                              <StatusIcon className={cn("size-3", cfg.color, task.status === "running" && "animate-spin")} />
                              <span className={cn("font-medium", cfg.color)}>{cfg.label}</span>
                            </div>
                            <p className="text-muted-foreground leading-relaxed line-clamp-3">
                              {task.instruction || "(无指令描述)"}
                            </p>
                            <p className="text-muted-foreground/50 text-[10px]">
                              {task.taskId}
                            </p>
                          </div>
                        );
                      })
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    );
  }

  // ----- 加载状态 -----
  if (selectedSessionId && loading) {
    return (
      <div className="flex flex-col items-center justify-center h-full gap-3 text-muted-foreground">
        <Loader2 className="size-8 animate-spin text-brand" />
        <p className="text-sm">加载看板数据...</p>
      </div>
    );
  }

  // ----- 错误状态 -----
  if (selectedSessionId && error) {
    return (
      <div className="flex flex-col items-center justify-center h-full gap-3">
        <AlertTriangle className="size-10 text-red-400" />
        <p className="text-sm text-red-400">{error}</p>
        <button
          onClick={handleBack}
          className="text-xs text-brand hover:underline"
        >
          返回列表
        </button>
      </div>
    );
  }

  // ----- 会话列表 -----
  return (
    <div className="h-full flex flex-col">
      <div className="flex items-center gap-3 px-6 py-4 border-b border-border shrink-0">
        <Columns2 className="size-5 text-brand" />
        <h1 className="text-base font-semibold text-foreground">多 Agent 协同看板</h1>
        <span className="text-xs text-muted-foreground">({sessions.length} 个编排会话)</span>
      </div>

      <div className="flex-1 overflow-y-auto p-4">
        {sessions.length === 0 ? (
          <div className="flex flex-col items-center justify-center h-full text-muted-foreground gap-3">
            <Users className="size-12 opacity-30" />
            <p className="text-sm">暂无编排会话</p>
            <p className="text-xs text-muted-foreground/50">通过新对话发起多 Agent 协同任务后，会话将显示在此处</p>
          </div>
        ) : (
          <div className="grid gap-3">
            {sessions.map((s) => (
              <button
                key={s.sessionId}
                onClick={() => handleSelectSession(s.sessionId)}
                className="flex items-center gap-4 p-4 rounded-xl bg-muted border border-border hover:border-brand/30 transition-all text-left"
              >
                <div className="flex items-center justify-center size-10 rounded-lg bg-brand/10 shrink-0">
                  <Play className="size-5 text-brand" />
                </div>
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2 mb-1">
                    <span className="text-sm font-medium text-foreground truncate">
                      {s.goal || "(无目标描述)"}
                    </span>
                    {statusBadge(s.status)}
                  </div>
                  <div className="flex items-center gap-3 text-[10px] text-muted-foreground/50">
                    <span className="flex items-center gap-1"><Cpu className="size-3" />{s.agentCount} 个 Agent</span>
                    <span>{s.taskCount} 个任务</span>
                    <span>模式: {s.mode}</span>
                    <span>{new Date(s.createdAt).toLocaleString("zh-CN")}</span>
                  </div>
                </div>
                <code className="text-[10px] text-muted-foreground/50 bg-card px-1.5 py-0.5 rounded shrink-0 max-w-[120px] truncate">
                  {s.sessionId}
                </code>
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
"use client";

import { useState, useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { motion } from "framer-motion";
import {
  MessagesSquare,
  RefreshCw,
  Activity,
  ChevronRight,
  Bot,
  Clock,
  ArrowRight,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Badge } from "@/components/ui/badge";
import { PageHeader } from "@/components/common/page-header";
import { PageTransition } from "@/components/common/PageTransition";
import { EmptyState } from "@/components/common/empty-state";
import {
  EventStreamStatusBadge,
  useEventStreamStatus,
} from "@/components/common/evidence-badges";
import { fetchWithWorkspace } from "@/lib/api-client";

interface SessionItem {
  sessionId: string;
  workflowRunId: string;
  orchestratorAgentId: string;
  status: string;
  mode: string;
  goal: string;
  startedAt: string | null;
  completedAt: string | null;
  failedAt: string | null;
  failureReason: string | null;
  humanInterventionReason: string | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

function formatTime(isoString: string, nowMs: number) {
  try {
    const date = new Date(isoString);
    const diffMs = nowMs - date.getTime();
    const diffMins = Math.floor(diffMs / 60000);
    if (diffMins < 1) return "刚刚";
    if (diffMins < 60) return `${diffMins}分钟前`;
    const diffHours = Math.floor(diffMins / 60);
    if (diffHours < 24) return `${diffHours}小时前`;
    const diffDays = Math.floor(diffHours / 24);
    return `${diffDays}天前`;
  } catch {
    return "未知时间";
  }
}

function getStatusBadge(status: string) {
  switch (status) {
    case "completed":
      return (
        <Badge className="bg-success/10 text-success hover:bg-success/20 border-success/30 gap-1 rounded-full font-medium">
          <Activity className="size-3" />
          已完成
        </Badge>
      );
    case "failed":
      return (
        <Badge className="bg-danger/10 text-danger hover:bg-danger/20 border-danger/30 gap-1 rounded-full font-medium">
          <Activity className="size-3" />
          失败
        </Badge>
      );
    case "running":
    case "active":
      return (
        <Badge className="bg-primary/10 text-primary hover:bg-primary/20 border-primary/30 gap-1 rounded-full font-medium animate-pulse">
          <Activity className="size-3 animate-spin shrink-0" />
          执行中
        </Badge>
      );
    case "waiting":
    case "pending_approval":
      return (
        <Badge className="bg-warning/10 text-warning hover:bg-warning/20 border-warning/30 gap-1 rounded-full font-medium">
          <Clock className="size-3" />
          待审批
        </Badge>
      );
    default:
      return (
        <Badge className="bg-muted text-muted-foreground gap-1 rounded-full font-medium">
          {status}
        </Badge>
      );
  }
}

export default function SessionsPage() {
  const router = useRouter();
  const eventStreamStatus = useEventStreamStatus();

  const { data, isLoading, error, refetch, isRefetching } = useQuery<{
    sessions: SessionItem[];
  }>({
    queryKey: ["workspace-sessions"],
    queryFn: async () => {
      const res = await fetchWithWorkspace("/api/sessions/list");
      if (!res.ok) throw new Error("获取会话列表失败");
      const json = await res.json();
      return json.data;
    },
    refetchInterval: 8000,
  });

  const sessions = data?.sessions || [];

  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60000);
    return () => clearInterval(timer);
  }, []);

  return (
    <PageTransition>
      <div className="max-w-4xl mx-auto px-4 md:px-8 py-6 space-y-6">
        <div className="flex items-center justify-between mt-4">
          <PageHeader
            title="会话中心"
            description="查看当前工作空间内的多 Agent 编排会话与执行上下文。"
          />
          <div className="flex items-center gap-2">
            {/* C.11.2: 全局事件流连接状态可视化 */}
            <EventStreamStatusBadge status={eventStreamStatus} />
            <Button
              variant="outline"
              size="sm"
              onClick={() => refetch()}
              disabled={isLoading || isRefetching}
              className="rounded-xl gap-1.5 h-9"
            >
              <RefreshCw
                className={`size-3.5 ${isRefetching ? "animate-spin" : ""}`}
              />
              刷新
            </Button>
          </div>
        </div>

        {isLoading ? (
          <div className="space-y-3">
            {Array.from({ length: 4 }).map((_, i) => (
              <div
                key={i}
                className="bg-card border border-border/40 rounded-xl p-4 flex items-center justify-between"
              >
                <div className="space-y-2">
                  <Skeleton className="h-4 w-32" />
                  <Skeleton className="h-3 w-48" />
                </div>
                <Skeleton className="h-6 w-16 rounded-full" />
              </div>
            ))}
          </div>
        ) : error ? (
          <div className="text-center py-16 bg-card/20 border border-dashed border-border rounded-2xl flex flex-col items-center justify-center gap-4">
            <div className="size-12 rounded-full bg-muted/40 flex items-center justify-center text-muted-foreground">
              <Activity className="size-5 text-danger/60" />
            </div>
            <div className="space-y-1">
              <h3 className="text-sm font-semibold text-foreground">
                加载失败
              </h3>
              <p className="text-xs text-muted-foreground max-w-sm">
                {error instanceof Error ? error.message : "未知错误"}
              </p>
            </div>
            <Button
              size="sm"
              onClick={() => refetch()}
              className="rounded-xl gap-1.5 mt-2"
            >
              <RefreshCw className="size-3.5" />
              重试
            </Button>
          </div>
        ) : sessions.length === 0 ? (
          <motion.div
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            className="text-center py-16 bg-card/20 border border-dashed border-border rounded-2xl flex flex-col items-center justify-center gap-4"
          >
            <EmptyState
              icon={MessagesSquare}
              title="暂无会话"
              description="当前工作空间尚未创建任何编排会话。去新对话发起任务后会自动生成会话记录。"
            />
            <Button
              size="sm"
              onClick={() => router.push("/workspace/chat")}
              className="rounded-xl gap-1.5 mt-2 bg-primary text-primary-foreground"
            >
              去开启首个会话
              <ArrowRight className="size-3.5" />
            </Button>
          </motion.div>
        ) : (
          <div className="space-y-3">
            {sessions.map((session, i) => (
              <motion.div
                key={session.sessionId}
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.2, delay: i * 0.03 }}
                onClick={() =>
                  router.push(`/workspace/runs/${session.workflowRunId}`)
                }
                className="bg-card/30 hover:bg-card/80 border border-border/50 hover:border-primary/20 rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4 cursor-pointer transition-all group"
              >
                <div className="min-w-0 flex-1 space-y-1.5">
                  <div className="flex items-center gap-2.5">
                    <span className="font-semibold text-xs text-foreground group-hover:text-primary transition-colors truncate">
                      {session.goal || "未命名会话"}
                    </span>
                    <span className="font-mono text-[9px] text-muted-foreground/65 bg-muted/50 px-1.5 py-0.5 rounded border border-border/30">
                      ID: {session.sessionId.slice(0, 12)}…
                    </span>
                  </div>
                  <div className="flex items-center gap-4 text-[10px] text-muted-foreground">
                    <span className="flex items-center gap-1">
                      <Bot className="size-3 text-muted-foreground/60" />
                      Agent: {session.orchestratorAgentId.slice(0, 12)}…
                    </span>
                    <span className="flex items-center gap-1">
                      <Clock className="size-3 text-muted-foreground/60" />
                      {session.mode}
                    </span>
                    <span>{formatTime(session.createdAt, now)}</span>
                  </div>
                </div>
                <div className="flex items-center justify-between sm:justify-end gap-3 shrink-0">
                  {getStatusBadge(session.status)}
                  <ChevronRight className="size-4 text-muted-foreground group-hover:text-foreground group-hover:translate-x-0.5 transition-all hidden sm:block" />
                </div>
              </motion.div>
            ))}
          </div>
        )}
      </div>
    </PageTransition>
  );
}

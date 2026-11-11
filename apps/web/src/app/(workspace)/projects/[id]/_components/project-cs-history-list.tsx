"use client";

/**
 * 客服历史对话列表（2026-10-29 客服化改造）
 *
 * 客服 Tab 侧栏：项目客服成员卡片下方的【客服历史对话】保存列表，
 * 方便随时查阅与外部客户的沟通历史数据。数据源与主区「外部客服」面板一致
 * （GET /api/projects/[id]/chat/customer-sessions），点击条目内联展开最近消息。
 */
import { useState } from "react";
import { useParams } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, ChevronRight, History, Layers, RefreshCw } from "lucide-react";
import { cn } from "@/lib/utils";
import { fetchWithWorkspace } from "@/lib/api-client";
import { CsHistoryDrawer } from "./project-cs-history-drawer";

interface CsSession {
  conversationId: string;
  channel: string;
  title: string;
  humanTakeoverMode: string;
  takeoverPendingReason: string | null;
  updatedAt: string;
  messages: Array<{ messageId: string; role: string; content: string; senderName: string | null; createdAt: string }>;
}

const CHANNEL_LABELS: Record<string, string> = {
  feishu: "飞书",
  whatsapp: "WhatsApp",
  wecom: "企微",
  telegram: "Telegram",
  discord: "Discord",
};

export function ProjectCsHistoryList() {
  const params = useParams();
  const projectId = params?.id as string;
  const queryClient = useQueryClient();
  const [expandedId, setExpandedId] = useState<string | null>(null);
  // 2026-10-29 第一/二层：一键刷新 + 全量归档库抽屉
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  const refreshAll = async () => {
    setRefreshing(true);
    try {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["cs-history-sessions", projectId] }),
        queryClient.invalidateQueries({ queryKey: ["project-members", projectId] }),
        queryClient.invalidateQueries({ queryKey: ["cs-archive", projectId] }),
      ]);
    } finally {
      setRefreshing(false);
    }
  };

  const { data, isLoading } = useQuery({
    queryKey: ["cs-history-sessions", projectId],
    queryFn: async () => {
      const res = await fetchWithWorkspace(`/api/projects/${projectId}/chat/customer-sessions`);
      if (!res.ok) throw new Error("获取客服历史失败");
      const json = await res.json();
      return ((json.data?.sessions ?? []) as CsSession[]);
    },
    enabled: !!projectId,
    refetchInterval: 30_000,
  });

  const sessions = data ?? [];

  return (
    <div className="px-3 pb-2 shrink-0">
      <div className="rounded-lg border border-border/50 bg-card/60 p-2.5">
        <div className="flex items-center gap-1.5 mb-1.5">
          <History className="size-3 text-hint" />
          <span className="text-[10px] font-semibold text-muted-foreground tracking-wider uppercase">客群历史对话</span>
          <span className="text-[9px] text-hint ml-auto font-mono">{sessions.length}</span>
          {/* 第一层：一键刷新（成员 + 历史会话 + 归档库） */}
          <button
            type="button"
            onClick={() => void refreshAll()}
            disabled={refreshing}
            title="一键刷新"
            className="p-0.5 rounded text-hint hover:text-primary hover:bg-primary/10 transition-colors cursor-pointer disabled:opacity-40"
          >
            <RefreshCw className={cn("size-3", refreshing && "animate-spin")} />
          </button>
          {/* 第二层：全量归档库入口 */}
          <button
            type="button"
            onClick={() => setDrawerOpen(true)}
            title="查看全部历史会话"
            className="p-0.5 rounded text-hint hover:text-primary hover:bg-primary/10 transition-colors cursor-pointer"
          >
            <Layers className="size-3" />
          </button>
        </div>
        <CsHistoryDrawer open={drawerOpen} onOpenChange={setDrawerOpen} />

        {isLoading ? (
          <div className="space-y-1.5 animate-pulse">
            {[1, 2].map((i) => <div key={i} className="h-6 bg-accent/40 rounded" />)}
          </div>
        ) : sessions.length === 0 ? (
          <p className="text-[9px] text-hint leading-relaxed">
            暂无历史会话；绑定 IM 渠道后，每位客户的沟通记录将按时间自动保存至此。
          </p>
        ) : (
          <div className="space-y-1">
            {sessions.map((s) => {
              const lastCustomer = [...s.messages].reverse().find((m) => m.role === "user" && !m.senderName?.includes("（"));
              const customer = s.messages.find((m) => m.senderName)?.senderName ?? "外部客户";
              const expanded = expandedId === s.conversationId;
              const pending = s.humanTakeoverMode === "pending";
              return (
                <div key={s.conversationId} className="rounded-md border border-border/40 bg-background/40 overflow-hidden">
                  <button
                    type="button"
                    onClick={() => setExpandedId(expanded ? null : s.conversationId)}
                    className={cn(
                      "w-full flex items-center gap-1.5 px-2 py-1.5 text-left transition-colors cursor-pointer",
                      expanded ? "bg-primary/5" : "hover:bg-accent/30",
                    )}
                  >
                    {expanded ? <ChevronDown className="size-2.5 text-hint shrink-0" /> : <ChevronRight className="size-2.5 text-hint shrink-0" />}
                    <span className="text-[10px] text-foreground truncate flex-1" title={s.title}>
                      {lastCustomer?.senderName ?? customer}
                    </span>
                    <span className="text-[8px] px-1 py-px rounded-full bg-accent text-muted-foreground border border-border/50 shrink-0">
                      {CHANNEL_LABELS[s.channel] ?? s.channel}
                    </span>
                    {pending && <span className="size-1.5 rounded-full bg-danger animate-pulse shrink-0" title="待接管" />}
                  </button>
                  {expanded && (
                    <div className="px-2 pb-2 space-y-1 border-t border-border/30 pt-1.5 max-h-[140px] overflow-y-auto scrollbar-thin">
                      {s.messages.slice(-8).map((m) => {
                        const isAgent = m.role === "assistant";
                        return (
                          <div key={m.messageId} className="text-[9px] leading-relaxed">
                            <span className={cn("font-semibold mr-1", isAgent ? "text-primary" : "text-warning")}>
                              {m.senderName ?? (isAgent ? "智能体" : "客户")}：
                            </span>
                            <span className="text-muted-foreground break-words">{m.content.slice(0, 120)}</span>
                          </div>
                        );
                      })}
                      {s.messages.length === 0 && <p className="text-[9px] text-hint">暂无消息</p>}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

"use client";

/**
 * 外部客服（IM 渠道）面板（R3b，2026-10-29）
 *
 * 群聊 Tab 内监视绑定到本项目的渠道客服会话（飞书/WhatsApp/企微/Telegram/Discord）：
 * - 全量视图：GET /api/projects/[id]/chat/customer-sessions（重载/刷新兜底）；
 * - 实时增量：房间 SSE 的 channelThreads（外部客户消息 / Agent 回复 / 思考流 / 接管状态）。
 *
 * 智能客服工作台语义：Agent ≤10s 出流式回应（服务端 R3a 保证）；Agent 答不上时
 * 会话转 pending，此处显示接管横幅，真人回复经房间发言出站中继直达客户（M4）。
 */
import { useEffect, useMemo, useState } from "react";
import { useParams } from "next/navigation";
import { ChevronDown, ChevronRight, Headset, Loader2, ShieldAlert, Wifi } from "lucide-react";
import { cn } from "@/lib/utils";
import { fetchWithWorkspace } from "@/lib/api-client";
import type { ChannelThread, RoomMessage } from "@/hooks/use-project-room-stream";

const CHANNEL_LABELS: Record<string, string> = {
  feishu: "飞书",
  whatsapp: "WhatsApp",
  wecom: "企业微信",
  telegram: "Telegram",
  discord: "Discord",
};

interface FetchedSession {
  conversationId: string;
  channel: string;
  title: string;
  humanTakeoverMode: string;
  takeoverPendingReason: string | null;
  updatedAt: string;
  messages: RoomMessage[];
}

/** 单会话视图状态（fetch 全量 + SSE 增量合并，按 conversationId 归并） */
interface SessionView {
  conversationId: string;
  channel: string;
  title: string;
  takeover: { mode: string; reason: string | null } | null;
  messages: RoomMessage[];
  thinking: ChannelThread["thinking"];
}

function mergeSessions(fetched: FetchedSession[], live: ChannelThread[]): SessionView[] {
  const byId = new Map<string, SessionView>();
  for (const s of fetched) {
    byId.set(s.conversationId, {
      conversationId: s.conversationId,
      channel: s.channel,
      title: s.title,
      takeover: s.humanTakeoverMode && s.humanTakeoverMode !== "none"
        ? { mode: s.humanTakeoverMode, reason: s.takeoverPendingReason }
        : null,
      messages: s.messages,
      thinking: null,
    });
  }
  for (const t of live) {
    const existing = byId.get(t.conversationId);
    if (!existing) {
      byId.set(t.conversationId, {
        conversationId: t.conversationId,
        channel: "im",
        title: "渠道客服会话",
        takeover: t.takeover,
        messages: t.messages,
        thinking: t.thinking,
      });
      continue;
    }
    // SSE 增量：按 messageId 合并，时间序排列，截尾与 hook 上限一致
    const seen = new Set(existing.messages.map((m) => m.messageId));
    const merged = [...existing.messages, ...t.messages.filter((m) => !seen.has(m.messageId))]
      .sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime())
      .slice(-40);
    byId.set(t.conversationId, {
      ...existing,
      messages: merged,
      takeover: t.takeover ?? existing.takeover,
      thinking: t.thinking ?? existing.thinking,
    });
  }
  return [...byId.values()].slice(0, 5);
}

export function ProjectChannelSessionsPanel({ liveThreads }: { liveThreads: ChannelThread[] }) {
  const params = useParams();
  const projectId = params?.id as string;
  const [fetched, setFetched] = useState<FetchedSession[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [collapsed, setCollapsed] = useState(false);

  useEffect(() => {
    let disposed = false;
    fetchWithWorkspace(`/api/projects/${projectId}/chat/customer-sessions`)
      .then(async (res) => {
        const json = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(json?.error || "获取客服会话失败");
        return ((json.data?.sessions ?? []) as FetchedSession[]);
      })
      .then((sessions) => {
        if (!disposed) setFetched(sessions);
      })
      .catch(() => {
        // 拉取失败不阻断（SSE 实时线程仍可用）
        if (!disposed) setFetched([]);
      })
      .finally(() => {
        if (!disposed) setLoading(false);
      });
    return () => {
      disposed = true;
    };
  }, [projectId]);

  const sessions = useMemo(
    () => mergeSessions(fetched ?? [], liveThreads),
    [fetched, liveThreads],
  );

  if (loading && fetched === null) {
    return (
      <div className="flex items-center gap-1.5 text-[10px] text-hint px-1 pb-1">
        <Loader2 className="size-3 animate-spin" /> 加载客服会话…
      </div>
    );
  }
  if (sessions.length === 0) return null;

  return (
    <div className="mx-4 md:mx-8 mt-3 rounded-xl border border-warning/25 bg-warning/5 overflow-hidden shrink-0">
      <button
        type="button"
        onClick={() => setCollapsed((c) => !c)}
        className="w-full flex items-center gap-2 px-3 py-2 text-left hover:bg-warning/5 transition-colors cursor-pointer"
      >
        {collapsed ? <ChevronRight className="size-3 text-warning" /> : <ChevronDown className="size-3 text-warning" />}
        <Headset className="size-3.5 text-warning shrink-0" />
        <span className="text-xs font-semibold text-foreground flex-1">
          外部客服（IM 渠道）<span className="text-hint font-normal">· {sessions.length} 个会话</span>
        </span>
        <Wifi className="size-3 text-success shrink-0" />
      </button>

      {!collapsed && (
        <div className="px-3 pb-3 space-y-2 max-h-[300px] overflow-y-auto scrollbar-thin">
          {sessions.map((s) => {
            const lastCustomer = [...s.messages].reverse().find((m) => m.role === "user" && !m.senderUserId && !m.senderAgentId);
            const customerName = lastCustomer?.senderName ?? "外部客户";
            const takeoverPending = s.takeover?.mode === "pending";
            const takeoverActive = s.takeover?.mode === "active";
            return (
              <div key={s.conversationId} className="rounded-lg border border-border/50 bg-card overflow-hidden">
                <div className="flex items-center gap-1.5 px-2.5 py-1.5 border-b border-border/40">
                  <span className="text-[9px] px-1.5 py-px rounded-full bg-warning/15 text-warning border border-warning/25 shrink-0">
                    {CHANNEL_LABELS[s.channel] ?? s.channel}
                  </span>
                  <span className="text-[10px] font-medium text-foreground truncate flex-1">{customerName}</span>
                  {(takeoverPending || takeoverActive) && (
                    <span className="flex items-center gap-1 text-[9px] px-1.5 py-px rounded-full bg-danger/10 text-danger border border-danger/25 shrink-0">
                      <ShieldAlert className="size-2.5" />
                      {takeoverActive ? "真人接管中" : "待接管（AI 答不上）"}
                    </span>
                  )}
                </div>
                <div className="max-h-[120px] overflow-y-auto px-2.5 py-2 space-y-1.5 scrollbar-thin">
                  {s.messages.slice(-8).map((m) => {
                    const isAgent = !!m.senderAgentId;
                    const isCustomer = m.role === "user" && !m.senderUserId && !m.senderAgentId;
                    return (
                      <div key={m.messageId} className="text-[10px] leading-relaxed">
                        <span className={cn(
                          "font-semibold mr-1",
                          isAgent ? "text-primary" : isCustomer ? "text-warning" : "text-foreground",
                        )}>
                          {m.senderName ?? (isAgent ? "智能体" : "客户")}：
                        </span>
                        <span className="text-muted-foreground break-words">{m.content.slice(0, 160)}</span>
                      </div>
                    );
                  })}
                  {s.messages.length === 0 && (
                    <p className="text-[10px] text-hint text-center py-2">暂无消息</p>
                  )}
                  {s.thinking && (
                    <p className="text-[10px] text-primary flex items-center gap-1">
                      <Loader2 className="size-2.5 animate-spin" />
                      {s.thinking.agentName} 正在回复…
                    </p>
                  )}
                </div>
              </div>
            );
          })}
          <p className="text-[9px] text-hint leading-relaxed px-1">
            外部客户消息由接待 Agent 自动应答（≤10s 出流式回应）；AI 答不上时转人工，真人在本房间发言即可直达客户。
          </p>
        </div>
      )}
    </div>
  );
}

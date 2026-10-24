"use client";

/**
 * 项目空间群聊组件（2026-10-18 M1）
 *
 * —— 真人同事 + 项目智能体 + 外部渠道客户（M3）共处的 IM 式群聊房间：
 *    多发送者气泡（头像徽标/渠道徽标）、Agent 思考指示、@提及补全、SSE 实时流。
 * —— 数据链路：GET /api/projects/[id]/chat（房间状态）+ SSE stream + POST messages。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useParams } from "next/navigation";
import { useSession } from "next-auth/react";
import { toast } from "sonner";
import { Bot, ChevronDown, CornerDownLeft, Loader2, Send, Users, Wifi, WifiOff } from "lucide-react";
import { cn } from "@/lib/utils";
import { fetchWithWorkspace } from "@/lib/api-client";
import { MarkdownRenderer } from "@/components/common/markdown-renderer";
import { useProjectRoomStream, type RoomMessage } from "@/hooks/use-project-room-stream";

interface AgentMember {
  id: string;
  name: string;
}

interface RoomState {
  conversationId: string;
  agentAutoReply: "off" | "mention" | "always";
  humanTakeoverMode: string;
  messages: RoomMessage[];
  agentMembers: AgentMember[];
}

const AUTO_REPLY_LABELS: Record<string, string> = {
  off: "Agent 静默",
  mention: "@提及时应答",
  always: "每条必答",
};

function senderLabel(m: RoomMessage): string {
  if (m.senderName) return m.senderName;
  if (m.senderAgentId) return "智能体";
  if (m.senderUserId) return "成员";
  if (m.role === "user") return "外部客户";
  return "助手";
}

export function ProjectRoomChat() {
  const params = useParams();
  const projectId = params?.id as string;
  const { data: session } = useSession();
  const currentUserId = (session?.user as { id?: string } | undefined)?.id ?? null;

  const [room, setRoom] = useState<RoomState | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  const [mentionQuery, setMentionQuery] = useState<string | null>(null);
  const [mentionIndex, setMentionIndex] = useState(0);

  const inputRef = useRef<HTMLTextAreaElement>(null);
  const scrollBottomRef = useRef<HTMLDivElement>(null);
  const [showJumpBottom, setShowJumpBottom] = useState(false);
  const scrollContainerRef = useRef<HTMLDivElement>(null);

  // ── 房间状态加载 ──
  const loadRoom = useCallback(async () => {
    try {
      const res = await fetchWithWorkspace(`/api/projects/${projectId}/chat`);
      if (!res.ok) throw new Error("加载群聊失败");
      const json = await res.json();
      setRoom(json.data);
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : "加载群聊失败");
    }
  }, [projectId]);

  useEffect(() => {
    void loadRoom();
  }, [loadRoom]);

  const stream = useProjectRoomStream(
    projectId,
    room?.conversationId ?? null,
    room?.messages ?? [],
  );

  const agentMembers = room?.agentMembers ?? [];

  // ── @提及补全 ──
  const mentionCandidates = useMemo(() => {
    if (mentionQuery === null) return [];
    const q = mentionQuery.toLowerCase();
    return agentMembers.filter((a) => a.name.toLowerCase().includes(q)).slice(0, 5);
  }, [mentionQuery, agentMembers]);

  const handleInputChange = useCallback(
    (value: string) => {
      setInput(value);
      // 检测末尾的 @提及输入中片段（@xxx 未跟空格）
      const m = /@([^\s@]*)$/.exec(value);
      setMentionQuery(m ? m[1] : null);
      setMentionIndex(0);
    },
    [],
  );

  const applyMention = useCallback(
    (agent: AgentMember) => {
      setInput((prev) => prev.replace(/@([^\s@]*)$/, `@${agent.name} `));
      setMentionQuery(null);
      inputRef.current?.focus();
    },
    [],
  );

  // ── 发送 ──
  const handleSend = useCallback(async () => {
    const content = input.trim();
    if (!content || sending || !room) return;
    setSending(true);
    try {
      const res = await fetchWithWorkspace(`/api/projects/${projectId}/chat/messages`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content, conversationId: room.conversationId }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error || "发送失败");
      setInput("");
      setMentionQuery(null);
      const msg: RoomMessage | undefined = json?.data?.message;
      if (msg) {
        // 乐观渲染（SSE 回流时按 messageId 去重）
        if (!stream.messages.some((m) => m.messageId === msg.messageId)) {
          stream.messages.push(msg);
        }
      }
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "发送失败");
    } finally {
      setSending(false);
      inputRef.current?.focus();
    }
  }, [input, sending, room, projectId, stream.messages]);

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
      if (mentionQuery !== null && mentionCandidates.length > 0) {
        if (e.key === "ArrowDown") {
          e.preventDefault();
          setMentionIndex((i) => (i + 1) % mentionCandidates.length);
          return;
        }
        if (e.key === "ArrowUp") {
          e.preventDefault();
          setMentionIndex((i) => (i - 1 + mentionCandidates.length) % mentionCandidates.length);
          return;
        }
        if (e.key === "Enter" || e.key === "Tab") {
          e.preventDefault();
          applyMention(mentionCandidates[mentionIndex]);
          return;
        }
        if (e.key === "Escape") {
          setMentionQuery(null);
          return;
        }
      }
      if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
        e.preventDefault();
        void handleSend();
      }
    },
    [mentionQuery, mentionCandidates, mentionIndex, applyMention, handleSend],
  );

  // ── 自动滚动到底部 ──
  const messages = stream.messages;
  const lastMessage = messages.at(-1);
  useEffect(() => {
    const el = scrollContainerRef.current;
    if (!el) return;
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 160;
    if (nearBottom) {
      scrollBottomRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
    } else {
      setShowJumpBottom(true);
    }
  }, [lastMessage?.messageId, lastMessage?.content, stream.thinking]);

  const scrollToBottom = useCallback(() => {
    scrollBottomRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
    setShowJumpBottom(false);
  }, []);

  // ── 应答模式切换（OWNER 可见） ──
  const handleAutoReplyChange = useCallback(
    async (mode: string) => {
      if (!room) return;
      try {
        const res = await fetchWithWorkspace(`/api/projects/${projectId}/chat`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ agentAutoReply: mode }),
        });
        const json = await res.json();
        if (!res.ok) throw new Error(json?.error || "设置失败");
        setRoom((prev) => (prev ? { ...prev, agentAutoReply: mode as RoomState["agentAutoReply"] } : prev));
        toast.success(`Agent 应答模式：${AUTO_REPLY_LABELS[mode]}`);
      } catch (e) {
        toast.error(e instanceof Error ? e.message : "设置失败");
      }
    },
    [projectId, room],
  );

  if (loadError) {
    return (
      <div className="flex-1 flex items-center justify-center p-8">
        <div className="text-center space-y-2">
          <p className="text-danger text-sm">{loadError}</p>
          <button
            onClick={() => void loadRoom()}
            className="text-xs px-3 py-1.5 rounded-lg bg-primary text-primary-foreground cursor-pointer"
          >
            重试
          </button>
        </div>
      </div>
    );
  }

  if (!room) {
    return (
      <div className="flex-1 flex items-center justify-center">
        <Loader2 className="size-5 animate-spin text-hint" />
      </div>
    );
  }

  const connectionBadge =
    stream.connection === "connected" ? (
      <span className="flex items-center gap-1 text-[10px] text-success">
        <Wifi className="size-3" /> 实时
      </span>
    ) : stream.connection === "polling" ? (
      <span className="flex items-center gap-1 text-[10px] text-warning">
        <WifiOff className="size-3" /> 轮询
      </span>
    ) : (
      <span className="flex items-center gap-1 text-[10px] text-hint">
        <Loader2 className="size-3 animate-spin" /> 连接中
      </span>
    );

  return (
    <div className="flex-1 flex flex-col min-h-0 min-w-0 bg-background">
      {/* 顶栏：房间标识 + 应答模式 */}
      <div className="shrink-0 flex items-center justify-between gap-3 px-4 py-2.5 border-b border-border/40">
        <div className="flex items-center gap-2 min-w-0">
          <Users className="size-4 text-primary shrink-0" />
          <span className="text-sm font-semibold text-foreground truncate">项目群聊</span>
          <span className="text-[10px] text-hint truncate">
            {agentMembers.length > 0 ? `${agentMembers.length} 个智能体在群` : "暂无智能体成员"}
          </span>
        </div>
        <div className="flex items-center gap-3 shrink-0">
          {connectionBadge}
          <select
            value={room.agentAutoReply}
            onChange={(e) => void handleAutoReplyChange(e.target.value)}
            className="text-[11px] bg-card border border-border/60 rounded-lg px-2 py-1 text-foreground focus:outline-none cursor-pointer"
            title="Agent 应答模式（仅群主可改）"
          >
            {Object.entries(AUTO_REPLY_LABELS).map(([v, label]) => (
              <option key={v} value={v}>
                {label}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* 消息流 */}
      <div
        ref={scrollContainerRef}
        onScroll={(e) => {
          const el = e.currentTarget;
          if (el.scrollHeight - el.scrollTop - el.clientHeight < 160) setShowJumpBottom(false);
        }}
        className="flex-1 overflow-y-auto px-4 md:px-8 py-4 space-y-3 scrollbar-thin"
      >
        {messages.length === 0 && (
          <div className="h-full flex flex-col items-center justify-center text-center gap-2 pb-10">
            <Users className="size-8 text-hint/40" />
            <p className="text-sm text-muted-foreground">项目群聊还没有消息</p>
            <p className="text-xs text-hint">
              发一条消息开场，@智能体让它参与协作
              {agentMembers.length > 0 &&
                `（试试 @${agentMembers[0].name}）`}
            </p>
          </div>
        )}

        {messages.map((m) => {
          const isMe = currentUserId && m.senderUserId === currentUserId;
          const isAgent = !!m.senderAgentId;
          const isExternal = m.role === "user" && !m.senderUserId && !m.senderAgentId;
          return (
            <div key={m.messageId} className={cn("flex flex-col", isMe ? "items-end" : "items-start")}>
              {/* 发送者徽标 */}
              <div className="flex items-center gap-1.5 mb-1 px-1">
                {isAgent && <Bot className="size-3 text-primary" />}
                <span
                  className={cn(
                    "text-[10px] font-medium",
                    isAgent ? "text-primary" : isMe ? "text-foreground/80" : isExternal ? "text-warning" : "text-muted-foreground",
                  )}
                >
                  {senderLabel(m)}
                </span>
                {isExternal && (
                  <span className="text-[9px] px-1.5 py-px rounded-full bg-warning/10 text-warning border border-warning/20">
                    外部客户
                  </span>
                )}
                <span className="text-[9px] text-hint font-mono">
                  {new Date(m.createdAt).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" })}
                </span>
              </div>
              {/* 气泡 */}
              <div
                className={cn(
                  "max-w-[85%] md:max-w-[75%] rounded-2xl px-3.5 py-2.5 text-sm leading-relaxed",
                  isMe
                    ? "bg-primary/15 text-foreground rounded-br-md border border-primary/20"
                    : isAgent
                      ? "bg-card text-foreground border border-primary/20 rounded-bl-md"
                      : isExternal
                        ? "bg-warning/5 text-foreground border border-warning/25 rounded-bl-md"
                        : "bg-accent/40 text-foreground border border-border/40 rounded-bl-md",
                )}
              >
                <MarkdownRenderer content={m.content} />
              </div>
            </div>
          );
        })}

        {/* Agent 思考指示 */}
        {stream.thinking && !stream.thinking.done && (
          <div className="flex flex-col items-start">
            <div className="flex items-center gap-1.5 mb-1 px-1">
              <Bot className="size-3 text-primary animate-pulse" />
              <span className="text-[10px] font-medium text-primary">{stream.thinking.agentName}</span>
              <span className="text-[9px] text-hint">正在思考…</span>
            </div>
            {stream.thinking.delta && (
              <div className="max-w-[75%] rounded-2xl rounded-bl-md px-3.5 py-2.5 bg-card/60 border border-primary/10 text-xs text-muted-foreground italic line-clamp-3">
                {stream.thinking.delta.slice(-160)}
              </div>
            )}
          </div>
        )}

        <div ref={scrollBottomRef} />
      </div>

      {/* 回到底部 */}
      {showJumpBottom && (
        <button
          onClick={scrollToBottom}
          className="absolute bottom-24 right-8 z-10 flex items-center gap-1 px-2.5 py-1.5 rounded-full bg-card border border-border shadow-md text-xs text-muted-foreground hover:text-foreground transition-colors cursor-pointer"
        >
          <ChevronDown className="size-3.5" />
          最新消息
        </button>
      )}

      {/* 输入区 */}
      <div className="shrink-0 px-4 md:px-8 pb-4 pt-2 relative">
        {/* @提及补全浮层 */}
        {mentionQuery !== null && mentionCandidates.length > 0 && (
          <div className="absolute bottom-full left-4 md:left-8 mb-2 w-64 rounded-xl border border-border bg-card shadow-lg overflow-hidden z-20">
            {mentionCandidates.map((a, i) => (
              <button
                key={a.id}
                onClick={() => applyMention(a)}
                onMouseEnter={() => setMentionIndex(i)}
                className={cn(
                  "w-full flex items-center gap-2 px-3 py-2 text-left text-xs transition-colors cursor-pointer",
                  i === mentionIndex ? "bg-accent text-foreground" : "text-muted-foreground hover:bg-accent/50",
                )}
              >
                <Bot className="size-3.5 text-primary shrink-0" />
                <span className="truncate">{a.name}</span>
                <span className="ml-auto text-[9px] text-hint">回车选中</span>
              </button>
            ))}
          </div>
        )}

        <div className="flex items-end gap-2 rounded-2xl border border-border bg-card px-3 py-2 focus-within:border-primary/40 transition-colors">
          <textarea
            ref={inputRef}
            value={input}
            onChange={(e) => handleInputChange(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder={`发送消息，@智能体召唤回答…`}
            rows={1}
            className="flex-1 resize-none bg-transparent text-sm text-foreground placeholder:text-hint focus:outline-none max-h-32 scrollbar-thin"
            style={{ fieldSizing: "fixed" } as React.CSSProperties}
          />
          <button
            onClick={() => void handleSend()}
            disabled={!input.trim() || sending}
            className="shrink-0 flex items-center justify-center size-8 rounded-xl bg-primary text-primary-foreground hover:bg-primary/90 disabled:opacity-40 transition-all active:scale-95 cursor-pointer"
            title="发送 (Enter)"
          >
            {sending ? <Loader2 className="size-4 animate-spin" /> : <Send className="size-4" />}
          </button>
        </div>
        <div className="flex items-center gap-1 mt-1.5 px-1 text-[9px] text-hint">
          <CornerDownLeft className="size-2.5" />
          Enter 发送 · Shift+Enter 换行 · @提及智能体
        </div>
      </div>
    </div>
  );
}

"use client";

/**
 * 聊天蜂群面板（2026-10-16 ruflo 蜂群融合 /workspace/chat）
 *
 * - ChatSwarmPanel：执行中横幅（相位进度 任务拆解/并行执行/报告生成/共识确认 + 各 Agent 并行思考卡片
 *   + 手动熔断），轮询增量回流产物到聊天流（user 即时 / assistant 打字机），结束后回调卸载
 * 复用范式：project-discussion-bar（LiveThinkingCard / reveal 合约 / 2s 轮询）
 */
import { useEffect, useRef, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Brain, Check, ChevronDown, ChevronRight, Loader2, SquareX } from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";

type SwarmMessage = {
  id: string;
  role: string;
  content: string;
  senderUserId?: string | null;
  senderAgentId?: string | null;
  senderName?: string | null;
  createdAt: string;
};

type SwarmState = {
  swarm: {
    swarmId: string;
    topic: string;
    status: string;
    phase: string;
    conversationId: string | null;
    endReason: string | null;
    agents: Array<{ id: string; name: string; model: string | null }>;
    currentThinking: Record<string, string>;
  };
  messages: SwarmMessage[];
};

const PHASE_LABELS: Record<string, string> = {
  queen: "任务拆解中",
  parallel: "智能体并行执行中",
  synthesis: "报告生成中",
  vote: "共识确认中",
  done: "已完成",
};

async function swarmFetch(url: string, init?: RequestInit): Promise<{ ok: boolean; status: number; json: any }> {
  const { fetchWithWorkspace } = await import("@/lib/api-client");
  const res = await fetchWithWorkspace(url, {
    ...init,
    headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) },
  });
  const json = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, json };
}

// ─── 执行进度面板 ────────────────────────────────────────────────────────────

export function ChatSwarmPanel({
  swarmId,
  onAppendMessages,
  onDone,
}: {
  swarmId: string;
  onAppendMessages: (msgs: Array<{ id: string; role: "user" | "assistant"; content: string; createdAt: string; senderUserId?: string | null; senderAgentId?: string | null; senderName?: string | null }>) => void;
  onDone: () => void;
}) {
  const queryClient = useQueryClient();
  const { data } = useQuery({
    queryKey: ["chat-swarm", swarmId],
    queryFn: async (): Promise<SwarmState> => {
      const { json } = await swarmFetch(`/api/swarm/${swarmId}`);
      if (!json?.data?.swarm) throw new Error(json?.error?.message || "蜂群状态获取失败");
      return json.data as SwarmState;
    },
    refetchInterval: (q) => {
      const st = q.state.data as SwarmState | undefined;
      return st?.swarm?.status === "running" ? 2000 : false;
    },
  });

  const swarm = data?.swarm;
  const running = swarm?.status === "running";
  const doneRef = useRef(false);

  // 增量回流（首次仅登记，后续 assistant 打字机 / user 即时 —— 由 onAppendMessages 分流）
  const seenRef = useRef<Set<string>>(new Set());
  const initRef = useRef(false);
  useEffect(() => {
    const msgs = data?.messages ?? [];
    if (!swarm || msgs.length === 0) return;
    if (!initRef.current) {
      for (const m of msgs) seenRef.current.add(m.id);
      initRef.current = true;
      return;
    }
    const fresh = msgs.filter((m) => !seenRef.current.has(m.id));
    if (fresh.length) {
      for (const m of fresh) seenRef.current.add(m.id);
      onAppendMessages(fresh.map((m) => ({
        id: m.id,
        role: (m.role === "user" ? "user" : "assistant") as "user" | "assistant",
        content: m.content,
        createdAt: m.createdAt,
        senderUserId: m.senderUserId,
        senderAgentId: m.senderAgentId,
        senderName: m.senderName,
      })));
    }
  }, [data?.messages, swarm, onAppendMessages]);

  // 结束回调（一次性）
  useEffect(() => {
    if (swarm && swarm.status !== "running" && !doneRef.current) {
      doneRef.current = true;
      queryClient.invalidateQueries({ queryKey: ["recent-conversations"] }).catch(() => {});
      // 留 3s 让最后一批消息回流，再卸载面板
      const t = setTimeout(onDone, 3000);
      return () => clearTimeout(t);
    }
  }, [swarm?.status, onDone, queryClient, swarm]);

  const abortMutation = useMutation({
    mutationFn: async () => {
      const { ok, json } = await swarmFetch(`/api/swarm/${swarmId}/conclude`, { method: "POST" });
      if (!ok) throw new Error(json?.error?.message || "结束失败");
    },
    onSuccess: () => toast.success("任务已结束，结果保留可复盘"),
    onError: (err: Error) => toast.error("结束失败", { description: err.message }),
  });

  if (!swarm) return null;

  const thinkingEntries = Object.entries(swarm.currentThinking ?? {});

  return (
    <div className="mx-auto w-full max-w-2xl space-y-2 pb-2">
      <div className="flex items-center gap-2 rounded-lg border border-primary/25 bg-primary/5 px-3 py-2">
        {running ? (
          <Loader2 className="size-3.5 text-primary animate-spin shrink-0" />
        ) : (
          <Check className="size-3.5 text-success shrink-0" />
        )}
        <span className="text-xs text-foreground truncate flex-1">
          <span aria-hidden>🐝</span> {running ? "多智能体协同执行中" : "多智能体协同已完成"}：{PHASE_LABELS[swarm.phase] ?? swarm.phase}
          ｜{swarm.agents.map((a) => a.name).join("、")}
        </span>
        {running && (
          <button
            type="button"
            onClick={() => {
              if (confirm("确定结束多智能体任务吗？已产出的结果将保留。")) abortMutation.mutate();
            }}
            className="flex items-center gap-1 text-[10px] px-2 py-1 rounded-lg border border-danger/30 text-danger hover:bg-danger/10 transition-colors cursor-pointer shrink-0"
          >
            <SquareX className="size-3" />
            结束任务
          </button>
        )}
      </div>

      {/* 各 Agent 并行思考卡片（可折叠；有思考内容即显示） */}
      {running && thinkingEntries.map(([agentId, text]) => {
        const agent = swarm.agents.find((a) => a.id === agentId);
        return <LiveThinkingCard key={agentId} speakerName={agent?.name ?? "智能体"} thinking={text} />;
      })}
    </div>
  );
}

/** 思考卡片（与项目讨论 LiveThinkingCard 同范式：默认展开 + 自动滚底 + 可折叠） */
function LiveThinkingCard({ speakerName, thinking }: { speakerName: string; thinking: string }) {
  const [collapsed, setCollapsed] = useState(false);
  const bodyRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = bodyRef.current;
    if (el && !collapsed) el.scrollTop = el.scrollHeight;
  }, [thinking, collapsed]);
  return (
    <div className={cn("rounded-lg border border-border/60 bg-card/70 overflow-hidden", collapsed && "border-dashed")}>
      <button
        type="button"
        onClick={() => setCollapsed((c) => !c)}
        className="w-full flex items-center gap-2 px-3 py-1.5 text-left hover:bg-accent/30 transition-colors cursor-pointer"
      >
        {collapsed ? <ChevronRight className="size-3 text-hint shrink-0" /> : <ChevronDown className="size-3 text-hint shrink-0" />}
        <Brain className="size-3 text-primary shrink-0" />
        <span className="text-[10px] text-muted-foreground font-medium flex-1 truncate">
          {speakerName} 的思考过程（实时）
          {!collapsed && <span className="animate-pulse text-primary">▍</span>}
        </span>
        {!collapsed && (
          <span className="text-[9px] text-hint shrink-0 flex items-center gap-1">
            <Loader2 className="size-2.5 animate-spin" />
            执行中
          </span>
        )}
      </button>
      {!collapsed && (
        <div ref={bodyRef} className="max-h-36 overflow-y-auto px-3 pb-2 border-t border-border/30 scrollbar-thin">
          <pre className="whitespace-pre-wrap break-words text-[10px] leading-relaxed font-mono text-muted-foreground pt-2">
            {thinking || "…"}
          </pre>
        </div>
      )}
    </div>
  );
}

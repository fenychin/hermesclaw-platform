"use client";

/**
 * 项目讨论条（2026-10-15 多 Agent 群聊讨论；同日反馈迭代）
 *
 * - ProjectDiscussionBar：讨论进行中的状态横幅（轮次进度 + 当前发言人「正在思考」流式状态
 *   + 结束讨论熔断）；发言/纪要统一在客群 Tab 讨论直播卡呈现（2026-10-29 职责重划）
 * - 实时思考卡片（2026-10-15 反馈④）：横幅下方可展开/收起的卡片条，动态滚动展示当前
 *   发言智能体的思考/草稿流（服务端 openChatStream 增量节流写 currentThinking，2s 轮询读取），
 *   消除「只有结论、中间静默」导致的卡死误解；全部发言与纪要落库可随时复盘
 */
import { useEffect, useRef, useState } from "react";
import { useParams, useRouter } from "next/navigation";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Brain, Check, ChevronDown, ChevronRight, ListChecks, Loader2, MessagesSquare, SquareX } from "lucide-react";
import { toast } from "sonner";
import { apiClient } from "@/lib/api-client";
import { cn } from "@/lib/utils";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Select, SelectTrigger, SelectValue, SelectContent, SelectList, SelectItem } from "@/components/ui/select";

type DiscussionMessage = {
  id: string;
  role: string;
  content: string;
  senderUserId?: string | null;
  senderAgentId?: string | null;
  senderName?: string | null;
  createdAt: string;
};

type DiscussionSession = {
  sessionId: string;
  topic: string;
  status: string;
  roundCount: number;
  maxRounds: number;
  participantAgentIds: string[];
  conversationId: string | null;
  startedBy: string;
  startedAt: string;
  endReason: string | null;
  currentSpeakerAgentId?: string | null;
  currentThinking?: string | null;
  participantModels?: Record<string, { provider: string; model: string }>;
};

type DiscussionState = {
  session: DiscussionSession | null;
  messages: DiscussionMessage[];
};

/** 讨论状态共享查询（启动按钮 / 横幅 / 群聊讨论直播卡共用同一 queryKey，React Query 自动去重）。
 *  2026-10-29 职责重划：导出供群聊 Tab 讨论直播卡复用——讨论过程/结果统一在群聊呈现，
 *  数据源单一（GET /discussions → 讨论会话），两个窗口零互写、内容互达。 */
export function useDiscussionState(projectId: string | undefined) {
  return useQuery({
    queryKey: ["project-discussion", projectId],
    queryFn: async (): Promise<DiscussionState> => {
      const { fetchWithWorkspace } = await import("@/lib/api-client");
      const res = await fetchWithWorkspace(`/api/projects/${projectId}/discussions`);
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json?.error?.message || json?.message || `请求失败（${res.status}）`);
      return (json.data ?? json) as DiscussionState;
    },
    enabled: !!projectId,
    // 讨论进行中 2s 快轮询（流式感），空闲 15s 慢轮询兜底
    refetchInterval: (query) => {
      const data = query.state.data as DiscussionState | undefined;
      return data?.session?.status === "running" ? 2_000 : 15_000;
    },
  });
}

/** 讨论进行中的状态横幅（含当前发言人流式状态 + 人工熔断）。
 *  2026-10-29 职责重划：不再把讨论发言合并进本 1:1 聊天流（去污染）——
 *  讨论直播与纪要统一在「群聊」Tab 讨论直播卡呈现，此处仅保留状态与跳转入口。 */
export function ProjectDiscussionBar() {
  const { id: projectId } = useParams<{ id: string }>();
  const router = useRouter();
  const queryClient = useQueryClient();

  const { data } = useDiscussionState(projectId);
  const session = data?.session ?? null;
  const running = session?.status === "running";

  // 当前发言人名字（复用项目成员查询，与成员条共享缓存）
  const { data: membersData } = useQuery({
    queryKey: ["project-members", projectId],
    queryFn: () => apiClient.getProjectMembers(projectId),
    enabled: !!projectId && running,
  });
  const currentSpeakerName = session?.currentSpeakerAgentId
    ? ((membersData?.items ?? []).find((m) => m.memberType === "AGENT" && m.agent?.id === session.currentSpeakerAgentId)?.agent?.name ?? null)
    : null;

  const concludeMutation = useMutation({
    mutationFn: (sessionId: string) => concludeDiscussion(projectId, sessionId),
    onSuccess: () => {
      toast.success("讨论已结束");
      queryClient.invalidateQueries({ queryKey: ["project-discussion", projectId] });
    },
    onError: (err: Error) => toast.error("结束失败", { description: err.message }),
  });

  // P4：行动清单转任务
  const [actionDismissed, setActionDismissed] = useState(false);
  const [actionsOpen, setActionsOpen] = useState(false);

  if (running && session) {
    return (
    <div className="mx-4 md:mx-8 mt-3 shrink-0 space-y-2">
      <div className="flex items-center gap-2 rounded-lg border border-primary/25 bg-primary/5 px-3 py-2">
        <Loader2 className="size-3.5 text-primary animate-spin shrink-0" />
        <span className="text-xs text-foreground truncate flex-1">
          讨论进行中：{session.topic}（第 {Math.min(session.roundCount + 1, session.maxRounds)}/{session.maxRounds} 轮）
          {currentSpeakerName && (
            <span className="text-primary">
              ｜{currentSpeakerName} 正在思考<span className="animate-pulse">…</span>
            </span>
          )}
        </span>
        <button
          type="button"
          onClick={() => {
            if (confirm("确定结束当前讨论吗？系统将由总结智能体生成讨论纪要。")) concludeMutation.mutate(session.sessionId);
          }}
          className="flex items-center gap-1 text-[10px] px-2 py-1 rounded-lg border border-danger/30 text-danger hover:bg-danger/10 transition-colors cursor-pointer shrink-0"
        >
          <SquareX className="size-3" />
          结束讨论
        </button>
      </div>

      {/* 2026-10-15 反馈④：实时思考卡片条（可展开/收起，动态滚动，消除「卡死/已结束」误解） */}
      {(currentSpeakerName || session.currentThinking) && (
        <LiveThinkingCard
          speakerName={currentSpeakerName ?? "总结人"}
          thinking={session.currentThinking ?? ""}
        />
      )}

      {/* 2026-10-29 职责重划：讨论过程与纪要统一在群聊 Tab 直播卡呈现 */}
      <button
        type="button"
        onClick={() => router.push(`/projects/${projectId}?tab=room`)}
        className="w-full flex items-center justify-center gap-1.5 h-7 rounded-lg border border-primary/30 text-primary text-[10px] font-medium hover:bg-primary/10 transition-colors cursor-pointer"
      >
        <MessagesSquare className="size-3" />
        前往客群观看讨论直播与纪要
      </button>
    </div>
    );
  }

  // P4（2026-10-15 ruflo 编排联动）：讨论结束 30 分钟内提供「行动清单转为项目任务」入口
  if (session && session.status !== "running" && !actionDismissed) {
    const lastMsg = (data?.messages ?? []).filter((m) => m.content.startsWith("【讨论报告】")).at(-1);
    const concludedRecently = lastMsg ? Date.now() - new Date(lastMsg.createdAt).getTime() < 30 * 60_000 : false;
    if (concludedRecently) {
      const actionItems = parseActionItems(lastMsg!.content);
      return (
        <>
        <ActionItemsDialog open={actionsOpen} onOpenChange={setActionsOpen} items={actionItems} reportMessageId={lastMsg!.id} />
        <div className="mx-4 md:mx-8 mt-3 shrink-0 flex items-center gap-2 rounded-lg border border-success/25 bg-success/5 px-3 py-2">
          <Check className="size-3.5 text-success shrink-0" />
          <span className="text-xs text-foreground truncate flex-1">
            讨论已结束：{session.topic}（{session.roundCount} 轮，报告与共识投票已存入本会话）
          </span>
          <button
            type="button"
            onClick={() => setActionsOpen(true)}
            className="flex items-center gap-1 text-[10px] px-2 py-1 rounded-lg border border-primary/30 text-primary hover:bg-primary/10 transition-colors cursor-pointer shrink-0"
          >
            <ListChecks className="size-3" />
            行动清单转为任务
          </button>
          <button
            type="button"
            onClick={() => setActionDismissed(true)}
            className="text-hint hover:text-foreground text-[10px] px-1 cursor-pointer shrink-0"
            title="收起"
          >
            ×
          </button>
        </div>
        </>
      );
    }
  }
  return null;
}

/** P4：行动清单批量转为项目任务对话框（勾选 + 标题可改，逐条 POST /api/tasks）；
 *  P2-10（2026-10-29）：补决议溯源血缘 source/relatedType/relatedId → discussion_report，
 *  任务可回溯到产生它的讨论报告原文（与群聊决议转任务的 room_message 血缘对称）；
 *  2026-10-29 职责重划：导出供群聊 Tab 讨论直播卡复用 */
export function ActionItemsDialog({
  open,
  onOpenChange,
  items,
  reportMessageId,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  items: string[];
  reportMessageId: string;
}) {
  const { id: projectId } = useParams<{ id: string }>();
  const queryClient = useQueryClient();
  const [titles, setTitles] = useState<string[]>(items);
  const [checked, setChecked] = useState<Set<number>>(new Set(items.map((_, i) => i)));
  const [created, setCreated] = useState(0);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setTitles(items);
    setChecked(new Set(items.map((_, i) => i)));
    setCreated(0);
  }, [items]);

  const createTasks = async () => {
    setBusy(true);
    try {
      const { fetchWithWorkspace } = await import("@/lib/api-client");
      let ok = 0;
      for (const i of checked) {
        const res = await fetchWithWorkspace("/api/tasks", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            title: titles[i],
            projectId,
            priority: "MEDIUM",
            source: "discussion_report",
            relatedType: "discussion_report",
            relatedId: reportMessageId,
          }),
        });
        if (res.ok) ok++;
      }
      setCreated(ok);
      toast.success(`已创建 ${ok} 条项目任务`);
      queryClient.invalidateQueries({ queryKey: ["project-tasks", projectId] });
    } catch (err) {
      toast.error("创建失败", { description: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="w-[calc(100vw-2.5rem)] max-w-[480px] sm:max-w-[480px] rounded-lg border border-border bg-popover p-5 select-none">
        <DialogHeader className="mb-2">
          <DialogTitle className="text-foreground text-sm font-semibold flex items-center gap-1.5">
            <ListChecks className="size-4 text-primary" />
            行动清单转为项目任务
          </DialogTitle>
          <DialogDescription className="text-muted-foreground text-xs mt-1">
            勾选要执行的行动项（标题可改），确认后批量创建到本项目任务看板。
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-1.5 max-h-[280px] overflow-y-auto pr-1 mb-3">
          {items.length === 0 ? (
            <p className="text-[11px] text-hint text-center py-6">本报告未解析到结构化行动项，请在会话中手动查看。</p>
          ) : (
            titles.map((t, i) => (
              <div key={i} className="flex items-center gap-2 rounded-lg border border-border/40 bg-card px-2.5 py-1.5">
                <input
                  type="checkbox"
                  checked={checked.has(i)}
                  onChange={(e) => {
                    const next = new Set(checked);
                    if (e.target.checked) next.add(i); else next.delete(i);
                    setChecked(next);
                  }}
                  className="shrink-0 cursor-pointer"
                />
                <input
                  value={t}
                  onChange={(e) => setTitles((prev) => prev.map((x, j) => (j === i ? e.target.value : x)))}
                  className="flex-1 min-w-0 bg-transparent text-xs text-foreground outline-none"
                />
              </div>
            ))
          )}
        </div>
        <div className="flex justify-end gap-2">
          <Button size="xs" variant="ghost" onClick={() => onOpenChange(false)} className="h-8 px-3 text-xs rounded-lg">
            {created > 0 ? "关闭" : "取消"}
          </Button>
          <Button
            size="xs"
            disabled={checked.size === 0 || busy || created > 0}
            onClick={createTasks}
            className="h-8 px-4 text-xs rounded-lg bg-primary text-primary-foreground"
          >
            {busy ? "创建中..." : created > 0 ? `已创建 ${created} 条` : `创建所选 ${checked.size} 条任务`}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** 从报告文本解析「下一步行动计划」分节的行动条目（宽松解析，前端可编辑兜底） */
export function parseActionItems(report: string): string[] {
  const idx = report.search(/下一步行动计划/);
  if (idx < 0) return [];
  const section = report.slice(idx);
  const endIdx = section.search(/\n(结语|【|#\s)|—{3,}/);
  const body = endIdx > 0 ? section.slice(0, endIdx) : section;
  const items: string[] = [];
  for (const line of body.split("\n")) {
    const m = line.match(/^\s*\d+\s*[.、）)]\s*(.+)$/);
    if (!m) continue;
    const text = m[1].replace(/\*\*/g, "").trim();
    if (text.length >= 4 && text.length <= 200) items.push(text);
  }
  return items.slice(0, 8);
}

/** 实时思考卡片：默认展开、正文自动滚动到底；可收起只留标题条 */
function LiveThinkingCard({ speakerName, thinking }: { speakerName: string; thinking: string }) {
  const [collapsed, setCollapsed] = useState(false);
  const bodyRef = useRef<HTMLDivElement>(null);
  const lastSpeakerRef = useRef(speakerName);

  // 换发言人时自动展开（新思考新卡片）
  useEffect(() => {
    if (lastSpeakerRef.current !== speakerName) {
      lastSpeakerRef.current = speakerName;
      setCollapsed(false);
    }
  }, [speakerName]);

  // 内容增长时自动滚动到底部（动态滚动效果）
  useEffect(() => {
    const el = bodyRef.current;
    if (el && !collapsed) el.scrollTop = el.scrollHeight;
  }, [thinking, collapsed]);

  return (
    <div
      className={cn(
        "rounded-lg border border-border/60 bg-card/70 overflow-hidden",
        collapsed && "border-dashed",
      )}
    >
      <button
        type="button"
        onClick={() => setCollapsed((c) => !c)}
        className="w-full flex items-center gap-2 px-3 py-1.5 text-left hover:bg-accent/30 transition-colors cursor-pointer"
      >
        {collapsed ? (
          <ChevronRight className="size-3 text-hint shrink-0" />
        ) : (
          <ChevronDown className="size-3 text-hint shrink-0" />
        )}
        <Brain className="size-3 text-primary shrink-0" />
        <span className="text-[10px] text-muted-foreground font-medium flex-1 truncate">
          {speakerName} 的思考过程（实时）
          {!collapsed && <span className="animate-pulse text-primary">▍</span>}
        </span>
        {!collapsed && (
          <span className="text-[9px] text-hint shrink-0 flex items-center gap-1">
            <Loader2 className="size-2.5 animate-spin" />
            生成中
          </span>
        )}
      </button>
      {!collapsed && (
        <div
          ref={bodyRef}
          className="max-h-44 overflow-y-auto px-3 pb-2 border-t border-border/30 scrollbar-thin"
        >
          {thinking ? (
            <pre className="whitespace-pre-wrap break-words text-[10px] leading-relaxed font-mono text-muted-foreground pt-2">
              {thinking}
            </pre>
          ) : (
            <div className="py-3 text-[10px] text-hint flex items-center gap-1.5">
              <Loader2 className="size-3 animate-spin" />
              正在连接模型，等待思考流…
            </div>
          )}
        </div>
      )}
    </div>
  );
}

async function concludeDiscussion(projectId: string, sessionId: string): Promise<unknown> {
  const { fetchWithWorkspace } = await import("@/lib/api-client");
  const res = await fetchWithWorkspace(`/api/projects/${projectId}/discussions/${sessionId}/conclude`, { method: "POST" });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json?.error?.message || json?.message || `请求失败（${res.status}）`);
  return json.data ?? json;
}

/**
 * 2026-10-18 M2：讨论真人插话输入框
 * —— 讨论进行中显示；发送后写入讨论会话，2s 轮询回流渲染（user 消息即时显示），
 *    下一个发言智能体自动读到插话并回应（服务端 interjectDiscussionMessage 契约）。
 * 2026-10-29 职责重划：插话入口随讨论直播迁至群聊 Tab 讨论直播卡（导出复用）。
 */
export function InterjectionInput({ projectId, sessionId }: { projectId: string; sessionId: string }) {
  const [content, setContent] = useState("");
  const [sending, setSending] = useState(false);

  const handleSend = async () => {
    const text = content.trim();
    if (!text || sending) return;
    setSending(true);
    try {
      const { fetchWithWorkspace } = await import("@/lib/api-client");
      const res = await fetchWithWorkspace(`/api/projects/${projectId}/discussions/${sessionId}/messages`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content: text }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json?.error?.message || json?.message || "插话失败");
      setContent("");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "插话失败");
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="flex items-center gap-2 rounded-lg border border-border/50 bg-card/60 px-3 py-1.5">
      <span className="text-[10px] text-hint shrink-0">插话</span>
      <input
        value={content}
        onChange={(e) => setContent(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.nativeEvent.isComposing) void handleSend();
        }}
        placeholder="向讨论中的智能体补充信息、纠正方向或提出追问…"
        className="flex-1 bg-transparent text-xs text-foreground placeholder:text-hint/70 focus:outline-none"
      />
      <button
        type="button"
        onClick={() => void handleSend()}
        disabled={!content.trim() || sending}
        className="text-[10px] px-2 py-0.5 rounded-md bg-primary/10 text-primary hover:bg-primary/20 disabled:opacity-40 transition-colors cursor-pointer shrink-0"
      >
        {sending ? "发送中…" : "发送"}
      </button>
    </div>
  );
}

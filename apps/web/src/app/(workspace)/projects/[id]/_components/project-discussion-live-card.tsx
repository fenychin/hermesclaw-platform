"use client";

/**
 * 群聊讨论直播卡（2026-10-29 职责重划）
 *
 * 分工界定（与「聊天」Tab 的关系）：
 * - 群聊 Tab（本组件）：讨论过程直播（逐轮发言）+ 真人插话 + 熔断结束 + 结束后纪要报告
 *   + 行动清单转任务 —— 讨论的"过程与结果"主场；
 * - 聊天 Tab：仅发起入口 / 状态横幅 / 跳转链接，1:1 对话流不再混入讨论消息（去污染）。
 *
 * 数据零污染：讨论发言始终落在讨论会话（GET /discussions 单一数据源，与聊天横幅共用
 * 同一 queryKey 双端去重）；本卡片不向房间消息表写任何数据，房间消息与讨论数据互不污染。
 * 互通：聊天侧最新讨论决议仍注入 1:1 聊天上下文（历史决议）；房间侧本卡片直接呈现全文。
 */
import { useEffect, useRef, useState } from "react";
import { useParams } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { ListChecks, Loader2, MessagesSquare, SquareX, Users } from "lucide-react";
import { cn } from "@/lib/utils";
import { MarkdownRenderer } from "@/components/common/markdown-renderer";
import {
  ActionItemsDialog,
  InterjectionInput,
  parseActionItems,
  useDiscussionState,
} from "./project-discussion-bar";

export function ProjectDiscussionLiveCard() {
  const params = useParams();
  const projectId = params?.id as string;
  const queryClient = useQueryClient();

  const { data } = useDiscussionState(projectId);
  const session = data?.session ?? null;
  const messages = data?.messages ?? [];
  const running = session?.status === "running";

  const [concluding, setConcluding] = useState(false);
  const [actionsOpen, setActionsOpen] = useState(false);
  const [dismissedReportIds, setDismissedReportIds] = useState<Set<string>>(new Set());
  const scrollRef = useRef<HTMLDivElement>(null);

  const lastReport = [...messages].reverse().find((m) => m.content.startsWith("【讨论报告】"));

  // 运行中自动滚到最新发言
  const turnsSignature = messages.map((m) => m.id).join(",");
  useEffect(() => {
    if (running && scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
  }, [turnsSignature, running]);

  const handleConclude = async () => {
    if (!session || concluding) return;
    if (!confirm("确定结束当前讨论吗？系统将由总结智能体生成讨论纪要。")) return;
    setConcluding(true);
    try {
      const { fetchWithWorkspace } = await import("@/lib/api-client");
      const res = await fetchWithWorkspace(
        `/api/projects/${projectId}/discussions/${session.sessionId}/conclude`,
        { method: "POST" },
      );
      if (!res.ok) throw new Error("结束讨论失败");
      queryClient.invalidateQueries({ queryKey: ["project-discussion", projectId] });
    } catch (e) {
      alert(e instanceof Error ? e.message : "结束讨论失败");
    } finally {
      setConcluding(false);
    }
  };

  if (!session) return null;

  // ── 讨论进行中：过程直播卡 ──
  if (running) {
    return (
      <div className="mx-4 md:mx-8 mt-3 rounded-xl border border-primary/25 bg-primary/5 overflow-hidden shrink-0">
        <div className="flex items-center gap-2 px-3 py-2 border-b border-primary/15">
          <Loader2 className="size-3.5 text-primary animate-spin shrink-0" />
          <span className="text-xs font-semibold text-foreground truncate flex-1">
            多智能体讨论直播：{session.topic}
            <span className="text-hint font-normal">（第 {Math.min(session.roundCount + 1, session.maxRounds)}/{session.maxRounds} 轮）</span>
          </span>
          <button
            type="button"
            onClick={() => void handleConclude()}
            disabled={concluding}
            className="flex items-center gap-1 text-[10px] px-2 py-1 rounded-lg border border-danger/30 text-danger hover:bg-danger/10 transition-colors cursor-pointer shrink-0"
          >
            <SquareX className="size-3" />
            结束讨论
          </button>
        </div>
        {/* 发言流（讨论会话数据，2s 轮询近实时；不写入房间消息表） */}
        <div ref={scrollRef} className="max-h-[280px] overflow-y-auto px-3 py-2 space-y-2 scrollbar-thin">
          {messages.map((m) => (
            <div key={m.id} className="text-xs leading-relaxed">
              <span className={cn("font-semibold mr-1.5", m.senderAgentId ? "text-primary" : "text-foreground")}>
                {m.senderName ?? "成员"}：
              </span>
              <span className="text-muted-foreground whitespace-pre-wrap break-words">{m.content}</span>
            </div>
          ))}
          {messages.length === 0 && (
            <p className="text-[11px] text-hint py-3 text-center">等待智能体入场发言…</p>
          )}
        </div>
        {/* 真人插话（M2 契约）：进入下一个发言智能体的上下文 */}
        <div className="border-t border-primary/15">
          <InterjectionInput projectId={projectId} sessionId={session.sessionId} />
        </div>
      </div>
    );
  }

  // ── 讨论已结束：纪要报告卡（同一会话结束后仍可回看）──
  const reportDismissed = lastReport ? dismissedReportIds.has(lastReport.id) : true;
  if (lastReport && !reportDismissed) {
    const actionItems = parseActionItems(lastReport.content);
    return (
      <>
        <ActionItemsDialog
          open={actionsOpen}
          onOpenChange={setActionsOpen}
          items={actionItems}
          reportMessageId={lastReport.id}
        />
        <div className="mx-4 md:mx-8 mt-3 rounded-xl border border-success/25 bg-success/5 overflow-hidden shrink-0">
          <div className="flex items-center gap-2 px-3 py-2 border-b border-success/15">
            <Users className="size-3.5 text-success shrink-0" />
            <span className="text-xs font-semibold text-foreground truncate flex-1">
              讨论纪要：{session.topic}（{session.roundCount} 轮 · {session.endReason ?? "已收敛"}）
            </span>
            {actionItems.length > 0 && (
              <button
                type="button"
                onClick={() => setActionsOpen(true)}
                className="flex items-center gap-1 text-[10px] px-2 py-1 rounded-lg border border-primary/30 text-primary hover:bg-primary/10 transition-colors cursor-pointer shrink-0"
              >
                <ListChecks className="size-3" />
                行动清单转为任务
              </button>
            )}
            <button
              type="button"
              onClick={() => setDismissedReportIds((prev) => new Set(prev).add(lastReport.id))}
              className="text-hint hover:text-foreground text-[10px] px-1 cursor-pointer shrink-0"
              title="收起纪要"
            >
              ×
            </button>
          </div>
          <div className="max-h-[320px] overflow-y-auto px-4 py-3 text-sm scrollbar-thin">
            <MarkdownRenderer content={lastReport.content} />
          </div>
        </div>
      </>
    );
  }

  // 讨论已结束且纪要已收起：仅显示一条极简状态（提示讨论存在，不占空间）
  if (lastReport) {
    return (
      <div className="mx-4 md:mx-8 mt-3 shrink-0">
        <button
          type="button"
          onClick={() => setDismissedReportIds((prev) => {
            const next = new Set(prev);
            next.delete(lastReport.id);
            return next;
          })}
          className="flex items-center gap-1.5 text-[10px] text-hint hover:text-foreground transition-colors cursor-pointer"
        >
          <MessagesSquare className="size-3" />
          本项目已完成一场讨论：{session.topic}（点击展开纪要）
        </button>
      </div>
    );
  }

  return null;
}

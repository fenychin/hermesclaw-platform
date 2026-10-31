"use client";

/**
 * 客服历史会话归档库抽屉（2026-10-29 第二层）
 *
 * 全量客服会话列表：分页 + 客户名/渠道/生命周期筛选，点击展开完整对话记录，
 * 支持标记结案（第三层生命周期）。侧栏 5 个快捷位之外的会话都在这里。
 */
import { useState } from "react";
import { useParams } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, ChevronDown, ChevronRight, Loader2, Search } from "lucide-react";
import { cn } from "@/lib/utils";
import { toast } from "sonner";
import { fetchWithWorkspace } from "@/lib/api-client";
import { Sheet, SheetContent } from "@/components/ui/sheet";
import { Select, SelectTrigger, SelectValue, SelectContent, SelectList, SelectItem } from "@/components/ui/select";

const PAGE_SIZE = 10;

const CHANNEL_LABELS: Record<string, string> = {
  feishu: "飞书",
  whatsapp: "WhatsApp",
  wecom: "企业微信",
  telegram: "Telegram",
  discord: "Discord",
};

interface CsSession {
  conversationId: string;
  channel: string;
  title: string;
  humanTakeoverMode: string;
  csStatus: string;
  csClosedAt: string | null;
  updatedAt: string;
  messages: Array<{ messageId: string; role: string; content: string; senderName: string | null; createdAt: string }>;
}

export function CsHistoryDrawer({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const params = useParams();
  const projectId = params?.id as string;
  const queryClient = useQueryClient();
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState("");
  const [searchInput, setSearchInput] = useState("");
  const [channel, setChannel] = useState("all");
  const [status, setStatus] = useState("all");
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [closingId, setClosingId] = useState<string | null>(null);

  const { data, isLoading } = useQuery({
    queryKey: ["cs-archive", projectId, page, search, channel, status],
    queryFn: async () => {
      const qs = new URLSearchParams({
        projectId, page: String(page), pageSize: String(PAGE_SIZE),
        messagesLimit: "100", status, ...(channel !== "all" ? { channel } : {}), ...(search ? { search } : {}),
      });
      const res = await fetchWithWorkspace(`/api/projects/${projectId}/chat/customer-sessions?${qs.toString()}`);
      if (!res.ok) throw new Error("获取归档会话失败");
      const json = await res.json();
      return (json.data ?? json) as { sessions: CsSession[]; total: number };
    },
    enabled: open && !!projectId,
  });

  const sessions = data?.sessions ?? [];
  const total = data?.total ?? 0;
  const totalPages = Math.max(Math.ceil(total / PAGE_SIZE), 1);

  const closeSession = async (conversationId: string) => {
    if (!confirm("确定标记该会话为已结案吗？结案后移出活跃列表（客户新消息会自动复开）。")) return;
    setClosingId(conversationId);
    try {
      const res = await fetchWithWorkspace(`/api/projects/${projectId}/chat/customer-sessions/${conversationId}/close`, { method: "POST" });
      if (!res.ok) throw new Error("结案失败");
      toast.success("已标记结案");
      queryClient.invalidateQueries({ queryKey: ["cs-archive", projectId] });
      queryClient.invalidateQueries({ queryKey: ["cs-history-sessions", projectId] });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "结案失败");
    } finally {
      setClosingId(null);
    }
  };

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="w-[calc(100vw-2rem)] sm:max-w-[520px] overflow-y-auto p-5">
        <div className="flex items-center gap-2 mb-3">
          <Search className="size-4 text-primary" />
          <h3 className="text-sm font-semibold text-foreground flex-1">客群历史会话归档库</h3>
          <span className="text-[10px] text-hint">共 {total} 个会话</span>
        </div>

        {/* 筛选行 */}
        <div className="flex flex-wrap items-center gap-2 mb-3">
          <div className="flex items-center gap-1 flex-1 min-w-[160px]">
            <input
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") { setSearch(searchInput.trim()); setPage(1); }
              }}
              onBlur={() => { if (searchInput.trim() !== search) { setSearch(searchInput.trim()); setPage(1); } }}
              placeholder="按客户名搜索…"
              className="flex-1 min-w-0 h-8 rounded-lg border border-border bg-card px-2 text-xs text-foreground outline-none focus:border-primary"
            />
          </div>
          <Select value={channel} onValueChange={(v) => { if (v) { setChannel(v); setPage(1); } }}>
            <SelectTrigger className="w-[110px] h-8 text-xs"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectList>
                <SelectItem value="all" className="text-xs">全部渠道</SelectItem>
                {["feishu", "whatsapp", "wecom", "telegram", "discord"].map((c) => (
                  <SelectItem key={c} value={c} className="text-xs">{CHANNEL_LABELS[c]}</SelectItem>
                ))}
              </SelectList>
            </SelectContent>
          </Select>
          <Select value={status} onValueChange={(v) => { if (v) { setStatus(v); setPage(1); } }}>
            <SelectTrigger className="w-[104px] h-8 text-xs"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectList>
                <SelectItem value="all" className="text-xs">全部状态</SelectItem>
                <SelectItem value="active" className="text-xs">进行中</SelectItem>
                <SelectItem value="closed" className="text-xs">已结案</SelectItem>
              </SelectList>
            </SelectContent>
          </Select>
        </div>

        {/* 会话列表 */}
        {isLoading ? (
          <div className="flex items-center justify-center py-16"><Loader2 className="size-5 animate-spin text-hint" /></div>
        ) : sessions.length === 0 ? (
          <p className="text-xs text-hint text-center py-16">没有符合条件的会话</p>
        ) : (
          <div className="space-y-2">
            {sessions.map((s) => {
              const expanded = expandedId === s.conversationId;
              const customer = s.messages.find((m) => m.senderName)?.senderName ?? "外部客户";
              const closed = s.csStatus === "closed";
              return (
                <div key={s.conversationId} className="rounded-lg border border-border/50 bg-card overflow-hidden">
                  <button
                    type="button"
                    onClick={() => setExpandedId(expanded ? null : s.conversationId)}
                    className={cn("w-full flex items-center gap-2 px-3 py-2 text-left transition-colors cursor-pointer", expanded ? "bg-primary/5" : "hover:bg-accent/30")}
                  >
                    {expanded ? <ChevronDown className="size-3 text-hint shrink-0" /> : <ChevronRight className="size-3 text-hint shrink-0" />}
                    <div className="min-w-0 flex-1">
                      <div className="text-xs font-medium text-foreground truncate">{customer}</div>
                      <div className="text-[10px] text-hint">{CHANNEL_LABELS[s.channel] ?? s.channel} · {new Date(s.updatedAt).toLocaleString("zh-CN")}</div>
                    </div>
                    {closed ? (
                      <span className="text-[9px] px-1.5 py-px rounded-full bg-success/10 text-success border border-success/25 shrink-0">已结案</span>
                    ) : s.humanTakeoverMode === "pending" ? (
                      <span className="text-[9px] px-1.5 py-px rounded-full bg-danger/10 text-danger border border-danger/25 shrink-0">待接管</span>
                    ) : null}
                  </button>
                  {expanded && (
                    <div className="px-3 pb-3 pt-1 border-t border-border/30 space-y-1.5">
                      {s.messages.map((m) => {
                        const isAgent = m.role === "assistant";
                        return (
                          <div key={m.messageId} className="text-[10px] leading-relaxed">
                            <span className={cn("font-semibold mr-1", isAgent ? "text-primary" : "text-warning")}>
                              {m.senderName ?? (isAgent ? "智能体" : "客户")}：
                            </span>
                            <span className="text-muted-foreground break-words">{m.content.slice(0, 200)}</span>
                          </div>
                        );
                      })}
                      {s.messages.length === 0 && <p className="text-[10px] text-hint">暂无消息</p>}
                      {!closed && (
                        <button
                          type="button"
                          disabled={closingId === s.conversationId}
                          onClick={() => void closeSession(s.conversationId)}
                          className="flex items-center gap-1 text-[10px] px-2 py-1 rounded-lg border border-success/30 text-success hover:bg-success/10 transition-colors cursor-pointer disabled:opacity-40"
                        >
                          {closingId === s.conversationId ? <Loader2 className="size-3 animate-spin" /> : <CheckCircle2 className="size-3" />}
                          标记结案
                        </button>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}

        {/* 分页 */}
        {totalPages > 1 && (
          <div className="flex items-center justify-center gap-2 pt-3">
            <button type="button" disabled={page <= 1} onClick={() => setPage((p) => p - 1)} className="text-xs px-3 py-1 rounded-lg border border-border disabled:opacity-40 cursor-pointer">上一页</button>
            <span className="text-xs text-hint">{page} / {totalPages}</span>
            <button type="button" disabled={page >= totalPages} onClick={() => setPage((p) => p + 1)} className="text-xs px-3 py-1 rounded-lg border border-border disabled:opacity-40 cursor-pointer">下一页</button>
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}

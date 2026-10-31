"use client";

/**
 * 知识中心「客服数据」视图（2026-10-29）
 *
 * 项目级对外智能客服的沉淀语料列表：以客户单个提问为节点的交互记录
 * （来源 CsInteractionRecord 存档表）。同一批问答同时沉淀为项目记忆体
 * （source=cs.dialog），供群聊/聊天 Agent 跨会话召回。
 */
import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Headset, Loader2, ShieldAlert } from "lucide-react";
import { cn } from "@/lib/utils";
import { apiClient, fetchWithWorkspace } from "@/lib/api-client";
import { Select, SelectTrigger, SelectValue, SelectContent, SelectList, SelectItem } from "@/components/ui/select";

interface CsRecord {
  id: string;
  channel: string;
  customerName: string | null;
  customerMessage: string;
  routedAgentName: string | null;
  routerDecision: string | null;
  replyExcerpt: string | null;
  satisfactionVerdict: string | null;
  escalatedToHuman: boolean;
  escalationCount: number;
  createdAt: string;
}

const VERDICT_LABELS: Record<string, string> = {
  satisfied: "满意",
  new_question: "新问题",
  dissatisfied: "不满意",
  escalated: "已转人工",
  pending: "待判定",
};

const CHANNEL_LABELS: Record<string, string> = {
  feishu: "飞书",
  whatsapp: "WhatsApp",
  wecom: "企业微信",
  telegram: "Telegram",
  discord: "Discord",
};

interface ProjectOption { id: string; name: string }

export function CsDataView() {
  const [projectId, setProjectId] = useState<string>("");
  const [page, setPage] = useState(1);

  const { data: projectsData } = useQuery({
    queryKey: ["cs-projects"],
    queryFn: () => apiClient.getProjects({ page: 1, limit: 100 }),
  });
  const projects = (projectsData?.projects ?? []) as Array<{ id: string; name: string }>;
  const activeProjectId = projectId || projects[0]?.id || "";

  const { data, isLoading } = useQuery({
    queryKey: ["cs-records", activeProjectId, page],
    queryFn: async () => {
      const qs = new URLSearchParams({ projectId: activeProjectId, page: String(page), limit: "50" });
      const res = await fetchWithWorkspace(`/api/knowledge/cs-records?${qs.toString()}`);
      if (!res.ok) throw new Error("获取客服数据失败");
      const json = await res.json();
      return json.data ?? json;
    },
    enabled: !!activeProjectId,
  });

  const records = (data?.records ?? []) as CsRecord[];
  const stats = (data?.stats ?? {}) as Record<string, number>;
  const total = (data?.total ?? 0) as number;
  const totalPages = Math.max(Math.ceil(total / 50), 1);

  const verdictBadge = useMemo(
    () => (v: string | null) =>
      v === "dissatisfied" || v === "escalated"
        ? "bg-danger/10 text-danger border-danger/25"
        : v === "satisfied"
          ? "bg-success/10 text-success border-success/25"
          : "bg-accent text-muted-foreground border-border/60",
    [],
  );

  return (
    <div className="space-y-3">
      {/* 项目选择 + 统计 */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex items-center gap-1.5 mr-2">
          <Headset className="size-4 text-primary" />
          <span className="text-xs font-semibold text-foreground">项目客服会话数据</span>
        </div>
        <Select value={activeProjectId || null} onValueChange={(v) => { if (v) { setProjectId(v); setPage(1); } }}>
          <SelectTrigger className="w-[200px] h-8 text-xs">
            <SelectValue placeholder="选择项目…" />
          </SelectTrigger>
          <SelectContent>
            <SelectList>
              {projects.map((p) => (
                <SelectItem key={p.id} value={p.id} className="text-xs">{p.name}</SelectItem>
              ))}
            </SelectList>
          </SelectContent>
        </Select>
        <span className="text-[10px] text-hint">共 {total} 轮问答</span>
        {(["satisfied", "new_question", "dissatisfied", "escalated"] as const).map((k) =>
          stats[k] ? (
            <span key={k} className={cn("text-[10px] px-2 py-0.5 rounded-full border", verdictBadge(k))}>
              {VERDICT_LABELS[k]} {stats[k]}
            </span>
          ) : null,
        )}
        {stats.escalated || stats.dissatisfied ? (
          <span className="text-[10px] text-danger flex items-center gap-1">
            <ShieldAlert className="size-3" /> 转人工事件已进入学习信号
          </span>
        ) : null}
      </div>

      {/* 记录列表 */}
      {isLoading ? (
        <div className="flex items-center justify-center py-16"><Loader2 className="size-5 animate-spin text-hint" /></div>
      ) : records.length === 0 ? (
        <div className="rounded-lg border border-dashed border-border/50 py-16 text-center">
          <Headset className="size-8 text-hint/40 mx-auto mb-2" />
          <p className="text-xs text-muted-foreground">该项目暂无客服会话数据</p>
          <p className="text-[10px] text-hint mt-1">绑定 IM 渠道后，客户每轮问答将以提问为节点自动沉淀至此</p>
        </div>
      ) : (
        <div className="space-y-2">
          {records.map((r) => (
            <div key={r.id} className="rounded-lg border border-border/50 bg-card p-3 space-y-1.5">
              <div className="flex items-center gap-2 text-[10px] text-hint">
                <span className="px-1.5 py-px rounded-full bg-accent border border-border/60">
                  {CHANNEL_LABELS[r.channel] ?? r.channel}
                </span>
                <span>{r.customerName ?? "客户"}</span>
                <span>{new Date(r.createdAt).toLocaleString("zh-CN")}</span>
                <span className={cn("px-1.5 py-px rounded-full border", verdictBadge(r.satisfactionVerdict))}>
                  {VERDICT_LABELS[r.satisfactionVerdict ?? "pending"] ?? "-"}
                </span>
                {r.escalatedToHuman && (
                  <span className="px-1.5 py-px rounded-full bg-danger/10 text-danger border border-danger/25 flex items-center gap-0.5">
                    <ShieldAlert className="size-2.5" /> 转人工
                  </span>
                )}
                <span className="ml-auto">应答：{r.routedAgentName ?? "-"}</span>
              </div>
              <p className="text-xs text-foreground leading-relaxed break-words">
                <span className="text-hint">问：</span>{r.customerMessage}
              </p>
              {r.replyExcerpt && (
                <p className="text-[11px] text-muted-foreground leading-relaxed break-words line-clamp-3">
                  <span className="text-hint">答：</span>{r.replyExcerpt}
                </p>
              )}
            </div>
          ))}
        </div>
      )}

      {/* 分页 */}
      {totalPages > 1 && (
        <div className="flex items-center justify-center gap-2 pt-1">
          <button
            type="button"
            disabled={page <= 1}
            onClick={() => setPage((p) => p - 1)}
            className="text-xs px-3 py-1 rounded-lg border border-border disabled:opacity-40 cursor-pointer"
          >
            上一页
          </button>
          <span className="text-xs text-hint">{page} / {totalPages}</span>
          <button
            type="button"
            disabled={page >= totalPages}
            onClick={() => setPage((p) => p + 1)}
            className="text-xs px-3 py-1 rounded-lg border border-border disabled:opacity-40 cursor-pointer"
          >
            下一页
          </button>
        </div>
      )}
    </div>
  );
}

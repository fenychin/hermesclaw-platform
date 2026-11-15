"use client";

import { useState, useCallback, useEffect } from "react";
import { Inbox, Loader2, Filter, RefreshCw, ChevronLeft, ChevronRight, Bot } from "lucide-react";
import { PageTransition } from "@/components/common/PageTransition";
import { PageHeader } from "@/components/common/page-header";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { fetchWithWorkspace } from "@/lib/api-client";

interface FeedbackItem {
  feedbackId: string;
  userId: string;
  userName: string;
  userEmail: string;
  intent: string;
  rawContent: string;
  clarifiedContent: string;
  status: string;
  /** 来源：user（用户手动）| config_doctor（配置医生自动回流） */
  source?: string;
  createdAt: string;
  updatedAt: string;
}

interface FeedbackListResponse {
  items: FeedbackItem[];
  total: number;
}

const INTENT_LABELS: Record<string, { label: string; color: string }> = {
  bug: { label: "问题报告", color: "bg-destructive/10 text-destructive border-destructive/20" },
  feature: { label: "功能建议", color: "bg-info/10 text-info border-info/20" },
  question: { label: "使用疑问", color: "bg-warning/10 text-warning border-warning/20" },
  complaint: { label: "体验反馈", color: "bg-warning/10 text-warning border-warning/20" },
  other: { label: "待分类", color: "bg-muted/50 text-muted-foreground border-border/40" },
};

const STATUS_LABELS: Record<string, { label: string; color: string }> = {
  new: { label: "待处理", color: "bg-info/10 text-info" },
  reviewed: { label: "已查看", color: "bg-muted/50 text-muted-foreground" },
  resolved: { label: "已处理", color: "bg-success/10 text-success" },
};

const PAGE_SIZE = 20;

export default function FeedbackAdminClient() {
  const [data, setData] = useState<FeedbackListResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [intentFilter, setIntentFilter] = useState("all");
  // PR-2：来源筛选（用户手动 / 配置医生自动回流）
  const [sourceFilter, setSourceFilter] = useState("all");
  const [page, setPage] = useState(0);

  const fetchData = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const params = new URLSearchParams({
        limit: String(PAGE_SIZE),
        offset: String(page * PAGE_SIZE),
      });
      if (statusFilter !== "all") params.set("status", statusFilter);
      if (intentFilter !== "all") params.set("intent", intentFilter);
      if (sourceFilter !== "all") params.set("source", sourceFilter);

      const res = await fetchWithWorkspace(`/api/feedback?${params}`);
      const json = await res.json();
      if (!json.success) throw new Error(json.error || json.message || "查询失败");
      setData(json.data);
    } catch (err) {
      setError(err instanceof Error ? err.message : "查询失败");
    } finally {
      setLoading(false);
    }
  }, [statusFilter, intentFilter, sourceFilter, page]);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  const handleStatusUpdate = useCallback(
    async (feedbackId: string, status: string) => {
      try {
        const res = await fetchWithWorkspace("/api/feedback", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ feedbackId, status }),
        });
        const json = await res.json();
        if (!json.success) throw new Error(json.error || "更新失败");
        fetchData();
      } catch (err) {
        setError(err instanceof Error ? err.message : "更新失败");
      }
    },
    [fetchData],
  );

  const totalPages = data ? Math.ceil(data.total / PAGE_SIZE) : 0;

  return (
    <PageTransition>
      <div className="w-full max-w-7xl mx-auto py-6 px-6 space-y-6">
        <PageHeader
          title="用户反馈"
          description="查看用户通过侧边栏提交的意见反馈，含 LLM 识别的意图与澄清内容。"
          actions={
            <Button variant="outline" size="sm" onClick={fetchData} disabled={loading}>
              <RefreshCw className={cn("size-3.5", loading && "animate-spin")} />
              刷新
            </Button>
          }
        />

        {/* 筛选器 */}
        <div className="flex items-center gap-3 flex-wrap">
          <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <Filter className="size-3.5" />
            筛选：
          </div>

          {/* 状态筛选 */}
          <div className="flex items-center gap-1">
            {[
              { value: "all", label: "全部" },
              { value: "new", label: "待处理" },
              { value: "reviewed", label: "已查看" },
              { value: "resolved", label: "已处理" },
            ].map((opt) => (
              <button
                key={opt.value}
                onClick={() => {
                  setStatusFilter(opt.value);
                  setPage(0);
                }}
                className={cn(
                  "px-2.5 py-1 rounded-md text-xs font-medium transition-colors",
                  statusFilter === opt.value
                    ? "bg-primary text-primary-foreground"
                    : "bg-muted text-muted-foreground hover:bg-muted/70",
                )}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <div className="h-4 w-px bg-border" />

          {/* 意图筛选 */}
          <div className="flex items-center gap-1">
            {[
              { value: "all", label: "全部意图" },
              { value: "bug", label: "问题" },
              { value: "feature", label: "建议" },
              { value: "question", label: "疑问" },
              { value: "complaint", label: "体验" },
              { value: "other", label: "其他" },
            ].map((opt) => (
              <button
                key={opt.value}
                onClick={() => {
                  setIntentFilter(opt.value);
                  setPage(0);
                }}
                className={cn(
                  "px-2.5 py-1 rounded-md text-xs font-medium transition-colors",
                  intentFilter === opt.value
                    ? "bg-primary text-primary-foreground"
                    : "bg-muted text-muted-foreground hover:bg-muted/70",
                )}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <div className="h-4 w-px bg-border" />

          {/* 来源筛选（PR-2） */}
          <div className="flex items-center gap-1">
            {[
              { value: "all", label: "全部来源" },
              { value: "user", label: "用户提交" },
              { value: "config_doctor", label: "系统自动" },
            ].map((opt) => (
              <button
                key={opt.value}
                onClick={() => {
                  setSourceFilter(opt.value);
                  setPage(0);
                }}
                className={cn(
                  "px-2.5 py-1 rounded-md text-xs font-medium transition-colors",
                  sourceFilter === opt.value
                    ? "bg-primary text-primary-foreground"
                    : "bg-muted text-muted-foreground hover:bg-muted/70",
                )}
              >
                {opt.label}
              </button>
            ))}
          </div>

          {data && (
            <span className="ml-auto text-xs text-muted-foreground">
              共 {data.total} 条
            </span>
          )}
        </div>

        {/* 加载态 */}
        {loading && (
          <div className="flex items-center justify-center py-16">
            <Loader2 className="size-6 animate-spin text-muted-foreground" />
            <span className="ml-2 text-sm text-muted-foreground">加载中...</span>
          </div>
        )}

        {/* 错误态 */}
        {!loading && error && (
          <div className="flex flex-col items-center justify-center py-16 space-y-2">
            <p className="text-sm text-destructive">{error}</p>
            <Button variant="outline" size="sm" onClick={fetchData}>
              重试
            </Button>
          </div>
        )}

        {/* 空态 */}
        {!loading && !error && data && data.items.length === 0 && (
          <div className="flex flex-col items-center justify-center py-16 space-y-2 text-muted-foreground">
            <Inbox className="size-10" />
            <p className="text-sm">暂无用户反馈</p>
          </div>
        )}

        {/* 反馈列表 */}
        {!loading && !error && data && data.items.length > 0 && (
          <div className="space-y-3">
            {data.items.map((item) => {
              const intentMeta = INTENT_LABELS[item.intent] || INTENT_LABELS.other;
              const statusMeta = STATUS_LABELS[item.status] || STATUS_LABELS.new;
              return (
                <div
                  key={item.feedbackId}
                  className="rounded-lg border border-border bg-card p-4 space-y-3"
                >
                  {/* 头部：用户 + 意图 + 状态 + 时间 */}
                  <div className="flex items-center gap-2 flex-wrap">
                    <span
                      className={cn(
                        "inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-medium",
                        intentMeta.color,
                      )}
                    >
                      {intentMeta.label}
                    </span>
                    <span
                      className={cn(
                        "inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium",
                        statusMeta.color,
                      )}
                    >
                      {statusMeta.label}
                    </span>
                    {/* PR-2：配置医生自动回流的缺陷单 */}
                    {item.source === "config_doctor" && (
                      <span className="inline-flex items-center gap-1 rounded-full border border-info/20 bg-info/10 px-2 py-0.5 text-xs font-medium text-info">
                        <Bot className="size-3" />
                        系统自动
                      </span>
                    )}
                    <span className="text-xs text-muted-foreground ml-auto">
                      {new Date(item.createdAt).toLocaleString("zh-CN")}
                    </span>
                  </div>

                  {/* 用户信息 */}
                  <div className="flex items-center gap-2 text-xs text-muted-foreground">
                    <span>提交者：{item.userName}</span>
                    {item.userEmail && <span>· {item.userEmail}</span>}
                  </div>

                  {/* 澄清后内容（主要展示） */}
                  <div className="rounded-lg bg-muted/50 p-3">
                    <div className="text-xs text-muted-foreground mb-1">确认内容：</div>
                    <p className="text-sm text-foreground whitespace-pre-wrap break-words">
                      {item.clarifiedContent}
                    </p>
                  </div>

                  {/* 原始内容（折叠展示） */}
                  {item.rawContent !== item.clarifiedContent && (
                    <details className="text-xs">
                      <summary className="cursor-pointer text-muted-foreground hover:text-foreground transition-colors">
                        查看原始输入
                      </summary>
                      <p className="mt-1.5 text-muted-foreground whitespace-pre-wrap break-words pl-3 border-l-2 border-border">
                        {item.rawContent}
                      </p>
                    </details>
                  )}

                  {/* 操作按钮 */}
                  <div className="flex items-center gap-2 pt-1">
                    {item.status === "new" && (
                      <Button
                        variant="outline"
                        size="xs"
                        onClick={() => handleStatusUpdate(item.feedbackId, "reviewed")}
                      >
                        标记已查看
                      </Button>
                    )}
                    {item.status !== "resolved" && (
                      <Button
                        variant="outline"
                        size="xs"
                        onClick={() => handleStatusUpdate(item.feedbackId, "resolved")}
                      >
                        标记已处理
                      </Button>
                    )}
                    {item.status !== "new" && (
                      <Button
                        variant="ghost"
                        size="xs"
                        onClick={() => handleStatusUpdate(item.feedbackId, "new")}
                      >
                        重置为待处理
                      </Button>
                    )}
                  </div>
                </div>
              );
            })}

            {/* 分页 */}
            {totalPages > 1 && (
              <div className="flex items-center justify-center gap-2 pt-2">
                <Button
                  variant="outline"
                  size="icon-sm"
                  onClick={() => setPage((p) => Math.max(0, p - 1))}
                  disabled={page === 0}
                >
                  <ChevronLeft className="size-4" />
                </Button>
                <span className="text-xs text-muted-foreground px-2">
                  {page + 1} / {totalPages}
                </span>
                <Button
                  variant="outline"
                  size="icon-sm"
                  onClick={() => setPage((p) => Math.min(totalPages - 1, p + 1))}
                  disabled={page >= totalPages - 1}
                >
                  <ChevronRight className="size-4" />
                </Button>
              </div>
            )}
          </div>
        )}
      </div>
    </PageTransition>
  );
}

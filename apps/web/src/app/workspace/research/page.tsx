"use client";

/**
 * /workspace/research —— 深度研究资料库列表页（SEARCH-P2-#102）
 */

import { useEffect, useState, useCallback } from "react";
import { useRouter } from "next/navigation";
import {
  Search,
  Star,
  Trash2,
  ExternalLink,
  Loader2,
  BookMarked,
} from "lucide-react";
import { toast } from "sonner";
import { apiClient } from "@/lib/api-client";
import { PageTransition } from "@/components/common/PageTransition";

interface ReportItem {
  id: string;
  title: string;
  sourceUrls: string[];
  taskId: string | null;
  createdAt: string;
  updatedAt: string;
}

export default function ResearchPage() {
  const router = useRouter();
  const [reports, setReports] = useState<ReportItem[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [q, setQ] = useState("");
  const [deletingIds, setDeletingIds] = useState<Set<string>>(new Set());

  const fetchReports = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiClient.listReports({
        q: q || undefined,
        take: 50,
      });
      setReports(res.reports);
      setTotal(res.total);
    } catch (err) {
      toast.error("加载失败", {
        description: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setLoading(false);
    }
  }, [q]);

  useEffect(() => {
    void fetchReports();
  }, [fetchReports]);

  const handleDelete = async (id: string) => {
    setDeletingIds((s) => new Set(s).add(id));
    try {
      await apiClient.deleteReport(id);
      toast.success("已删除");
      setReports((prev) => prev.filter((r) => r.id !== id));
      setTotal((prev) => prev - 1);
    } catch (err) {
      toast.error("删除失败", {
        description: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setDeletingIds((s) => {
        const n = new Set(s);
        n.delete(id);
        return n;
      });
    }
  };

  return (
    <PageTransition>
      <div className="min-h-full bg-[#050505] text-[#F5F5F5] font-sans px-6 py-10 md:px-12 lg:px-20">
        <div className="max-w-[900px] mx-auto space-y-6">
          {/* 头部 */}
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-3">
              <div className="size-9 shrink-0 bg-primary/10 flex items-center justify-center rounded-xl">
                <BookMarked className="size-5 text-primary" />
              </div>
              <div>
                <h1 className="text-lg font-semibold text-foreground">研究资料库</h1>
                <p className="text-xs text-muted-foreground">
                  已收藏的深度研究报告（{total} 篇）
                </p>
              </div>
            </div>
            {/* 搜索 */}
            <div className="relative">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 size-3.5 text-muted-foreground" />
              <input
                type="text"
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder="搜索标题…"
                className="w-60 bg-[#111111] border border-[#262626] rounded-lg pl-9 pr-3 py-2 text-xs text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-primary/40"
              />
            </div>
          </div>

          {/* 列表 */}
          {loading ? (
            <div className="flex items-center gap-2 text-sm text-muted-foreground py-10 justify-center">
              <Loader2 className="size-4 animate-spin" />
              加载中…
            </div>
          ) : reports.length === 0 ? (
            <div className="py-16 text-center text-sm text-muted-foreground space-y-2">
              <Star className="size-8 mx-auto text-muted-foreground/40" />
              <p>尚未收藏任何研究报告</p>
              <p className="text-xs">
                在对话中选「深度研究」模式，LLM 输出的研究报告可一键收藏到此处
              </p>
            </div>
          ) : (
            <div className="space-y-2">
              {reports.map((r) => (
                <div
                  key={r.id}
                  className="flex items-start justify-between gap-4 bg-[#111111] border border-[#262626] rounded-xl px-4 py-3 hover:border-[#333333] transition-colors cursor-pointer"
                  onClick={() => router.push(`/workspace/research/${r.id}`)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") router.push(`/workspace/research/${r.id}`);
                  }}
                  role="button"
                  tabIndex={0}
                >
                  <div className="min-w-0 flex-1">
                    <h3 className="text-sm font-medium text-foreground truncate">{r.title}</h3>
                    <div className="flex items-center gap-3 mt-1.5 text-[11px] text-muted-foreground">
                      <span>{r.sourceUrls.length} 个来源</span>
                      <span>·</span>
                      <span>{new Date(r.createdAt).toLocaleDateString("zh-CN")}</span>
                      {r.taskId && (
                        <>
                          <span>·</span>
                          <span className="font-mono">{r.taskId}</span>
                        </>
                      )}
                    </div>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      className="p-1.5 rounded-md text-muted-foreground hover:text-foreground hover:bg-[#1F1F1F] transition-colors"
                      title="查看详情"
                      onClick={(e) => {
                        e.stopPropagation();
                        router.push(`/workspace/research/${r.id}`);
                      }}
                    >
                      <ExternalLink className="size-3.5" />
                    </button>
                    <button
                      type="button"
                      className="p-1.5 rounded-md text-muted-foreground hover:text-danger hover:bg-danger/10 transition-colors"
                      title="删除"
                      disabled={deletingIds.has(r.id)}
                      onClick={(e) => {
                        e.stopPropagation();
                        void handleDelete(r.id);
                      }}
                    >
                      {deletingIds.has(r.id) ? (
                        <Loader2 className="size-3.5 animate-spin" />
                      ) : (
                        <Trash2 className="size-3.5" />
                      )}
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </PageTransition>
  );
}
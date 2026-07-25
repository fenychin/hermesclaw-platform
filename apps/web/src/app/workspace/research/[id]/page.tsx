"use client";

/**
 * /workspace/research/[id] —— 深度研究报告详情页（SEARCH-P2-#102）
 */

import { useEffect, useState } from "react";
import { useParams, useRouter } from "next/navigation";
import { ArrowLeft, Loader2, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { apiClient } from "@/lib/api-client";
import { ResearchReportCard } from "@/components/pages/new/research-report-card";

export default function ResearchDetailPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const [body, setBody] = useState<unknown>(null);
  const [loading, setLoading] = useState(true);
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    if (!id) return;
    setLoading(true);
    apiClient
      .getReport(id)
      .then((res) => {
        setBody(res.body);
        setLoading(false);
      })
      .catch((err) => {
        toast.error("加载失败", {
          description: err instanceof Error ? err.message : String(err),
        });
        setLoading(false);
      });
  }, [id]);

  const handleDelete = async () => {
    if (!id) return;
    setDeleting(true);
    try {
      await apiClient.deleteReport(id);
      toast.success("已删除");
      router.push("/workspace/research");
    } catch (err) {
      toast.error("删除失败", {
        description: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div className="min-h-full bg-background text-foreground font-sans px-6 py-10 md:px-12 lg:px-20">
      <div className="max-w-[900px] mx-auto space-y-4">
        {/* 面包屑 */}
        <div className="flex items-center justify-between">
          <button
            type="button"
            onClick={() => router.push("/workspace/research")}
            className="flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground transition-colors"
          >
            <ArrowLeft className="size-3.5" />
            返回资料库
          </button>
          <button
            type="button"
            disabled={deleting}
            onClick={handleDelete}
            className="flex items-center gap-1.5 text-xs text-danger hover:underline disabled:opacity-50"
          >
            {deleting ? (
              <Loader2 className="size-3.5 animate-spin" />
            ) : (
              <Trash2 className="size-3.5" />
            )}
            {deleting ? "删除中…" : "删除"}
          </button>
        </div>

        {loading ? (
          <div className="flex items-center gap-2 text-sm text-muted-foreground py-20 justify-center">
            <Loader2 className="size-4 animate-spin" />
            加载中…
          </div>
        ) : !body ? (
          <div className="py-16 text-center text-sm text-muted-foreground">
            未找到报告内容
          </div>
        ) : (
          // 复用同一个 ResearchReportCard 组件渲染
          <ResearchReportCard body={body as never} />
        )}
      </div>
    </div>
  );
}
"use client";

/**
 * 知识中心「我的产物」视图（2026-11-03）
 *
 * 个人资产库：列出对话框（chat）生成并自动沉淀的 HTML 交付物
 * （PPT 演示文稿 / 报告 / 文档），支持预览（新标签打开）与下载 .html。
 * 数据源：DeliverableArtifact（/api/deliverables），服务端在 assistant
 * 消息落库时自动抽取 ```html 完整文档围栏沉淀。
 */
import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  Loader2, PackageOpen, Presentation, FileText, FileType2,
  Download, ExternalLink, RefreshCw,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { fetchWithWorkspace } from "@/lib/api-client";
import { Button } from "@/components/ui/button";

interface DeliverableItem {
  id: string;
  kind: "ppt" | "report" | "document";
  format: string;
  title: string;
  contentPreview?: string;
  contentLength?: number;
  sourcePrompt: string | null;
  conversationId: string | null;
  createdAt: string;
}

const KIND_META: Record<DeliverableItem["kind"], { label: string; icon: typeof Presentation; cls: string }> = {
  ppt: { label: "PPT 演示文稿", icon: Presentation, cls: "bg-primary/10 text-primary border-primary/25" },
  report: { label: "报告", icon: FileText, cls: "bg-blue-500/10 text-blue-600 dark:text-blue-400 border-blue-500/25" },
  document: { label: "文档", icon: FileType2, cls: "bg-muted text-muted-foreground border-border" },
};

export function DeliverablesView() {
  const [kindFilter, setKindFilter] = useState<"all" | DeliverableItem["kind"]>("all");

  const { data, isLoading, refetch, isFetching } = useQuery({
    queryKey: ["deliverables", kindFilter],
    queryFn: async () => {
      const qs = new URLSearchParams();
      if (kindFilter !== "all") qs.set("kind", kindFilter);
      const res = await fetchWithWorkspace(`/api/deliverables?${qs.toString()}`);
      if (!res.ok) throw new Error("获取我的产物失败");
      const json = await res.json();
      return json.data ?? json;
    },
  });

  const items = (data?.deliverables ?? []) as DeliverableItem[];

  /** 预览：单条拉全文 → Blob URL 新标签打开（沙箱内 iframe 受 CSP 限制，新标签最稳） */
  const openPreview = async (id: string) => {
    try {
      const res = await fetchWithWorkspace(`/api/deliverables?id=${encodeURIComponent(id)}&withContent=1`);
      if (!res.ok) throw new Error();
      const json = await res.json();
      const html: string = json?.data?.deliverables?.[0]?.content ?? "";
      if (!html) throw new Error();
      const blob = new Blob([html], { type: "text/html;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      window.open(url, "_blank", "noopener");
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch {
      // 预览失败静默（列表操作，非主链路）
    }
  };

  /** 下载 .pptx：服务端把沉淀的 HTML deck 转换为 PowerPoint 二进制（2026-11-03） */
  const download = async (item: DeliverableItem) => {
    try {
      const res = await fetchWithWorkspace(`/api/deliverables/download?id=${encodeURIComponent(item.id)}&format=pptx`);
      if (!res.ok) throw new Error();
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${item.title || "产物"}.pptx`;
      a.click();
      URL.revokeObjectURL(url);
    } catch {
      // 下载失败静默
    }
  };

  const counts = useMemo(() => {
    const all = (data?.deliverables ?? []) as DeliverableItem[];
    return {
      total: all.length,
      ppt: all.filter((i) => i.kind === "ppt").length,
      report: all.filter((i) => i.kind === "report").length,
    };
  }, [data]);

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div className="flex gap-2 text-xs text-muted-foreground">
          <span>共 {counts.total} 件产物</span>
          {counts.ppt > 0 && <span>· PPT {counts.ppt}</span>}
          {counts.report > 0 && <span>· 报告 {counts.report}</span>}
        </div>
        <div className="flex items-center gap-2">
          <div className="flex gap-1">
            {(["all", "ppt", "report", "document"] as const).map((k) => (
              <button
                key={k}
                type="button"
                onClick={() => setKindFilter(k)}
                className={cn(
                  "px-3 py-1 text-xs rounded-full border transition-colors",
                  kindFilter === k
                    ? "border-primary text-primary"
                    : "border-border text-muted-foreground hover:text-foreground",
                )}
              >
                {k === "all" ? "全部" : KIND_META[k].label}
              </button>
            ))}
          </div>
          <Button variant="ghost" size="icon" onClick={() => void refetch()} disabled={isFetching} title="刷新">
            {isFetching ? <Loader2 className="size-4 animate-spin" /> : <RefreshCw className="size-4" />}
          </Button>
        </div>
      </div>

      {isLoading ? (
        <div className="flex items-center gap-2 py-12 text-sm text-muted-foreground">
          <Loader2 className="size-4 animate-spin" /> 加载中…
        </div>
      ) : items.length === 0 ? (
        <div className="flex flex-col items-center gap-2 py-16 text-sm text-muted-foreground">
          <PackageOpen className="size-10 text-muted-foreground/40" />
          <p>还没有产物。在对话框配置 PPT 插件并生成演示文稿后，产物会自动沉淀到这里。</p>
        </div>
      ) : (
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {items.map((item) => {
            const meta = KIND_META[item.kind] ?? KIND_META.document;
            const Icon = meta.icon;
            return (
              <div key={item.id} className="border rounded-lg p-4 flex flex-col gap-2 hover:border-primary/40 transition-colors">
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <Icon className="size-4 shrink-0 text-muted-foreground" />
                    <p className="text-sm font-medium truncate" title={item.title}>{item.title}</p>
                  </div>
                  <span className={cn("shrink-0 px-2 py-0.5 text-[10px] rounded-full border", meta.cls)}>
                    {meta.label}
                  </span>
                </div>
                {item.contentPreview && (
                  <p className="text-xs text-muted-foreground line-clamp-2">
                    {item.contentPreview.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").slice(0, 120)}
                  </p>
                )}
                <div className="text-[11px] text-muted-foreground/80 space-y-0.5">
                  {item.sourcePrompt && <p className="truncate" title={item.sourcePrompt}>来源：{item.sourcePrompt}</p>}
                  <p>{new Date(item.createdAt).toLocaleString()}</p>
                  {item.contentLength != null && <p>{(item.contentLength / 1024).toFixed(1)} KB · HTML</p>}
                </div>
                <div className="flex gap-2 mt-auto pt-1">
                  <Button variant="outline" size="sm" className="h-7 text-xs" onClick={() => void openPreview(item.id)}>
                    <ExternalLink className="size-3 mr-1" /> 预览
                  </Button>
                  <Button variant="outline" size="sm" className="h-7 text-xs" onClick={() => void download(item)}>
                    <Download className="size-3 mr-1" /> 下载 .pptx
                  </Button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

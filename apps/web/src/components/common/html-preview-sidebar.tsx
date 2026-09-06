"use client";

/**
 * 代码块 HTML 预览侧边栏
 *
 * 从对话框代码框的"眼睛"图标打开：在右侧弹出边栏窗口，用沙箱 iframe 直接预览
 * 真实 HTML 网页效果（代码仍留在对话框内，边栏不再展示代码），并提供：
 * - 全屏预览 / 退出全屏
 * - 下载 .html 文件
 * - 关闭（X / ESC）
 *
 * 安全：iframe 使用 sandbox=""（禁止脚本与弹窗，与预览阶段一致），
 * 通过 blob URL 渲染规避 srcDoc 在部分浏览器/沙箱的"拒绝连接"edge case。
 *
 * 非模态：不遮挡对话内容，专注"对话即交付"——边栏悬停于右侧，ESC 或 X 关闭。
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { Eye, Download, Maximize2, Minimize2, X, FileCode2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { useHtmlPreviewStore, toPrintableHtml } from "@/stores/html-preview-store";
import { toast } from "sonner";

const SANDBOX_FEATURES = ""; // 空 = 完全禁止脚本/弹窗

export function HtmlPreviewSidebar() {
  const open = useHtmlPreviewStore((s) => s.open);
  const html = useHtmlPreviewStore((s) => s.html);
  const title = useHtmlPreviewStore((s) => s.title);
  const fullscreen = useHtmlPreviewStore((s) => s.fullscreen);
  const previewKey = useHtmlPreviewStore((s) => s.previewKey);
  const closePreview = useHtmlPreviewStore((s) => s.closePreview);
  const toggleFullscreen = useHtmlPreviewStore((s) => s.toggleFullscreen);

  // 规整为完整文档 + blob URL 渲染（卸载/换内容时 revoke，防内存泄漏）
  const doc = useMemo(() => toPrintableHtml(html), [html]);
  const [blobUrl, setBlobUrl] = useState<string | null>(null);
  const blobUrlRef = useRef<string | null>(null);

  useEffect(() => {
    if (!open || !doc) {
      setBlobUrl(null);
      return;
    }
    const url = URL.createObjectURL(new Blob([doc], { type: "text/html;charset=utf-8" }));
    blobUrlRef.current = url;
    setBlobUrl(url);
    return () => {
      if (blobUrlRef.current) {
        URL.revokeObjectURL(blobUrlRef.current);
        blobUrlRef.current = null;
      }
    };
  }, [open, doc, previewKey]);

  // ESC 关闭 / 退出全屏
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") closePreview();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, closePreview]);

  const handleDownload = () => {
    if (!doc) return;
    const blob = new Blob([doc], { type: "text/html;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = (title || "preview").replace(/[\\/:*?"<>|]/g, "_").slice(0, 40) + ".html";
    a.click();
    URL.revokeObjectURL(url);
    toast.success("已下载 HTML 文件");
  };

  const Toolbar = (
    <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border bg-card px-4 py-2.5">
      <div className="flex min-w-0 items-center gap-2">
        <Eye className="size-4 shrink-0 text-primary" />
        <span className="truncate text-sm font-medium" data-testid="html-preview-title">
          {title || "HTML 预览"}
        </span>
      </div>
      <div className="flex shrink-0 items-center gap-1">
        <Button
          variant="ghost"
          size="sm"
          onClick={handleDownload}
          title="下载 HTML 文件"
          data-testid="html-preview-download"
          className="h-7 px-2"
        >
          <Download className="size-3.5" />
        </Button>
        <Button
          variant="ghost"
          size="sm"
          onClick={toggleFullscreen}
          title={fullscreen ? "退出全屏（ESC）" : "全屏预览"}
          data-testid="html-preview-fullscreen"
          className="h-7 px-2"
        >
          {fullscreen ? <Minimize2 className="size-3.5" /> : <Maximize2 className="size-3.5" />}
        </Button>
        <Button
          variant="ghost"
          size="sm"
          onClick={closePreview}
          title="关闭预览（ESC）"
          data-testid="html-preview-close"
          className="h-7 px-2"
        >
          <X className="size-3.5" />
        </Button>
      </div>
    </div>
  );

  const PreviewBody = (
    <div className="min-h-0 flex-1 bg-background">
      {blobUrl ? (
        <iframe
          key={previewKey}
          src={blobUrl}
          sandbox={SANDBOX_FEATURES}
          referrerPolicy="no-referrer"
          title={`${title}（沙箱预览）`}
          data-testid="html-preview-iframe"
          className="h-full w-full border-0"
        />
      ) : (
        <div className="flex h-full items-center justify-center text-sm text-muted-foreground">
          正在加载预览…
        </div>
      )}
    </div>
  );

  return (
    <>
      {/* 全屏预览覆盖层 */}
      <AnimatePresence>
        {open && fullscreen && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.15 }}
            className="fixed inset-0 z-50 flex flex-col bg-background"
            role="dialog"
            aria-modal="true"
            data-testid="html-preview-fullscreen-layer"
          >
            {Toolbar}
            {PreviewBody}
          </motion.div>
        )}
      </AnimatePresence>

      {/* 右侧边栏（非模态，不遮挡对话） */}
      <AnimatePresence>
        {open && !fullscreen && (
          <motion.aside
            initial={{ x: "100%", opacity: 0.6 }}
            animate={{ x: 0, opacity: 1 }}
            exit={{ x: "100%", opacity: 0 }}
            transition={{ type: "spring", damping: 28, stiffness: 260 }}
            className={cn(
              "fixed inset-y-0 right-0 z-40 flex flex-col border-l border-border",
              "w-[min(520px,100vw)] bg-background shadow-2xl",
            )}
            role="dialog"
            aria-label="HTML 预览"
            data-testid="html-preview-sidebar"
          >
            {Toolbar}
            <div className="flex items-center gap-1.5 border-b border-border/60 bg-muted/30 px-4 py-1.5">
              <FileCode2 className="size-3.5 text-muted-foreground" />
              <span className="text-[11px] text-muted-foreground">
                实时预览 · 代码保留在对话框中 · 沙箱环境（脚本已禁用）
              </span>
            </div>
            {PreviewBody}
          </motion.aside>
        )}
      </AnimatePresence>
    </>
  );
}
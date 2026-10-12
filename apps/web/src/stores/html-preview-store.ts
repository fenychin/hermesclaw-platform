"use client";

import { create } from "zustand";

/**
 * 代码块 HTML 预览侧边栏（全局状态）
 *
 * 用途：对话框代码框（Markdown 渲染的 CodeBlock）识别到 HTML/SVG 代码块时，
 * 提供"眼睛"预览图标，点击后把该代码块内容送入本 store，由
 * <HtmlPreviewSidebar /> 以右侧边栏窗口渲染真实 HTML 效果（代码仍留在对话框内）。
 *
 * 约定：
 * - 只承载"待预览的 HTML 文档字符串 + 开关态"，与具体渲染组件解耦；
 * - 代码块只读不订阅（getState 写入），避免 CodeBlock 因 store 变化反复重渲染；
 * - previewKey 用于 iframe 重置（不同/更新的代码块预览时应重新加载）。
 */
interface HtmlPreviewState {
  /** 待预览的 HTML 源码（原始 markdown code 内容，未包裹） */
  html: string;
  /** 预览标题（默认 "HTML 预览"） */
  title: string;
  /** 右侧边栏是否打开 */
  open: boolean;
  /** 是否全屏预览 */
  fullscreen: boolean;
  /** 预览内容指纹，用于 iframe 重置 */
  previewKey: string;
  /** 打开预览（代码块"眼睛"按钮调用） */
  openPreview: (html: string, opts?: { title?: string; key?: string }) => void;
  /** 关闭侧边栏 */
  closePreview: () => void;
  /** 切换全屏/半屏 */
  toggleFullscreen: () => void;
}

export const useHtmlPreviewStore = create<HtmlPreviewState>((set) => ({
  html: "",
  title: "HTML 预览",
  open: false,
  fullscreen: false,
  previewKey: "",
  openPreview: (html, opts) =>
    set({
      html,
      title: opts?.title ?? "HTML 预览",
      open: true,
      fullscreen: false,
      previewKey: opts?.key ?? `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    }),
  closePreview: () => set({ open: false }),
  toggleFullscreen: () => set((s) => ({ fullscreen: !s.fullscreen })),
}));

/**
 * 将 markdown 代码块内容规整为可直接被 iframe 渲染的完整 HTML 文档。
 * - 已是完整 <!DOCTYPE html>/<html> 文档：原样返回
 * - 片段（如 <div>/<svg>）或非文档内容：包裹为最小文档，保证侧边栏正常排版
 */
export function toPrintableHtml(raw: string): string {
  const trimmed = raw.trim();
  if (
    /^\s*<!DOCTYPE\s/i.test(trimmed) ||
    /^\s*<html[\s>]/i.test(trimmed) ||
    /^\s*<head[\s>]/i.test(trimmed)
  ) {
    return trimmed;
  }
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
</head>
<body style="margin:0;padding:24px;font-family:system-ui,-apple-system,'PingFang SC','Microsoft YaHei',sans-serif;color:#1a1a1a;background:#fff;">
${trimmed}
</body>
</html>`;
}
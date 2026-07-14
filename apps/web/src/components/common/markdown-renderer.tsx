"use client";

import { Component, type ReactNode } from "react";
import dynamic from "next/dynamic";
import { AlertTriangle } from "lucide-react";

/**
 * AI 消息 Markdown 渲染组件（懒加载包装 + 错误边界）
 * —— 真正的渲染逻辑在 markdown-renderer-impl.tsx，react-markdown + remark-gfm 体积较大，
 *    这里用 next/dynamic(ssr:false) 将其拆为独立块、按需加载，降低引用页面的首屏编译与 JS 体积。
 *    外层包裹 MarkdownErrorBoundary，确保渲染异常不会导致整条消息白屏，降级为原始文本展示。
 *    对外仍导出同名 MarkdownRenderer，调用方无需改动。
 */
const MarkdownRendererImpl = dynamic(
  () => import("./markdown-renderer-impl"),
  {
    ssr: false,
    loading: () => (
      <p className="text-sm leading-relaxed text-muted-foreground/70">
        渲染中…
      </p>
    ),
  },
);

interface MarkdownErrorBoundaryState {
  hasError: boolean;
}

class MarkdownErrorBoundary extends Component<
  { children: ReactNode },
  MarkdownErrorBoundaryState
> {
  constructor(props: { children: ReactNode }) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError(): MarkdownErrorBoundaryState {
    return { hasError: true };
  }

  componentDidCatch(error: Error) {
    console.warn("[MarkdownRenderer] 渲染异常，降级为纯文本:", error.message);
  }

  render() {
    if (this.state.hasError) {
      // 降级：安全纯文本展示，保留原文内容，不丢数据
      const content = (this.props.children as React.ReactElement<{ content: string }>)?.props?.content ?? "";
      return (
        <div className="rounded-md border border-amber-500/30 bg-amber-500/5 p-3">
          <p className="mb-2 flex items-center gap-1.5 text-xs text-amber-400">
            <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
            Markdown 渲染失败，以下为原始文本
          </p>
          <pre className="text-sm leading-7 text-foreground/90 whitespace-pre-wrap break-words">
            {content}
          </pre>
        </div>
      );
    }
    return this.props.children;
  }
}

export function MarkdownRenderer({ content }: { content: string }) {
  return (
    <MarkdownErrorBoundary>
      <MarkdownRendererImpl content={content} />
    </MarkdownErrorBoundary>
  );
}

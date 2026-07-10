"use client";

import { Component, type ReactNode } from "react";
import dynamic from "next/dynamic";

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
      // 降级：直接展示原始文本，保留 pre-wrap 格式
      const content = (this.props.children as React.ReactElement<{ content: string }>)?.props?.content ?? "";
      return (
        <pre className="text-sm leading-7 text-foreground/90 whitespace-pre-wrap break-words">
          {content}
        </pre>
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

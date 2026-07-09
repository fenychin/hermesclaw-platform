"use client";

import { Component, type ReactNode } from "react";
import dynamic from "next/dynamic";
import { JsonTableRenderer, extractJsonTable, removeJsonTableBlocks } from "./json-table-renderer";

/**
 * AI 消息 Markdown 渲染组件（懒加载包装 + 错误边界 + JSON 表格路由）
 * —— 真正的渲染逻辑在 markdown-renderer-impl.tsx，react-markdown + remark-gfm 体积较大，
 *    这里用 next/dynamic(ssr:false) 将其拆为独立块、按需加载，降低引用页面的首屏编译与 JS 体积。
 *    外层包裹 MarkdownErrorBoundary，确保渲染异常不会导致整条消息白屏，降级为原始文本展示。
 *    新增：检测 JSON 表格代码块，路由到 JsonTableRenderer 确定性渲染。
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
  // 检测是否包含 JSON 表格
  const jsonTable = extractJsonTable(content);

  if (jsonTable) {
    // 有 JSON 表格：用 JsonTableRenderer 渲染表格，剩余文本用 MarkdownRenderer
    const remainingText = removeJsonTableBlocks(content);
    return (
      <MarkdownErrorBoundary>
        <div className="space-y-4">
          <JsonTableRenderer content={content} />
          {remainingText && <MarkdownRendererImpl content={remainingText} />}
        </div>
      </MarkdownErrorBoundary>
    );
  }

  // 无 JSON 表格：走原有 Markdown 渲染流程
  return (
    <MarkdownErrorBoundary>
      <MarkdownRendererImpl content={content} />
    </MarkdownErrorBoundary>
  );
}

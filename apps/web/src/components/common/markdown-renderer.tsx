"use client";

import { Component, type ReactNode } from "react";
import dynamic from "next/dynamic";
import { AlertTriangle } from "lucide-react";

/**
 * AI 消息 Markdown 渲染组件（懒加载包装 + 错误边界）
 *
 * 方案 B 止血：Streamdown 作为唯一渲染器，移除自研 react-markdown 链路。
 * —— Streamdown 内置 remend（未闭合语法修复）、Shiki 高亮、GFM 表格、KaTeX、CJK 优化，
 *    不再需要自研的 normalize → reconstruct → repair → fallback 链路。
 *
 * 真正的渲染逻辑在 streamdown-renderer.tsx，
 * 这里用 next/dynamic(ssr:false) 将其拆为独立块、按需加载。
 * 外层包裹 MarkdownErrorBoundary，确保渲染异常不会导致整条消息白屏。
 * 对外仍导出同名 MarkdownRenderer，调用方无需改动。
 *
 * R5 修复：
 * - 错误边界增加 `content` prop：降级时直接读取，无需从 children 反推 props
 * - 内容变化时重置 hasError：允许 next/dynamic chunk 加载失败后随内容更新自动重试
 *   （旧实现一旦 hasError=true 永久降级，即使 chunk 后续可加载也无法恢复）
 * - 写审计日志 `conversation.render.fallback_used`（dev console.warn，生产可接入批量上报）
 */

const StreamdownRendererImpl = dynamic(
  () => import("./streamdown-renderer").then(m => ({ default: m.StreamdownRenderer })),
  {
    ssr: false,
    loading: () => (
      <p className="text-sm leading-relaxed text-muted-foreground/70">
        渲染中…
      </p>
    ),
  },
);

interface MarkdownErrorBoundaryProps {
  /** 渲染内容（降级时展示 + 作为 resetKey） */
  content: string;
  /** 流式推理过程（reasoning_content，可选） */
  reasoning?: string;
  children: ReactNode;
}

interface MarkdownErrorBoundaryState {
  hasError: boolean;
  /** 上次降级时的 content，用于内容变化时重置 */
  erroredContent: string | null;
}

class MarkdownErrorBoundary extends Component<
  MarkdownErrorBoundaryProps,
  MarkdownErrorBoundaryState
> {
  constructor(props: MarkdownErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false, erroredContent: null };
  }

  static getDerivedStateFromError(): MarkdownErrorBoundaryState {
    return { hasError: true, erroredContent: null };
  }

  componentDidCatch(error: Error) {
    // R5：写审计日志（dev 直接 console.warn，生产可接入批量上报通道）
    // —— 不记录正文内容，仅记录错误信息 + 内容长度（避免泄露用户输入）
    const auditPayload = {
      action: "conversation.render.fallback_used" as const,
      reason: error?.message ?? "unknown",
      contentLength: this.props.content?.length ?? 0,
      timestamp: new Date().toISOString(),
    };
    if (process.env.NODE_ENV !== "production") {
      console.warn("[MarkdownRenderer] 渲染异常，降级为纯文本:", auditPayload);
    }
    // 生产环境：可接入批量上报通道（window.fetch / Sentry / 自建日志管线）
    // 当前仅 console.warn，不记录正文内容（隐私 + 不阻塞渲染）

    // 锁定 erroredContent，避免后续 componentDidUpdate 把它当成"内容变化"触发重置
    this.setState((prev) => ({
      ...prev,
      erroredContent: this.props.content,
    }));
  }

  componentDidUpdate(prevProps: MarkdownErrorBoundaryProps) {
    // R5：内容变化时重置 hasError，允许 next/dynamic chunk 加载失败后自动重试
    // —— 旧实现 hasError=true 后永久降级，即使 chunk 后续可加载也无法恢复
    if (
      this.state.hasError &&
      this.state.erroredContent !== null &&
      prevProps.content !== this.props.content &&
      this.state.erroredContent !== this.props.content
    ) {
      this.setState({ hasError: false, erroredContent: null });
    }
  }

  render() {
    if (this.state.hasError) {
      // 降级：安全纯文本展示，保留原文内容，不丢数据
      // —— 项目 memory 规则：MarkdownRenderer 失败时降级为 <pre> + 黄色警告条 + 审计日志
      return (
        <div className="rounded-md border border-amber-500/30 bg-amber-500/5 p-3">
          <p className="mb-2 flex items-center gap-1.5 text-xs text-amber-400">
            <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
            Markdown 渲染失败，以下为原始文本
          </p>
          {this.props.reasoning && (
            <pre className="mb-2 text-xs leading-6 text-muted-foreground/80 whitespace-pre-wrap break-words border-l-2 border-amber-500/30 pl-2">
              {this.props.reasoning}
            </pre>
          )}
          <pre className="text-sm leading-7 text-foreground/90 whitespace-pre-wrap break-words">
            {this.props.content}
          </pre>
        </div>
      );
    }
    return this.props.children;
  }
}

export function MarkdownRenderer({
  content,
  isStreaming = false,
  reasoning,
}: {
  content: string;
  isStreaming?: boolean;
  reasoning?: string;
}) {
  return (
    <MarkdownErrorBoundary content={content} reasoning={reasoning}>
      <StreamdownRendererImpl content={content} isStreaming={isStreaming} reasoning={reasoning} />
    </MarkdownErrorBoundary>
  );
}

"use client";

/**
 * ThinkingBlock — 思考过程折叠滚动展示组件
 *
 * 需求：
 * - 用户要求「第一板块 <think> 用折叠滚动方式展现，不要直接展开影响阅读」
 * - 默认折叠，点击展开后内容可滚动（max-height 限制 + overflow-y-auto）
 * - 流式过程中显示「思考中…」动画，完成后显示字数摘要
 *
 * 强契约合规：
 * - 思考内容通过 MarkdownRenderer 渲染（项目记忆 §11.1：所有 AI 内容必须用 MarkdownRenderer）
 * - extractThinkingBlocks 已确保 thinking 内容不含 <think> 标签和思考标题行，
 *   不会与 StreamdownRenderer 内部的 stripInternalReasoningHeaders 冲突
 */
import { memo, useState, useCallback, useMemo } from "react";
import { ChevronDown, Brain } from "lucide-react";
import { cn } from "@/lib/utils";
import { MarkdownRenderer } from "@/components/common/markdown-renderer";

export interface ThinkingBlockProps {
  /** 提取出的思考过程内容 */
  thinking: string;
  /** 是否流式中（显示思考中动画） */
  isStreaming?: boolean;
  /** 默认是否展开（默认 false 折叠） */
  defaultExpanded?: boolean;
  className?: string;
}

/** 思考内容展开区的最大高度（超出滚动） */
const THINKING_MAX_HEIGHT = 400;

function ThinkingBlockImpl({
  thinking,
  isStreaming = false,
  defaultExpanded = false,
  className,
}: ThinkingBlockProps) {
  const [expanded, setExpanded] = useState(defaultExpanded);

  const handleToggle = useCallback(() => {
    setExpanded((prev) => !prev);
  }, []);

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        handleToggle();
      }
    },
    [handleToggle],
  );

  // 字数摘要（中文按字符计，英文按词计的简化版：直接取字符数）
  const charCount = useMemo(() => thinking.length, [thinking]);
  const summary = useMemo(() => {
    if (isStreaming) return "思考中…";
    if (charCount < 1000) return `${charCount} 字`;
    return `${(charCount / 1000).toFixed(1)}k 字`;
  }, [isStreaming, charCount]);

  // 无思考内容时不渲染
  if (!thinking || thinking.trim().length === 0) return null;

  const contentId = useMemo(
    () => `thinking-content-${Math.random().toString(36).slice(2, 9)}`,
    [],
  );

  return (
    <div
      data-testid="thinking-block"
      className={cn(
        "my-2 rounded-lg border border-border/60 bg-muted/20 overflow-hidden",
        className,
      )}
    >
      <button
        type="button"
        onClick={handleToggle}
        onKeyDown={handleKeyDown}
        aria-expanded={expanded}
        aria-controls={contentId}
        className={cn(
          "flex w-full items-center gap-2 px-3 py-2 text-left text-xs font-medium text-muted-foreground transition-colors hover:bg-muted/40",
          "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background rounded-lg",
        )}
      >
        <Brain
          className={cn(
            "h-3.5 w-3.5 shrink-0",
            isStreaming && "animate-pulse text-blue-400",
          )}
          aria-hidden="true"
        />
        <span className="flex-1">思考过程</span>
        <span className="text-[10px] text-muted-foreground/70 tabular-nums">
          {summary}
        </span>
        <ChevronDown
          className={cn(
            "h-3.5 w-3.5 shrink-0 transition-transform",
            expanded ? "rotate-0" : "-rotate-90",
          )}
          aria-hidden="true"
        />
      </button>
      {expanded && (
        <div
          id={contentId}
          role="region"
          className="border-t border-border/40 px-3 py-2"
          style={{ maxHeight: `${THINKING_MAX_HEIGHT}px`, overflowY: "auto" }}
        >
          <div className="text-xs leading-6 text-muted-foreground/90 [&_.markdown-renderer]:text-xs [&_.markdown-renderer]:leading-6">
            <MarkdownRenderer content={thinking} isStreaming={isStreaming} />
          </div>
        </div>
      )}
    </div>
  );
}

export const ThinkingBlock = memo(ThinkingBlockImpl);

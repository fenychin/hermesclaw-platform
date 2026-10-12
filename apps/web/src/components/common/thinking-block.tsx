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
import { memo, useState, useCallback, useMemo, useId, useRef, useEffect } from "react";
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
  /**
   * 展开态记忆键（P2⑨）。提供时优先使用；否则由内容前缀哈希派生。
   * 会话级（sessionStorage）：同一条消息在流式气泡 → 完成消息行的重挂载之间
   * 保留用户手动展开/折叠的选择，避免每条新消息都重新折叠打断阅读。
   */
  storageKey?: string;
  /**
   * 思考是否仍在进行（P3⑫ 自动展开信号）。
   * - 流式渲染下由调用方传入：thinking 仍在增长为 true，正文开始后为 false
   * - 未传时回退推断：isStreaming 且本轮 effect 观察到内容增长 → true
   * - 非流式恒为 false
   */
  thinkingActive?: boolean;
  className?: string;
}

/** 思考内容展开区的最大高度（超出滚动） */
const THINKING_MAX_HEIGHT = 400;

const EXPANDED_STORAGE_PREFIX = "thinking-expanded:";

function readStoredExpanded(key: string): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.sessionStorage.getItem(EXPANDED_STORAGE_PREFIX + key) === "1";
  } catch {
    return false;
  }
}

function storeExpanded(key: string, expanded: boolean): void {
  if (typeof window === "undefined") return;
  try {
    if (expanded) {
      window.sessionStorage.setItem(EXPANDED_STORAGE_PREFIX + key, "1");
    } else {
      window.sessionStorage.removeItem(EXPANDED_STORAGE_PREFIX + key);
    }
  } catch {
    // sessionStorage 不可用（隐私模式/配额）时静默降级为无记忆
  }
}

/**
 * 内容前缀哈希派生稳定 key（djb2）。
 * 取前 80 字符：流式增长期间前缀不变 → key 稳定；重挂载后同内容 → 同 key。
 */
function deriveStorageKey(thinking: string): string {
  let hash = 5381;
  const prefix = thinking.slice(0, 80);
  for (let i = 0; i < prefix.length; i += 1) {
    hash = ((hash << 5) + hash + prefix.charCodeAt(i)) | 0;
  }
  return `t-${(hash >>> 0).toString(36)}`;
}

function ThinkingBlockImpl({
  thinking,
  isStreaming = false,
  defaultExpanded = false,
  storageKey,
  thinkingActive,
  className,
}: ThinkingBlockProps) {
  // 展开态记忆（P2⑨）：key 稳定后惰性初始化一次，流式增长不回读 storage；
  // 手动切换时写入 sessionStorage，重挂载（流式气泡→完成消息行、翻页返回）后恢复。
  // 从存储恢复的展开态同时视为「用户已表达过偏好」（P3⑫ touchedRef 初始为 true），
  // 否则重挂载的新实例会被自动折叠策略立刻覆盖掉恢复的展开态
  const resolvedKey = useMemo(
    () => storageKey ?? deriveStorageKey(thinking),
    [storageKey, thinking],
  );
  const storedInitial = defaultExpanded || readStoredExpanded(resolvedKey);
  const [expanded, setExpanded] = useState(storedInitial);

  // P3⑫ 自动展开策略（直呼「看不见思考链」的体验缺口）：
  // - 思考进行中（thinkingActive）→ 自动展开，让用户看到模型在思考
  // - 正文开始（思考结束）→ 自动折叠让位正文
  // - 用户手动切换过（touchedRef）→ 完全交还用户，此后不再自动干预
  // - 非流式（历史消息）→ 永不自动干预，尊重 sessionStorage 记忆的偏好
  const prevLengthRef = useRef(0);
  const touchedRef = useRef(storedInitial);
  const sawGrowthRef = useRef(false);
  useEffect(() => {
    if (!isStreaming) {
      // 正文已开始/完成：仅在用户未手动干预过时自动折叠
      if (!touchedRef.current) {
        prevLengthRef.current = 0;
        sawGrowthRef.current = false;
        setExpanded(false);
      }
      return;
    }
    if (touchedRef.current) return;
    if (thinking.length > prevLengthRef.current) {
      prevLengthRef.current = thinking.length;
      sawGrowthRef.current = true;
      setExpanded(true);
    } else if (sawGrowthRef.current && thinkingActive === false) {
      // 显式信号：思考已结束、正文开始 → 自动折叠
      setExpanded(false);
    }
  }, [isStreaming, thinking, thinkingActive]);

  const handleToggle = useCallback(() => {
    touchedRef.current = true;
    setExpanded((prev) => {
      const next = !prev;
      storeExpanded(resolvedKey, next);
      return next;
    });
  }, [resolvedKey]);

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

  // contentId 等 Hook 必须在条件 return 之前调用（Rules of Hooks），
  // 否则流式中 thinking 从空变非空时 Hook 数量变化会导致渲染异常；
  // useId 纯函数生成，替代原 Math.random 方案（render 期间不纯 + SSR 不稳定）
  const contentId = useId();

  // 无思考内容时不渲染
  if (!thinking || thinking.trim().length === 0) return null;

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
            isStreaming && "animate-pulse text-info",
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

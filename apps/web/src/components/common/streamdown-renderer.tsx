"use client";

import { memo, useMemo, useCallback, useEffect, useRef, useState, type ReactNode, type ComponentType } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import rehypeKatex from "rehype-katex";
import rehypeHighlight from "rehype-highlight";
import { stripInternalReasoningHeaders } from "@/lib/normalize-markdown";
import { extractThinkingBlocks } from "@/lib/extract-thinking-blocks";
import { repairStreamingMarkdown, neutralizeStrayTildes, splitStableSegments } from "@/lib/streaming-markdown";
import { ExternalLinkGuardModal } from "@/components/common/external-link-guard";
import { ThinkingBlock } from "@/components/common/thinking-block";
import { Copy, Download } from "lucide-react";
import { ResearchReportCard } from "@/components/research/research-report-card";
import { REPORT_CARD_LANG, decodeReportPayload } from "@/lib/research-report-card-block";

// highlight.js 样式（深色主题）
import "highlight.js/styles/github-dark.css";

// KaTeX 样式
import "katex/dist/katex.min.css";

// 流式优化：插件数组提升为模块级常量，保证引用稳定（ReactMarkdown 每帧重建
// props 中的内联数组会使 memo 化的稳定段缓存失效，分段优化将完全失效）
const REMARK_PLUGINS = [remarkGfm, remarkMath] as const;
const REHYPE_PLUGINS = [rehypeKatex, rehypeHighlight] as const;

/**
 * 流式分段渲染的核心：
 * - 稳定段（除最后一段外的所有段落）内容不再变化，memo 使其跳过重解析/重渲染，
 *   每帧成本从 O(全文) 降为 O(尾段)
 * - 尾段（活跃段）每帧全量解析，附加 streaming-tail 类供光标伪元素挂载
 * - 完成态（isStreaming=false）单块渲染，无分段开销
 */
const StreamdownSegment = memo(function StreamdownSegment({
  content,
  isTail,
  components,
}: {
  content: string;
  isTail?: boolean;
  components: Components;
}) {
  return (
    <div className={isTail ? "streamdown-segment streaming-tail" : "streamdown-segment"}>
      <ReactMarkdown remarkPlugins={[...REMARK_PLUGINS]} rehypePlugins={[...REHYPE_PLUGINS]} components={components}>
        {content}
      </ReactMarkdown>
    </div>
  );
});

function renderMarkdownComponents(
  handleLinkClick: (url: string, e: React.MouseEvent) => void,
): Components {
  return {
    pre: ({ className, children, ...props }) => (
      <CodeBlock className={className} {...props}>
        {children}
      </CodeBlock>
    ),
    a: ({ href, children, ...props }) => {
      const url = href || "";
      const isExternal = url.startsWith("http://") || url.startsWith("https://");
      // 检测是否为来源标注链接（如 [来源1]、[来源59]）
      // 这类链接在深度研究报告中密集出现，若用主题色（紫色）渲染会过于刺眼影响阅读
      // 改用柔和的 muted-foreground 灰色，保持可点击但不干扰正文阅读
      const childText = typeof children === "string"
        ? children
        : Array.isArray(children)
          ? children.map((c) => (typeof c === "string" ? c : "")).join("")
          : "";
      const isSourceRef = /^\[来源\d+\]$/.test(childText.trim());
      const linkClassName = isSourceRef
        ? "text-muted-foreground underline underline-offset-2 hover:text-foreground"
        : "text-brand-primary underline underline-offset-2 hover:text-brand-primary/80";
      if (isExternal) {
        return (
          <a
            href={url}
            onClick={(e) => handleLinkClick(url, e)}
            target="_blank"
            rel="noopener noreferrer"
            className={linkClassName}
            {...props}
          >
            {children}
          </a>
        );
      }
      return (
        <a
          href={url}
          className={linkClassName}
          {...props}
        >
          {children}
        </a>
      );
    },
    table: ({ children }) => <MarkdownTableBlock>{children}</MarkdownTableBlock>,
    thead: ({ children }) => <thead className="bg-muted/50">{children}</thead>,
    th: ({ children }) => (
      <th className="border border-border px-3 py-2 text-left align-top font-medium break-words">
        {children}
      </th>
    ),
    td: ({ children }) => (
      <td className="border border-border px-3 py-2 align-top break-words">{children}</td>
    ),
    img: ({ src, alt, ...imgProps }) => (
      <img
        src={typeof src === "string" ? src : undefined}
        alt={alt || ""}
        loading="lazy"
        referrerPolicy="no-referrer"
        className="my-2 max-w-full rounded-md border border-border"
        {...imgProps}
      />
    ),
  };
}

/**
 * StreamdownRenderer —— 基于 react-markdown + remark-gfm + rehype-highlight 的 Markdown 渲染器
 *
 * 渲染能力：
 * - remark-gfm：GFM 表格、任务列表、删除线、自动链接
 * - remark-math + rehype-katex：KaTeX 数学公式（行内 $...$ / 块级 $$...$$）
 * - rehype-highlight：highlight.js 代码语法高亮（支持 200+ 语言）
 * - rehype-sanitize：默认开启，防止 XSS
 * - stripInternalReasoningHeaders：内容安全预处理（截断内部推理泄露）
 *
 * 为什么不用 Streamdown：
 * Streamdown 2.5.0 在代码块渲染中存在换行符丢失的 bug（content 有 34 个换行符，
 * DOM pre/code 中只剩 1 个），排除了所有配置项后确认是库本身问题。
 * react-markdown 作为成熟稳定的替代方案，代码块换行符保留正确。
 */

function CodeBlock({
  className,
  children,
  ...props
}: React.HTMLAttributes<HTMLPreElement> & { className?: string }) {
  const [copied, setCopied] = useState(false);

  const codeContent = useMemo(() => {
    let text = "";
    const extract = (node: React.ReactNode): void => {
      if (typeof node === "string" || typeof node === "number") {
        text += String(node);
      } else if (Array.isArray(node)) {
        node.forEach(extract);
      } else if (node && typeof node === "object") {
        const el = node as React.ReactElement<{ children?: React.ReactNode }>;
        if (el.props?.children) {
          extract(el.props.children);
        }
      }
    };
    extract(children);
    return text;
  }, [children]);

  const language = useMemo(() => {
    const findCode = (node: React.ReactNode): string | null => {
      if (Array.isArray(node)) {
        for (const child of node) {
          const found = findCode(child);
          if (found) return found;
        }
      } else if (node && typeof node === "object" && "props" in (node as React.ReactElement)) {
        const el = node as React.ReactElement<{ className?: string; children?: React.ReactNode }>;
        if (el.type === "code" && el.props?.className) {
          const cls = el.props.className;
          const match = cls.match(/language-(\S+)/);
          if (match) return match[1];
        }
        if (el.props?.children) {
          const found = findCode(el.props.children);
          if (found) return found;
        }
      }
      return null;
    };
    return findCode(children) || "";
  }, [children]);

  const handleCopy = useCallback(() => {
    if (!codeContent) return;
    navigator.clipboard.writeText(codeContent).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    });
  }, [codeContent]);

  const handleDownload = useCallback(() => {
    if (!codeContent) return;
    const ext = language || "txt";
    const blob = new Blob([codeContent], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `code.${ext}`;
    a.click();
    URL.revokeObjectURL(url);
  }, [codeContent, language]);

  // 2026-08-30 持久化修复：识别「报告折叠卡片」代码块，渲染为可交互卡片而非代码。
  // 放在所有 hook 之后，避免条件提前 return 违反 Rules of Hooks。
  if (language === REPORT_CARD_LANG) {
    const payload = decodeReportPayload(codeContent);
    if (payload) return <ResearchReportCard payload={payload} />;
  }

  return (
    <div className="my-4 w-full overflow-hidden rounded-lg border border-border bg-background">
      <div className="flex h-9 items-center justify-between border-b border-border/60 px-3">
        <span className="font-mono lowercase text-xs text-muted-foreground">
          {language || "code"}
        </span>
        <div className="flex items-center gap-1">
          <button
            onClick={handleDownload}
            className="cursor-pointer rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            title="Download file"
            type="button"
          >
            <Download className="h-3.5 w-3.5" />
          </button>
          <button
            onClick={handleCopy}
            className="cursor-pointer rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            title={copied ? "Copied" : "Copy Code"}
            type="button"
          >
            <Copy className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
      <div className="markdown-code-pre overflow-x-auto p-4 text-sm">
        {children}
      </div>
    </div>
  );
}

function MarkdownTableBlock({ children }: { children?: React.ReactNode }) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [isScrollable, setIsScrollable] = useState(false);

  useEffect(() => {
    const element = containerRef.current;
    if (!element) return;

    const update = () => {
      setIsScrollable(element.scrollWidth > element.clientWidth + 1);
    };
    update();

    const observer =
      typeof ResizeObserver !== "undefined" ? new ResizeObserver(update) : null;
    observer?.observe(element);
    window.addEventListener("resize", update);

    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", update);
    };
  }, []);

  return (
    <div
      ref={containerRef}
      data-testid="markdown-table-scroll"
      className="my-4 max-w-full overflow-x-auto rounded-md border border-border"
    >
      <table className="w-full min-w-full border-collapse text-sm align-top">
        {children}
      </table>
      {isScrollable && (
        <p className="border-t border-border/60 px-3 py-1.5 text-[11px] text-muted-foreground">
          表格较宽，可左右滑动查看
        </p>
      )}
    </div>
  );
}

function StreamdownRendererImpl({
  content,
  isStreaming = false,
  reasoning,
}: {
  content: string;
  isStreaming?: boolean;
  reasoning?: string;
}) {
  // 思考过程来源优先级：
  //   1. reasoning prop（DeepSeek/Qwen 等模型通过 SSE { reasoning: text } 帧独立传输的 reasoning_content）
  //   2. extractThinkingBlocks(content)（兜底：部分模型将 <think> 标签内联在 content 中）
  // 两者都为空时 ThinkingBlock 不渲染
  const { thinking: extractedThinking, content: withoutThinking } = useMemo(
    () => extractThinkingBlocks(content),
    [content],
  );
  const thinking = reasoning || extractedThinking;
  // 尾部/中部内部推理标题仍由 stripInternalReasoningHeaders 处理（职责不重叠）
  const safeContent = useMemo(() => stripInternalReasoningHeaders(withoutThinking), [withoutThinking]);
  // 孤立 ~ 转义：流式/完成两条路径都要执行，否则 remark-gfm 会把
  // "7~10°C"、"1~12 小时" 这类正文中的成对 ~ 误判为删除线；
  // 流式路径再叠加 repairStreamingMarkdown 闭合暂态语法（其内部已含转义，幂等）
  const renderContent = useMemo(
    () => (isStreaming ? repairStreamingMarkdown(safeContent) : neutralizeStrayTildes(safeContent)),
    [isStreaming, safeContent],
  );

  const [linkCheck, setLinkCheck] = useState<{ url: string; open: boolean } | null>(null);

  const handleLinkClick = useCallback((url: string, e: React.MouseEvent) => {
    e.preventDefault();
    setLinkCheck({ url, open: true });
  }, []);

  const handleLinkClose = useCallback(() => setLinkCheck(null), []);

  // components 引用稳定化：流式期间每帧重建内联对象会使所有 StreamdownSegment
  // 的 memo 失效，导致分段优化完全失效
  const markdownComponents = useMemo(
    () => renderMarkdownComponents(handleLinkClick),
    [handleLinkClick],
  );

  // 分段切分：流式期间按稳定段+尾段渲染；完成态单段渲染（切分无收益）
  const segments = useMemo(
    () => (isStreaming ? splitStableSegments(renderContent) : [renderContent]),
    [isStreaming, renderContent],
  );

  return (
    <div className="markdown-renderer text-sm leading-7 text-foreground/90 min-w-0 max-w-full">
      {thinking && (
        <ThinkingBlock thinking={thinking} isStreaming={isStreaming} />
      )}
      <div className={isStreaming ? "streamdown-streaming" : undefined}>
        {segments.map((segment, index) => (
          <StreamdownSegment
            key={segments.length === 1 ? "single" : `seg-${index}`}
            content={segment}
            isTail={isStreaming && index === segments.length - 1 && segments.length > 1}
            components={markdownComponents}
          />
        ))}
      </div>
      {linkCheck?.open && (
        <ExternalLinkGuardModal
          isOpen={linkCheck.open}
          url={linkCheck.url}
          onClose={handleLinkClose}
          onConfirm={() => {
            window.open(linkCheck.url, "_blank", "noopener,noreferrer");
            handleLinkClose();
          }}
        />
      )}
    </div>
  );
}

export const StreamdownRenderer = memo(StreamdownRendererImpl);

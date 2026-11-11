"use client";

import {
  memo,
  useMemo,
  useCallback,
  useEffect,
  useRef,
  useState,
  useContext,
  createContext,
  type ReactNode,
  type ComponentType,
} from "react";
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
import { Copy, Download, Eye, ChevronDown, ChevronUp } from "lucide-react";
import { useHtmlPreviewStore } from "@/stores/html-preview-store";

// 注意：katex.min.css 与 github-dark.css 已在 app/layout.tsx 全局引入。
// 不应在本懒加载（next/dynamic）模块内重复副作用 import CSS——
// 动态 chunk 内的 CSS 子块会在 Turbopack dev 下使 import() 挂起，
// 触发 MarkdownRenderer 的"Loading chunk timeout → 降级纯文本"（chunk 加载失败）。
// 全局 CSS 已覆盖 KaTeX 公式类名与 rehype-highlight 输出的高亮类，去掉后样式不受影响。

// 流式优化：插件数组提升为模块级常量，保证引用稳定（ReactMarkdown 每帧重建
// props 中的内联数组会使 memo 化的稳定段缓存失效，分段优化将完全失效）
const REMARK_PLUGINS = [remarkGfm, remarkMath] as const;
const REHYPE_PLUGINS = [rehypeKatex, rehypeHighlight] as const;

// 超长代码折叠：代码块行数超过此阈值时，生成完成后默认折叠，用户点击展开。
// 解决对话中一次性输出数百行 HTML/PPT 代码导致代码框过高、影响阅读的问题。
const COLLAPSE_LINE_THRESHOLD = 24;

// 把 isStreaming 下发给 CodeBlock，用于「流式结束瞬间自动折叠超长代码」。
// renderMarkdownComponents 工厂不接收 isStreaming，用 Context 穿透以避免
// 改动工厂在所有调用点的公共签名。
const CodeBlockStreamingContext = createContext(false);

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
      // 这类链接在深度研究报告中密集出现，若用品牌紫（text-brand）渲染会过于刺眼影响阅读
      // 改用柔和的 muted-foreground 浅灰色，保持可点击但不干扰正文阅读
      const childText = typeof children === "string"
        ? children
        : Array.isArray(children)
          ? children.map((c) => (typeof c === "string" ? c : "")).join("")
          : "";
      // 注意：Markdown 链接 [来源2](url) 渲染后的锚文本是「来源2」（方括号是 Markdown
      // 语法本身，不会进入 <a> 子文本），因此正则必须接受无括号形态，同时兼容
      // 「来源 2」（含空格/换行）与「[来源2]」「来源[2]」（模型直出括号）等变体。
      const isSourceRef = /^\[?\s*来源\s*[\[（(]?\s*\d+\s*[\]）)]?\s*\]?$/.test(childText.trim());
      const linkClassName = isSourceRef
        ? "text-muted-foreground underline underline-offset-2 hover:text-foreground"
        : "text-brand underline underline-offset-2 hover:text-brand/80";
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

  // 超长代码折叠状态
  const isStreaming = useContext(CodeBlockStreamingContext);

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

  // 2026-09-06 代码框「眼睛」预览：HTML/SVG 等网页代码块，点击后右侧打开沙箱预览。
  // 代码仍留在对话框，右侧边栏只展示真实 HTML 渲染效果（数据源 = 当前代码块内容）。
  const isHtmlPreviewable = useMemo(() => {
    const lang = language.toLowerCase();
    return ["html", "htm", "xhtml", "html+svg", "svg", "xml"].includes(lang);
  }, [language]);

  const handlePreview = useCallback(() => {
    if (!codeContent) return;
    useHtmlPreviewStore.getState().openPreview(codeContent, {
      title: language.toLowerCase() === "svg" ? "SVG 效果预览" : "HTML 效果预览",
      // previewKey 稳定复用：同一代码块重复点击不重载 iframe；内容变化时 key 随之变化
      key: `${language}:${codeContent.length}:${codeContent.slice(0, 24)}`,
    });
  }, [codeContent, language]);

  // 2026-09-06 超长代码折叠：行数超过阈值视为「超长」，生成完成后默认折叠，
  // 用户点击展开后再阅读，避免对话框被数百行 HTML/PPT 代码拉得过长。
  const lineCount = useMemo(() => {
    if (!codeContent) return 0;
    return codeContent.split("\n").length;
  }, [codeContent]);

  const isLongCode = lineCount > COLLAPSE_LINE_THRESHOLD;

  // 初始不再流式（如已完成的代码块渲染/历史消息重挂载）且超长时，默认折叠。
  // 流式期间保持展开以展示生成过程；流式结束瞬间（isStreaming true→false）
  // 且超长时自动折叠。手动展开/折叠后通过 userCollapsed 覆盖，不再自动干预。
  const [userCollapsed, setUserCollapsed] = useState<boolean | null>(null);
  const wasStreamingRef = useRef(isStreaming);

  useEffect(() => {
    const autoCollapse = isLongCode && !isStreaming && wasStreamingRef.current;
    wasStreamingRef.current = isStreaming;
    // 仅当用户尚未手动干预时，才按「流式结束」自动折叠
    if (autoCollapse && userCollapsed === null) {
      setUserCollapsed(true);
    }
  }, [isStreaming, isLongCode, userCollapsed]);

  const isCollapsed =
    userCollapsed !== null ? userCollapsed : isLongCode && !isStreaming;

  const toggleCollapsed = useCallback(() => {
    setUserCollapsed((c) => (c === null ? !(isLongCode && !isStreaming) : !c));
  }, [isLongCode, isStreaming]);

  // 2026-09-06 退役说明：V1「报告折叠卡片」（research-report-card 代码块）随
  // Gemini 双栏 studio 一并下线（镜像推送链路已删除），此处不再识别该语言。
  return (
    <div className="relative my-4 w-full overflow-hidden rounded-lg border border-border bg-background">
      <div className="flex h-9 items-center justify-between border-b border-border/60 px-3">
        <span className="font-mono lowercase text-xs text-muted-foreground">
          {language || "code"}
        </span>
        <div className="flex items-center gap-1">
          {isLongCode && (
            <button
              onClick={toggleCollapsed}
              className="flex shrink-0 cursor-pointer items-center gap-1 rounded-md px-1.5 py-1 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
              title={isCollapsed ? "展开代码" : "折叠代码"}
              type="button"
              data-testid="code-block-collapse-toggle"
            >
              {isCollapsed ? (
                <ChevronDown className="h-3.5 w-3.5" />
              ) : (
                <ChevronUp className="h-3.5 w-3.5" />
              )}
              <span>{isCollapsed ? "展开" : "折叠"}</span>
            </button>
          )}
          {isHtmlPreviewable && (
            <button
              onClick={handlePreview}
              className="cursor-pointer rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
              title="预览网页效果"
              type="button"
              data-testid="code-block-html-preview"
            >
              <Eye className="h-3.5 w-3.5" />
            </button>
          )}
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
      <div
        className={[
          "markdown-code-pre overflow-x-auto p-4 text-sm",
          isCollapsed ? "max-h-[280px] overflow-hidden" : "",
        ]
          .filter(Boolean)
          .join(" ")}
      >
        {children}
      </div>
      {isCollapsed && (
        <>
          <div className="pointer-events-none absolute inset-x-0 bottom-0 h-20 bg-gradient-to-t from-background to-transparent" />
          <button
            onClick={() => setUserCollapsed(false)}
            className="absolute inset-x-0 bottom-0 top-9 cursor-zoom-in"
            aria-label="展开代码"
            data-testid="code-block-collapsed-cover"
          />
        </>
      )}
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
      <CodeBlockStreamingContext.Provider value={isStreaming}>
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
      </CodeBlockStreamingContext.Provider>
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

"use client";

import { useMemo, useState, type ComponentPropsWithoutRef, type ElementType } from "react";
import { Check, Copy } from "lucide-react";
import { repairMarkdownTables, validateTableIntegrity } from "@/lib/markdown-table-repair";
import { normalizeMarkdown } from "@/lib/normalize-markdown";
import { tryRenderAsTable } from "./fallback-table-renderer";
import MarkdownBlocks from "./markdown/markdown-blocks";
import { getRemarkPlugins, getRehypePlugins } from "./markdown/markdown-config";

/**
 * AI 消息 Markdown 渲染实现（分块 memo 化 + 完整插件链）
 * —— 重型依赖，由 markdown-renderer.tsx 以 next/dynamic(ssr:false) 懒加载，
 *    避免 react-markdown 进入引用页面（对话区 / 工作流执行 / 设置）的首屏编译图
 *
 * 架构（v3.44.03-dev，移植 LibreChat 核心架构 + 保留项目预处理优势）：
 *   预处理层（项目自有，解决 LLM 畸形输出）：
 *     normalizeMarkdown → repairMarkdownTables → validateTableIntegrity
 *   分块层（移植 LibreChat）：
 *     splitMarkdownIntoBlocks —— mdast 解析按顶层节点切片
 *   渲染层（移植 LibreChat + 项目样式）：
 *     MarkdownBlocks —— 每块独立 memo 化，流式输出时只重渲染最后一块
 *   插件链（移植 LibreChat）：
 *     remark: remarkGfm + remarkMath
 *     rehype: rehypeKatex + rehypeHighlight
 *   兜底层（项目自有）：
 *     Paragraph-to-Table Fallback —— 表格降级为 p 时重新渲染为 HTML table
 *     MarkdownErrorBoundary —— 渲染异常降级为纯文本
 *
 * 样式原则（深度优化版 v2，AGENTS.md §11.5）：
 *  1. 中性色为主：标题用 foreground（白灰），代码块用中性色，避免 primary 紫蓝滥用
 *  2. 标题层级清晰：h1/h2/h3 字号阶梯明显，h2 加底边框作为视觉分隔
 *  3. 列表缩进递进：一级 pl-6、嵌套自动递增
 *  4. 段落呼吸感：my-2 而非 my-1.5，长内容易读
 *  5. 代码块去紫色：内联代码改用 foreground/85，块代码用 background + border
 *  6. 引用块去紫色：边框改用 border（中性灰），加 bg-accent/30 浅色背景
 */

/** 提取代码块语言标识 */
function extractLang(className?: string): string {
  if (!className) return "";
  const match = className.match(/language-(\w+)/);
  return match ? match[1] : "";
}

// ===== 组件映射（提取到模块级，保证引用稳定，使 MarkdownBlocks memo 生效）=====

const HeadingComponents: Partial<{ [K in "h1" | "h2" | "h3" | "h4" | "h5" | "h6"]: ElementType }> = {
  h1: ({ children }) => (
    <h1 className="text-lg font-bold text-foreground mt-4 mb-2 pb-1.5 border-b border-border first:mt-0">
      {children}
    </h1>
  ),
  h2: ({ children }) => (
    <h2 className="text-base font-bold text-foreground mt-4 mb-2 pl-2.5 border-l-[3px] border-l-foreground/60 first:mt-0">
      {children}
    </h2>
  ),
  h3: ({ children }) => (
    <h3 className="text-[15px] font-semibold text-foreground mt-3 mb-1.5 first:mt-0">
      {children}
    </h3>
  ),
  h4: ({ children }) => (
    <h4 className="text-sm font-semibold text-foreground/95 mt-2.5 mb-1 first:mt-0">
      {children}
    </h4>
  ),
  h5: ({ children }) => (
    <h5 className="text-[13px] font-medium text-foreground/85 mt-2 mb-1 first:mt-0">
      {children}
    </h5>
  ),
  h6: ({ children }) => (
    <h6 className="text-xs font-medium text-muted-foreground mt-2 mb-1 first:mt-0 uppercase tracking-wide">
      {children}
    </h6>
  ),
};

/** 段落（含表格兜底检测）—— 当 remark-gfm 因表格语法破损将表格降级为 <p> 时，在此检测并渲染为 FallbackTable */
function ParagraphComponent({ children }: { children?: React.ReactNode }) {
  const fallbackTable = tryRenderAsTable(children);
  if (fallbackTable) {
    return <>{fallbackTable}</>;
  }
  return (
    <p className="text-sm leading-7 text-foreground/90 my-3 first:mt-0 last:mb-0">
      {children}
    </p>
  );
}

/** 行内样式：去紫蓝色 */
const InlineStyleComponents = {
  strong: ({ children }: { children?: React.ReactNode }) => (
    <strong className="font-semibold text-foreground">{children}</strong>
  ),
  em: ({ children }: { children?: React.ReactNode }) => (
    <em className="italic text-foreground/80">{children}</em>
  ),
  del: ({ children }: { children?: React.ReactNode }) => (
    <del className="line-through text-muted-foreground">{children}</del>
  ),
  a: ({ href, children }: { href?: string; children?: React.ReactNode }) => (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className="text-brand-blue hover:underline underline-offset-2"
    >
      {children}
    </a>
  ),
};

/** 列表：递进缩进 + 嵌套差异化 */
const ListComponents = {
  ul: ({ children }: { children?: React.ReactNode }) => (
    <ul className="list-disc list-outside pl-6 my-3 space-y-2 text-sm leading-7 text-foreground/90 marker:text-muted-foreground/60">
      {children}
    </ul>
  ),
  ol: ({ children }: { children?: React.ReactNode }) => (
    <ol className="list-decimal list-outside pl-6 my-3 space-y-2 text-sm leading-7 text-foreground/90 marker:text-muted-foreground/70">
      {children}
    </ol>
  ),
  li: ({ children }: { children?: React.ReactNode }) => (
    <li className="pl-1 leading-7">{children}</li>
  ),
};

/** 引用块：去紫色边框，改中性色 + 浅色背景 */
function BlockquoteComponent({ children }: { children?: React.ReactNode }) {
  return (
    <blockquote className="border-l-2 border-border pl-3.5 my-4 py-2 bg-accent/30 rounded-r-md text-muted-foreground text-sm leading-7 break-words">
      {children}
    </blockquote>
  );
}

/** 代码块（去紫蓝色，改中性色）—— 含复制按钮 + 语法高亮（rehype-highlight 已处理 token 分类） */
function CodeComponent({
  className,
  children,
  ...props
}: ComponentPropsWithoutRef<"code">) {
  const isInline = !className;
  const [copied, setCopied] = useState(false);

  if (isInline) {
    return (
      <code
        className="bg-accent text-foreground/85 text-[0.85em] px-1.5 py-0.5 rounded font-mono break-words whitespace-pre-wrap border border-border/60"
        {...props}
      >
        {children}
      </code>
    );
  }
  const lang = extractLang(className);
  const rawCode = String(children ?? "").trim();

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(rawCode);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch (err) {
      console.error("Failed to copy code: ", err);
    }
  };

  return (
    <div className="my-3 rounded-lg border border-border overflow-hidden bg-background">
      {/* 顶部栏：语言标签与复制按钮 */}
      <div className="flex items-center justify-between bg-sidebar px-3 py-1.5 border-b border-border">
        <span className="text-[11px] text-muted-foreground font-mono">
          {lang || "code"}
        </span>
        <button
          onClick={handleCopy}
          className="flex items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground transition-colors cursor-pointer"
          title="Copy to clipboard"
        >
          {copied ? (
            <>
              <Check className="h-3.5 w-3.5 text-green-500" />
              <span className="text-green-500">已复制</span>
            </>
          ) : (
            <>
              <Copy className="h-3.5 w-3.5" />
              <span>复制</span>
            </>
          )}
        </button>
      </div>
      {/* 代码内容：添加自动换行。rehype-highlight 会添加 hljs class 实现 token 着色 */}
      <pre className="overflow-x-auto whitespace-pre-wrap break-words bg-background">
        <code
          className={`block text-xs leading-6 px-3.5 py-3 font-mono text-foreground/80 whitespace-pre-wrap break-words ${className ?? ""}`}
          {...props}
        >
          {children}
        </code>
      </pre>
    </div>
  );
}

/** 表格：优化间距与可读性 */
const TableComponents = {
  table: ({ children }: { children?: React.ReactNode }) => (
    <div className="overflow-x-auto my-4 rounded-lg border border-border/80 shadow-sm">
      <table className="w-full text-sm border-collapse divide-y divide-border/50 table-auto">
        {children}
      </table>
    </div>
  ),
  thead: ({ children }: { children?: React.ReactNode }) => (
    <thead className="bg-sidebar border-b border-border">{children}</thead>
  ),
  tbody: ({ children }: { children?: React.ReactNode }) => (
    <tbody className="divide-y divide-border/50">{children}</tbody>
  ),
  th: ({ children }: { children?: React.ReactNode }) => (
    <th className="px-3.5 py-2.5 text-left text-xs font-semibold text-foreground whitespace-nowrap border-b border-border">
      {children}
    </th>
  ),
  td: ({ children }: { children?: React.ReactNode }) => (
    <td className="px-3.5 py-2.5 text-foreground/80 align-top border-b border-border/30">
      {children}
    </td>
  ),
  tr: ({ children }: { children?: React.ReactNode }) => (
    <tr className="even:bg-accent/20 hover:bg-accent/40 transition-colors">{children}</tr>
  ),
};

export default function MarkdownRendererImpl({ content }: { content: string }) {
  // 容错预处理（调用顺序很关键，不可随意调换）：
  // 1. normalizeMarkdown 内部步骤：
  //    1a. reconstructCompressedTable：重建"整个表格压缩成单行"的极端情况（必须最先）
  //    1b. closeUnclosedCodeFences：闭合未配对的代码块围栏
  //    1c. closeUnclosedBold：闭合未配对的加粗
  //    1d. ensureTableBlankLines：表格前后补空行（必须最后，需要表格已分行）
  // 2. repairMarkdownTables：修复"部分行被压缩到同一行"（如表头+分隔行+数据行在一行）
  //    —— 必须在 normalizeMarkdown 之后，因为 reconstructCompressedTable 已经把压缩表格拆为多行，
  //       repairMarkdownTables 只需处理剩余的行内压缩问题
  // 3. validateTableIntegrity：表格完整性校验（缺分隔行自动插入，列数对齐）
  const repairedContent = useMemo(
    () => validateTableIntegrity(repairMarkdownTables(normalizeMarkdown(content))),
    [content],
  );

  // 插件链（懒加载 + 模块级缓存，避免 react-markdown 重建 processor）
  const remarkPlugins = useMemo(() => getRemarkPlugins(), []);
  const rehypePlugins = useMemo(() => getRehypePlugins(), []);

  // 组件映射（useMemo 缓存，保证引用稳定，使 MarkdownBlocks 的 per-block memo 生效）
  const components = useMemo<{ [nodeType: string]: ElementType }>(
    () => ({
      ...HeadingComponents,
      p: ParagraphComponent,
      ...InlineStyleComponents,
      ...ListComponents,
      blockquote: BlockquoteComponent,
      code: CodeComponent,
      ...TableComponents,
      hr: () => <hr className="my-5 border-border" />,
    }),
    [],
  );

  return (
    <div className="text-sm leading-7 text-foreground/90 space-y-2">
      <MarkdownBlocks
        content={repairedContent}
        remarkPlugins={remarkPlugins}
        rehypePlugins={rehypePlugins}
        components={components}
      />
    </div>
  );
}

"use client";

import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { useState } from "react";
import { Check, Copy } from "lucide-react";
import { repairMarkdownTables, validateTableIntegrity } from "@/lib/markdown-table-repair";
import { normalizeMarkdown } from "@/lib/normalize-markdown";

/**
 * AI 消息 Markdown 渲染实现（react-markdown + remark-gfm）
 * —— 重型依赖，由 markdown-renderer.tsx 以 next/dynamic(ssr:false) 懒加载，
 *    避免 react-markdown 进入引用页面（对话区 / 工作流执行 / 设置）的首屏编译图
 *
 * 样式原则（深度优化版 v2）：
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
  const repairedContent = validateTableIntegrity(repairMarkdownTables(normalizeMarkdown(content)));
  return (
    <div className="text-sm leading-7 text-foreground/90 space-y-2">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          // ===== 标题：阶梯层级 + h2/h3 加左侧色条增强可读性 =====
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

          // ===== 段落 =====
          p: ({ children }) => (
            <p className="text-sm leading-7 text-foreground/90 my-3 first:mt-0 last:mb-0">
              {children}
            </p>
          ),

          // ===== 行内样式：去紫蓝色 =====
          strong: ({ children }) => (
            <strong className="font-semibold text-foreground">
              {children}
            </strong>
          ),
          em: ({ children }) => (
            <em className="italic text-foreground/80">{children}</em>
          ),
          del: ({ children }) => (
            <del className="line-through text-muted-foreground">{children}</del>
          ),
          a: ({ href, children }) => (
            <a
              href={href}
              target="_blank"
              rel="noopener noreferrer"
              className="text-brand-blue hover:underline underline-offset-2"
            >
              {children}
            </a>
          ),

          // ===== 列表：递进缩进 + 嵌套差异化 =====
          ul: ({ children }) => (
            <ul className="list-disc list-outside pl-6 my-3 space-y-2 text-sm leading-7 text-foreground/90 marker:text-muted-foreground/60">
              {children}
            </ul>
          ),
          ol: ({ children }) => (
            <ol className="list-decimal list-outside pl-6 my-3 space-y-2 text-sm leading-7 text-foreground/90 marker:text-muted-foreground/70">
              {children}
            </ol>
          ),
          li: ({ children }) => (
            <li className="pl-1 leading-7">{children}</li>
          ),

          // ===== 引用块：去紫色边框，改中性色 + 浅色背景 =====
          blockquote: ({ children }) => (
            <blockquote className="border-l-2 border-border pl-3.5 my-4 py-2 bg-accent/30 rounded-r-md text-muted-foreground text-sm leading-7 break-words">
              {children}
            </blockquote>
          ),

          // ===== 分隔线 =====
          hr: () => <hr className="my-5 border-border" />,

          // ===== 代码块（去紫蓝色，改中性色） =====
          code: ({
            className,
            children,
            ...props
          }: React.ComponentPropsWithoutRef<"code">) => {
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
                {/* 代码内容：添加自动换行 */}
                <pre className="overflow-x-auto whitespace-pre-wrap break-words bg-background">
                  <code
                    className="block text-xs leading-6 px-3.5 py-3 font-mono text-foreground/80 whitespace-pre-wrap break-words"
                    {...props}
                  >
                    {children}
                  </code>
                </pre>
              </div>
            );
          },

          // ===== 表格：优化间距与可读性 =====
          table: ({ children }) => (
            <div className="overflow-x-auto my-4 rounded-lg border border-border/80 shadow-sm">
              <table className="w-full text-sm border-collapse divide-y divide-border/50 table-auto">
                {children}
              </table>
            </div>
          ),
          th: ({ children }) => (
            <th className="px-3 py-2 text-left font-semibold text-foreground whitespace-nowrap border-b border-border/50">
              {children}
            </th>
          ),
          td: ({ children }) => (
            <td className="px-3 py-2 text-foreground/90 whitespace-nowrap border-b border-border/30">
              {children}
            </td>
          ),
          thead: ({ children }) => (
            <thead className="bg-sidebar border-b border-border">
              {children}
            </thead>
          ),
          tbody: ({ children }) => (
            <tbody className="divide-y divide-border/50">{children}</tbody>
          ),
          th: ({ children }) => (
            <th className="px-3.5 py-2.5 text-left text-xs font-semibold text-foreground whitespace-nowrap">
              {children}
            </th>
          ),
          td: ({ children }) => (
            <td className="px-3.5 py-2.5 text-foreground/80 align-top">
              {children}
            </td>
          ),
          tr: ({ children }) => (
            <tr className="even:bg-accent/20 hover:bg-accent/40 transition-colors">
              {children}
            </tr>
          ),
        }}
      >
        {repairedContent}
      </ReactMarkdown>
    </div>
  );
}

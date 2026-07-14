/**
 * JSON 结构化表格渲染器
 *
 * 解决问题：LLM 生成的 Markdown 表格经常因格式破损（压缩、列错位、跨行加粗泄漏）
 *          导致前端渲染错乱。本组件通过 JSON 结构化数据渲染表格，100% 确定性，
 *          不存在"破损"问题。
 *
 * 触发条件：Markdown 内容中包含 ```json { "type": "table", ... } ``` 代码块
 *
 * 降级策略：JSON 解析失败时，回退到原始文本显示（带警告提示）
 *
 * 三域归属：前端渲染层（确定性渲染，替代 react-markdown 的表格解析）
 */

import { useMemo } from "react";
import { MarkdownRenderer } from "./markdown-renderer";

/** JSON 表格数据结构 */
export interface JsonTableData {
  type: "table";
  title?: string;
  columns: string[];
  rows: string[][];
}

/** 从文本中提取 JSON 表格数据 */
export function extractJsonTable(text: string): JsonTableData | null {
  // 匹配 ```json ... ``` 代码块
  const jsonBlockRegex = /```json\s*\n([\s\S]*?)\n```/g;
  let match;

  while ((match = jsonBlockRegex.exec(text)) !== null) {
    const jsonStr = match[1].trim();
    try {
      const parsed = JSON.parse(jsonStr);
      // 验证是否为表格结构
      if (
        parsed &&
        typeof parsed === "object" &&
        parsed.type === "table" &&
        Array.isArray(parsed.columns) &&
        Array.isArray(parsed.rows)
      ) {
        return parsed as JsonTableData;
      }
    } catch {
      // JSON 解析失败，继续尝试下一个代码块
      continue;
    }
  }

  return null;
}

/** 从文本中移除 JSON 表格代码块（用于混合渲染） */
export function removeJsonTableBlocks(text: string): string {
  return text.replace(/```json\s*\n[\s\S]*?\n```/g, "").trim();
}

/** JSON 表格渲染器组件 */
export function JsonTableRenderer({ content }: { content: string }) {
  const tableData = useMemo(() => extractJsonTable(content), [content]);
  const remainingText = useMemo(() => removeJsonTableBlocks(content), [content]);

  // 未检测到 JSON 表格，返回 null（由父组件处理）
  if (!tableData) return null;

  const { title, columns, rows } = tableData;

  return (
    <div className="space-y-3">
      {/* 标题 */}
      {title && <h3 className="text-base font-semibold text-foreground">{title}</h3>}

      {/* 表格容器 */}
      <div className="overflow-x-auto rounded-lg border border-border/80 shadow-sm">
        <table className="w-full text-sm border-collapse divide-y divide-border/50 table-auto">
          <thead>
            <tr className="bg-muted/50">
              {columns.map((col, i) => (
                <th
                  key={i}
                  className="px-3 py-2 text-left font-semibold text-foreground whitespace-nowrap border-b border-border/50"
                >
                  {col}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, rowIdx) => (
              <tr key={rowIdx} className="hover:bg-muted/30 transition-colors">
                {row.map((cell, cellIdx) => (
                  <td
                    key={cellIdx}
                    className="px-3 py-2 text-foreground/90 border-b border-border/30"
                  >
                    {cell}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* 剩余文本（JSON 表格之外的内容，统一经过 MarkdownRenderer 管道） */}
      {remainingText && <MarkdownRenderer content={remainingText} />}
    </div>
  );
}

/** 降级渲染器：JSON 解析失败时的备用显示 */
export function JsonTableFallback({ content }: { content: string }) {
  return (
    <div className="space-y-2 p-3 rounded-lg bg-amber-500/10 border border-amber-500/30">
      <div className="flex items-center gap-2 text-sm font-medium text-amber-600">
        <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
        </svg>
        <span>表格数据格式异常，已降级显示</span>
      </div>
      <pre className="text-xs text-foreground/70 overflow-x-auto whitespace-pre-wrap font-mono">
        {content}
      </pre>
    </div>
  );
}

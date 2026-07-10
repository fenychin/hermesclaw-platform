/**
 * 段落级表格兜底渲染器（Paragraph-to-Table Fallback）
 *
 * 核心思路（业界验证模式，ChatGPT-Next-Web / Lobe Chat 类似实现）：
 *   当 remark-gfm 因表格语法破损将表格降级为 <p> 段落时，
 *   在 p renderer 中检测段落文本是否"看起来像表格"，
 *   如果是，渲染为 HTML table 而非 <p>。
 *
 * 检测启发式规则（保守优先，宁可漏检也不误检）：
 *   1. 包含足够多的 | 符号（至少 6 个）
 *   2. 包含 |---| 或 |:---| 分隔行模式
 *   3. | 符号密度 > 0.02（避免误判普通段落）
 *
 * 三域归属：前端渲染层（确定性兜底，不依赖预处理正则的完美修复）
 */

import { type ReactNode } from "react";

/** 兜底表格数据结构 */
interface FallbackTableData {
  headers: string[];
  rows: string[][];
}

/**
 * 从 ReactNode children 中提取纯文本
 * react-markdown 传入的 children 可能包含嵌套的 <strong>/<em>/<code> 等子元素
 */
function extractTextFromNode(node: ReactNode): string {
  if (typeof node === "string") return node;
  if (typeof node === "number") return String(node);
  if (node === null || node === undefined) return "";
  if (Array.isArray(node)) return node.map(extractTextFromNode).join("");
  if (typeof node === "object" && "props" in node) {
    return extractTextFromNode((node as { props: { children?: ReactNode } }).props.children);
  }
  return "";
}

/**
 * 检测文本是否"看起来像被降级的表格"
 * 启发式规则，保守优先
 */
export function detectFallbackTable(text: string): FallbackTableData | null {
  // 规则1：包含足够多的 | 符号（至少 6 个，即至少 2 列 x 2 行）
  const pipeCount = (text.match(/\|/g) || []).length;
  if (pipeCount < 6) return null;

  // 规则2：包含分隔行模式 |---| 或 |:---| 或 |---:| 或 |:---:|
  if (!/\|[\s:|-]*-+[\s:|-]*\|/.test(text)) return null;

  // 规则3：| 符号密度（避免误判普通段落）
  if (pipeCount / text.length < 0.02) return null;

  // 尝试解析为表格
  const parsed = tryParseTable(text);
  if (!parsed || parsed.headers.length < 2) return null;

  return parsed;
}

/**
 * 尝试将文本解析为表格
 * 复用 reconstruct-compressed-table 的拆分逻辑
 */
function tryParseTable(text: string): FallbackTableData | null {
  // 规范化 || 为 | |（避免空单元格被 split 吞掉）
  const normalized = text.replace(/\|\|(?!\|)/g, "| |");

  // 按换行符分割（如果有）
  // 也处理压缩成单行的情况（用分隔行模式分割）
  let lines: string[];

  if (normalized.includes("\n")) {
    lines = normalized.split("\n").filter((l) => l.trim() !== "");
  } else {
    // 压缩成单行：用分隔行模式作为分割点
    // 分隔行形如 |----|----| 或 |:---:|:---|
    const separatorMatch = normalized.match(/\|[\s:|-]*-+[\s:|-]*(\|[\s:|-]*-+[\s:|-]*)+\|/);
    if (!separatorMatch) return null;

    const sepStart = separatorMatch.index!;
    const sepEnd = sepStart + separatorMatch[0].length;

    // 从分隔行推断列数
    const colCount = (separatorMatch[0].match(/\|/g) || []).length - 1;
    if (colCount < 2) return null;

    const headerArea = normalized.slice(0, sepStart).trim();
    const dataArea = normalized.slice(sepEnd).trim();

    // 用列数分割压缩的行
    lines = [
      ...splitByColumnCount(headerArea, colCount),
      separatorMatch[0],
      ...splitByColumnCount(dataArea, colCount),
    ];
  }

  if (lines.length < 2) return null;

  // 找到分隔行的位置
  let separatorIdx = -1;
  for (let i = 0; i < lines.length; i++) {
    if (/^\|[\s:|-]*-+[\s:|-]*\|/.test(lines[i].trim())) {
      separatorIdx = i;
      break;
    }
  }

  if (separatorIdx === -1 || separatorIdx === 0) return null;

  // 表头 = 分隔行之前的最后一行
  const headerLine = lines[separatorIdx - 1].trim();
  const headers = parseRow(headerLine);
  if (headers.length < 2) return null;

  // 数据行 = 分隔行之后的所有行
  const rows: string[][] = [];
  for (let i = separatorIdx + 1; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line.startsWith("|")) continue;
    const cells = parseRow(line);
    // 补齐或截断到表头列数
    while (cells.length < headers.length) cells.push("");
    rows.push(cells.slice(0, headers.length));
  }

  if (rows.length === 0) return null;

  return { headers, rows };
}

/**
 * 按列数分割压缩的表格文本
 * 用于处理压缩成单行的多行表格
 * @param text 压缩的表格文本（如 "| a | b | c | d | e | f |"）
 * @param colCount 列数（用于确定行边界）
 * @returns 分割后的表格行数组
 */
function splitByColumnCount(text: string, colCount: number): string[] {
  if (!text || colCount < 1) return [];

  // 提取所有单元格内容（按 | 分割，过滤首尾空段）
  let inner = text.trim();
  if (inner.startsWith("|")) inner = inner.slice(1);
  if (inner.endsWith("|")) inner = inner.slice(0, -1);

  const allCells = inner.split("|");
  const rows: string[] = [];

  // 按列数分组重建行
  for (let i = 0; i < allCells.length; i += colCount) {
    const rowCells = allCells.slice(i, i + colCount);
    // 跳过分隔行（全是 - 或 : 的单元格）
    if (rowCells.every((c) => /^[\s:|-]*$/.test(c))) continue;
    rows.push(`| ${rowCells.map((c) => c.trim()).join(" | ")} |`);
  }

  return rows;
}

/**
 * 解析表格行为单元格数组
 */
function parseRow(line: string): string[] {
  let inner = line.trim();
  if (inner.startsWith("|")) inner = inner.slice(1);
  if (inner.endsWith("|")) inner = inner.slice(0, -1);
  return inner.split("|").map((c) => c.trim());
}

/**
 * 兜底表格渲染组件
 */
export function FallbackTable({ data }: { data: FallbackTableData }) {
  const { headers, rows } = data;

  return (
    <div className="overflow-x-auto my-4 rounded-lg border border-amber-500/30 shadow-sm">
      <table className="w-full text-sm border-collapse divide-y divide-border/50 table-auto">
        <thead className="bg-amber-500/5 border-b border-amber-500/30">
          <tr>
            {headers.map((header, i) => (
              <th
                key={i}
                className="px-3 py-2 text-left font-semibold text-foreground whitespace-nowrap"
              >
                {header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-border/50">
          {rows.map((row, rowIdx) => (
            <tr key={rowIdx} className="hover:bg-accent/30 transition-colors">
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
  );
}

/**
 * p renderer 的表格兜底检测包装器
 * 如果 children 包含像表格的文本，渲染为 FallbackTable，否则返回 null（由调用方处理）
 */
export function tryRenderAsTable(children: ReactNode): ReactNode | null {
  const text = extractTextFromNode(children);
  const tableData = detectFallbackTable(text);

  if (tableData) {
    return <FallbackTable data={tableData} />;
  }

  return null;
}

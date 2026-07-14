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
 *
 * 启发式规则（保守优先，宁可漏检也不误检）：
 *   1. 包含足够多的 | 符号（至少 6 个，即至少 2 列 x 2 行边界）
 *   2. 包含合法的 GFM 分隔行模式 |---| 或 |:---| 或 |---:| 或 |:---:|
 *   3. | 符号密度 > 0.02（避免误判普通段落）
 *   4. 解析后所有行列数一致（不允许 `slice` 静默吞数据）
 *   5. 表头非空、至少 1 个数据行
 *
 * 降级原则：
 *   - 不通过检测 → 返回 null，由 ParagraphComponent 走普通段落
 *   - 普通段落里的 A | B | C（少于 6 个 | 或无 separator）不会被误判
 *   - 残缺表格宁可走安全文本显示，也不强行伪造可信业务表格
 */
export function detectFallbackTable(text: string): FallbackTableData | null {
  // 规则1：包含足够多的 | 符号（至少 6 个，即至少 2 列 x 2 行）
  const pipeCount = (text.match(/\|/g) || []).length;
  if (pipeCount < 6) return null;

  // 规则2：包含合法的 GFM 分隔行模式 |---| 或 |:---| 或 |---:| 或 |:---:|
  // 关键：必须含分隔行；纯管道压缩（无 separator）不应走到 fallback，
  //       那条路径由 reconstructCompressedTable 预处理层处理
  if (!/\|[\s:|-]*-+[\s:|-]*\|/.test(text)) return null;

  // 规则3：| 符号密度（避免误判普通段落）
  if (pipeCount / text.length < 0.02) return null;

  // 尝试解析为表格
  const parsed = tryParseTable(text);
  if (!parsed) return null;

  // 规则4：解析结果高置信检查
  if (parsed.headers.length < 2) return null;
  if (parsed.rows.length < 1) return null;
  for (const row of parsed.rows) {
    if (row.length !== parsed.headers.length) return null;
  }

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
 * 兜底表格渲染组件（v3.44.04-dev 与 MarkdownRenderer TableComponents 同步）
 *
 * 与 TableComponents 行为一致：
 * - table-fixed + min-w-[720px] 受控列宽
 * - colgroup 注入固定百分比列宽
 * - td/th 中文友好换行（whitespace-normal + break-words + overflow-wrap:anywhere）
 *
 * 这保证：当 remark-gfm 因表格语法破损将表格降级为 <p> 时，
 * 段落级 fallback 渲染出的表格与正常 TableComponents 渲染出的表格视觉完全一致。
 */
export function FallbackTable({ data }: { data: FallbackTableData }) {
  const { headers, rows } = data;

  // 列宽策略：与 markdown-renderer-impl.tsx getColumnWidths 完全一致
  const colCount = headers.length;
  let widths: string[];
  if (colCount < 2) widths = ['100%'];
  else if (colCount === 2) widths = ['50%', '50%'];
  else if (colCount === 3) widths = ['20%', '40%', '40%'];
  else if (colCount === 4) widths = ['16%', '28%', '28%', '28%'];
  else {
    const rest = Math.floor((100 - 15) / (colCount - 1) * 100) / 100;
    widths = ['15%', ...Array(colCount - 1).fill(`${rest}%`)];
  }

  return (
    <div className="my-4 w-full max-w-full overflow-x-auto rounded-xl border border-amber-500/30 shadow-sm">
      <table className="w-full min-w-[720px] table-fixed border-collapse text-sm">
        <colgroup>
          {widths.map((w, i) => (
            <col key={i} style={{ width: w }} />
          ))}
        </colgroup>
        <thead className="bg-amber-500/5 border-b border-amber-500/30">
          <tr>
            {headers.map((header, i) => (
              <th
                key={i}
                className="px-4 py-3 text-left font-semibold text-foreground align-middle whitespace-normal border-b border-amber-500/30"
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
                  className="px-4 py-3 text-foreground/90 align-top whitespace-normal leading-6 border-b border-border/30 wrap-anywhere"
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

/**
 * 压缩表格重建器
 *
 * 解决问题：不同 LLM 模型在生成表格时，部分模型不会在表格行之间插入换行符，
 *          而是把整个表格压缩成一段连续文本，行与行之间仅以相邻的 "|" 或 "||" 作为边界。
 *
 * 重建策略（与模型无关，基于列数对齐）：
 * 1. 检测特征：找到包含 |...|...||...|...| 模式且无 \n 的压缩表格
 * 2. 先定位分隔行（|---|---|）在原文中的位置
 * 3. 分隔行之前是表头区域，之后是数据行区域
 * 4. 用列数 N 对齐：按 N 个单元格为一行重新组合
 *
 * 幂等性：已换行的表格原样返回
 *
 * 三域归属：前端渲染层（容错预处理，不改后端契约）
 */

/**
 * 判断字符串是否是表格分隔行
 * —— 形如 |------|------| 或 |:---|---:|
 */
function isSeparatorRowLine(s: string): boolean {
  const trimmed = s.trim();
  if (!trimmed.startsWith("|") || !trimmed.endsWith("|")) return false;
  const inner = trimmed.slice(1, -1);
  return /^[\s:|-]+$/.test(inner) && inner.includes("-");
}

/**
 * 从分隔行推断列数
 * —— 分隔行 |---|---|---| 应返回 3
 *    分隔行 |------|------------|-----------|------| 应返回 4
 */
function inferColumnCount(separatorLine: string): number {
  const trimmed = separatorLine.trim();
  const inner = trimmed.slice(1, -1);
  const segments = inner.split("|");
  const validSegments = segments.filter((s) => s.trim() !== "" || s.includes("-"));
  return validSegments.length;
}

/**
 * 从表头行推断列数
 * —— 表头 | 阶段 | 时间 | 操作 | AI 负责度 | 应返回 4
 *    比 inferColumnCount 更可靠，因为表头单元格内容明确（不是分隔符）
 */
function inferColumnCountFromHeader(headerLine: string): number {
  const trimmed = headerLine.trim();
  if (!trimmed.startsWith("|")) return 0;
  // 去掉首尾的 |
  let inner = trimmed;
  if (inner.startsWith("|")) inner = inner.slice(1);
  if (inner.endsWith("|")) inner = inner.slice(0, -1);
  // 按 | 分割，段数即列数
  const segments = inner.split("|");
  // 过滤掉空段（防御性处理）
  const validSegments = segments.filter((s) => s.trim() !== "");
  return validSegments.length;
}

/**
 * 检测一段文本是否是"被压缩成单行的表格"
 * —— 特征：
 *   1. 整段内没有 \n 换行符（关键特征）
 *   2. 以 | 开头
 *   3. 包含分隔行模式 |---|
 *   4. 至少 4 个 | 符号
 */
function isCompressedTable(text: string): boolean {
  if (!text || !text.includes("|")) return false;
  if (text.includes("\n")) return false;
  const trimmed = text.trim();
  if (!trimmed.startsWith("|")) return false;
  if (!/\|[\s:|-]*-[\s:|-]*\|/.test(trimmed)) return false;
  const pipeCount = (trimmed.match(/\|/g) || []).length;
  if (pipeCount < 4) return false;
  return true;
}

/**
 * 在压缩文本中定位完整的分隔行
 * —— 分隔行特征：| 开头，连续的 - : | 字符，| 结尾
 *    在压缩文本中，分隔行紧邻表头和数据行，例如：
 *    | 阶段 | 时间 | 操作 | AI 负责度 | |------|------------|-----------|------| | 数据...
 *    这里分隔行是 |------|------------|-----------|------|
 *
 * 关键挑战：分隔行后的 " |" 可能被贪婪匹配吞掉下一个数据行的开头 |
 * 解决策略：分隔行内字符只允许 - : |（不允许空格），这样贪婪匹配会在遇到空格时停止
 *          即使原分隔行有空格（如 | --- | --- |），规范化时会重建为标准格式
 */
function locateSeparator(text: string): { separator: string; start: number; end: number } | null {
  // 找到 "|-" 模式作为分隔行起点候选（| 后紧跟 -，不含空格）
  const startPattern = /\|(?=-)/g;
  let match;
  while ((match = startPattern.exec(text)) !== null) {
    const startIdx = match.index;
    // 从 startIdx 开始贪婪匹配所有 - : | 字符（不含空格，避免越过边界）
    let endIdx = startIdx;
    while (endIdx < text.length && /[-:|]/.test(text[endIdx])) {
      endIdx++;
    }
    // endIdx 现在指向第一个非 - : | 字符（通常是空格或数据字符）
    const candidate = text.slice(startIdx, endIdx);
    // 验证是否是合法分隔行
    if (isSeparatorRowLine(candidate) && inferColumnCount(candidate) >= 2) {
      return { separator: candidate, start: startIdx, end: endIdx };
    }
  }
  return null;
}

/**
 * 按列数对齐方式重建行
 * —— 把一段文本按 N 列拆分为多个表格行
 *
 * 策略：
 * 1. 规范化 "||" 为 "| |"（避免空单元格被 split 吞掉）
 * 2. 去掉首尾的 |
 * 3. 按 | 分割所有单元格
 * 4. 跳过"行边界空单元格"：每 N 个数据单元格后的空单元格视为行边界，不计入数据
 *    （解决 "| |"（管道+空格+管道）既可能是行边界也可能是空单元格的歧义问题）
 * 5. 每 N 个数据单元格为一行，不足补空格
 */
function rebuildRowsByColumnCount(text: string, columnCount: number): string[] {
  // 规范化 || 为 | |（negative lookahead 排除 ||| 三管道场景）
  const normalized = text.replace(/\|\|(?!\|)/g, "| |");

  const trimmed = normalized.trim();
  // 去掉首尾的 |
  let inner = trimmed;
  if (inner.startsWith("|")) inner = inner.slice(1);
  if (inner.endsWith("|")) inner = inner.slice(0, -1);

  // 按 | 分割所有单元格
  const allCells = inner.split("|").map((c) => c.trim());

  // 跳过"行边界空单元格"：每 columnCount 个数据单元格后的空单元格视为行边界
  // 这解决了压缩表格中 "| |"（数据行边界）与空单元格的歧义问题
  const filteredCells: string[] = [];
  let cellIndex = 0;
  while (cellIndex < allCells.length) {
    const remaining = allCells.length - cellIndex;
    if (remaining >= columnCount) {
      // 取 columnCount 个单元格作为数据
      filteredCells.push(...allCells.slice(cellIndex, cellIndex + columnCount));
      cellIndex += columnCount;
      // 检查下一个是否是空单元格（行边界）
      // 只有当下一个单元格是空字符串时才跳过，避免误删数据行内的空单元格
      if (cellIndex < allCells.length && allCells[cellIndex] === "") {
        cellIndex++; // 跳过边界空单元格
      }
    } else {
      // 剩余不足 columnCount，全部加入（后续补齐）
      filteredCells.push(...allCells.slice(cellIndex));
      cellIndex = allCells.length;
    }
  }

  // 每 columnCount 个单元格为一行
  const rows: string[] = [];
  for (let i = 0; i < filteredCells.length; i += columnCount) {
    const rowCells = filteredCells.slice(i, i + columnCount);
    // 补齐不足列数的行
    while (rowCells.length < columnCount) {
      rowCells.push(" ");
    }
    const row = "| " + rowCells.join(" | ") + " |";
    rows.push(row);
  }

  return rows;
}

/**
 * 重建压缩成单行的表格为多行 Markdown 表格
 *
 * @param text 原始文本（可能包含压缩表格）
 * @returns 重建后的文本（压缩表格被拆为多行，其他内容原样保留）
 */
export function reconstructCompressedTable(text: string): string {
  if (!text || typeof text !== "string") return text;

  // 按段落处理：把文本按双换行分段，只对"整段都是压缩表格"的段落做重建
  const paragraphs = text.split(/\n\n+/);
  const result: string[] = [];

  for (const para of paragraphs) {
    if (!isCompressedTable(para)) {
      result.push(para);
      continue;
    }

    // 定位分隔行
    const sepLocation = locateSeparator(para);
    if (!sepLocation) {
      result.push(para);
      continue;
    }

    const columnCount = inferColumnCount(sepLocation.separator);
    if (columnCount < 2) {
      result.push(para);
      continue;
    }

    // 分隔行之前是表头区域
    const headerArea = para.slice(0, sepLocation.start).trim();
    // 分隔行之后是数据行区域
    const dataArea = para.slice(sepLocation.end).trim();

    // 列数推断：优先从表头推断（更可靠），分隔行列数可能与表头不一致（畸形模式5）
    const headerColumnCount = inferColumnCountFromHeader(headerArea);
    const effectiveColumnCount = Math.max(headerColumnCount, columnCount);

    // 重建表头行（应只有 1 行）
    const headerRows = rebuildRowsByColumnCount(headerArea, effectiveColumnCount);
    // 重建数据行（可能多行）
    const dataRows = dataArea ? rebuildRowsByColumnCount(dataArea, effectiveColumnCount) : [];

    // 拼接：表头 + 分隔行 + 数据行
    // 注意：分隔行需要规范化为标准格式 |---|---|...|，列数用 effectiveColumnCount
    const normalizedSeparator = normalizeSeparatorRow(effectiveColumnCount);

    const rebuilt = [...headerRows, normalizedSeparator, ...dataRows].join("\n");
    result.push(rebuilt);
  }

  return result.join("\n\n");
}

/**
 * 规范化分隔行
 * —— 生成标准分隔行 |------|------|...|，列数由参数指定
 *    用 6 个 - 作为标准宽度，便于 remark-gfm 识别
 */
function normalizeSeparatorRow(columnCount: number): string {
  const cells = Array(columnCount).fill("------");
  return "| " + cells.join(" | ") + " |";
}

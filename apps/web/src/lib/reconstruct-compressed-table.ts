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
 * 检测一段文本是否是"被压缩成单行的无分隔行表格"
 * —— 某些模型生成表格时会省略分隔行，仅用 || 分隔各行，例如：
 *   | 文件 | 说明 || .env | 敏感信息... || docker-compose.yml | ... |
 * 特征：
 *   1. 整段内没有 \n 换行符
 *   2. 以 | 开头、以 | 结尾
 *   3. 至少 1 个 ||（即至少 2 行表格）
 *   4. 没有明确的分隔行模式 |---|
 *   5. 按 || 拆分后，表头以 | 开头结尾；后续部分以 | 结尾（可能省略开头 |）
 */
/**
 * 检测一段文本是否是"被压缩成单行的无分隔行表格"
 * —— 某些模型生成表格时会省略分隔行，仅用 || 分隔各行，例如：
 *   | 文件 | 说明 || .env | 敏感信息... || docker-compose.yml | ... |
 * 甚至表头末尾的 | 也可能省略：
 *   | 名称 | 值 || A | 100 |
 * 特征：
 *   1. 整段内没有 \n 换行符
 *   2. 以 | 开头、以 | 结尾
 *   3. 至少 1 个 ||（即至少 2 行表格）
 *   4. 没有明确的分隔行模式 |---|
 *   5. 按 || 拆分后，表头以 | 开头且包含至少一个 |；后续部分以 | 结尾
 */
function isCompressedTableWithoutSeparator(text: string): boolean {
  if (!text || !text.includes("|")) return false;
  if (text.includes("\n")) return false;
  const trimmed = text.trim();
  if (!trimmed.startsWith("|") || !trimmed.endsWith("|")) return false;
  // 必须没有明确分隔行；有分隔行应走主分支
  if (/\|[\s:|-]*-[\s:|-]*\|/.test(trimmed)) return false;
  const doublePipeMatches = trimmed.match(/\|\|/g);
  if (!doublePipeMatches || doublePipeMatches.length < 1) return false;
  // 按 || 拆分，并 trim 每部分（去除 || 边界的空格）
  const parts = trimmed.split("||").map((p) => p.trim());
  if (parts.length < 2) return false;
  // 表头必须以 | 开头，且包含至少一个内部 |（即至少 1 列）
  const header = parts[0];
  if (!/^\s*\|.+(\|)?\s*$/.test(header)) return false;
  // 后续每个部分必须包含 |（即像表格行），允许省略开头或末尾 |
  return parts.slice(1).every((part) => /\|/.test(part));
}

/**
 * 重建无分隔行的单行压缩表格
 * —— 按 || 拆分为表头+数据行，自动补标准分隔行
 */
function reconstructNoSeparatorTable(text: string): string {
  const parts = text.trim().split("||").map((p) => p.trim());

  // 规范化每一行
  const normalizedRows = parts.map((part, index) => {
    let trimmed = part.trim();
    if (index === 0) {
      // 表头可能省略末尾 |，补齐
      if (!trimmed.endsWith("|")) trimmed += " |";
    } else {
      // 数据行可能省略开头 | 或末尾 |
      if (!trimmed.startsWith("|")) trimmed = "| " + trimmed;
      if (!trimmed.endsWith("|")) trimmed += " |";
    }
    return trimmed;
  });

  // 从表头推断列数
  const headerCells = parseTableRow(normalizedRows[0]);
  const columnCount = Math.max(headerCells.length, 2);

  const separator = normalizeSeparatorRow(columnCount);

  const rows = normalizedRows.map((row) => {
    const cells = parseTableRow(row);
    // 补齐或截断到 columnCount
    while (cells.length < columnCount) {
      cells.push(" ");
    }
    const displayCells = cells.slice(0, columnCount);
    return "| " + displayCells.join(" | ") + " |";
  });

  return [rows[0], separator, ...rows.slice(1)].join("\n");
}

/**
 * 解析表格行为单元格数组（与 markdown-table-repair.ts 同语义）
 */
function parseTableRow(row: string): string[] {
  const trimmed = row.trim();
  if (!trimmed.startsWith("|") || !trimmed.endsWith("|")) {
    return [trimmed];
  }
  const inner = trimmed.slice(1, -1);
  return inner.split("|").map((cell) => cell.trim());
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
  // 找到 "|-" 或 "|:" 模式作为分隔行起点候选
  // |- 对应标准分隔行 |---|---|
  // |: 对应冒号对齐分隔行 |:---:|:---|:---|
  const startPattern = /\|(?=[-:])/g;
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

  // 回退策略：分隔行可能被空格拆碎（如 |---| |---| |---|）
  // 用宽松正则匹配：| 开头，中间包含 - 和 |（允许空格），| 结尾
  const fallbackPattern = /\|[\s:|-]*-[\s:|-|]*\|/g;
  let fbMatch;
  while ((fbMatch = fallbackPattern.exec(text)) !== null) {
    const candidate = fbMatch[0];
    // 去掉空格后验证
    const compacted = candidate.replace(/\s+/g, "");
    if (isSeparatorRowLine(compacted) && inferColumnCount(compacted) >= 2) {
      return { separator: compacted, start: fbMatch.index, end: fbMatch.index + candidate.length };
    }
  }

  return null;
}

/**
 * 按列数对齐方式重建行
 * —— 把一段文本按 N 列拆分为多个表格行
 *
 * 策略：
 * 1. 记录原始文本是否以 || 结尾（用于判断尾部空单元格是否为伪产物）
 * 2. 规范化 "||" 为 "| |"（避免空单元格被 split 吞掉）
 * 3. 去掉首尾的 |
 * 4. 按 | 分割所有单元格
 * 5. **条件性去除首尾空单元格**：
 *    - 头部空单元格始终去除（data area 以 || 开头时的伪产物）
 *    - 尾部空单元格仅在原始文本不以 || 结尾时去除（单 | 结尾的结构性空单元格应保留）
 * 6. 每 N 个数据单元格为一行，不足补空格
 */
function rebuildRowsByColumnCount(text: string, columnCount: number): string[] {
  // ★ 关键修复：记录原始文本是否以 || 结尾
  const endsWithDoublePipe = text.trim().endsWith("||");

  // 规范化 || 为 | |（negative lookahead 排除 ||| 三管道场景）
  const normalized = text.replace(/\|\|(?!\|)/g, "| |");

  const trimmed = normalized.trim();
  // 去掉首尾的 |
  let inner = trimmed;
  if (inner.startsWith("|")) inner = inner.slice(1);
  if (inner.endsWith("|")) inner = inner.slice(0, -1);

  // 按 | 分割所有单元格
  const allCells = inner.split("|").map((c) => c.trim());

  // ★ 条件性去除首尾空单元格
  let startIdx = 0;
  let endIdx = allCells.length - 1;

  // 头部空单元格始终去除（data area 以 || 开头时的伪产物）
  while (startIdx <= endIdx && allCells[startIdx] === "") startIdx++;

  // 尾部空单元格：仅在原始文本不以 || 结尾时去除
  // 单 | 结尾 → 尾部空单元格是结构性的（代表最后一列的结束），应保留
  // || 结尾 → 尾部空单元格是 || 规范化的伪产物，应去除
  if (!endsWithDoublePipe) {
    while (endIdx >= startIdx && allCells[endIdx] === "") endIdx--;
  }

  const filteredCells = allCells.slice(startIdx, endIdx + 1);

  // 如果过滤后为空，返回单行占位
  if (filteredCells.length === 0) {
    return ["| " + Array(columnCount).fill(" ").join(" | ") + " |"];
  }

  // ★ 关键修复：跳过行边界空单元格（来自 || 规范化后的 | |）
  // 这些空单元格不是数据，而是行与行之间的分隔符
  const cleanedCells: string[] = [];
  let cellIndex = 0;
  while (cellIndex < filteredCells.length) {
    const remaining = filteredCells.length - cellIndex;
    if (remaining >= columnCount) {
      // 取 columnCount 个单元格作为数据
      cleanedCells.push(...filteredCells.slice(cellIndex, cellIndex + columnCount));
      cellIndex += columnCount;
      // 跳过行边界空单元格（如果下一个是空单元格，说明是行边界）
      if (cellIndex < filteredCells.length && filteredCells[cellIndex] === "") {
        cellIndex++;
      }
    } else {
      // 剩余不足 columnCount，全部加入（后续补齐）
      cleanedCells.push(...filteredCells.slice(cellIndex));
      cellIndex = filteredCells.length;
    }
  }

  // 每 columnCount 个单元格为一行
  const rows: string[] = [];
  for (let i = 0; i < cleanedCells.length; i += columnCount) {
    const rowCells = cleanedCells.slice(i, i + columnCount);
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
    // 分支 A：无分隔行的单行压缩表格（如 | 文件 | 说明 || .env | ... |）
    if (isCompressedTableWithoutSeparator(para)) {
      result.push(reconstructNoSeparatorTable(para));
      continue;
    }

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
    // 从数据区域推断列数（取第一个数据行的列数）
    let dataColumnCount = headerColumnCount;
    if (dataArea) {
      const firstDataRowCells = dataArea.split("|").filter((c) => c.trim() !== "");
      // 数据行列数 = 单元格数 / 预期列数的倍数（处理多行压缩情况）
      dataColumnCount = Math.round(firstDataRowCells.length / Math.ceil(firstDataRowCells.length / headerColumnCount));
    }
    // 最终列数 = max(表头, 数据, 分隔行)，取最大值确保所有行都能对齐
    const effectiveColumnCount = Math.max(headerColumnCount, dataColumnCount, columnCount);

    // 重建表头行（应只有 1 行）
    const headerRows = rebuildRowsByColumnCount(headerArea, effectiveColumnCount);
    // 重建数据行（可能多行）
    const dataRows = dataArea ? rebuildRowsByColumnCount(dataArea, effectiveColumnCount) : [];

    // ★ 关键修复：分隔行用 effectiveColumnCount 重建，而不是用原始分隔行的列数
    // 解决：原始分隔行列数不足时（如5列 vs 7列表头/数据），导致表格结构不完整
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

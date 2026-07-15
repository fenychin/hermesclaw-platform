/**
 * Markdown 表格语法修复器
 * —— 用于修复 LLM 流式生成时可能产生的"表格行被压缩到同一行"的破损语法。
 *
 * 破损模式示例（用户实际遇到）：
 *   | 维度 | 抖音 | | 微信视频号 | |------||------| | 时间 | 201.9 | | 母公司 | 字节 |
 *
 * 修复后：
 *   | 维度 | 抖音 | | 微信视频号 |
 *   |------||------|
 *   | 时间 | 201.9 |
 *   | 母公司 | 字节 |
 *
 * 三域归属：前端渲染层（容错预处理，不改后端契约）
 *
 * 修复策略：按行扫描，以 `|---|` 分隔行为锚点拆分
 * 1. 检测一行内是否包含 `|---|` 分隔行模式（且该行不是纯分隔行）
 * 2. 以分隔行为锚点：之前=表头行，之后=数据行
 * 3. 数据行按 `| ... |` 完整片段拆分
 *
 * 安全性：
 * - 合法表格本身有换行，按行处理时每行都是独立的，不会触发拆分
 * - 非表格内容不含 `|---|` 分隔行模式，不会触发修复
 */

/** 判断字符串是否是表格分隔行片段（形如 |---|---| 或 |:---|---:|） */
function isSeparatorRow(s: string): boolean {
  const trimmed = s.trim();
  if (!trimmed.startsWith('|') || !trimmed.endsWith('|')) return false;
  const inner = trimmed.slice(1, -1);
  // 内部只含 - : | 空格，且至少有一个 -
  return /^[\s:|-]+$/.test(inner) && inner.includes('-');
}

/**
 * 从一行中查找第一个分隔行片段的位置
 * —— 分隔行特征：| 开头，内部只含 - : |（不含空格，避免越过边界），以 | 结尾
 * 用 [-:|]+ 不含空格的字符集，确保不会越过空格边界到数据行
 * 返回 { start, end, str } 或 null
 */
function findFirstSeparator(line: string): { start: number; end: number; str: string } | null {
  // 匹配 |---| 或 |---|---| 等分隔行
  // [-:|]+ 不含空格，避免贪婪匹配越过空格到数据行
  const pattern = /\|[-:|]+\|/g;
  let match;
  while ((match = pattern.exec(line)) !== null) {
    const str = match[0];
    // 验证确实是分隔行（含 -）
    if (isSeparatorRow(str)) {
      return { start: match.index, end: match.index + str.length, str };
    }
  }
  return null;
}

/**
 * 拆分数据行区域
 * —— after 形如 "|---|---| | data1 | data2 | | data3 | data4 |"
 *    或 "|---|---| | data1 | data2 || data3 | data4 || data5 |"
 *
 * 数据行边界有两种形态：
 * 1. "| |"（管道+空格+管道）—— 上一轮已处理
 * 2. "||"（两管道紧挨无空格）—— 本轮新增，复现样本中 LLM 输出此格式
 *
 * 修复策略：先把 "||"（后跟非 | 内容，排除空列场景）规范化为 "| |"，
 *          然后用统一的 "| |" split 拆分。
 *
 * 正则 /\|\|(?!\|)/ 解释：
 *   - 匹配两个连续的 |
 *   - negative lookahead (?!\|) 确保后面不是第三个 |（避免误伤 ||| 三管道场景）
 *   - 替换为 "| |"（管道+空格+管道），保持数据行边界语义
 */
function splitDataRows(after: string): string[] {
  const rows: string[] = [];

  // 先把 "||"（后跟非 | 内容）规范化为 "| |"
  // 注意：不处理 "|||" 或更多连续管道（可能是空列或其他语义）
  const normalized = after.replace(/\|\|(?!\|)/g, '| |');

  // 数据行边界：| | （管道+空格+管道）
  const parts = normalized.split('| |');

  for (let i = 0; i < parts.length; i++) {
    let part = parts[i].trim();
    if (!part) continue;

    if (i === 0) {
      // 第一个片段：保持原样（已以 | 开头），补回结尾 " |"（空格+管道）
      if (!part.endsWith('|')) part = part + ' |';
    } else {
      // 后续片段：补回开头的 "| "（管道+空格），保持表格列格式
      if (!part.startsWith('|')) part = '| ' + part;
      if (!part.endsWith('|')) part = part + ' |';
    }

    if (!isSeparatorRow(part)) {
      rows.push(part);
    }
  }
  return rows;
}

/**
 * 修复破损的表格语法
 * —— 按行扫描，检测"一行内包含表头+分隔行+数据行被压缩"的破损模式，
 *    以分隔行为锚点拆分为多行合法 Markdown 表格。
 */
export function repairMarkdownTables(content: string): string {
  if (!content || typeof content !== 'string') return content;

  const lines = content.split('\n');
  const repairedLines: string[] = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    // 快速检测：该行是否可能包含压缩的表格
    // 特征：包含 |---| 或 |:---:| 分隔行模式（支持冒号对齐符）
    if (!/\|[\s:|-]*-[\s:|-]*\|/.test(line)) {
      repairedLines.push(line);
      continue;
    }

    // 如果该行本身已经是合法的分隔行（整行就是 |---|---|），不修复
    if (isSeparatorRow(line.trim())) {
      repairedLines.push(line);
      continue;
    }

    // 查找第一个分隔行片段
    const sep = findFirstSeparator(line);
    if (!sep) {
      repairedLines.push(line);
      continue;
    }

    // 分隔行之前的部分应该是表头行（以 | 开头，以 | 结尾）
    let before = line.slice(0, sep.start).trimEnd();
    const after = line.slice(sep.end).trimStart();

    // 关键修复：当分隔行的 | 被贪婪匹配吞掉时（如 |维度|亮点|------|------|），
    // before = "|维度|亮点"（缺少结尾 |），需要把分隔行的首 | 还给表头
    if (!before.endsWith('|') && sep.str.startsWith('|')) {
      before = before + '|';
    }

    if (!before.endsWith('|')) {
      // 表头行不以 | 结尾，可能不是破损表格，保持原样
      repairedLines.push(line);
      continue;
    }

    // 关键修复：当分隔行在行尾（after 为空）且后续行是表格数据时，
    // 将后续数据行纳入修复范围，避免数据行被遗漏
    // 跳过中间的空行查找数据行
    let effectiveAfter = after;
    let linesConsumed = 0;
    if (!after) {
      let j = i + 1;
      // 跳过空行
      while (j < lines.length && lines[j].trim() === '') j++;
      if (j < lines.length && !isSeparatorRow(lines[j].trim())) {
        const nextLine = lines[j];
        // 数据行可能以 | 开头，也可能不以 | 开头但包含 |（如 **核心定位** |AI Super Agent...）
        // 排除纯标题行（# 开头）和纯列表行（- 开头且不含 |）
        if (/^\s*\|/.test(nextLine) || (nextLine.includes('|') && !/^\s*#/.test(nextLine))) {
          effectiveAfter = nextLine;
          linesConsumed = j - i; // 记录跳过的行数（含空行）
        }
      }
    }

    // 拆分数据行
    const dataRows = effectiveAfter ? splitDataRows(effectiveAfter) : [];

    if (dataRows.length === 0) {
      // 没有数据行，可能是只有表头+分隔行的破损，也修复
      repairedLines.push(before, sep.str);
      if (linesConsumed > 0) {
        i += linesConsumed;
      }
      continue;
    }

    // 修复成功：表头行 + 分隔行 + 数据行
    repairedLines.push(before, sep.str, ...dataRows);
    if (linesConsumed > 0) {
      i += linesConsumed;
    }
  }

  return repairedLines.join('\n');
}

/**
 * 表格完整性校验与修复（v3.44.04-dev 收紧）
 * —— 在 normalizeMarkdown + repairMarkdownTables 之后，作为最后一道防线，
 *    确保输出的表格能被 remark-gfm 正确解析。
 *
 * 检测与修复规则：
 * 1. 表格必须以 `|` 开头的行开始
 * 2. 第二行必须是分隔行（形如 |---|---| 或 |:---:|:---|）
 * 3. 所有数据行必须与表头保持相同列数
 * 4. 表格前后必须有空白行（由 ensureTableBlankLines 负责，此处不重复）
 *
 * 表格边界判定（v3.44.04-dev 关键修复）：
 * - 仅 `^\s*\|` 开头的行才算表格行（不再"含 | 即吞入"）
 * - 空行跳过（容忍 LLM 流式间隔），但下一非空行若不以 | 开头则立即终止
 * - 修复了"核心规律：…|…" 这种带 | 的普通段落被误吞入表格最后一行 <td> 的 bug
 *
 * 降级策略：
 * - 如果表格缺少分隔行，自动在表头后插入标准分隔行
 * - 如果数据行列数不匹配，补空单元格或截断多余列
 * - 如果整个表格结构严重破损，降级为 <pre> 代码块显示
 *
 * 安全性：
 * - 对正常表格保持幂等
 * - 不修改非表格内容
 * - 代码块内的 | 永远不被识别为表格行（由 normalizeMarkdown 的代码块围栏跳过逻辑保证）
 */
export function validateTableIntegrity(content: string): string {
  if (!content || typeof content !== 'string') return content;

  const lines = content.split('\n');
  const result: string[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    // 检测表格开始：以 | 开头的行
    if (/^\s*\|/.test(line) && !isSeparatorRow(line.trim())) {
      // 收集连续表格行
      // 判定规则（v3.44.04-dev 收紧）：
      //   - 仅 "/^\s*\|/" 开头的行才算表格行（不再"含 | 即吞入"）
      //   - 空行允许跳过（容忍 LLM 流式间隔产生的假空行），
      //     但跳过时空行必须累加到 trailingBlankLines，
      //     表格结束后再 push 到 result，确保表格块与后续段落之间有空白边界
      //   - 一旦遇到非空且不以 | 开头的行 → 立即终止
      //   - 这避免了"核心规律：…|…" 这种带 | 的普通段落被吞入表格
      const tableLines: string[] = [line];
      const trailingBlankLines: string[] = []; // 表格块末尾的空行（必须保留）
      i++;

      while (i < lines.length) {
        const nextLine = lines[i];
        if (/^\s*\|/.test(nextLine)) {
          // 标准表格行
          tableLines.push(nextLine);
          i++;
        } else if (nextLine.trim() === '') {
          // 空行：累加到 trailingBlankLines
          trailingBlankLines.push(nextLine);
          i++;
        } else if (
          // J3（模式 K 协同）：tab 分隔数据行转换为 | 分隔
          // 条件：已有表头+分隔行（≥2 行），当前行含 tab 且不以 | 开头
          tableLines.length >= 2 &&
          nextLine.includes('\t') &&
          !nextLine.trim().startsWith('|')
        ) {
          const headerCells = parseTableRow(tableLines[0].trim());
          const expectedCols = headerCells.length;
          const tabCells = nextLine.split('\t').map((c) => c.trim()).filter((c) => c !== '');
          if (tabCells.length === expectedCols) {
            // 列数匹配表头，转换为 | 分隔
            const converted = '| ' + tabCells.join(' | ') + ' |';
            tableLines.push(converted);
            i++;
          } else {
            // 列数不匹配，终止表格
            break;
          }
        } else {
          // 非表格行（含 | 的普通段落、不以 | 开头的文本）→ 终止
          break;
        }
      }

      // 校验表格结构
      const validated = validateAndFixTable(tableLines);
      result.push(...validated);
      // 表格块末尾的空行作为表格与下一段的边界，必须保留到 result
      // 否则 mdast 会把整段当作一个 table 节点，trailing prose 被误吞为数据行
      result.push(...trailingBlankLines);

      // 边界补充：若 trailing prose 紧贴表格（trailingBlankLines 为空且后面还有非空行），
      // 主动补一个空行作为 table/paragraph 的 mdast 边界
      if (trailingBlankLines.length === 0 && i < lines.length) {
        result.push('');
      }
    } else {
      result.push(line);
      i++;
    }
  }

  return result.join('\n');
}

/**
 * 校验并修复单个表格
 * —— 输入：连续的表格行数组（含表头、分隔行、数据行）
 * —— 输出：修复后的表格行数组
 */
function validateAndFixTable(tableLines: string[]): string[] {
  if (tableLines.length < 2) {
    // 单行表格，无法构成有效表格，降级为纯文本
    return tableLines;
  }

  // 解析表头列数
  const header = tableLines[0].trim();
  const headerCellsRaw = parseTableRow(header);
  // K（模式 K）：修复表头单元格内孤立的 **
  const headerCells = headerCellsRaw.map(fixOrphanBoldInCell);
  const expectedCols = headerCells.length;

  if (expectedCols < 2) {
    // 列数不足，不是有效表格
    return tableLines;
  }

  // 检查第二行是否为分隔行
  const secondLine = tableLines[1]?.trim() ?? '';
  let hasSeparator = isSeparatorRow(secondLine);
  let separatorRow = secondLine;

  if (!hasSeparator) {
    // 缺少分隔行，自动插入标准分隔行
    separatorRow = generateSeparatorRow(expectedCols);
    hasSeparator = true;
  }

  // 构建修复后的表格
  // K：如果表头 ** 被修复，使用修复后的版本
  const headerWasFixed = headerCells.some((c, idx) => c !== headerCellsRaw[idx]);
  const fixedHeader = headerWasFixed ? '| ' + headerCells.join(' | ') + ' |' : header;
  const fixed: string[] = [fixedHeader, separatorRow];

  // 校验并修复数据行
  // 如果原始第二行是分隔行，数据从 index 2 开始；否则（我们插入了分隔行），数据从 index 1 开始
  const dataStart = isSeparatorRow(secondLine) ? 2 : 1;
  for (let i = dataStart; i < tableLines.length; i++) {
    let row = tableLines[i].trim();
    if (!row) continue;

    // 防御性：若收集到的行不以 | 开头（理论上 validateTableIntegrity 已过滤，
    // 但作为最后一道防线保留），直接跳过而非拼接进表格
    if (!row.startsWith('|')) {
      // 若不以 | 开头但有 |，尝试补齐为合法数据行
      if (row.includes('|')) {
        row = '| ' + row;
      } else {
        // 完全不像表格行，跳过
        continue;
      }
    }

    // K（模式 K）：修复数据行单元格内孤立的 **
    const cellsRaw = parseTableRow(row);
    const cells = cellsRaw.map(fixOrphanBoldInCell);
    const wasFixed = cells.some((c, idx) => c !== cellsRaw[idx]);

    if (cells.length === expectedCols) {
      // 列数匹配：若 ** 被修复则用修复后的版本，否则保持原样
      if (wasFixed) {
        fixed.push('| ' + cells.join(' | ') + ' |');
      } else {
        fixed.push(row);
      }
    } else if (cells.length < expectedCols) {
      // 列数不足，补空单元格
      const padded = [...cells, ...Array(expectedCols - cells.length).fill('')];
      fixed.push('| ' + padded.join(' | ') + ' |');
    } else {
      // 列数过多，截断多余列
      const truncated = cells.slice(0, expectedCols);
      fixed.push('| ' + truncated.join(' | ') + ' |');
    }
  }

  return fixed;
}

/**
 * 解析表格行为单元格数组
 * —— 输入：| cell1 | cell2 | cell3 |
 * —— 输出：['cell1', 'cell2', 'cell3']
 */
function parseTableRow(row: string): string[] {
  const trimmed = row.trim();
  if (!trimmed.startsWith('|') || !trimmed.endsWith('|')) {
    return [trimmed];
  }

  // 移除首尾 |，按 | 分割
  const inner = trimmed.slice(1, -1);
  return inner.split('|').map(cell => cell.trim());
}

/**
 * 生成标准分隔行
 * —— 输入：列数
 * —— 输出：| --- | --- | --- |
 */
function generateSeparatorRow(colCount: number): string {
  return '| ' + Array(colCount).fill('---').join(' | ') + ' |';
}

/**
 * 修复单元格内孤立的 **（模式 K）
 * —— LLM 输出表格单元格时可能产生不配对的 **（如 `多模态大模型**`），
 *    导致 react-markdown 渲染为字面文本。
 *
 * 策略：统计单元格内 ** 计数，奇数则删除最后一个 **
 *
 * 安全性：
 * - 仅在表格单元格内处理，不影响跨行加粗（跨行加粗不在单元格内）
 * - 对正常配对的 ** 保持幂等
 */
function fixOrphanBoldInCell(cell: string): string {
  const boldCount = (cell.match(/\*\*/g) || []).length;
  if (boldCount % 2 === 1) {
    const lastIdx = cell.lastIndexOf('**');
    return cell.slice(0, lastIdx) + cell.slice(lastIdx + 2);
  }
  return cell;
}

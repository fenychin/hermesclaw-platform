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

  for (const line of lines) {
    // 快速检测：该行是否可能包含压缩的表格
    // 特征：包含 |---| 或 |:---| 分隔行模式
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
    const before = line.slice(0, sep.start).trimEnd();
    const after = line.slice(sep.end).trimStart();

    if (!before.endsWith('|')) {
      // 表头行不以 | 结尾，可能不是破损表格，保持原样
      repairedLines.push(line);
      continue;
    }

    // 拆分数据行
    const dataRows = after ? splitDataRows(after) : [];

    if (dataRows.length === 0) {
      // 没有数据行，可能是只有表头+分隔行的破损，也修复
      repairedLines.push(before, sep.str);
      continue;
    }

    // 修复成功：表头行 + 分隔行 + 数据行
    repairedLines.push(before, sep.str, ...dataRows);
  }

  return repairedLines.join('\n');
}

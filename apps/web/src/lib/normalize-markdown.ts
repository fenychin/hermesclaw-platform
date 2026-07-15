/**
 * Markdown 语法规整化函数
 *
 * 作用：在 react-markdown 解析前，对内容做兜底规整，避免未闭合语法被解析器降级为纯文本。
 *
 * 处理场景（按调用顺序）：
 * 0. 修复 **** 加粗泄漏（fixQuadAsterisk）
 *    —— 处理 LLM 输出 **** 作为 malformed bold 标记（如 ****：**text**）
 *    —— 必须在所有其他步骤之前，因为后续 closeUnclosedBold 依赖正确的 ** 计数
 * 1. 重建压缩表格（reconstructCompressedTable）
 *    —— 处理"整个表格被压缩成单行"的极端情况（不同 LLM 模型输出风格差异）
 *    —— 必须最先执行，因为后续步骤都假设表格已按 \n 分行
 * 1b. 修复分隔行空格损坏（fixSeparatorRowSpacing）
 *    —— 处理分隔行被空格拆碎（如 |---| |---| → |---|---|）
 * 2. 修复 ATX 标题 `##` 后缺空格（fixAtxHeadingSpacing）
 *    —— 处理 `##一、` → `## 一、`，CommonMark 要求 # 后必须有空格
 * 2b. 修复列表项 `-` 后缺空格（fixListItemSpacing）
 *    —— 处理 `-每个技能` → `- 每个技能`，CommonMark 要求列表标记后必须有空格
 * 3. 包裹 ASCII art 框线图（wrapAsciiArt）
 *    —— 检测连续的 Unicode 框线字符（┌─┐│└─┘），自动用 ``` 包裹
 *    —— 必须在代码块围栏闭合之前执行，否则会把已闭合的代码块拆散
 * 4. 闭合未配对的代码块围栏 ```
 * 5. 闭合未配对的加粗 **
 * 6. 代码块闭合后补空行（ensureCodeBlockBlankLines）
 *    —— 解决 ``` 后紧跟非空内容时 react-markdown 无法正确解析后续语法
 * 7. 表格前后补空行
 *    —— 必须在表格已分行后执行，否则无法判断"表格前后"
 *
 * 设计原则：
 * - 纯函数，无副作用
 * - 仅做"补全"不做"删除"，不改变已闭合语法的语义
 * - 对正常 Markdown 内容应保持幂等（规整后渲染结果与原内容一致）
 */

import { reconstructCompressedTable } from "./reconstruct-compressed-table";

/**
 * 规整化 Markdown 内容
 * @param content 原始 Markdown 字符串
 * @returns 规整后的字符串
 */
export function normalizeMarkdown(content: string): string {
  if (!content || typeof content !== "string") return content;

  let result = content;

  // 步骤0：修复 **** 加粗泄漏（必须在所有其他步骤之前）
  // 解决：LLM 输出 **** 作为 malformed bold 标记（如 ****：**text**）
  // 策略：将 **** 替换为 **（仅当后面紧跟非 * 字符时，避免破坏 ****** bold+italic）
  // 为什么最先：后续 closeUnclosedBold 依赖正确的 ** 计数
  result = fixQuadAsterisk(result);

  // 步骤1：重建压缩表格（必须在所有其他步骤之前）
  // 解决：整个表格被压缩成单行，行与行之间无 \n
  // 为什么最先：后续步骤都基于"表格已分行"假设
  result = reconstructCompressedTable(result);

  // 步骤1b：修复分隔行空格损坏（如 |---| |---| → |---|---|）
  // 解决：LLM 输出分隔行时被空格拆碎，GFM 无法识别为表格分隔行
  // 为什么在 reconstructCompressedTable 之后：需要先重建表格行结构
  result = fixSeparatorRowSpacing(result);

  // 步骤1c：修复畸形分隔行（模式 J）
  // 解决：分隔行行首缺 |（如 :--- | :--- | :--- |），或列内多余空格导致多列粘连
  // 为什么在 fixSeparatorRowSpacing 之后：fixSeparatorRowSpacing 仅处理以 | 开头的分隔行，
  //   此函数处理不以 | 开头的畸形分隔行
  result = fixMalformedSeparator(result);

  // 步骤1d：删除表头与分隔行之间的空行（模式 J 协同）
  // 解决：LLM 输出表格时在表头行和分隔行之间插入空行，导致 remark-gfm 无法识别为表格
  // 为什么在 fixMalformedSeparator 之后：需要分隔行已规范化为 | 开头，才能正确检测
  result = removeBlankLineBetweenHeaderAndSeparator(result);

  // 步骤2：修复 ATX 标题 # 后缺空格
  // 解决：`##一、` → `## 一、`，CommonMark 要求 # 后必须有空格
  // 为什么在代码块处理之前：避免影响代码块内的 # 注释（如 Python # 注释）
  //   但代码块内的 # 不会被此函数处理（fixAtxHeadingSpacing 跳过代码块内的行）
  result = fixAtxHeadingSpacing(result);

  // 步骤2b：修复列表项 - 后缺空格
  // 解决：`-每个技能` → `- 每个技能`，CommonMark 要求列表标记后必须有空格
  // 借鉴 GPT 输出规范：列表项必须使用 `- `（短横+空格）格式
  result = fixListItemSpacing(result);

  // 步骤3：包裹 ASCII art 框线图
  // 解决：LLM 输出的 ASCII art（┌─┐│└─┘）未放在代码块内，导致对齐错乱
  // 为什么在代码块围栏闭合之前：wrapAsciiArt 会新增 ``` 围栏，需要在闭合步骤之前
  result = wrapAsciiArt(result);

  // 步骤4：闭合未配对的代码块围栏 ```
  // 解决：LLM 流式生成时代码块围栏未闭合
  result = closeUnclosedCodeFences(result);

  // 步骤5：闭合未配对的加粗 **
  // 解决：LLM 输出 ** 计数为奇数时未闭合
  result = closeUnclosedBold(result);

  // 步骤6：代码块后补空行
  // 解决：``` 闭合后紧跟非空内容时，react-markdown 无法正确解析后续语法（如 **加粗**）
  result = ensureCodeBlockBlankLines(result);

  // 步骤7：表格前后补空行
  // 解决：表格紧邻其他内容时 remark-gfm 无法识别
  // 为什么最后：需要表格已分行才能判断"表格前后"
  result = ensureTableBlankLines(result);

  return result;
}

/**
 * 修复 **** 加粗泄漏
 * —— LLM 输出 **** 作为 malformed bold 标记（如 ****：**text**）
 *    4 个星号被解析为"空bold + 开bold"，导致后续内容泄漏
 *
 * 策略：
 * - 将 **** 替换为 **（当后面紧跟非 * 字符时）
 * - 不破坏 ******（bold+italic）等合法模式
 * - 幂等性：已有 ** 的不会被二次修改
 *
 * 安全性：
 * - 只处理独立的 ****（前后都不是 *），不处理 ***（bold+italic）或 *****（5个星号）
 * - 跳过代码块内的行
 */
function fixQuadAsterisk(content: string): string {
  const lines = content.split("\n");
  let inCodeBlock = false;
  const result: string[] = [];

  for (const line of lines) {
    if (/^`{3,}/.test(line.trim())) {
      inCodeBlock = !inCodeBlock;
      result.push(line);
      continue;
    }
    if (inCodeBlock) {
      result.push(line);
      continue;
    }
    // **** 前后都不是 * → 替换为 **（独立的 4 星号错误标记）
    // 使用函数替换检查前后字符，确保不修改 ******（bold+italic）
    const fixed = line.replace(/\*\*\*\*/g, (match, offset, str) => {
      const before = offset > 0 ? str[offset - 1] : "";
      const after = offset + match.length < str.length ? str[offset + match.length] : "";
      // 前后有 * → 不修改（属于 ****** 等合法格式）
      if (before === "*" || after === "*") {
        return match;
      }
      // 独立的 **** → 替换为 **
      return "**";
    });
    result.push(fixed);
  }

  return result.join("\n");
}

/**
 * 修复分隔行空格损坏
 * —— LLM 输出的表格分隔行可能被空格拆碎，如 |---| |---| |---|
 *    GFM 要求分隔行必须是连续的 |---|---| 格式，中间不允许有空格
 *
 * 策略：
 * - 按行扫描，跳过代码块内的行
 * - 检测"看起来像分隔行但被空格拆碎"的行
 * - 统计列数，重建为标准格式 | ------ | ------ | ... |
 * - 幂等性：标准分隔行不会被修改
 *
 * 安全性：
 * - 只处理"包含 - 且以 | 开头结尾"的行
 * - 不处理数据行（数据行包含非分隔符字符）
 */
function fixSeparatorRowSpacing(content: string): string {
  const lines = content.split("\n");
  let inCodeBlock = false;
  const result: string[] = [];

  for (const line of lines) {
    if (/^`{3,}/.test(line.trim())) {
      inCodeBlock = !inCodeBlock;
      result.push(line);
      continue;
    }
    if (inCodeBlock) {
      result.push(line);
      continue;
    }

    const trimmed = line.trim();
    // 先检查是否已经是标准分隔行（不含空格），是则跳过（保证幂等性）
    if (!/\s/.test(trimmed.slice(1, -1))) {
      result.push(line);
      continue;
    }
    // 检测：以 | 开头，以 | 结尾，中间包含 - 和 |（允许空格）
    // 但不包含字母/数字/中文等数据字符
    if (
      trimmed.startsWith("|") &&
      trimmed.endsWith("|") &&
      /[\s:|-]*-[\s:|-|]*$/.test(trimmed.slice(1, -1)) &&
      !/[a-zA-Z0-9\u4e00-\u9fff]/.test(trimmed.slice(1, -1))
    ) {
      // 统计列数：去掉空格后按 | 分割
      const compacted = trimmed.replace(/\s+/g, "");
      const inner = compacted.slice(1, -1); // 去掉首尾 |
      const segments = inner.split("|");
      const colCount = segments.filter((s) => s.includes("-")).length;

      if (colCount >= 2) {
        // 重建为标准格式 | ------ | ------ | ... |
        const rebuilt = "| " + Array(colCount).fill("------").join(" | ") + " |";
        result.push(rebuilt);
        continue;
      }
    }

    result.push(line);
  }

  return result.join("\n");
}

/**
 * 修复 ATX 标题 # 后缺空格
 * —— CommonMark 规范要求 ATX 标题的 # 后必须有一个空格
 *    如 `##一、` 应修复为 `## 一、`，否则 react-markdown 不识别为标题
 *
 * 策略：
 * - 按行扫描，跳过代码块内的行（避免影响代码注释）
 * - 匹配 `^(#{1,6})([^\s#])` 替换为 `$1 $2`
 * - 幂等性：已有空格的标题不会被二次匹配
 */
function fixAtxHeadingSpacing(content: string): string {
  const lines = content.split("\n");
  let inCodeBlock = false;
  const result: string[] = [];

  for (const line of lines) {
    // 检测代码块围栏切换
    if (/^`{3,}/.test(line.trim())) {
      inCodeBlock = !inCodeBlock;
      result.push(line);
      continue;
    }
    // 代码块内的行不处理（避免影响 # 注释等）
    if (inCodeBlock) {
      result.push(line);
      continue;
    }
    // 匹配 1-6 个 # 后紧跟非空格非 # 字符
    // 替换为 # + 空格 + 原字符
    const fixed = line.replace(/^(#{1,6})([^\s#])/, "$1 $2");
    result.push(fixed);
  }

  return result.join("\n");
}

/**
 * 修复列表项 - 后缺空格
 * —— CommonMark 规范要求列表标记后必须有一个空格
 *    如 `-每个技能` 应修复为 `- 每个技能`，否则 react-markdown 不识别为列表项
 *
 * 借鉴 GPT 输出规范：列表项必须使用 `- `（短横+空格）格式
 *
 * 策略：
 * - 按行扫描，跳过代码块内的行
 * - 匹配行首的 `-` 后紧跟非空格字符（排除 `--` 删除线和 `---` 分隔线）
 * - 替换为 `- ` + 原字符
 * - 幂等性：已有空格的列表项不会被二次匹配
 *
 * 安全性：
 * - 不处理 `--` 开头（删除线或 hr）
 * - 不处理 `---` 开头（hr 分隔线）
 * - 不处理 ` -`（前面有空格的缩进列表项，保持缩进）
 * - 只处理行首的 `-`，不影响段落内的连字符
 */
function fixListItemSpacing(content: string): string {
  const lines = content.split("\n");
  let inCodeBlock = false;
  const result: string[] = [];

  for (const line of lines) {
    // 检测代码块围栏切换
    if (/^`{3,}/.test(line.trim())) {
      inCodeBlock = !inCodeBlock;
      result.push(line);
      continue;
    }
    // 代码块内的行不处理
    if (inCodeBlock) {
      result.push(line);
      continue;
    }
    // 匹配行首（允许最多 3 个空格缩进）的 `-` 后紧跟非空格非 `-` 字符
    // 替换为 `- ` + 原字符
    // 注意：不匹配 `--`（删除线）和 `---`（hr 分隔线）
    const fixed = line.replace(/^(\s*)(-)([^\s-])/, "$1$2 $3");
    result.push(fixed);
  }

  return result.join("\n");
}

/**
 * 检测一行是否包含 Unicode 框线字符
 * —— Box Drawing 字符范围 U+2500–U+257F
 *    包括 ┌ ┐ └ ┘ ├ ┤ ┬ ┴ ┼ │ ─ 等
 */
function containsBoxDrawingChars(line: string): boolean {
  // U+2500-U+257F: Box Drawing 字符块
  return /[\u2500-\u257F]/.test(line);
}

/**
 * 包裹 ASCII art 框线图
 * —— 检测连续多行包含 Unicode 框线字符的段落，自动用 ``` 包裹
 *    避免框线图在正文字体下对齐错乱
 *
 * 策略：
 * 1. 按行扫描，跳过已在代码块内的行
 * 2. 检测"连续 2 行以上包含框线字符"的段落
 * 3. 在段落前后插入 ``` 围栏
 * 4. 幂等性：已在代码块内的不处理
 *
 * 安全性：
 * - 只包裹"连续 2 行以上"的框线图，单行偶然出现框线字符不处理
 * - 代码块内的行不处理
 * - 包裹后会产生新的 ``` 围栏，由后续 closeUnclosedCodeFences 兜底
 */
function wrapAsciiArt(content: string): string {
  const lines = content.split("\n");
  let inCodeBlock = false;
  const result: string[] = [];

  let i = 0;
  while (i < lines.length) {
    const line = lines[i];

    // 检测代码块围栏切换
    if (/^`{3,}/.test(line.trim())) {
      inCodeBlock = !inCodeBlock;
      result.push(line);
      i++;
      continue;
    }

    // 代码块内的行直接保留
    if (inCodeBlock) {
      result.push(line);
      i++;
      continue;
    }

    // 检测连续的框线字符行
    if (containsBoxDrawingChars(line)) {
      // 收集连续的框线图行（含中间的空行，只要前后有框线字符）
      const artLines: string[] = [line];
      let j = i + 1;
      let hasSecondArtLine = false;

      while (j < lines.length) {
        const nextLine = lines[j];
        // 遇到代码块围栏，停止收集
        if (/^`{3,}/.test(nextLine.trim())) break;
        // 包含框线字符 → 继续收集
        if (containsBoxDrawingChars(nextLine)) {
          artLines.push(nextLine);
          hasSecondArtLine = true;
          j++;
          continue;
        }
        // 空行 → 暂时收集，但需要检查后续是否还有框线字符
        if (nextLine.trim() === "") {
          // 向前看：后续是否有框线字符
          let lookAhead = j + 1;
          while (lookAhead < lines.length && lines[lookAhead].trim() === "") {
            lookAhead++;
          }
          if (lookAhead < lines.length && containsBoxDrawingChars(lines[lookAhead])) {
            // 后续还有框线图，收集这个空行
            artLines.push(nextLine);
            j++;
            continue;
          } else {
            // 后续没有框线图了，停止收集
            break;
          }
        }
        // 非空非框线字符行 → 停止收集
        break;
      }

      // 只有连续 2 行以上框线字符才包裹
      if (hasSecondArtLine) {
        // 插入代码块围栏
        result.push("```");
        result.push(...artLines);
        result.push("```");
        i = j;
      } else {
        // 单行框线字符，不包裹
        result.push(line);
        i++;
      }
    } else {
      result.push(line);
      i++;
    }
  }

  return result.join("\n");
}

/**
 * 闭合未配对的代码块围栏
 * —— 统计 ``` 出现次数，奇数时在末尾补一个
 */
function closeUnclosedCodeFences(content: string): string {
  // 统计 ``` 出现次数（不匹配行内 `code`）
  const fencePattern = /^`{3,}/gm;
  const matches = content.match(fencePattern);
  const count = matches ? matches.length : 0;

  if (count % 2 === 1) {
    // 奇数：最后一个围栏未闭合，在末尾补一个 ```
    return content + "\n```\n";
  }
  return content;
}

/**
 * 闭合未配对的加粗 **
 * —— 统计 ** 出现次数（排除代码块内的），奇数时在末尾补一个 **
 *
 * 设计决策（2026-07-09）：
 *   曾尝试逐行状态机（每行行尾补 **），但会误伤正常内容（如列表项内跨行加粗），
 *   导致"渲染不完整"问题。回滚为简单的全局计数方案——只处理最明显的未闭合情况，
 *   避免误伤。跨行加粗泄漏由渲染层兜底（p renderer fallback）处理，不在预处理层强行修复。
 */
function closeUnclosedBold(content: string): string {
  const lines = content.split("\n");
  let inCodeBlock = false;
  let boldCount = 0;

  for (const line of lines) {
    if (/^`{3,}/.test(line.trim())) {
      inCodeBlock = !inCodeBlock;
      continue;
    }
    if (inCodeBlock) continue;

    const matches = line.match(/\*\*/g);
    if (matches) {
      boldCount += matches.length;
    }
  }

  if (boldCount % 2 === 1) {
    return content + "**";
  }
  return content;
}

/**
 * 代码块闭合后补空行
 * —— 当 ``` 闭合围栏后紧跟非空内容时，react-markdown 无法正确解析后续语法
 *    如 **加粗**、列表、标题等会被当作代码块的延续而非独立元素
 *
 * 策略：
 * - 扫描所有 ``` 闭合行
 * - 若下一行非空，则在之间补空行
 * - 幂等性：已有空行的不会被重复补
 */
function ensureCodeBlockBlankLines(content: string): string {
  const lines = content.split("\n");
  const result: string[] = [];
  let inCodeBlock = false;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const nextLine = i < lines.length - 1 ? lines[i + 1] : "";

    const isFence = /^`{3,}/.test(line.trim());

    if (isFence) {
      inCodeBlock = !inCodeBlock;
      result.push(line);

      // 仅在闭合围栏后、下一行非空时补空行
      if (!inCodeBlock && nextLine.trim() !== "") {
        result.push("");
      }
      continue;
    }

    result.push(line);
  }

  return result.join("\n");
}

/**
 * 表格前后补空行
 * —— remark-gfm 要求表格前后有空行才能正确解析
 *    若表格行（以 | 开头）紧邻非空行，则在之间补空行
 */
function ensureTableBlankLines(content: string): string {
  const lines = content.split("\n");
  const result: string[] = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const prevLine = i > 0 ? lines[i - 1] : "";
    const nextLine = i < lines.length - 1 ? lines[i + 1] : "";

    const isTableLine = /^\s*\|/.test(line);
    const isPrevNonEmpty = prevLine.trim() !== "";
    const isNextNonEmpty = nextLine.trim() !== "";

    // 表格行前需要空行但前面是非空非表格行 → 补空行
    if (isTableLine && isPrevNonEmpty && !/^\s*\|/.test(prevLine)) {
      result.push("");
    }

    result.push(line);

    // 表格行后需要空行但后面是非空非表格行 → 补空行
    if (isTableLine && isNextNonEmpty && !/^\s*\|/.test(nextLine) && !isSeparatorNext(lines, i)) {
      // 检查下一行是否是分隔行（|---|），若是则不补
      result.push("");
    }
  }

  return result.join("\n");
}

/**
 * 检查第 i 行之后的连续行是否构成表格分隔行
 * —— 避免在表头和分隔行之间误插空行
 */
function isSeparatorNext(lines: string[], i: number): boolean {
  const next = lines[i + 1]?.trim() ?? "";
  // 分隔行形如 |---|---| 或 | --- | --- |
  return /^\|[\s:|-]*-[\s:|-|]*$/.test(next);
}

/**
 * 判断一行是否是表格分隔行（以 | 开头结尾，内部只含 : - | 空格，含 -）
 */
function isTableSeparatorRow(s: string): boolean {
  const trimmed = s.trim();
  if (!trimmed.startsWith("|") || !trimmed.endsWith("|")) return false;
  const inner = trimmed.slice(1, -1);
  return /^[\s:|-]+$/.test(inner) && inner.includes("-");
}

/**
 * 修复畸形分隔行（模式 J）
 * —— 处理 LLM 输出的分隔行格式不规范的情况：
 *    1. 行首缺 |（如 :--- | :--- | :--- |）
 *    2. 列内多余空格导致多列粘连（如 :--- :--- | :--- |）
 *
 * 检测条件（保守）：
 * - 行内只含 : - | 和空格（不含字母数字中文）
 * - 包含至少 2 个分隔单元（--- 或 :--- 或 ---: 或 :---:）
 * - 不以 | 开头（以 | 开头的由 fixSeparatorRowSpacing 处理）
 *
 * 修复策略：
 * - 把所有 | 替换为空格，按空格分割提取分隔单元
 * - 重建为标准 | --- | --- | ... | 格式
 *
 * 安全性：
 * - 跳过代码块内的行
 * - 对正常分隔行保持幂等（已经是 | --- | --- | 的不会被修改）
 * - 不含 - 的行不处理
 */
function fixMalformedSeparator(content: string): string {
  const lines = content.split("\n");
  let inCodeBlock = false;
  const result: string[] = [];

  for (const line of lines) {
    if (/^`{3,}/.test(line.trim())) {
      inCodeBlock = !inCodeBlock;
      result.push(line);
      continue;
    }
    if (inCodeBlock) {
      result.push(line);
      continue;
    }

    const trimmed = line.trim();

    // 已经是标准分隔行（以 | 开头，以 | 结尾），跳过
    if (trimmed.startsWith("|") && trimmed.endsWith("|")) {
      result.push(line);
      continue;
    }

    // 检测：只含 : - | 空格，且含 -
    if (!/^[\s:|-]+$/.test(trimmed) || !trimmed.includes("-")) {
      result.push(line);
      continue;
    }

    // 按 | 分割，每段检测是否含 -（含 - 即为 1 列分隔单元）
    // 这样 :--- :--- 在同一段内只算 1 列，避免多列粘连导致列数翻倍
    const segments = trimmed.split("|").map((s) => s.trim());
    const colCount = segments.filter((s) => s.includes("-")).length;

    if (colCount >= 2) {
      // 重建为标准分隔行 | --- | --- | ... |
      const rebuilt = "| " + Array(colCount).fill("---").join(" | ") + " |";
      result.push(rebuilt);
    } else {
      result.push(line);
    }
  }

  return result.join("\n");
}

/**
 * 删除表头与分隔行之间的空行（模式 J 协同）
 * —— LLM 输出表格时在表头行和分隔行之间插入空行，
 *    导致 remark-gfm 无法识别为表格（要求表头紧跟分隔行）
 *
 * 检测模式：
 *   | 表头 | ... |     ← 当前行（以 | 开头，非分隔行）
 *   <空行>            ← 下一行
 *   | --- | --- |     ← 再下一行（分隔行）
 * 修复：删除空行
 *
 * 安全性：
 * - 跳过代码块内的行
 * - 仅删除"表头 → 空行 → 分隔行"模式中的空行，不删除其他空行
 * - 幂等性：已无空行的不会触发
 */
function removeBlankLineBetweenHeaderAndSeparator(content: string): string {
  const lines = content.split("\n");
  let inCodeBlock = false;
  const result: string[] = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    if (/^`{3,}/.test(line.trim())) {
      inCodeBlock = !inCodeBlock;
      result.push(line);
      continue;
    }
    if (inCodeBlock) {
      result.push(line);
      continue;
    }

    const trimmed = line.trim();

    // 检测：当前行是表头行（以 | 开头，不是分隔行，不是空管道行）
    if (
      trimmed.startsWith("|") &&
      !isTableSeparatorRow(trimmed) &&
      !/^\|[\s|]*\|$/.test(trimmed)
    ) {
      // 向前看：跳过空行和空管道行（reconstructCompressedTable 可能插入空管道行）
      let j = i + 1;
      let skipped = 0;
      while (j < lines.length) {
        const nextTrimmed = lines[j].trim();
        if (nextTrimmed === "" || /^\|[\s|]*\|$/.test(nextTrimmed)) {
          skipped++;
          j++;
        } else {
          break;
        }
      }
      // 如果跳过的行之后是分隔行，则删除中间的空行和空管道行
      if (skipped > 0 && j < lines.length && isTableSeparatorRow(lines[j].trim())) {
        result.push(line);
        i = j - 1; // 跳到分隔行前一行（for 循环会 i++）
        continue;
      }
    }

    result.push(line);
  }

  return result.join("\n");
}

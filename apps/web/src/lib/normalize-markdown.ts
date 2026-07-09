/**
 * Markdown 语法规整化函数
 *
 * 作用：在 react-markdown 解析前，对内容做兜底规整，避免未闭合语法被解析器降级为纯文本。
 *
 * 处理场景（按调用顺序）：
 * 1. 重建压缩表格（reconstructCompressedTable）
 *    —— 处理"整个表格被压缩成单行"的极端情况（不同 LLM 模型输出风格差异）
 *    —— 必须最先执行，因为后续步骤都假设表格已按 \n 分行
 * 2. 修复表格行内压缩（repairMarkdownTables，由 markdown-renderer-impl.tsx 调用）
 *    —— 处理"部分行被压缩到同一行"（如表头+分隔行+数据行在一行）
 * 3. 修复 ATX 标题 `##` 后缺空格（fixAtxHeadingSpacing）
 *    —— 处理 `##一、` → `## 一、`，CommonMark 要求 # 后必须有空格
 * 4. 包裹 ASCII art 框线图（wrapAsciiArt）
 *    —— 检测连续的 Unicode 框线字符（┌─┐│└─┘），自动用 ``` 包裹
 *    —— 必须在代码块围栏闭合之前执行，否则会把已闭合的代码块拆散
 * 5. 闭合未配对的代码块围栏 ```
 * 6. 闭合未配对的加粗 **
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

  // 步骤1：重建压缩表格（必须在所有其他步骤之前）
  // 解决：整个表格被压缩成单行，行与行之间无 \n
  // 为什么最先：后续步骤都基于"表格已分行"假设
  result = reconstructCompressedTable(result);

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

  // 步骤6：表格前后补空行
  // 解决：表格紧邻其他内容时 remark-gfm 无法识别
  // 为什么最后：需要表格已分行才能判断"表格前后"
  result = ensureTableBlankLines(result);

  return result;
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
 * 闭合未配对的加粗 **（逐行状态机，2026-07-09 修复）
 *
 * 旧版问题：只统计全局 ** 总数，偶数时不做处理。
 * 但 LLM 常见输出模式是每行各有一个 **（一行开、一行关），
 * 全局偶数 ≠ 每行正确配对，导致 ** 泄漏到后续行显示为原文。
 *
 * 新策略：逐行跟踪 bold 开/关状态
 * - 行内 ** 为奇数 → bold 状态翻转
 * - 行结束时 bold 仍开启 → 行尾补 ** 闭合
 * - 下一行开始时若 bold 应开启 → 行首补 ** 重新打开
 * - 空行重置 bold 状态（段落边界）
 *
 * 安全性：
 * - 跳过代码块内的行
 * - 幂等：已正确配对的 ** 不受影响
 */
function closeUnclosedBold(content: string): string {
  const lines = content.split("\n");
  let inCodeBlock = false;
  let boldOpen = false; // 跨行 bold 状态
  const result: string[] = [];

  for (const line of lines) {
    // 检测代码块围栏切换
    if (/^`{3,}/.test(line.trim())) {
      // 代码块边界：重置 bold 状态
      if (boldOpen) {
        result.push("**");
        boldOpen = false;
      }
      inCodeBlock = !inCodeBlock;
      result.push(line);
      continue;
    }

    // 代码块内的行不处理
    if (inCodeBlock) {
      result.push(line);
      continue;
    }

    // 空行 = 段落边界，重置 bold 状态
    if (line.trim() === "") {
      if (boldOpen) {
        result.push("**");
        boldOpen = false;
      }
      result.push(line);
      continue;
    }

    let processed = line;

    // 如果上一行 bold 未关闭，本行行首补 ** 重新打开
    if (boldOpen) {
      processed = "**" + processed;
    }

    // 统计本行 ** 数量（含可能刚补的行首 **）
    const matches = processed.match(/\*\*/g);
    const count = matches ? matches.length : 0;

    if (count % 2 === 1) {
      // 本行 ** 为奇数 → bold 未闭合，行尾补 **
      processed = processed + "**";
      boldOpen = false;
    } else {
      // 本行 ** 为偶数 → 配对完整，bold 关闭
      boldOpen = false;
    }

    result.push(processed);
  }

  // 文件末尾若 bold 仍开启，补闭合
  if (boldOpen) {
    result.push("**");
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

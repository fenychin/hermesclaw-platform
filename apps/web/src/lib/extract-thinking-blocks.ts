/**
 * 思考过程提取 — 将 LLM 输出的思考过程从正文中分离，供折叠展示
 *
 * 背景：
 * - 用户要求「第一板块 <think> 用折叠滚动方式展现，不要直接展开影响阅读」
 * - 既有 stripInternalReasoningHeaders 会删除思考内容并留提示文本，用户看不到思考过程
 * - 本函数改为「提取」而非「删除」，配合 ThinkingBlock 组件实现折叠展示
 *
 * 提取范围：
 * 1. <think>...</think> 标签内容（含流式未闭合形态 <think> ... 无闭合）
 * 2. <thinking>...</thinking> 标签内容（变体）
 * 3. 首部「内部推理标题区块」：
 *    - `## Assistant 思考过程` / `## 内部推理` / `## 思维链` / `## Chain of Thought`
 *    - `**Assistant 思考过程**` / `**内部推理**`
 *    （仅首部前 30%，与 stripInternalReasoningHeaders 首部逻辑对齐；
 *     尾部/中部仍由 stripInternalReasoningHeaders 处理，职责互不重叠）
 *
 * 支持的标签格式（v3.44.x 增强）：
 * - 独占一行：<think>\n内容\n</think>
 * - 行内紧跟：<think>内容\n内容\n</think>
 * - 闭标签同行：内容</think>
 * - 同一行内：<think>内容</think>
 * - 标签前有正文：正文<think>思考内容
 *
 * 设计原则：
 * - 代码块内的 <think> 标签不提取（避免误伤代码示例）
 * - 流式未闭合的 <think> 标签也要提取（流式过程中实时展示思考）
 * - 多个思考区块按出现顺序拼接，保持时间线
 */

export interface ThinkingExtractionResult {
  /** 提取的思考过程内容（多个区块用空行拼接）；为空表示无思考过程 */
  thinking: string;
  /** 移除思考过程后的正文 */
  content: string;
}

/**
 * 匹配 <think> / <thinking> 开标签
 * — 支持独占一行（<think>）和行内紧跟（<think>内容）
 * — 捕获组 1 = tag 名，捕获组 2 = 标签后的同行内容（可为空）
 */
const THINK_OPEN_TAG = /^.*?<(think|thinking)>(.*)$/i;
/**
 * 匹配 </think> / </thinking> 闭标签
 * — 支持独占一行（</think>）和行内紧跟（内容</think>）
 * — 捕获组 1 = 闭标签前的同行内容，捕获组 2 = tag 名
 */
const THINK_CLOSE_TAG = /^(.*?)<\/(think|thinking)>\s*$/i;

/** 匹配内部推理 Markdown 标题 */
const HEADER_PATTERN = /^#{1,6}\s+(Assistant\s*思考过程|内部推理|思维链|Chain.of.Thought)\s*$/i;
/** 匹配内部推理加粗标题 */
const BOLD_HEADER_PATTERN = /^\*\*(Assistant\s*思考过程|内部推理)\*\*\s*$/i;

/** 同级或更高级标题（用于界定思考小节结束） */
const NEXT_HEADING_PATTERN = /^#{1,6}\s|^\*\*.+\*\*\s*$/;

/**
 * 从 Markdown 内容中提取思考过程
 *
 * @param content LLM 原始输出
 * @returns { thinking, content } —— thinking 为空字符串时表示无思考过程
 */
export function extractThinkingBlocks(content: string): ThinkingExtractionResult {
  if (!content) return { thinking: "", content: "" };

  const lines = content.split("\n");
  const total = lines.length;

  // 收集思考片段与正文行
  const thinkingParts: string[] = [];
  const contentLines: string[] = [];

  let i = 0;
  let inCodeBlock = false;

  while (i < total) {
    const line = lines[i];
    const trimmed = line.trim();

    // 代码块开关：代码块内的 <think> 标签不提取
    if (trimmed.startsWith("```")) {
      inCodeBlock = !inCodeBlock;
      contentLines.push(line);
      i++;
      continue;
    }
    if (inCodeBlock) {
      contentLines.push(line);
      i++;
      continue;
    }

    // ── 情况 1：<think> / <thinking> 标签（支持行内格式） ──
    const openMatch = trimmed.match(THINK_OPEN_TAG);
    if (openMatch) {
      const tagName = openMatch[1].toLowerCase();
      const sameLineContent = openMatch[2] || "";

      // 检查同行内是否有闭标签（<think>内容</think> 同一行）
      const inlineClosePattern = new RegExp(`^(.*?)<\\/${tagName}>\\s*(.*)$`, "i");
      const inlineCloseMatch = sameLineContent.match(inlineClosePattern);
      if (inlineCloseMatch) {
        // 同一行内开闭：<think>内容</think>
        const inlineThinking = inlineCloseMatch[1];
        const afterClose = inlineCloseMatch[2];
        // 提取开标签前的正文（如果有）
        const beforeTag = trimmed.slice(0, trimmed.toLowerCase().indexOf(`<${tagName}>`));
        if (beforeTag.trim()) contentLines.push(beforeTag);
        if (inlineThinking.trim()) thinkingParts.push(inlineThinking.trim());
        if (afterClose.trim()) contentLines.push(afterClose);
        i++;
        continue;
      }

      // 提取开标签前的正文（如有）
      const beforeTag = trimmed.slice(0, trimmed.toLowerCase().indexOf(`<${tagName}>`));
      if (beforeTag.trim()) contentLines.push(beforeTag);

      // 开标签后有同行内容 → 作为 thinking 第一行
      const thinkingLines: string[] = [];
      if (sameLineContent.trim()) thinkingLines.push(sameLineContent);

      // 逐行收集直到闭标签
      const closePattern = new RegExp(`^(.*?)<\\/${tagName}>\\s*(.*)$`, "i");
      let j = i + 1;
      let closed = false;
      let afterCloseContent = "";
      while (j < total) {
        const innerLine = lines[j];
        const innerTrimmed = innerLine.trim();
        // 代码块内的闭标签不识别（防误闭合）
        if (innerTrimmed.startsWith("```")) {
          inCodeBlock = !inCodeBlock;
          thinkingLines.push(innerLine);
          j++;
          continue;
        }
        if (inCodeBlock) {
          thinkingLines.push(innerLine);
          j++;
          continue;
        }
        const closeMatch = innerTrimmed.match(closePattern);
        if (closeMatch) {
          // 闭标签前的同行内容 → thinking 最后一行
          if (closeMatch[1].trim()) thinkingLines.push(closeMatch[1]);
          // 闭标签后的同行内容 → 正文
          afterCloseContent = closeMatch[2] || "";
          closed = true;
          j++;
          break;
        }
        thinkingLines.push(innerLine);
        j++;
      }
      // 流式未闭合：把剩余内容全部作为 thinking
      if (!closed) {
        thinkingParts.push(thinkingLines.join("\n").trim());
        return {
          thinking: thinkingParts.filter(Boolean).join("\n\n"),
          content: contentLines.join("\n").replace(/\n{3,}/g, "\n\n").trim(),
        };
      }
      thinkingParts.push(thinkingLines.join("\n").trim());
      // 闭标签后的同行内容作为正文
      if (afterCloseContent.trim()) contentLines.push(afterCloseContent);
      i = j;
      continue;
    }

    // ── 情况 2：首部内部推理标题区块（仅前 30%） ──
    const isHeadZone = i <= Math.floor(total * 0.3);
    if (isHeadZone && (HEADER_PATTERN.test(trimmed) || BOLD_HEADER_PATTERN.test(trimmed))) {
      // 提取从标题行到下一个同级/更高级标题行的内容作为 thinking
      const sectionLines: string[] = [];
      let j = i + 1;
      let sectionInCode = false;
      while (j < total) {
        const innerLine = lines[j];
        const innerTrimmed = innerLine.trim();
        if (innerTrimmed.startsWith("```")) {
          sectionInCode = !sectionInCode;
          sectionLines.push(innerLine);
          j++;
          continue;
        }
        if (sectionInCode) {
          sectionLines.push(innerLine);
          j++;
          continue;
        }
        if (NEXT_HEADING_PATTERN.test(innerTrimmed)) {
          break;
        }
        sectionLines.push(innerLine);
        j++;
      }
      thinkingParts.push(sectionLines.join("\n").trim());
      i = j;
      continue;
    }

    // ── 默认：保留为正文 ──
    contentLines.push(line);
    i++;
  }

  const thinking = thinkingParts.filter(Boolean).join("\n\n");
  const remainingContent = contentLines.join("\n").replace(/\n{3,}/g, "\n\n").trim();

  return { thinking, content: remainingContent };
}

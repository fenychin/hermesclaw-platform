/**
 * Markdown 内容安全预处理
 *
 * 方案 B 止血：移除自研格式猜测链路，只保留内容安全职责。
 *
 * 已移除（交给 Streamdown/remend 处理）：
 * - normalizeMarkdown 管线（reconstructCompressedTable、fixHeadingBoldSpacing、
 *   fixOrphanedBold、closeUnclosedBold、wrapAsciiArt、reconstructCompressedAsciiArt、
 *   fixSeparatorRowSpacing、fixMalformedSeparator、fixQuadAsterisk、ensureTableBlankLines 等）
 *
 * 保留（内容可见性分级，非格式猜测）：
 * - stripInternalReasoningHeaders：截断 LLM 泄露的内部推理标题
 *   防止 reasoning 当作用户内容显示，属于日志隔离职责
 */

/**
 * 折叠内部推理标题（Assistant 思考过程 / 内部推理 / 思维链 / Chain of Thought）
 *
 * 当 LLM 把内部调试标题作为 Markdown 标题输出到用户回复中时，
 * 按标题所在位置分三区处理（G8 防误伤修复）：
 *
 * - 首部区（前 30% 行）：典型「先推理后作答」泄露。移除该标题起的
 *   推理小节（到下一个同级/更高级标题为止），保留下来的正文。
 * - 尾部区（后 30% 行）：典型「作答后附带推理」泄露。保留标题前内容，
 *   截断标题及之后。
 * - 中部区：位置不符合任何泄露模式，视为合法章节标题，原样保留正文。
 *
 * 匹配模式（仅匹配明确的内部推理泄露标记，不匹配 Reasoning/Thinking 等常用英文词）：
 * - `## Assistant 思考过程` / `## 内部推理` / `## 思维链` / `## Chain of Thought`
 * - `**Assistant 思考过程**` / `**内部推理**`
 *
 * 只在代码块外匹配，不误截代码块内的注释/字符串。
 */
export function stripInternalReasoningHeaders(content: string): string {
  // 匹配 Markdown 标题格式：#{1,6} + 空格 + 关键词
  // 注意：不匹配 Reasoning/Thinking 等常用英文词，避免误伤合法章节标题
  const headerPattern = /^#{1,6}\s+(Assistant\s*思考过程|内部推理|思维链|Chain.of.Thought)\s*$/i;
  // 匹配加粗标题格式：**关键词**
  const boldHeaderPattern = /^\*\*(Assistant\s*思考过程|内部推理)\*\*\s*$/i;

  // 先按代码块分割，只在非代码块区域检测
  const lines = content.split("\n");
  let inCodeBlock = false;
  let cutLineIndex = -1;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.trim().startsWith("```")) {
      inCodeBlock = !inCodeBlock;
      continue;
    }
    if (inCodeBlock) continue;

    if (headerPattern.test(line.trim()) || boldHeaderPattern.test(line.trim())) {
      cutLineIndex = i;
      break;
    }
  }

  if (cutLineIndex === -1) return content;

  const total = lines.length;
  const HEAD_RATIO = 0.3;
  const TAIL_RATIO = 0.7;

  if (cutLineIndex <= Math.floor(total * HEAD_RATIO)) {
    // ── 首部区：移除推理小节（标题行 → 下一个标题行之前），保留其余正文 ──
    const headingLine = /^(#{1,6})\s|^\*\*.+\*\*\s*$/;
    let sectionEnd = total; // 默认到文末（整篇都是推理）
    inCodeBlock = false;
    for (let i = cutLineIndex + 1; i < total; i++) {
      const line = lines[i];
      if (line.trim().startsWith("```")) {
        inCodeBlock = !inCodeBlock;
        continue;
      }
      if (inCodeBlock) continue;
      if (headingLine.test(line.trim())) {
        sectionEnd = i;
        break;
      }
    }
    const kept = [...lines.slice(0, cutLineIndex), ...lines.slice(sectionEnd)];
    const keptText = kept.join("\n").replace(/\n{3,}/g, "\n\n").trim();
    if (keptText.length === 0) {
      // 整篇都是推理：没有正文可留，给出折叠提示
      return "*[此部分为内部推理过程，已自动折叠]*";
    }
    return keptText + "\n\n*[内部推理过程已自动折叠]*";
  }

  if (cutLineIndex >= Math.floor(total * TAIL_RATIO)) {
    // ── 尾部区：保留标题前内容，截断标题及之后（旧行为，正文不丢） ──
    const before = lines.slice(0, cutLineIndex);
    before.push("");
    before.push("*[此部分为内部推理过程，已自动折叠]*");
    return before.join("\n");
  }

  // ── 中部区：不符合泄露模式，保留正文（防误伤） ──
  return content;
}

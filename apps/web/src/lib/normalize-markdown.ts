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
 * 截断内部推理标题（Assistant 思考过程 / Thinking / Reasoning 等）
 *
 * 当 LLM 把内部调试标题作为 Markdown 标题输出到用户回复中时，
 * 截断该标题及之后的所有内容，替换为简短提示。
 *
 * 匹配模式：
 * - `## Assistant 思考过程` / `### Thinking` / `## Reasoning` 等
 * - `**Assistant 思考过程**` / `**Thinking**` 等加粗标题
 *
 * 只在代码块外匹配，不误截代码块内的注释/字符串。
 */
export function stripInternalReasoningHeaders(content: string): string {
  // 匹配 Markdown 标题格式：#{1,6} + 空格 + 关键词
  const headerPattern = /^#{1,6}\s+(Assistant\s*思考过程|Thinking|Reasoning|内部推理|思维链|Chain.of.Thought)\s*$/im;
  // 匹配加粗标题格式：**关键词**
  const boldHeaderPattern = /^\*\*(Assistant\s*思考过程|Thinking|Reasoning|内部推理)\*\*\s*$/im;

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

  // 截断到标题前一行，追加安全提示
  const before = lines.slice(0, cutLineIndex);
  before.push("");
  before.push("*[此部分为内部推理过程，已自动折叠]*");
  return before.join("\n");
}

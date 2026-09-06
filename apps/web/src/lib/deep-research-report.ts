/**
 * 深度研究报告 Markdown 组装（SSE aggregator_done 结果 → 对话内嵌报告）
 *
 * 沿用既有深度研究报告头部格式（研究主题 / 参考来源 / 耗时），
 * 供 page-client 与 project-chat 复用，避免两处拷贝。
 */

export interface DeepResearchResult {
  synthesis: string;
  sourceUrls: string[];
  totalDurationMs?: number;
}

/** 报告正文硬上限（与既有阻塞路径一致，超出截断） */
const DEEP_REPORT_BODY_LIMIT = 15_000;
/** 参考来源展示上限 */
const SOURCE_PREVIEW_LIMIT = 30;

export function buildDeepResearchReportMarkdown(
  query: string,
  result: DeepResearchResult,
): string {
  const { synthesis, sourceUrls, totalDurationMs } = result;

  const reportHeader = [
    `# 深度研究报告：${query}`,
    "",
    `> **研究主题**：${query}  `,
    `> **参考来源**：${sourceUrls?.length > 0 ? `${sourceUrls.length} 个来源` : "（无）"}  `,
    `> **耗时**：${totalDurationMs ? `${Math.round(totalDurationMs / 1000)}s` : "未知"}`,
    "",
    "---",
    "",
  ].join("\n");

  // 参考来源列表：使用 Markdown 标准链接格式 [文本](URL)，渲染为可点击超链接
  const sourceList = Array.isArray(sourceUrls) && sourceUrls.length > 0
    ? [
        "",
        "## 参考来源",
        "",
        ...sourceUrls.slice(0, SOURCE_PREVIEW_LIMIT).map((url: string, i: number) => {
          let displayText = url;
          try {
            const parsed = new URL(url);
            displayText = parsed.hostname + (parsed.pathname !== "/" ? parsed.pathname : "");
          } catch {
            // URL 解析失败时用原始 URL 作为显示文本
          }
          return `${i + 1}. [${displayText}](${url})`;
        }),
        ...(sourceUrls.length > SOURCE_PREVIEW_LIMIT
          ? [`…（共 ${sourceUrls.length} 个来源，已截断显示前 ${SOURCE_PREVIEW_LIMIT} 个）`]
          : []),
        "",
      ].join("\n")
    : "";

  // 截断只作用于「报告头 + 正文」，参考来源列表无条件保留到末尾
  const body = `${reportHeader}${synthesis || ""}`;
  const truncatedBody =
    body.length > DEEP_REPORT_BODY_LIMIT
      ? body.substring(0, DEEP_REPORT_BODY_LIMIT) + "\n\n…（报告正文已截断，完整内容请查看深度研究结果）"
      : body;

  return `${truncatedBody}${sourceList}`;
}
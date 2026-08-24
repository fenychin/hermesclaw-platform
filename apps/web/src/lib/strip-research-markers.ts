import {
  SEARCH_REPORT_MARKER_REGEX,
  SearchReportBodySchema,
  parseResearchReportV2,
  extractTopLevelJson,
} from "@orrix/agent-os/event-contracts";

/**
 * G6 修复：剥离「已成功解析并渲染为卡片」的研究报告 marker。
 *
 * 背景：研究报告以 marker 文本（<!-- RESEARCH_REPORT_V2:{...} --> 或
 * <!-- REPORT_JSON:{...} -->）内嵌在消息 content 中，conversation-area
 * 解析成功后渲染为 ResearchReportCardV2 / ResearchReportCard 卡片；
 * 但同一段 marker 原文仍会随 Markdown 正文再渲染一次，形成
 * 「卡片 + 裸 JSON」重复渲染。
 *
 * 自协调原则（与降级路径语义一致）：
 * - 只剥离「解析成功」的 marker（V2 ok / V1 schema 合法）——此时卡片已渲染，
 *   正文无需保留原文；
 * - 解析失败的 marker 保留原文（V2 降级路径依赖原文走 MarkdownRenderer + 审计）。
 *
 * R3 流式补丁（isStreaming=true）：
 * - 流式中 marker 尚未闭合（`<!-- RESEARCH_REPORT_V2:{...` 无 `-->`），
 *   `parseResearchReportV2` 返回 null，原逻辑会保留 marker 原文 →
 *   MarkdownRenderer 把裸 JSON 渲染为段落 / 列表 / 字符串字面量，产生闪烁。
 * - 流式模式下：检测到 marker 开头但解析失败时，剥离 marker 开头到字符串末尾，
 *   保留 marker 之前的正文（如"正在研究…"提示），等流式结束再走完整解析。
 *
 * 纯函数，无副作用，可在渲染期安全调用。
 */
export function stripMatchedResearchMarkers(
  content: string,
  options?: { isStreaming?: boolean },
): string {
  if (!content) return content;
  let result = content;
  const isStreaming = options?.isStreaming ?? false;

  // ── V2：仅当 parseResearchReportV2 成功时剥离首个 marker ──
  const v2 = parseResearchReportV2(result);
  if (v2?.ok) {
    const markerRe = /<!--\s*RESEARCH_REPORT_V2:\s*/g;
    const m = markerRe.exec(result);
    if (m) {
      const jsonStart = m.index + m[0].length;
      const rawJson = extractTopLevelJson(result, jsonStart);
      if (rawJson != null) {
        const afterJson = jsonStart + rawJson.length;
        const closeIdx = result.indexOf("-->", afterJson);
        const end = closeIdx === -1 ? afterJson : closeIdx + 3;
        result = (result.slice(0, m.index) + result.slice(end)).trim();
      }
    }
  } else if (isStreaming) {
    // R3：流式模式下 marker 已出现但 JSON 未闭合 / 解析失败 → 剥离 marker 开头到字符串末尾
    // 防止裸 JSON 在 MarkdownRenderer 中闪烁（待流式结束后由非流式调用再走完整解析）
    const markerRe = /<!--\s*RESEARCH_REPORT_V2:\s*/g;
    const m = markerRe.exec(result);
    if (m) {
      result = result.slice(0, m.index).trim();
    }
  }

  // ── V1：仅当 schema 校验通过时剥离（与卡片渲染条件完全一致） ──
  const v1Match = result.match(SEARCH_REPORT_MARKER_REGEX);
  if (v1Match) {
    try {
      SearchReportBodySchema.parse(JSON.parse(v1Match[1]));
      result = result.replace(SEARCH_REPORT_MARKER_REGEX, "").trim();
    } catch {
      // 解析失败 → 保留原文（由降级路径处理）
    }
  } else if (isStreaming) {
    // R3：流式模式下 V1 marker 开头存在但未闭合（缺 `-->`） → 剥离 marker 开头到字符串末尾
    const v1MarkerRe = /<!--\s*REPORT_JSON:\s*/g;
    const m = v1MarkerRe.exec(result);
    if (m) {
      result = result.slice(0, m.index).trim();
    }
  }

  return result;
}

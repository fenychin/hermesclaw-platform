/**
 * 联网搜索意图嗅探 —— 纯函数
 *
 * 与 apps/web/src/app/api/chat/route.ts:35,123 的 contextInjectText 嗅探正则
 * 保持完全一致：URL 优先于关键词。
 *
 * 为什么是纯函数：被 command-box 实时调用（每个 keystroke），不能引入
 * React state 抖动；被 handleSend 调用（决定是否走搜索预取分支）。
 * 纯函数 = 零副作用 = 零重渲染 = 与现有 text-state 解耦。
 */

// 与 chat/route.ts:35 严格一致（同步字符类、字面量）
const URL_REGEX =
  /(https?:\/\/[a-zA-Z0-9][-a-zA-Z0-9]{0,62}(?:\.[a-zA-Z0-9][-a-zA-Z0-9]{0,62})+[a-zA-Z0-9_.\/?=&%#+!~*:-]*)/g;

// ── 深度研究触发词（2026-11-03 覆盖扩展）────────────────────────────────
// 中文：补齐「深度分析/深入分析/行业调研/竞品分析/研究报告/深度调查」等高频变体；
// 英文：deep research / deep dive / in-depth research|analysis / market research。
// 注意：英文分支必须写在 KEYWORD_REGEX 之前求值（detectSearchIntent 中深度研究优先），
// 否则 "deep research" 会先被 KEYWORD_REGEX 的 \bsearch\b 捕获为普通搜索。
const DEEP_RESEARCH_RE =
  /深度研究|深入研究|深度分析|深入分析|深度调研|深入调研|全面分析|全面调研|详细调研|深度调查|行业调研|竞品分析|研究报告|调研一下|研究一下|deep\s*research|deep\s*dive|in[-\s]?depth\s+(?:research|analysis)|market\s+research/i;

// ── 普通搜索触发词（2026-11-03 英文边界修复）────────────────────────────
// 英文触发词加 \b 词边界：修复 "rate" 命中 "generate/accurate"、"find" 命中
// "finding"、"price" 命中 "caprice" 等子串误触发；同时 \bsearch\b 不再被子串
// 命中 "research"（research 用户应由深度研究分支处理，而非普通搜索）。
const KEYWORD_REGEX =
  /搜索|查一下|查找|最新消息|时事|关税率|汇率|实时|报价|行情|运费|政策|制裁|禁令|反倾销|\b(?:search|look\s*up|find|latest|news|rate|price|tariff)\b/i;

export type SearchDetectResult =
  | { kind: "none" }
  | { kind: "url"; url: string }
  | { kind: "keyword"; query: string }
  | { kind: "deep_research"; query: string };

/**
 * 嗅探文本中是否含 URL 或搜索关键词。
 * 优先级：URL > 深度研究 > 普通关键词 > 无。
 *
 * @param text 用户当前输入框文本
 * @returns SearchDetectResult
 *   - { kind: "url" } 命中 URL（取第一个匹配）
 *   - { kind: "deep_research" } 命中深度研究关键词
 *   - { kind: "keyword" } 命中普通搜索关键词（剥离标签后的查询词）
 *   - { kind: "none" } 啥都没命中
 */
export function detectSearchIntent(text: string): SearchDetectResult {
  if (!text || typeof text !== "string") return { kind: "none" };

  // 1. URL 嗅探（优先）
  const urlMatch = text.match(URL_REGEX);
  if (urlMatch && urlMatch.length > 0) {
    // 去掉末尾标点（与 chat/route.ts:42 行为一致）
    return { kind: "url", url: urlMatch[0].replace(/[.,()]+$/, "") };
  }

  // 2. 深度研究关键词嗅探（优先级高于普通搜索）
  // 2026-09-02 UX 修复：命中即刻返回，不再要求剥离后剩余主题 ≥2 字。
  // 旧门槛缺陷：只输入「深度研究」四字（或仅后跟标点）时 cleaned.length ≤ 1 不返回，
  // 落入普通关键词分支——而 KEYWORD_REGEX 同样含「深度研究」且其剥离列表没有它，
  // 被误判为 kind:"keyword" 普通搜索，图标只亮成普通搜索态，发送后走普通搜索路径。
  // query 允许为空：command-box 仅消费 kind 派生模式与图标，主题词以完整输入文本发送。
  // 2026-11-03：剥离列表与 DEEP_RESEARCH_RE 保持同一触发词集合（含英文变体）。
  if (DEEP_RESEARCH_RE.test(text)) {
    const cleaned = text
      .replace(
        /深度研究|深入研究|深度分析|深入分析|深度调研|深入调研|全面分析|全面调研|详细调研|深度调查|行业调研|竞品分析|研究报告|调研一下|研究一下|deep\s*research|deep\s*dive|in[-\s]?depth\s+(?:research|analysis)|market\s+research/gi,
        "",
      )
      .trim();
    return { kind: "deep_research", query: cleaned };
  }

  // 3. 普通关键词嗅探
  if (KEYWORD_REGEX.test(text)) {
    // 剥离触发词（与 chat/route.ts:126-129 行为一致）
    const cleaned = text
      .replace(/搜索|帮我查一下|查一下|查找|找一下/g, "")
      .trim();
    if (cleaned.length > 1) {
      return { kind: "keyword", query: cleaned };
    }
  }

  return { kind: "none" };
}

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

// 与 chat/route.ts:123 严格一致
const KEYWORD_REGEX = /搜索|查一下|查找|最新消息|时事|关税率/;

export type SearchDetectResult =
  | { kind: "none" }
  | { kind: "url"; url: string }
  | { kind: "keyword"; query: string };

/**
 * 嗅探文本中是否含 URL 或搜索关键词。
 * 优先级：URL > 关键词 > 无。
 *
 * @param text 用户当前输入框文本
 * @returns SearchDetectResult
 *   - { kind: "url" } 命中 URL（取第一个匹配）
 *   - { kind: "keyword" } 命中关键词（剥离标签后的查询词）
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

  // 2. 关键词嗅探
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

/**
 * 会话历史 → LLM 上下文的卫生裁剪（2026-11-05）
 *
 * 背景：PPT 生成轮落库的 assistant 消息是拼接 guizang 模板后的完整单文件 HTML
 * 交付物（瑞士风 105-120K 字符）。它作为会话历史随每条新消息整段回传 /api/chat 时：
 *  - 撑爆请求体校验（实测 messages.3.content 超限 400）；
 *  - 每轮白烧 ~40k tokens 输入（deck 源码对后续对话几乎无上下文价值）。
 *
 * 策略：历史消息（非本轮用户消息）单条超长时截断保留头部窗口，追加截断标记；
 * 完整交付物已落库（知识中心→我的产物），不丢数据。本轮用户消息不裁。
 */

/** 历史消息单条进入 LLM 上下文的字符上限 */
export const HISTORY_CONTENT_MAX_CHARS = 16000;

/** 截断尾部追加的标记（提示模型该条是长交付物摘要） */
export const HISTORY_TRUNCATION_MARKER =
  "\n\n…（该条为长交付物，已截断供上下文参照；完整内容见知识中心→我的产物）";

export interface PrunableChatMessage {
  role: "user" | "assistant";
  content: string;
}

/**
 * 对会话历史做单条长度裁剪。最后一条（本轮用户消息）不裁；
 * 多模态数组 content 由调用方先行处理，本函数仅处理字符串形态。
 */
export function pruneHistoryForLlmContext<T extends PrunableChatMessage>(
  messages: T[],
): T[] {
  return messages.map((m, idx) => {
    const isCurrentTurn = idx === messages.length - 1;
    if (isCurrentTurn) return m;
    if (typeof m.content !== "string") return m;
    if (m.content.length <= HISTORY_CONTENT_MAX_CHARS) return m;
    return {
      ...m,
      content: m.content.slice(0, HISTORY_CONTENT_MAX_CHARS) + HISTORY_TRUNCATION_MARKER,
    };
  });
}

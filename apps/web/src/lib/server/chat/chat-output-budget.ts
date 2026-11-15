/**
 * chat 输出预算决策（2026-11-03 复盘提炼）
 *
 * 背景：kernel chat-handler 主循环调用 openStream 时恒传 maxTokens: 8192，
 * 包装层若用 `o.maxTokens ?? 16384` 做空值合并，交付意图抬额永远不生效
 * （PPT/HTML 单文件交付物因此仍被截断）。此处显式 Math.max 覆盖。
 * 独立成纯函数便于单测，防止「代码看似抬额、实际未生效」的回归。
 */

/** 交付型意图（PPT/HTML 演示文稿/报告等单文件交付物）的目标输出预算。
 *  2026-11-03：16384 → 32768。glm-5.3 标准版为常思考模型（effort=low 仍占预算），
 *  真实验证 10 页 deck 中 reasoning 烧掉约 2/3 预算导致 HTML 截断，32k 给足余量。 */
export const DELIVERABLE_MAX_OUTPUT_TOKENS = 32768;
/** 普通对话默认输出预算（与 kernel 主循环一致） */
export const DEFAULT_CHAT_MAX_OUTPUT_TOKENS = 8192;

export function resolveChatMaxTokens(
  kernelMaxTokens: number | undefined,
  deliverableIntent: boolean,
): number {
  if (deliverableIntent) {
    return Math.max(kernelMaxTokens ?? DEFAULT_CHAT_MAX_OUTPUT_TOKENS, DELIVERABLE_MAX_OUTPUT_TOKENS);
  }
  return kernelMaxTokens ?? DEFAULT_CHAT_MAX_OUTPUT_TOKENS;
}

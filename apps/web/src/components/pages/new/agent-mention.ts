/**
 * @ 智能体快捷调用 —— mention 触发检测纯函数
 *
 * 与 search-detect.ts 同一设计范式：command-box 每个 keystroke 实时调用，
 * 必须是纯函数（零副作用、零重渲染副作用），独立单测覆盖。
 *
 * 触发规则（Slack / Discord 式 @ 补全约定）：
 *   1. 光标前最近的一个 "@" 即为触发 token 起点；
 *   2. "@" 必须位于文本开头，或其前一字符是空白字符
 *      （防止 someone@example.com、代码片段等场景误触发）；
 *   3. "@" 与光标之间的过滤词不允许包含空白（出现空白视为 token 已结束）；
 *   4. 过滤词超过 AGENT_MENTION_QUERY_MAX_LENGTH 自动判为误触。
 */

/** @ 过滤词最大长度（超长视为误触，自动关闭浮层） */
export const AGENT_MENTION_QUERY_MAX_LENGTH = 30;

/** 输入框内一个活跃的 @ 智能体 token 状态 */
export interface AgentMentionState {
  /** "@" 在输入文本中的起始下标 */
  start: number;
  /** 当前光标位置（token 结束边界，选中替换时使用） */
  end: number;
  /** "@" 之后、光标之前的过滤词（不含 @ 本身） */
  query: string;
}

/**
 * 检测光标处是否存在活跃的 @ 智能体 token。
 *
 * @param value 输入框当前文本
 * @param caret 当前光标位置（selectionStart）
 * @returns 命中返回 { start, end, query }；未命中返回 null（浮层应关闭）
 */
export function detectAgentMention(
  value: string,
  caret: number,
): AgentMentionState | null {
  if (!value || caret <= 0 || caret > value.length) return null;

  // 从光标向前找最近的 "@"（光标必须位于 "@" 之后才算活跃 token）
  const atIndex = value.lastIndexOf("@", caret - 1);
  if (atIndex < 0) return null;

  // "@" 须位于文本开头或空白字符之后，防止邮箱等场景误触发
  if (atIndex > 0 && !/\s/.test(value[atIndex - 1])) return null;

  const query = value.slice(atIndex + 1, caret);
  // 过滤词含空白 → token 已结束
  if (/\s/.test(query)) return null;
  // 过滤词超长保护
  if (query.length > AGENT_MENTION_QUERY_MAX_LENGTH) return null;

  return { start: atIndex, end: caret, query };
}

/**
 * 将命中的 @ token 替换为 `@简短中英文标签 `（formatAgentMentionLabel 产出，
 * 如「Leon 外贸增长黑客」；与 ?agent= 跳转流程的前缀约定一致）。
 *
 * @param agentName 智能体展示标签（command-box 传入 formatAgentMentionLabel(agent) 结果）
 * @returns 替换后的完整文本 + 替换后的光标位置（紧跟尾部空格之后）
 */
export function applyAgentMention(
  value: string,
  mention: AgentMentionState,
  agentName: string,
): { value: string; caret: number } {
  const inserted = `@${agentName} `;
  return {
    value: value.slice(0, mention.start) + inserted + value.slice(mention.end),
    caret: mention.start + inserted.length,
  };
}

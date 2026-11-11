/**
 * / 技能斜杠命令 —— 触发检测纯函数
 *
 * 与 agent-mention.ts（@ 智能体）同一设计范式：command-box 每个 keystroke
 * 实时调用，必须是纯函数（零副作用、零重渲染副作用），独立单测覆盖。
 *
 * 触发规则（Slack / Discord 式斜杠补全约定）：
 *   1. 光标前最近的一个 "/" 或全角 "／" 即为触发 token 起点；
 *   2. 斜杠必须位于文本开头，或其前一字符是空白字符
 *      （防止 https://... 、/api/... 等路径场景误触发）；
 *   3. 斜杠与光标之间的过滤词不允许包含空白（技能名不含空格，出现空白视为已结束）；
 *   4. 过滤词超过 SKILL_SLASH_QUERY_MAX_LENGTH 自动判为误触。
 *
 * 服务端对应链路：发送后 chat-capability-service.resolveSlashSkills 按
 * `/技能名` 解析真实 Skill 并注入 SKILL.md（双保险：选中即挂载 + 文本斜杠兜底）。
 */

/** / 过滤词最大长度（超长视为误触，自动关闭浮层） */
export const SKILL_SLASH_QUERY_MAX_LENGTH = 30;

/** 输入框内一个活跃的 / 技能 token 状态 */
export interface SkillSlashState {
  /** 斜杠在输入文本中的起始下标 */
  start: number;
  /** 当前光标位置（token 结束边界，选中替换时使用） */
  end: number;
  /** 斜杠之后、光标之前的过滤词（不含斜杠本身） */
  query: string;
}

/**
 * 检测光标处是否存在活跃的 / 技能 token。
 *
 * @param value 输入框当前文本
 * @param caret 当前光标位置（selectionStart）
 * @returns 命中返回 { start, end, query }；未命中返回 null（浮层应关闭）
 */
export function detectSkillSlash(
  value: string,
  caret: number,
): SkillSlashState | null {
  if (!value || caret <= 0 || caret > value.length) return null;

  // 从光标向前找最近的斜杠（半角/全角；光标必须位于其后才算活跃 token）
  let start = -1;
  for (let i = caret - 1; i >= 0; i -= 1) {
    const ch = value[i];
    if (ch === "/" || ch === "／") {
      start = i;
      break;
    }
    // 碰到空白则 token 已结束，停止回溯
    if (/\s/.test(ch)) return null;
  }
  if (start < 0) return null;

  // 斜杠须位于文本开头或空白字符之后，防止 URL/路径误触发
  if (start > 0 && !/\s/.test(value[start - 1])) return null;

  const query = value.slice(start + 1, caret);
  // 过滤词含空白 → token 已结束
  if (/\s/.test(query)) return null;
  // 过滤词超长保护
  if (query.length > SKILL_SLASH_QUERY_MAX_LENGTH) return null;

  return { start, end: caret, query };
}

/**
 * 将命中的 / token 替换为 `/技能名 `（保留斜杠命令文本：服务端
 * resolveSlashSkills 以 `/技能名` 作为本轮技能调用的兜底解析依据）。
 *
 * @returns 替换后的完整文本 + 替换后的光标位置（紧跟尾部空格之后）
 */
export function applySkillSlash(
  value: string,
  slash: SkillSlashState,
  skillName: string,
): { value: string; caret: number } {
  const inserted = `/${skillName} `;
  return {
    value: value.slice(0, slash.start) + inserted + value.slice(slash.end),
    caret: slash.start + inserted.length,
  };
}

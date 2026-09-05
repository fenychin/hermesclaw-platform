/**
 * 审计自由文本清洗助手（P3-S7）
 *
 * 三域归属：Hermes / Governance
 *
 * 背景（docs/invite-governance-closure-hardening.md §4 S7）：
 *   治理写接口的 reason 等自由文本可夹带 PII / 超长垃圾，
 *   原样落 detail 造成审计污染。
 *
 * 规则：
 *   - trim + 剔除控制字符 + 空白折叠
 *   - 统一截断到 MAX_AUDIT_REASON_LENGTH（500，与 suspend/resume/waitlist 对齐）
 *   - 不做任何「正则豁免」——敏感判定交给上层 fingerprint 化，此处只做无害化
 */

export const MAX_AUDIT_REASON_LENGTH = 500

/**
 * 清洗审计 reason：trim + 控制符剔除 + 空白折叠 + 长度截断。
 * 空串 / undefined 返回 undefined，便于调用方用「可选语义」落库。
 */
export function sanitizeAuditReason(
  reason: string | null | undefined,
  maxLength: number = MAX_AUDIT_REASON_LENGTH,
): string | undefined {
  if (typeof reason !== "string") return undefined
  // \u0000-\u001f 控制字符（含换行/制表）；\u007f DEL；保留其余 Unicode 文本
  const cleaned = reason
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
  if (!cleaned) return undefined
  return cleaned.length > maxLength ? cleaned.slice(0, maxLength) : cleaned
}

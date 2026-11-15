/**
 * sessions.list 投影行提取（WhatsApp 入站订阅用）
 *
 * 兼容两代 OpenClaw Gateway 响应形状：
 * - ≤2026.6：`{ sessions: [{ key, ... }] }`
 * - ≥2026.11：按 rowMode 投影，行可能落在 sessions/rows/items/data，或包一层
 *   result（`{ result: { sessions } }`）
 *
 * 升级 2026.11.2 后必须保持可枚举：本函数是 WhatsApp 入站唯一的会话枚举入口，
 * 返回空数组等于静默零订阅（消息永不进 pipeline）。纯函数，无 I/O，可单测。
 *
 * @module im/whatsapp-session-rows
 */

/** 从任意会话列表响应中提取对象行（最多下钻两层 result 包装） */
export function extractSessionRows(
  result: unknown,
  depth = 0,
): Array<Record<string, unknown>> {
  if (!result || typeof result !== "object" || depth > 2) return []
  const record = result as Record<string, unknown>
  for (const key of ["sessions", "rows", "items", "data"] as const) {
    const value = record[key]
    if (Array.isArray(value)) {
      return value
        .map((row) => (row && typeof row === "object" ? (row as Record<string, unknown>) : null))
        .filter((row): row is Record<string, unknown> => row !== null)
    }
  }
  if (record.result) return extractSessionRows(record.result, depth + 1)
  return []
}

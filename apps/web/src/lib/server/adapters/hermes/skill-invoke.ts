/**
 * Hermes Skill Invoke Adapter —— M5 阶段占位实现
 *
 * 当前真实 Hermes Agent（`hermes mcp serve`）不暴露通用 skill 执行 MCP 工具，
 * 因此本适配器显式返回 NOT_SUPPORTED 状态，供调用方降级处理。
 *
 * ## 状态
 *
 * - M5：占位适配器，返回 NOT_SUPPORTED
 * - M5b（计划中）：Hermes 以 MCP client 模式反向连接自建 skill MCP server
 * - M6+：真实 skill 执行能力
 *
 * ## 设计约束
 *
 * - 不抛出异常：调用方通过 status 字段区分"正常不支持"和"系统错误"
 * - 不依赖 Prisma / Next.js（纯逻辑层）
 * - 复用与 session-adapter 相同的租约模型（共享同一次 sticky 租约）
 *
 * @module hermes-adapter
 */

// ============================================================
// 类型定义
// ============================================================

/** Skill 调用结果。 */
export interface SkillInvokeResult {
  /** 操作状态："not_supported" | "success" | "error" */
  status: "not_supported" | "success" | "error"
  /** 错误码（not_supported 或 error 时）。 */
  errorCode: "CAPABILITY_NOT_SUPPORTED" | "SKILL_INVOKE_ERROR" | "INVOKE_TIMEOUT"
  /** 可读原因说明。 */
  reason: string
  /** 能力键标识。 */
  capabilityKey: "hermes.skill"
  /** Skill 执行结果（仅 success 时有值）。 */
  output?: unknown
}

// ============================================================
// NOT_SUPPORTED 占位原因常量
// ============================================================

const NOT_SUPPORTED_REASON =
  `当前 hermes mcp serve 版本未暴露通用 skill 执行 MCP 工具，` +
  `此能力计划在 M5b 里程碑中通过反向 MCP client 集成补齐。`

// ============================================================
// invokeSkill
// ============================================================

/**
 * 通过已建立的 Hermes 会话调用一个 Skill。
 *
 * **M5 阶段**：返回 NOT_SUPPORTED 占位结果，不抛出异常。
 * 调用方应检查 result.status 字段并降级处理。
 *
 * M5b 阶段替换为真实 MCP client skill 执行实现。
 *
 * @param _sessionId - Hermes 会话 ID（当前未使用，M5b 阶段将用于通过会话租约调用）
 * @param _skillId - 要执行的 skill 标识
 * @param _params - skill 入参
 * @returns SkillInvokeResult
 */
export async function invokeSkill(
  _sessionId: string,
  _skillId: string,
  _params: Record<string, unknown>,
): Promise<SkillInvokeResult> {
  return {
    status: "not_supported",
    errorCode: "CAPABILITY_NOT_SUPPORTED",
    reason: NOT_SUPPORTED_REASON,
    capabilityKey: "hermes.skill",
  }
}

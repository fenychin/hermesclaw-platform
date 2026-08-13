/**
 * Feature Flag 工具 — 客户端门禁
 *
 * HermesClaw V3 第 3 批新增。
 *
 * UI 启用新路径必须同时满足：
 * - 服务端 Answer Runtime gate 已确认 enabled
 * - 客户端 release flag enabled
 *
 * 任何 gate 检查失败：使用 legacy useChat，不显示新的 stream card。
 */

export interface ConversationAnswerRuntimeUiGate {
  enabled: boolean
  reason?: "server_disabled" | "workspace_not_enabled" | "user_not_enabled"
}

/**
 * 检查客户端 feature flag 是否启用。
 *
 * 使用 NEXT_PUBLIC_CONVERSATION_ANSWER_RUNTIME_V1 环境变量。
 * 不允许通过 URL query 参数手动开启。
 * 不允许前端基于 workspaceId 判断灰度资格。
 */
export function getAnswerRuntimeGate(): ConversationAnswerRuntimeUiGate {
  const clientFlag = process.env.NEXT_PUBLIC_CONVERSATION_ANSWER_RUNTIME_V1

  if (clientFlag !== "true") {
    return {
      enabled: false,
      reason: "server_disabled",
    }
  }

  return { enabled: true }
}

/**
 * 容错版 auth()（仅页面/布局层使用）
 *
 * 会话 cookie 无法解密时（密钥轮换/跨应用 cookie 覆盖/损坏），
 * NextAuth v5 会抛 JWTSessionError 导致 layout 硬崩白屏；
 * 此处降级为返回 null，由调用方按"未登录"正常 redirect(/login)。
 *
 * API 层（withRBAC / api-handler）保持原始 auth() 语义，不要替换。
 */
import { auth } from "@/lib/auth"

export async function safeAuth() {
  try {
    return await auth()
  } catch {
    // 解密失败/会话损坏 → 视为未登录（fail-closed 由调用方 redirect 兜底）
    return null
  }
}

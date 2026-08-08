/**
 * VNC Credentials API —— 返回 VNC 连接密码
 *
 * 安全设计（企业级）：
 * 1. 必须登录（withRBAC 自动验证 NextAuth session）
 * 2. VNC 密码不暴露在客户端 JS bundle（不用 NEXT_PUBLIC_ 前缀）
 * 3. 前端连接 VNC 前先调此 API 获取密码
 * 4. 配合 server.js 的 /vnc upgrade cookie 检查，形成双层认证：
 *    - 第一层：WS upgrade 检查 session cookie 存在（挡住未登录）
 *    - 第二层：VNC Auth 密码认证（密码通过已认证 API 获取）
 */

import { successResponse, errorResponse } from "@/lib/api-utils"
import { withRBAC } from "@/lib/server/api-handler"

export const GET = withRBAC(async () => {
  const password = process.env.VNC_PASSWORD
  if (!password) {
    return errorResponse("VNC 密码未配置", 500)
  }
  return successResponse({ password })
})

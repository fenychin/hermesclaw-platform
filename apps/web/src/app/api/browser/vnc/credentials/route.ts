/**
 * VNC Credentials API —— 返回 VNC 连接密码 + 短时效签名 token
 *
 * 企业级安全设计（四层认证架构）：
 *
 * 1. 【登录认证】withRBAC 自动验证 NextAuth session，未登录直接 403
 * 2. 【限流保护】rateLimitDistributed 防止凭证 API 被滥用（10 次/分钟/IP）
 * 3. 【密码保护】VNC 密码不暴露在客户端 JS bundle（不用 NEXT_PUBLIC_ 前缀）
 * 4. 【连接 token】生成 60 秒有效的 HMAC-SHA256 签名 token，前端通过 WS URL query 传递
 *    - server.js 在 WS upgrade 时验证此 token（第三层认证）
 *    - token 包含 userId + 过期时间，用 AUTH_SECRET 签名，不可伪造
 *    - 即使被截获，60 秒后失效
 *
 * 配合 server.js 的安全检查：
 *    - 第一层：WS upgrade 检查 session cookie 存在（挡住未登录）
 *    - 第二层：Origin 头校验（挡住 CSWSH 跨站 WebSocket 劫持）
 *    - 第三层：短时效签名 token 验证（挡住 cookie 窃取后的重放攻击）
 *    - 第四层：VNC Auth 密码认证（密码通过本 API 获取）
 *    - 第五层：并发连接数限制（防资源耗尽）
 */

import crypto from "crypto"
import { successResponse, errorResponse } from "@/lib/api-utils"
import { withRBAC } from "@/lib/server/api-handler"
import { getClientIp, rateLimitDistributed } from "@/lib/rate-limit"
import { writeAuditLog, actorFromSession } from "@/lib/server/audit"
import { logger } from "@/lib/logger"

/** token 有效期：60 秒（足够前端建立 WS 连接，过期后需重新获取） */
const VNC_TOKEN_TTL_MS = 60_000

/** 限流：每 IP 每分钟最多 10 次凭证请求 */
const VNC_CRED_RATE_LIMIT = 10
const VNC_CRED_RATE_WINDOW = 60_000

export const GET = withRBAC(async (req, ctx) => {
  // ── 显式登录检查（防御性：VIEWER 可能是未登录的匿名用户）──
  if (!ctx.userId) {
    return errorResponse("未登录", 401)
  }

  // ── 限流 ──
  const ip = getClientIp(req)
  if (!(await rateLimitDistributed(`vnc-cred:${ip}`, VNC_CRED_RATE_LIMIT, VNC_CRED_RATE_WINDOW))) {
    logger.warn("[VNC-cred] 限流触发", { ip, userId: ctx.userId })
    return errorResponse("请求过于频繁，请稍后再试", 429)
  }

  const password = process.env.VNC_PASSWORD
  if (!password) {
    logger.error("[VNC-cred] VNC_PASSWORD 环境变量未配置")
    return errorResponse("VNC 密码未配置", 500)
  }

  const secret = process.env.AUTH_SECRET
  if (!secret) {
    logger.error("[VNC-cred] AUTH_SECRET 环境变量未配置，无法生成签名 token")
    return errorResponse("服务器安全配置缺失", 500)
  }

  // ── 生成短时效签名 token ──
  // 格式：base64url(payload).base64url(hmac_signature)
  // payload: { uid, exp }  —— uid 用于审计追溯，exp 用于过期校验
  const payload = Buffer.from(
    JSON.stringify({
      uid: ctx.userId ?? "unknown",
      exp: Date.now() + VNC_TOKEN_TTL_MS,
    }),
  ).toString("base64url")

  const signature = crypto
    .createHmac("sha256", secret)
    .update(payload)
    .digest("base64url")

  const token = `${payload}.${signature}`

  // ── 审计日志 ──
  try {
    await writeAuditLog({
      actor: await actorFromSession(),
      action: "VNC_CREDENTIAL_REQUEST",
      targetType: "browser",
      targetId: ctx.userId ?? "unknown",
      detail: "VNC 凭证请求（含连接 token 签发）",
      riskLevel: "low",
      workspaceId: ctx.workspaceId,
      contextSnapshot: {
        ip,
        tokenExpiry: VNC_TOKEN_TTL_MS,
      },
    })
  } catch {
    // 审计日志失败不阻断业务流程
  }

  logger.info("[VNC-cred] 凭证签发", { userId: ctx.userId, ip })

  return successResponse({ password, token })
}, "MEMBER")

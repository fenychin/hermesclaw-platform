/**
 * Cron 路由统一鉴权（C-1 修复）
 *
 * 三域归属：Hermes Control Kernel（控制层安全护栏）
 *
 * 安全保证：
 * 1. 生产环境（NODE_ENV=production）必须设置 CRON_SECRET 环境变量，否则一律拒绝
 * 2. 开发环境（非 production）允许回退到 'dev_secret'，便于本地调试
 * 3. 使用时序安全比较，防止计时攻击
 * 4. L-1 修复：仅接受 Authorization: Bearer 头，不再接受 ?secret= 查询参数
 *    （查询参数会被 nginx/Vercel 访问日志记录，导致 CRON_SECRET 泄露）
 *
 * AGENTS.md §6.1 RBAC 与租户边界 / §3.5 实现状态与补充约定
 */

import { timingSafeEqual } from "crypto"
import { NextResponse } from "next/server"

/** 开发环境默认密钥（仅在 NODE_ENV !== 'production' 时使用） */
const DEV_SECRET = "dev_secret"

/**
 * 校验 cron 请求的 Authorization header。
 *
 * L-1 修复：移除 ?secret= 查询参数支持。
 *   原实现同时接受 Authorization: Bearer <secret> 和 ?secret=<secret>，
 *   后者会被反向代理/CDN 访问日志记录，导致 CRON_SECRET 泄露到日志文件。
 *   Vercel Cron 默认通过 Authorization 头传递 CRON_SECRET，无需查询参数。
 *
 * @returns null 表示通过；否则返回 401 NextResponse
 */
export function verifyCronSecret(request: Request): NextResponse | null {
  const isProduction = process.env.NODE_ENV === "production"
  const secret = process.env.CRON_SECRET

  // 生产环境强制要求 CRON_SECRET，缺失则拒绝所有请求
  if (isProduction && !secret) {
    return NextResponse.json(
      {
        success: false,
        error: {
          code: "CRON_SECRET_NOT_CONFIGURED",
          message: "Server misconfiguration: CRON_SECRET is required in production",
        },
      },
      { status: 500 },
    )
  }

  const effectiveSecret = secret ?? DEV_SECRET

  // L-1 修复：仅从 Authorization 头提取 token，不接受查询参数
  const authHeader = request.headers.get("authorization") ?? request.headers.get("Authorization")
  const candidate = authHeader?.startsWith("Bearer ") ? authHeader.slice(7) : null

  if (!candidate) {
    return NextResponse.json(
      {
        success: false,
        error: { code: "UNAUTHORIZED", message: "Missing or invalid Authorization header (expected: Bearer <CRON_SECRET>)" },
      },
      { status: 401 },
    )
  }

  // 时序安全比较，防止计时攻击
  if (!safeEqual(candidate, effectiveSecret)) {
    return NextResponse.json(
      {
        success: false,
        error: { code: "UNAUTHORIZED", message: "CRON_SECRET mismatch" },
      },
      { status: 401 },
    )
  }

  return null
}

/** 时序安全字符串比较 */
function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  try {
    return timingSafeEqual(Buffer.from(a, "utf8"), Buffer.from(b, "utf8"))
  } catch {
    return false
  }
}

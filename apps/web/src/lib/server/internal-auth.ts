/**
 * Internal API 认证守卫 —— 服务到服务通信
 *
 * 用于 OpenClaw → Hermes internal callback API。
 * 不是浏览器公开 API，禁止前端调用。
 *
 * 三域归属：Hermes（控制面边界守卫）
 *
 * 设计要点：
 * - 与现有 cron 认证（CRON_SECRET）解耦，使用独立环境变量 INTERNAL_API_TOKEN
 * - 仅校验 Authorization: Bearer <token> 头，不接收 query 参数（避免日志/Referer 泄漏）
 * - 默认值仅用于本地开发；生产环境必须显式注入 INTERNAL_API_TOKEN
 */
import { NextResponse } from "next/server"
import type { NextRequest } from "next/server"
import type { ZodType } from "zod"
import { createHash, timingSafeEqual } from "crypto"
import { logger } from "@/lib/logger"

/** 内部服务间通信令牌；生产环境必须由环境变量注入（见 checkInternalToken 的 fail-fast 拦截） */
export const INTERNAL_API_TOKEN =
  process.env.INTERNAL_API_TOKEN || "dev_internal_token"

/**
 * S-R1 修复：恒定时间字符串比较。
 * 先做 SHA-256 摘要再 timingSafeEqual，规避原生函数对长度不等直接抛异常 /
 * 短路返回的时序泄漏（摘要长度恒定，与原文长度无关）。
 */
function timingSafeStringEqual(a: string, b: string): boolean {
  const da = createHash("sha256").update(a, "utf8").digest()
  const db = createHash("sha256").update(b, "utf8").digest()
  return timingSafeEqual(da, db)
}

/**
 * 校验内部服务请求的 Authorization 头是否携带合法 Bearer token。
 *
 * @param request 标准 Request / NextRequest 对象
 * @returns true 表示认证通过；false 表示令牌缺失或不匹配
 *
 * 安全说明：
 * - S-C2 修复：生产环境（NODE_ENV=production）未配置 INTERNAL_API_TOKEN 时
 *   一律拒绝（fail-fast），杜绝 "dev_internal_token" 默认值在生产生效的 fail-open
 * - 使用 SHA-256 + timingSafeEqual 恒定时间比较，防计时攻击
 * - 不抛出异常，避免泄漏内部状态
 */
let warnedMissingProdToken = false

export function checkInternalToken(request: Request | NextRequest): boolean {
  if (process.env.NODE_ENV === "production" && !process.env.INTERNAL_API_TOKEN) {
    // 生产 fail-fast：令牌未注入时视为所有请求非法（状态仅记录一次，不逐请求刷日志）
    if (!warnedMissingProdToken) {
      warnedMissingProdToken = true
      logger.error("[internal-auth] 生产环境未配置 INTERNAL_API_TOKEN，所有内部回调请求将被拒绝")
    }
    return false
  }
  const authHeader = request.headers.get("authorization")
  if (!authHeader) return false
  return timingSafeStringEqual(authHeader, `Bearer ${INTERNAL_API_TOKEN}`)
}

// ─── Internal Ingest Callback Helper ────────────────────────────────

export interface IngestResult {
  ok: boolean
  reason?: string
}

/** 业务校验类失败原因（返回 400）；其他失败返回 500 */
const INGEST_CLIENT_ERRORS = new Set([
  "schema_validation_failed",
  "proposal_not_found",
  "workspace_mismatch",
  "task_id_mismatch",
  "workflow_run_id_mismatch",
])

/**
 * OpenClaw → Hermes internal callback 通用处理器。
 *
 * 职责：认证 → JSON 解析 → Zod 校验 → 调用 ingest 服务 → 错误映射。
 * 供 /api/internal/openclaw/* route.ts 使用，保持 route 文件为薄门卫。
 */
export async function handleInternalIngestCallback<T>(
  request: Request | NextRequest,
  schema: ZodType<T>,
  ingest: (data: T) => Promise<IngestResult>,
  label: string,
): Promise<NextResponse> {
  if (!checkInternalToken(request)) {
    return NextResponse.json(
      { success: false, error: "UNAUTHORIZED", message: "INTERNAL_API_TOKEN 不匹配" },
      { status: 401 },
    )
  }

  let body: unknown
  try {
    body = await request.json()
  } catch {
    return NextResponse.json(
      { success: false, error: "INVALID_JSON", message: "请求体不是合法 JSON" },
      { status: 400 },
    )
  }

  const parsed = schema.safeParse(body)
  if (!parsed.success) {
    return NextResponse.json(
      {
        success: false,
        error: "VALIDATION_FAILED",
        message: "请求体校验失败",
        issues: parsed.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
      },
      { status: 400 },
    )
  }

  try {
    const result = await ingest(parsed.data)
    if (result.ok) {
      return NextResponse.json({ success: true }, { status: 200 })
    }
    const isClient = result.reason !== undefined && INGEST_CLIENT_ERRORS.has(result.reason)
    return NextResponse.json(
      {
        success: false,
        error: isClient ? "INGEST_REJECTED" : "INGEST_FAILED",
        message: result.reason ?? "接收失败",
      },
      { status: isClient ? 400 : 500 },
    )
  } catch (error) {
    logger.error(`[POST ${label}] 未捕获异常`, { error })
    return NextResponse.json(
      { success: false, error: "INTERNAL_ERROR", message: "服务端内部错误" },
      { status: 500 },
    )
  }
}

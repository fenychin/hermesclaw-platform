/**
 * /api/cron/user-cron-tick —— 用户级定时任务巡检（v3.43.00-dev 真实闭环重构）
 *
 * 三域归属：OpenClaw Execution Runtime（执行触发器）
 *
 * 调度建议：每 1 分钟由 Vercel Cron / 阿里云 Cron 触发
 * —— 满足 AGENTS.md §3.6 v3.43.00-dev：Serverless 超时统一委托给 Cron 巡检补偿器
 *
 * 安全约束：
 *   - Authorization: Bearer <CRON_SECRET>（query string secret 仅 dev 兜底）
 *   - 缺失/失败时立即 401，平台必须把响应视为失败（避免漏触发被静默）
 *   - 故障写 maintenance.user-cron-tick.{completed,failed} AuditLog
 */
import { NextResponse } from "next/server"
import { writeAuditLog } from "@/lib/server/audit"
import { logger } from "@/lib/logger"
import { tickUserCronSchedules } from "@/lib/server/scheduler/user-cron-runner"

export const dynamic = "force-dynamic"
export const runtime = "nodejs"

function isAuthorized(request: Request): boolean {
  const expected = process.env.CRON_SECRET
  if (!expected) {
    // 生产不允许缺失；dev 模式使用兜底 secret 仅用于本地自测
    if (process.env.NODE_ENV === "production") return false
    return false
  }
  const authHeader = request.headers.get("authorization")
  if (authHeader === `Bearer ${expected}`) return true
  // dev fallback: query ?secret=...；生产必须传 header
  if (process.env.NODE_ENV !== "production") {
    const { searchParams } = new URL(request.url)
    if (searchParams.get("secret") === expected) return true
  }
  return false
}

export async function GET(request: Request): Promise<NextResponse> {
  if (!isAuthorized(request)) {
    return NextResponse.json(
      { success: false, error: { code: "UNAUTHORIZED", message: "Unauthorized" } },
      { status: 401 },
    )
  }

  try {
    const result = await tickUserCronSchedules(new Date())

    void writeAuditLog({
      actor: "system",
      action: "maintenance.user-cron-tick.completed",
      targetType: "cron",
      targetId: "user-cron-tick",
      detail: `Tick 完成：扫描 ${result.scanned} / 触发 ${result.triggered} / 成功 ${result.succeeded} / 失败 ${result.failed} / 跳过 ${result.skipped}`,
      riskLevel: "low",
      workspaceId: "system",
    })

    return NextResponse.json({ success: true, data: result })
  } catch (err) {
    logger.error("[cron-user-cron-tick] 失败", {
      error: err instanceof Error ? err.message : String(err),
    })
    void writeAuditLog({
      actor: "system",
      action: "maintenance.user-cron-tick.failed",
      targetType: "cron",
      targetId: "user-cron-tick",
      detail: `Tick 失败：${err instanceof Error ? err.message : "未知错误"}`,
      riskLevel: "medium",
      workspaceId: "system",
    })
    return NextResponse.json(
      {
        success: false,
        error: { code: "CRON_TICK_FAILED", message: err instanceof Error ? err.message : "Internal error" },
      },
      { status: 200 },
    )
  }
}
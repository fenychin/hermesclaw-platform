/**
 * POST /api/cron/invite-email-outbox
 *
 * 三域归属：Hermes / Governance（机器身份 cron 端点）
 *
 * 鉴权：CRON_SECRET 头（Bearer token 或 query secret）
 *   与项目现有 cron route（/api/cron/invite-onboarding-outbox 等）鉴权风格一致
 * 委派：emailConsumerTick(workerId)
 *
 * 此端点驱动 InviteEmailOutbox 的消费——真正发送邀约邮件。
 *
 * P1-003 修复：添加 maintenance.invite-email-outbox.completed/failed 审计日志（AGENTS.md §3.5）
 */
import { NextRequest, NextResponse } from "next/server"
import { emailConsumerTick } from "@/lib/server/invite/email-consumer"
import { writeAuditLog } from "@/lib/server/audit"
import { logger } from "@/lib/logger"

const CRON_SECRET = process.env.CRON_SECRET || "dev_secret"

function checkCronSecret(request: NextRequest): boolean {
  const authHeader = request.headers.get("authorization")
  const url = new URL(request.url)
  const querySecret = url.searchParams.get("secret")
  if (authHeader === `Bearer ${CRON_SECRET}`) return true
  if (querySecret === CRON_SECRET) return true
  return false
}

export async function POST(request: NextRequest) {
  if (!checkCronSecret(request)) {
    return NextResponse.json(
      {
        success: false,
        error: "UNAUTHORIZED",
        message: "CRON_SECRET 不匹配",
      },
      { status: 401 },
    )
  }

  const workerId = `cron-${process.env.HOSTNAME || "unknown"}-${Date.now()}`

  // 解析可选参数
  const url = new URL(request.url)
  const baseUrl = url.searchParams.get("baseUrl") ?? undefined
  const templateId = url.searchParams.get("templateId") ?? undefined

  try {
    const result = await emailConsumerTick(workerId, baseUrl, templateId)

    // P1-003 修复：写入审计日志（AGENTS.md §3.5 维护清理约定）
    void writeAuditLog({
      actor: "cron",
      action: "maintenance.invite-email-outbox.completed",
      targetType: "system",
      targetId: "invite-email-outbox",
      detail: `Email outbox tick completed: claimed=${result.claimed}, completed=${result.completed}, failed=${result.failed}`,
      riskLevel: "low",
      workspaceId: "system",
      contextSnapshot: {
        workerId,
        claimed: result.claimed,
        completed: result.completed,
        failed: result.failed,
      },
    }).catch((err) => {
      logger.error("[invite-email-outbox] 审计写入失败", { error: err })
    })

    return NextResponse.json(
      {
        success: true,
        workerId,
        claimed: result.claimed,
        completed: result.completed,
        failed: result.failed,
        details: result.details,
      },
      { status: 200 },
    )
  } catch (error) {
    logger.error("[POST /api/cron/invite-email-outbox] consumer tick failed", { error })

    // P1-003 修复：写入失败审计日志
    void writeAuditLog({
      actor: "cron",
      action: "maintenance.invite-email-outbox.failed",
      targetType: "system",
      targetId: "invite-email-outbox",
      detail: `Email outbox tick failed: ${error instanceof Error ? error.message : String(error)}`,
      riskLevel: "medium",
      workspaceId: "system",
      contextSnapshot: {
        workerId,
        error: error instanceof Error ? error.message : String(error),
      },
    }).catch((err) => {
      logger.error("[invite-email-outbox] 失败审计写入失败", { error: err })
    })

    return NextResponse.json(
      {
        success: false,
        error: "EMAIL_OUTBOX_TICK_FAILED",
        message: "邮件 outbox consumer tick 异常",
      },
      { status: 500 },
    )
  }
}

export async function GET(request: NextRequest) {
  return POST(request)
}

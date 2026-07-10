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
 */
import { NextRequest, NextResponse } from "next/server"
import { emailConsumerTick } from "@/lib/server/invite/email-consumer"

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
    console.error(
      "[POST /api/cron/invite-email-outbox] consumer tick failed",
      error,
    )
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

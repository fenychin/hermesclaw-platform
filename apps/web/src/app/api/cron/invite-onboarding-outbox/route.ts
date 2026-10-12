/**
 * POST /api/cron/invite-onboarding-outbox
 *
 * 三域归属：Hermes / Governance（机器身份 cron 端点）
 *
 * 鉴权：CRON_SECRET 头（Bearer token 或 query secret）
 *   与项目现有 cron route（/api/cron/expire-approvals 等）鉴权风格一致
 * 委派：onboardingConsumerTick(workerId)
 *
 * 不计入 6 个 P0 Governance endpoint；属于机器 cron / worker。
 *
 * P1-003 修复：添加 maintenance.invite-onboarding-outbox.completed/failed 审计日志（AGENTS.md §3.5）
 */

import { NextRequest, NextResponse } from "next/server"
import { onboardingConsumerTick } from "@/lib/server/invite/onboarding-consumer"
import { writeAuditLog } from "@/lib/server/audit"
import { SYSTEM_WORKSPACE_ID } from "@/lib/server/system-workspace"
import { logger } from "@/lib/logger"
import { verifyCronSecret } from "@/lib/server/cron-auth"

export async function POST(request: NextRequest) {
  // C-1 修复：使用集中鉴权（生产环境强制要求 CRON_SECRET）
  const authError = verifyCronSecret(request)
  if (authError) return authError

  // workerId 使用 hostname + 时间戳，确保多 cron 实例 claim 不冲突
  const workerId = `cron-${process.env.HOSTNAME || "unknown"}-${Date.now()}`

  try {
    const result = await onboardingConsumerTick(workerId)

    // P1-003 修复：写入审计日志（AGENTS.md §3.5 维护清理约定）
    void writeAuditLog({
      actor: "cron",
      action: "maintenance.invite-onboarding-outbox.completed",
      targetType: "system",
      targetId: "invite-onboarding-outbox",
      detail: `Onboarding outbox tick completed: claimed=${result.claimed}, completed=${result.completed}, failed=${result.failed}`,
      riskLevel: "low",
      workspaceId: SYSTEM_WORKSPACE_ID,
      contextSnapshot: {
        workerId,
        claimed: result.claimed,
        completed: result.completed,
        failed: result.failed,
      },
    }).catch((err) => {
      logger.error("[invite-onboarding-outbox] 审计写入失败", { error: err })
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
    logger.error("[POST /api/cron/invite-onboarding-outbox] consumer tick failed", { error })

    // P1-003 修复：写入失败审计日志
    void writeAuditLog({
      actor: "cron",
      action: "maintenance.invite-onboarding-outbox.failed",
      targetType: "system",
      targetId: "invite-onboarding-outbox",
      detail: `Onboarding outbox tick failed: ${error instanceof Error ? error.message : String(error)}`,
      riskLevel: "medium",
      workspaceId: SYSTEM_WORKSPACE_ID,
      contextSnapshot: {
        workerId,
        error: error instanceof Error ? error.message : String(error),
      },
    }).catch((err) => {
      logger.error("[invite-onboarding-outbox] 失败审计写入失败", { error: err })
    })

    return NextResponse.json(
      {
        success: false,
        error: "OUTBOX_TICK_FAILED",
        message: "Outbox consumer tick 异常",
      },
      { status: 500 },
    )
  }
}

// Vercel Cron 通常用 GET；保留 GET handler 同逻辑
export async function GET(request: NextRequest) {
  return POST(request)
}
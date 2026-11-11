/**
 * POST /api/cron/invite-sweep-expiry
 *
 * 三域归属：Hermes / Governance（机器身份 cron 端点）
 *
 * 鉴权：CRON_SECRET 头（Bearer token 或 query secret）
 *   与项目现有 cron route（/api/cron/invite-onboarding-outbox 等）鉴权风格一致
 * 委派：sweepExpiredInviteAssets()
 *
 * 此端点驱动 InviteToken / InviteCampaign 的过期清扫：
 *   - 将 expiresAt < now 且仍 ISSUED 的 Token 标记为 EXPIRED
 *   - 将 expiresAt < now 且仍 ACTIVE 的 Campaign 标记为 EXPIRED
 *   - 联动取消未发送的 EmailOutbox
 *
 * 审计：maintenance.invite-sweep-expiry.completed/failed（AGENTS.md §3.5）
 */
import { NextRequest, NextResponse } from "next/server"
import { sweepExpiredInviteAssets } from "@/lib/server/invite/sweep-expiry"
import { writeAuditLog } from "@/lib/server/audit"
import { SYSTEM_WORKSPACE_ID } from "@/lib/server/system-workspace"
import { logger } from "@/lib/logger"
import { verifyCronSecret } from "@/lib/server/cron-auth"

export async function POST(request: NextRequest) {
  // C-1 修复：使用集中鉴权（生产环境强制要求 CRON_SECRET）
  const authError = verifyCronSecret(request)
  if (authError) return authError

  try {
    const result = await sweepExpiredInviteAssets()

    // 写入审计日志（AGENTS.md §3.5 维护清理约定）
    void writeAuditLog({
      actor: "cron",
      action: "maintenance.invite-sweep-expiry.completed",
      targetType: "system",
      targetId: "invite-sweep-expiry",
      detail: `Sweep completed: expiredTokens=${result.expiredTokens}, expiredCampaigns=${result.expiredCampaigns}, suspendedAccounts=${result.suspendedAccounts}`,
      riskLevel: "low",
      workspaceId: SYSTEM_WORKSPACE_ID,
      contextSnapshot: {
        expiredTokens: result.expiredTokens,
        expiredCampaigns: result.expiredCampaigns,
        suspendedAccounts: result.suspendedAccounts,
        scannedAt: result.scannedAt,
      },
    }).catch((err) => {
      logger.error("[invite-sweep-expiry] 审计写入失败", { error: err })
    })

    return NextResponse.json(
      {
        success: true,
        ...result,
      },
      { status: 200 },
    )
  } catch (error) {
    logger.error("[POST /api/cron/invite-sweep-expiry] sweep failed", { error })

    void writeAuditLog({
      actor: "cron",
      action: "maintenance.invite-sweep-expiry.failed",
      targetType: "system",
      targetId: "invite-sweep-expiry",
      detail: `Sweep failed: ${error instanceof Error ? error.message : String(error)}`,
      riskLevel: "medium",
      workspaceId: SYSTEM_WORKSPACE_ID,
      contextSnapshot: {
        error: error instanceof Error ? error.message : String(error),
      },
    }).catch((err) => {
      logger.error("[invite-sweep-expiry] 失败审计写入失败", { error: err })
    })

    return NextResponse.json(
      {
        success: false,
        error: "SWEEP_FAILED",
        message: "邀约过期清扫异常",
      },
      { status: 500 },
    )
  }
}

export async function GET(request: NextRequest) {
  return POST(request)
}

/**
 * GET /api/cron/discussion-timeout — 讨论会话超时巡检（闸#8 第二道保险）
 *
 * 关闭超过 DISCUSSION_SESSION_TIMEOUT_MS 仍处于 running 的讨论会话
 * （循环内自检之外的兜底，覆盖进程重启等循环中断场景）。
 * 结果写入 AuditLog（maintenance.discussion-timeout.completed / failed）。
 */
import { NextResponse } from "next/server"
import { verifyCronSecret } from "@/lib/server/cron-auth"
import { sweepTimeoutDiscussions } from "@/lib/server/project-discussion-service"
import { writeAuditLog } from "@/lib/server/audit"
import { SYSTEM_WORKSPACE_ID } from "@/lib/server/system-workspace"
import { logger } from "@/lib/logger"
import { AuditAction } from "@orrix/agent-os/event-contracts"

export async function GET(req: Request) {
  try {
    const authError = verifyCronSecret(req)
    if (authError) return authError

    const result = await sweepTimeoutDiscussions()

    void writeAuditLog({
      actor: "system",
      action: AuditAction.MAINTENANCE_DISCUSSION_TIMEOUT_COMPLETED,
      targetType: "project_discussion",
      targetId: "cron",
      detail: `讨论超时巡检完成: 关闭 ${result.swept} 个超时会话`,
      riskLevel: "low",
      workspaceId: SYSTEM_WORKSPACE_ID,
    }).catch(() => {})

    return NextResponse.json({ ok: true, ...result })
  } catch (error) {
    logger.error("[cron/discussion-timeout] 巡检失败", { error: error instanceof Error ? error.message : String(error) })
    void writeAuditLog({
      actor: "system",
      action: AuditAction.MAINTENANCE_DISCUSSION_TIMEOUT_FAILED,
      targetType: "project_discussion",
      targetId: "cron",
      detail: `讨论超时巡检失败: ${error instanceof Error ? error.message : String(error)}`,
      riskLevel: "medium",
      workspaceId: SYSTEM_WORKSPACE_ID,
    }).catch(() => {})
    return NextResponse.json({ ok: false }, { status: 500 })
  }
}

/**
 * GET /api/cron/config-doctor-postcheck
 *
 * 配置医生修复的窗口期自动复检（AGENTS.md §3.5：超时/巡检必须由 Cron 驱动，
 * 不得使用应用内本地定时器）。到期的 `promoted` 修复：
 * 复检通过 → closed；回归 → 按 op 逆序自动回滚。
 *
 * 鉴权：verifyCronSecret（Bearer CRON_SECRET）。
 */
import { verifyCronSecret } from "@/lib/server/cron-auth";
import { runRepairPostcheck } from "@/lib/server/config-doctor/repair-executor";
import { writeAuditLog } from "@/lib/server/audit";
import { AuditAction } from "@orrix/agent-os/event-contracts";
import { SYSTEM_WORKSPACE_ID } from "@/lib/server/system-workspace";
import { logger } from "@/lib/logger";

export async function GET(request: Request) {
  const authError = verifyCronSecret(request);
  if (authError) return authError;

  try {
    const summary = await runRepairPostcheck();

    await writeAuditLog({
      actor: "cron.config-doctor-postcheck",
      action: AuditAction.MAINTENANCE_CONFIG_DOCTOR_POSTCHECK_COMPLETED,
      targetType: "system",
      targetId: "config-doctor-postcheck",
      detail: `配置医生修复复检：扫描 ${summary.scanned}，关闭 ${summary.closed}，回滚 ${summary.rolledBack}`,
      riskLevel: "low",
      workspaceId: SYSTEM_WORKSPACE_ID,
      contextSnapshot: { ...summary },
    }).catch(() => {});

    return Response.json({ ok: true, data: summary });
  } catch (error) {
    logger.error("[cron/config-doctor-postcheck] 执行失败", {
      errorMessage: error instanceof Error ? error.message : String(error),
    });
    await writeAuditLog({
      actor: "cron.config-doctor-postcheck",
      action: AuditAction.MAINTENANCE_CONFIG_DOCTOR_POSTCHECK_FAILED,
      targetType: "system",
      targetId: "config-doctor-postcheck",
      detail: error instanceof Error ? error.message : "未知错误",
      riskLevel: "medium",
      workspaceId: SYSTEM_WORKSPACE_ID,
    }).catch(() => {});
    return Response.json({ ok: false, error: "postcheck failed" }, { status: 500 });
  }
}

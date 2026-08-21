/**
 * /api/cron/user-cron-tick —— 用户级定时任务巡检（M11.3 Phase 2 v3.43.00-dev）
 *
 * 三域归属：OpenClaw Execution Runtime（执行触发器）
 *
 * 调度建议：每 1 分钟由 Vercel Cron / 阿里云 Cron 触发
 * —— 满足 AGENTS.md §3.6 v3.43.00-dev：Serverless 超时统一委托给 Cron 巡检补偿器
 *
 * 安全约束：
 *   - Authorization: Bearer <CRON_SECRET> 或 ?secret=<CRON_SECRET>
 *   - 默认 CRON_SECRET='dev_secret'（仅 dev；生产必须通过环境变量覆盖）
 *
 * 审计动作（AGENTS.md §3.5 维护清理约定 + §6.2）：
 *   - maintenance.user-cron-tick.completed
 *   - maintenance.user-cron-tick.failed
 *   - schedule.execution.started / completed / failed / skipped（在执行器内写入）
 */
import { NextResponse } from "next/server";
import { writeAuditLog } from "@/lib/server/audit";
import { logger } from "@/lib/logger";
import { tickUserCronSchedules } from "@/lib/server/scheduler/user-cron-runner";
import { scanCaseTimeouts } from "@/lib/server/case-runtime/case-timeout-scanner";
import { verifyCronSecret } from "@/lib/server/cron-auth";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(request: Request): Promise<NextResponse> {
  try {
    // C-1 修复：使用集中鉴权（生产环境强制要求 CRON_SECRET）
    const authError = verifyCronSecret(request);
    if (authError) return NextResponse.json(
      { success: false, error: { code: "UNAUTHORIZED", message: "Unauthorized" } },
      { status: 401 },
    );

    const result = await tickUserCronSchedules(new Date());
    // N4 收口：Case 超时扫描（复用同一 cron 通道，不新建调度器；超时≠失败，只产 Signal）
    const caseTimeout = await scanCaseTimeouts(new Date());

    // AGENTS.md §3.5 维护清理约定：Cron 执行结果写入 maintenance.* 审计
    void writeAuditLog({
      actor: "system",
      action: "maintenance.user-cron-tick.completed",
      targetType: "cron",
      targetId: "user-cron-tick",
      detail: `Tick 完成：扫描 ${result.scanned} / 触发 ${result.triggered} / 成功 ${result.succeeded} / 失败 ${result.failed} / 跳过 ${result.skipped}`,
      riskLevel: "low",
      workspaceId: "default",
    });

    return NextResponse.json({ success: true, data: { ...result, caseTimeout } });
  } catch (err: any) {
    logger.error("[cron-user-cron-tick] 失败", {
      error: err?.message ?? "未知错误",
    });
    void writeAuditLog({
      actor: "system",
      action: "maintenance.user-cron-tick.failed",
      targetType: "cron",
      targetId: "user-cron-tick",
      detail: `Tick 失败：${err?.message ?? "未知错误"}`,
      riskLevel: "medium",
      workspaceId: "default",
    });
    return NextResponse.json(
      {
        success: false,
        error: { code: "CRON_TICK_FAILED", message: err?.message ?? "Internal error" },
      },
      { status: 200 },
    );
  }
}

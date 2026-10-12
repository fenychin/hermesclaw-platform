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
 *
 * 2026-09-01：新增 MCP 健康巡检（scanMcpServerHealth）
 *   - env 开关 MCP_HEALTH_SCAN_ENABLED（默认关闭，显式开启才扫）
 *   - 30 分钟节流（全量 probe 每 Server spawn CLI，频扫会拖垮宿主机）
 */
import { NextResponse } from "next/server";
import { writeAuditLog } from "@/lib/server/audit"
import { SYSTEM_WORKSPACE_ID } from "@/lib/server/system-workspace";
import { logger } from "@/lib/logger";
import { tickUserCronSchedules } from "@/lib/server/scheduler/user-cron-runner";
import { scanCaseTimeouts } from "@/lib/server/case-runtime/case-timeout-scanner";
import { verifyCronSecret } from "@/lib/server/cron-auth";
import { prisma } from "@/lib/prisma";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** 定时 MCP 巡检最小间隔（30 分钟）。 */
const MCP_HEALTH_SCAN_INTERVAL_MS = 30 * 60 * 1000;

/**
 * 定时 MCP 健康巡检（内联在 tick 中，不新建调度器）。
 *
 * 开关：MCP_HEALTH_SCAN_ENABLED=true 才执行（默认关闭）。
 * 节流：距上次 scheduled 巡检不足 30min 则跳过。
 * 产出：McpHealthCheck 行（source="scheduled"，workspaceId=null）+ 异常审计。
 */
async function scanMcpServerHealth(): Promise<{
  enabled: boolean;
  skipped?: "throttled";
  scanned?: number;
  healthy?: number;
}> {
  if (process.env.MCP_HEALTH_SCAN_ENABLED !== "true") {
    return { enabled: false };
  }

  // 节流：查最近一次 scheduled 巡检时间
  const lastScheduled = await prisma.mcpHealthCheck.findFirst({
    where: { source: "scheduled" },
    orderBy: { createdAt: "desc" },
    select: { createdAt: true },
  });
  if (
    lastScheduled &&
    Date.now() - lastScheduled.createdAt.getTime() < MCP_HEALTH_SCAN_INTERVAL_MS
  ) {
    return { enabled: true, skipped: "throttled" };
  }

  const { probeAllMcpServers } = await import(
    "@/lib/server/adapters/openclaw/mcp-registry"
  );
  const summary = await probeAllMcpServers({ scheduled: true });

  if (summary.results.length > 0) {
    await prisma.mcpHealthCheck
      .createMany({
        data: summary.results.map((r) => ({
          checkId: `mhc-${crypto.randomUUID()}`,
          serverName: r.name,
          transport: r.transport,
          ok: r.ok,
          connected: r.connected,
          toolsCount: r.toolsCount,
          resourcesCount: r.resourcesCount,
          latencyMs: r.latencyMs,
          error: r.error ?? null,
          source: "scheduled",
          workspaceId: null,
        })),
      })
      .catch(() => {});
  }

  // 有异常 Server 时审计告警（全健康仅 logger，避免审计噪音）
  if (summary.degraded > 0) {
    void writeAuditLog({
      actor: "system",
      action: "maintenance.mcp-health.degraded",
      targetType: "cron",
      targetId: "mcp-health-scan",
      detail: `MCP 定时巡检：${summary.degraded}/${summary.total} 异常（${summary.results
        .filter((r) => !r.ok)
        .map((r) => r.name)
        .join(", ")}）`,
      riskLevel: "medium",
      workspaceId: SYSTEM_WORKSPACE_ID,
    });
  }

  logger.info("[cron-user-cron-tick] MCP 巡检完成", {
    total: summary.total,
    healthy: summary.healthy,
    degraded: summary.degraded,
  });

  return { enabled: true, scanned: summary.total, healthy: summary.healthy };
}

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
    // Q2（2026-09-01）：MCP 健康巡检（env 开关 + 30min 节流；失败不阻断 tick 主流程）
    const mcpHealth = await scanMcpServerHealth().catch((err) => {
      logger.warn("[cron-user-cron-tick] MCP 巡检失败（不阻断主流程）", {
        error: err instanceof Error ? err.message : String(err),
      });
      return { enabled: true, error: err instanceof Error ? err.message : String(err) } as const;
    });

    // AGENTS.md §3.5 维护清理约定：Cron 执行结果写入 maintenance.* 审计
    void writeAuditLog({
      actor: "system",
      action: "maintenance.user-cron-tick.completed",
      targetType: "cron",
      targetId: "user-cron-tick",
      detail: `Tick 完成：扫描 ${result.scanned} / 触发 ${result.triggered} / 成功 ${result.succeeded} / 失败 ${result.failed} / 跳过 ${result.skipped}`,
      riskLevel: "low",
      workspaceId: SYSTEM_WORKSPACE_ID,
    });

    return NextResponse.json({
      success: true,
      data: { ...result, caseTimeout, mcpHealth },
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "未知错误"
    logger.error("[cron-user-cron-tick] 失败", {
      error: message,
    });
    void writeAuditLog({
      actor: "system",
      action: "maintenance.user-cron-tick.failed",
      targetType: "cron",
      targetId: "user-cron-tick",
      detail: `Tick 失败：${message}`,
      riskLevel: "medium",
      workspaceId: SYSTEM_WORKSPACE_ID,
    });
    return NextResponse.json(
      {
        success: false,
        error: { code: "CRON_TICK_FAILED", message: err instanceof Error ? err.message : "Internal error" },
      },
      { status: 200 },
    );
  }
}

/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * GET /api/industry-intelligence/evidence
 *
 * 返回行业情报中心所需的 Runtime 健康度与审计追踪证据。
 * 三域归属：Hermes Control Kernel（治理与审计） + OpenClaw Execution Runtime（健康）。
 */
import { withRBAC } from "@/lib/server/api-handler";
import { ApiResponse } from "@/lib/server/api-response";
import { getIndustryIntelEvidence } from "@/lib/server/evidence-helpers";

export const GET = withRBAC(async (_req: Request, ctx: any) => {
  try {
    const workspaceId = ctx.workspaceId || "default";
    const evidence = await getIndustryIntelEvidence(workspaceId);

    return ApiResponse.ok({
      runtimeHealth: evidence.runtimeHealth.status,
      runtimeHealthDetail: {
        instanceCount: evidence.runtimeHealth.instanceCount,
        healthyCount: evidence.runtimeHealth.healthyCount,
        lastHeartbeatAt: evidence.runtimeHealth.lastHeartbeatAt,
      },
      auditTraceId: evidence.auditTraceId,
    });
  } catch (error) {
    return ApiResponse.apiError(
      error instanceof Error ? error.message : "获取情报证据失败",
      500,
    );
  }
}, "VIEWER");

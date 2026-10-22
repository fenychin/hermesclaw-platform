/**
 * /api/brain/fleet/deploy — 智慧大脑 · 标准编队一键部署
 *
 * 三域归属：Hermes Control Kernel（§8.2 三域 Store 隔离管道，/brain 子页面专用）
 *
 * POST /api/brain/fleet/deploy
 *   body: { packageMode: "growth_4x" | "enterprise_6x" | "knowledge_infra" }
 *
 * 幂等部署「主 Agent + 子 Agent」编队（确定性 ID 缺啥补啥）：
 *   - 4+X：营销/销售/客服/运营 4 主 × 各 5 子（含通用业务增强位）
 *   - 6+X：+ HR/财务 2 主 × 各 4 子（已部署的 4+X 主 Agent 自动复用）
 *   - AI知识库：知识基建总监 + 5 流水线子 Agent
 *
 * 治理：AuditAction.FLEET_DEPLOYED 二阶段审计（fleet-service 内完成）；
 *       编队为预审标准资产（L2 建议级起步），不触发 canary/审批链。
 */
import { logger } from "@/lib/logger";
import { withRBAC } from "@/lib/server/api-handler";
import { ApiResponse } from "@/lib/server/api-response";
import { deployFleet } from "@/lib/server/fleet-service";
import { isFleetPackageMode } from "@/lib/fleet/fleet-blueprint";
import { actorFromSession } from "@/lib/server/audit";
import type { WorkspaceContext } from "@/lib/workspace";

export const runtime = "nodejs";

export const POST = withRBAC(async (req: Request, ctx: WorkspaceContext) => {
  try {
    const body = await req.json().catch(() => ({}));
    const packageMode = typeof body?.packageMode === "string" ? body.packageMode : "";
    // 可选：显式打样选择（pilot-presets 注册表键）；不传则按工作区最新诊断自动匹配
    const pilotId = typeof body?.pilotId === "string" && body.pilotId.trim() ? body.pilotId.trim() : undefined;

    if (!isFleetPackageMode(packageMode)) {
      return ApiResponse.apiError(
        "packageMode 必须是 growth_4x / enterprise_6x / knowledge_infra 之一",
        400,
        "INVALID_PACKAGE_MODE",
      );
    }

    const result = await deployFleet({
      workspaceId: ctx.workspaceId,
      packageMode,
      industryId: ctx.industryId,
      requestedBy: await actorFromSession(),
      pilotId,
    });

    return ApiResponse.ok(result);
  } catch (err) {
    logger.error("[api/brain/fleet/deploy] 编队部署失败", {
      error: err instanceof Error ? err.message : String(err),
      workspaceId: ctx.workspaceId,
    });
    return ApiResponse.error("编队部署失败，请稍后重试", 500);
  }
}, "MEMBER");

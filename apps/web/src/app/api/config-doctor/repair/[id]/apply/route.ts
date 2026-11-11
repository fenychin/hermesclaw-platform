/**
 * POST /api/config-doctor/repair/[id]/apply
 *
 * 应用一条已提案的修复。要求：
 * - `confirm === true`
 * - `acknowledgedRisks` 覆盖提案声明的全部风险码
 *
 * 服务层依次执行：门禁 → 配额/熔断 → 指纹重算 → 单人审批 → 租约回校验
 * → 应用 → 即时复检（失败自动回滚）。
 *
 * 权限：ADMIN / OWNER（§6.5.1）。
 */
import { withRBAC } from "@/lib/server/api-handler";
import type { RouteContext } from "@/lib/server/api-handler";
import { applyRepair } from "@/lib/server/config-doctor/repair-executor";
import { logger } from "@/lib/logger";

export const POST = withRBAC(async (request, ctx, routeContext: RouteContext<{ id: string }>) => {
  const { id } = await routeContext.params;

  let body: { confirm?: unknown; acknowledgedRisks?: unknown } = {};
  try {
    body = (await request.json()) as { confirm?: unknown; acknowledgedRisks?: unknown };
  } catch {
    return Response.json(
      { ok: false, errorCode: "INVALID_BODY", message: "请求体不是合法 JSON" },
      { status: 400 },
    );
  }

  const acknowledgedRisks = Array.isArray(body.acknowledgedRisks)
    ? body.acknowledgedRisks.filter((r): r is string => typeof r === "string")
    : [];

  const result = await applyRepair({
    workspaceId: ctx.workspaceId,
    userId: ctx.userId ?? "system",
    role: ctx.role,
    repairId: id,
    confirm: body.confirm === true,
    acknowledgedRisks,
  });

  if (!result.ok) {
    const status =
      result.errorCode === "RBAC_DENIED"
        ? 403
        : result.errorCode === "FEATURE_DISABLED" || result.errorCode === "CIRCUIT_OPEN"
          ? 409
          : result.errorCode === "REPAIR_NOT_FOUND"
            ? 404
            : 400;
    logger.warn("config_doctor.repair.apply_rejected", {
      workspaceId: ctx.workspaceId,
      repairId: id,
      errorCode: result.errorCode,
    });
    return Response.json(result, { status });
  }

  logger.info("config_doctor.repair.applied", {
    workspaceId: ctx.workspaceId,
    repairId: result.data?.repairId,
  });

  return Response.json(result);
}, "ADMIN");

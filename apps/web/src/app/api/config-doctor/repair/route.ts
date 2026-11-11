/**
 * POST /api/config-doctor/repair
 *
 * 为一条已落库的诊断发现生成修复提案（零写沙盒 + 冻结快照 + 审批检查点）。
 * 本接口**不修改任何活表配置**；真正应用在 /api/config-doctor/repair/[id]/apply。
 *
 * 权限：ADMIN / OWNER（§6.5.1）；部署形态门禁在服务层判定。
 */
import { withRBAC } from "@/lib/server/api-handler";
import { proposeRepair } from "@/lib/server/config-doctor/repair-executor";
import { logger } from "@/lib/logger";

export const POST = withRBAC(async (request, ctx) => {
  let body: { findingId?: unknown } = {};
  try {
    body = (await request.json()) as { findingId?: unknown };
  } catch {
    return Response.json({ ok: false, errorCode: "INVALID_BODY", message: "请求体不是合法 JSON" }, { status: 400 });
  }

  const findingId = typeof body.findingId === "string" ? body.findingId.trim() : "";
  if (!findingId) {
    return Response.json(
      { ok: false, errorCode: "MISSING_FINDING_ID", message: "缺少 findingId" },
      { status: 400 },
    );
  }

  const result = await proposeRepair({
    workspaceId: ctx.workspaceId,
    userId: ctx.userId ?? "system",
    role: ctx.role,
    findingId,
  });

  if (!result.ok) {
    const status =
      result.errorCode === "RBAC_DENIED"
        ? 403
        : result.errorCode === "FEATURE_DISABLED"
          ? 409
          : result.errorCode === "FINDING_NOT_FOUND"
            ? 404
            : 400;
    return Response.json(result, { status });
  }

  logger.info("config_doctor.repair.proposed", {
    workspaceId: ctx.workspaceId,
    repairId: result.data?.repairId,
    opType: result.data?.opType,
  });

  return Response.json(result);
}, "ADMIN");

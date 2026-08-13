/**
 * POST /api/brain/connectors/[id]/activation-approval — 创建连接器激活审批 checkpoint
 *
 * 三域归属：OpenClaw Execution Runtime + Hermes（治理契约）
 *
 * 用法：
 *   1. 前端检测到连接器 L3/L4
 *   2. 调用本端点 → 返回 ApprovalCheckpoint.checkpointId
 *   3. 用户前往 /approvals 完成审批
 *   4. 审批通过后，前端再次 PATCH /api/brain/connectors 时携带 approvalCheckpointId
 *
 * UIRR：复用既有 createApprovalCheckpoint（不重写）
 */
import { withRBAC } from "@/lib/server/api-handler";
import { ApiResponse } from "@/lib/server/api-response";
import { prisma } from "@/lib/prisma";
import { writeAuditLog } from "@/lib/server/audit";
import {
  resolveAutomationLevel,
  requestConnectorActivationApproval,
} from "@/lib/server/connector-automation";

export const POST = withRBAC(async (req: Request, ctx: any) => {
  try {
    const workspaceId = ctx.workspaceId || "default";
    const actor = ctx.userId || "system";

    // 路径参数从 route 路径中提取（与其他 [id] 路由同模式）
    const url = new URL(req.url);
    const segments = url.pathname.split("/");
    const id = segments[segments.indexOf("connectors") + 1];
    if (!id) return ApiResponse.apiError("缺少连接器 ID", 400);

    const connector = await prisma.connector.findUnique({
      where: { id, workspaceId },
      select: {
        name: true,
        category: true,
        source: true,
        requiredAutomationLevel: true,
      },
    });
    if (!connector) return ApiResponse.apiError("连接器不存在", 404);

    const automationLevel = resolveAutomationLevel(
      connector.requiredAutomationLevel,
      connector.category,
      connector.source,
    );

    if (automationLevel !== "L3" && automationLevel !== "L4") {
      return ApiResponse.apiError(
        `连接器「${connector.name}」为 ${automationLevel}，无需审批即可激活`,
        400,
        "APPROVAL_NOT_REQUIRED",
      );
    }

    const body = await req.json().catch(() => ({}));
    const { policySnapshotVersion, traceId } = body as {
      policySnapshotVersion?: string;
      traceId?: string;
    };

    const checkpoint = await requestConnectorActivationApproval({
      workspaceId,
      connectorId: id,
      connectorName: connector.name,
      category: connector.category,
      automationLevel,
      policySnapshotVersion,
      traceId,
      creator: actor,
    });

    await writeAuditLog({
      actor,
      action: "connector.activate.approval_requested",
      targetType: "Connector",
      targetId: id,
      workspaceId,
      riskLevel: "high",
      traceId,
      detail: `连接器「${connector.name}」激活审批已发起（${automationLevel}）`,
      contextSnapshot: {
        checkpointId: checkpoint.checkpointId,
        automationLevel,
        policySnapshotVersion,
      },
    });

    return ApiResponse.ok({
      checkpointId: checkpoint.checkpointId,
      automationLevel,
      expiresAt: checkpoint.expiresAt,
      message: "审批请求已创建，请前往审批中心完成审批",
    });
  } catch (error) {
    return ApiResponse.apiError(
      error instanceof Error ? error.message : "创建审批失败",
      500,
    );
  }
}, "ADMIN");
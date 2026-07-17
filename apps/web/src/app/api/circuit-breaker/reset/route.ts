/**
 * 熔断器解除审批 API（P0 上线前动作 2：审批恢复）
 *
 * 安全约束：
 *  - 只有 OWNER/ADMIN 角色可发起解除请求
 *  - 必须创建 ApprovalCheckpoint 并等待审批通过
 *  - 审批通过后调用 resetCircuitBreaker 解除熔断
 *  - 完整审计链：circuit_breaker.tripped → approval.requested → approval.granted → circuit_breaker.restored
 *
 * 三域归属：Hermes Control Kernel（策略与治理层）
 */
import { withRBAC } from "@/lib/server/api-handler";
import type { WorkspaceContext } from "@/lib/workspace";
import { createApprovalCheckpoint, getApprovalCheckpoint } from "@/lib/server/approval";
import { resetCircuitBreaker, getCircuitBreakerState } from "@/lib/server/context-security/emergency-circuit-breaker";
import { AuditAction } from "@hermesclaw/event-contracts";

/**
 * POST /api/circuit-breaker/reset
 *
 * 发起熔断器解除审批请求。
 *
 * 请求体：
 *   - action: "request" | "execute"
 *   - checkpointId?: string（action=execute 时必填，已审批通过的 checkpoint ID）
 *
 * 流程：
 *   1. action=request: 创建 ApprovalCheckpoint（triggerReason: manual.escalation, riskLevel: critical）
 *   2. 安全管理员通过 /api/approvals/[id]/decide 审批通过
 *   3. action=execute: 验证 checkpoint 已 approved，调用 resetCircuitBreaker
 */
export const POST = withRBAC(async (request: Request, ctx: WorkspaceContext) => {
  const body = await request.json();
  const { action } = body;

  // 仅 OWNER/ADMIN 可操作
  const userRole = (ctx.role || "").toUpperCase();
  if (userRole !== "ADMIN" && userRole !== "OWNER") {
    return Response.json(
      { success: false, error: "Forbidden: Only ADMIN/OWNER can request circuit breaker reset" },
      { status: 403 },
    );
  }

  // 验证当前确实处于熔断状态
  const breakerState = getCircuitBreakerState();
  if (!breakerState.tripped) {
    return Response.json(
      { success: false, error: "Circuit breaker is not tripped" },
      { status: 400 },
    );
  }

  if (action === "request") {
    // 阶段 1：创建审批 checkpoint
    const checkpoint = await createApprovalCheckpoint({
      workspaceId: ctx.workspaceId,
      triggerReason: "manual.escalation",
      riskLevel: "critical",
      automationLevel: "l3_l4",
      actionSummary: `解除上下文熔断器（原因: ${breakerState.reason}, 触发者: ${breakerState.trippedBy}）`,
      inputSnapshot: {
        breakerReason: breakerState.reason,
        trippedAt: breakerState.trippedAt,
        trippedBy: breakerState.trippedBy,
        incidentId: breakerState.incidentId,
      },
      policySnapshotVersion: "1.1.0",
      expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000), // 24 小时过期
      // requiredSigners 指定安全负责人用户 ID 列表
      // 调用方可在 body 中传入，否则默认为当前 workspace 的 OWNER/ADMIN
      requiredSigners: body.requiredSigners ?? [ctx.userId],
      creator: ctx.userId,
    });

    // 写入审计日志
    const { writeAuditLog } = await import("@/lib/server/audit");
    await writeAuditLog({
      actor: ctx.userId,
      action: AuditAction.APPROVAL_REQUESTED,
      targetType: "circuit_breaker",
      targetId: checkpoint.checkpointId,
      detail: `请求解除熔断器: ${breakerState.reason}`,
      riskLevel: "critical",
      workspaceId: ctx.workspaceId,
      contextSnapshot: {
        breakerReason: breakerState.reason,
        trippedAt: breakerState.trippedAt,
      },
    });

    return Response.json({
      success: true,
      checkpointId: checkpoint.checkpointId,
      message: "审批请求已创建，等待安全管理员审批通过后调用 action=execute",
    });
  }

  if (action === "execute") {
    // 阶段 2：验证审批已通过并执行解除
    const { checkpointId } = body;
    if (!checkpointId) {
      return Response.json(
        { success: false, error: "checkpointId is required for action=execute" },
        { status: 400 },
      );
    }

    // 验证 checkpoint 存在且已 approved
    const checkpoint = await getApprovalCheckpoint(checkpointId, ctx.workspaceId);
    if (!checkpoint) {
      return Response.json(
        { success: false, error: "Approval checkpoint not found" },
        { status: 404 },
      );
    }

    if (checkpoint.decision !== "approved") {
      return Response.json(
        {
          success: false,
          error: `Approval checkpoint is not approved (current: ${checkpoint.decision})`,
        },
        { status: 403 },
      );
    }

    // 验证审批人确实是 OWNER/ADMIN（安全约束）
    if (checkpoint.decidedBy) {
      const { prisma } = await import("@/lib/prisma");
      const approver = await prisma.workspaceMember.findFirst({
        where: {
          workspaceId: ctx.workspaceId,
          userId: checkpoint.decidedBy,
        },
        select: { role: true },
      });
      const approverRole = (approver?.role || "").toUpperCase();
      if (approverRole !== "ADMIN" && approverRole !== "OWNER") {
        return Response.json(
          { success: false, error: "Forbidden: Approver must be ADMIN/OWNER" },
          { status: 403 },
        );
      }
    }

    // 执行解除
    const result = await resetCircuitBreaker(checkpointId, `admin:${ctx.userId}`);
    if (!result.ok) {
      return Response.json(
        { success: false, error: result.reason || "Reset failed" },
        { status: 500 },
      );
    }

    // 写入审计日志
    const { writeAuditLog } = await import("@/lib/server/audit");
    await writeAuditLog({
      actor: ctx.userId,
      action: AuditAction.APPROVAL_GRANTED,
      targetType: "circuit_breaker",
      targetId: checkpointId,
      detail: `熔断器已解除: 原因=${breakerState.reason}, 审批人=${checkpoint.decidedBy}`,
      riskLevel: "critical",
      workspaceId: ctx.workspaceId,
      contextSnapshot: {
        previousReason: breakerState.reason,
        previousTrippedAt: breakerState.trippedAt,
        approvalCheckpointId: checkpointId,
        approver: checkpoint.decidedBy,
      },
    });

    return Response.json({
      success: true,
      message: "熔断器已解除",
      previousReason: breakerState.reason,
    });
  }

  return Response.json(
    { success: false, error: "Invalid action. Use 'request' or 'execute'" },
    { status: 400 },
  );
});

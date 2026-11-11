/**
 * 审批租约中立校验原语（PR-3）
 *
 * 背景（审查报告 P1-7）：`validateLeaseToken` 原先住在
 * `adapters/openclaw/channel-config.ts`，业务域直接引用会造成
 * 「业务 → OpenClaw 适配层」的反向依赖。此处抽出与适配层无关的
 * DB 校验原语，供连接器与配置医生共用同一套语义（AGENTS.md §6.6）：
 *   检查点存在 + decision=approved + 未过期 + workspace 匹配 → 写 approval.verified 审计。
 */
import { prisma } from "@/lib/prisma";
import { writeAuditLog } from "@/lib/server/audit";

export class ApprovalLeaseValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ApprovalLeaseValidationError";
  }
}

export interface VerifyApprovalLeaseOptions {
  actor?: string;
  traceId?: string;
  workflowRunId?: string;
  /** 审计 targetType，默认 approval */
  targetType?: string;
}

/**
 * 物理回校验一条 `acp-` 审批租约。
 *
 * 语义与 §6.6 一致：任何写操作在落地前必须重新查库确认审批仍有效，
 * 不信任调用方传来的「已批准」状态。
 */
export async function verifyApprovalLease(
  checkpointId: string,
  workspaceId: string,
  options?: VerifyApprovalLeaseOptions,
): Promise<void> {
  if (!checkpointId.startsWith("acp-")) {
    throw new ApprovalLeaseValidationError(`无效的审批租约格式: ${checkpointId}`);
  }

  const checkpoint = await prisma.approvalCheckpoint.findUnique({
    where: { checkpointId },
  });

  if (!checkpoint || checkpoint.decision !== "approved") {
    throw new ApprovalLeaseValidationError(`审批租约未批准或不存在: ${checkpointId}`);
  }
  if (checkpoint.expiresAt.getTime() < Date.now()) {
    throw new ApprovalLeaseValidationError(`审批租约已过期: ${checkpointId}`);
  }
  if (checkpoint.workspaceId !== workspaceId) {
    throw new ApprovalLeaseValidationError(`审批租约与工作区不匹配: ${checkpointId}`);
  }

  await writeAuditLog({
    actor: options?.actor ?? "system",
    action: "approval.verified",
    targetType: options?.targetType ?? "approval",
    targetId: checkpointId,
    detail: `审批租约物理回校验通过（${checkpoint.triggerReason}）`,
    riskLevel: "low",
    workspaceId,
    traceId: options?.traceId,
    workflowRunId: options?.workflowRunId,
  });
}

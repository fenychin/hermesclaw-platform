import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { actorFromSession, writeAuditLog } from "@/lib/server/audit";
import { rollbackHarnessProposal } from "@hermesclaw/hermes-kernel";

export const HarnessProposalRollbackSchema = z.object({
  operatorId: z.string().optional(),
  reason: z.string().optional(),
  confirmationToken: z.string().optional(),
});

export interface HarnessProposalRollbackInput {
  id: string;
  workspaceId: string;
  operatorId?: string;
  reason?: string;
  confirmationToken?: string;
}

export interface HarnessProposalRollbackResult {
  success: true;
  message: string;
  proposalId: string;
  rolledBackAt: string;
}

export class ProposalRollbackError extends Error {
  constructor(
    message: string,
    public readonly status: number,
  ) {
    super(message);
    this.name = "ProposalRollbackError";
  }
}

const L3_TOKEN = process.env["HARNESS_L3_CONFIRMATION_TOKEN"] ?? "确认回滚";

export async function rollbackHarnessProposalById(
  input: HarnessProposalRollbackInput,
): Promise<HarnessProposalRollbackResult> {
  const { id, workspaceId, reason, confirmationToken, operatorId } = input;

  const queryWhere = id.startsWith("HEP-")
    ? { proposalId: id, workspaceId }
    : { id, workspaceId };

  const proposal = await prisma.harnessProposal.findFirst({
    where: queryWhere,
    select: {
      id: true,
      proposalId: true,
      status: true,
      proposedChange: true,
    },
  });
  if (!proposal) {
    throw new ProposalRollbackError("提案不存在", 404);
  }

  const changeMeta = (proposal.proposedChange ?? {}) as {
    riskLevel?: string;
    automationLevel?: string;
  };
  const automationLevel = (changeMeta.automationLevel as string) ?? "L2";

  if (automationLevel === "L4") {
    throw new ProposalRollbackError("L4 级别提案禁止自动执行", 403);
  }
  if (automationLevel === "L3" && confirmationToken !== L3_TOKEN) {
    throw new ProposalRollbackError("L3 高风险回滚需 confirmationToken", 409);
  }

  const actor = await actorFromSession();
  const result = await rollbackHarnessProposal(
    {
      proposalId: proposal.id,
      workspaceId,
      actor,
      reason: reason ?? operatorId,
    },
    {
      prisma,
      writeAudit: async (input) => {
        await writeAuditLog({
          workspaceId: input.workspaceId,
          actor: input.actor,
          action: input.action,
          targetType: input.targetType,
          targetId: input.targetId,
          detail: input.detail,
          riskLevel: input.riskLevel === "critical" ? "high" : input.riskLevel ?? "low",
          triggeredBy: input.triggeredBy ?? "system",
          contextSnapshot: input.contextSnapshot,
        });
      },
    },
  );

  if (!result.ok) {
    throw new ProposalRollbackError(result.message, 400);
  }

  let workflowRunId: string | undefined;
  try {
    const cp = await prisma.approvalCheckpoint.findFirst({
      where: { proposalId: proposal.id, workspaceId },
      select: { workflowRunId: true },
    });
    workflowRunId = cp?.workflowRunId ?? undefined;
  } catch {
    // 查找失败不阻塞
  }

  const traceId = `trace-rollback-${proposal.id}-${Date.now()}`;

  await writeAuditLog({
    workspaceId,
    actor,
    action: "harness.rollback.executed",
    targetType: "proposal",
    targetId: proposal.id,
    detail: JSON.stringify({
      reason: reason ?? operatorId,
      status: "rolled_back",
    }),
    riskLevel: "high",
    workflowRunId,
    traceId,
  });

  return {
    success: true,
    message: "回滚成功",
    proposalId: proposal.proposalId,
    rolledBackAt: new Date().toISOString(),
  };
}

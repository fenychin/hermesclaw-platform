import { withRBAC } from "@/lib/server/api-handler";
import { decideApprovalCheckpoint } from "@/lib/server/approval";
import type { RouteContext } from "@/lib/server/api-handler";
import { prisma } from "@/lib/prisma";
import { AuditAction, INVITE_CAMPAIGN_CREATE_APPROVAL_TYPE } from "@hermesclaw/event-contracts";

export const POST = withRBAC(async (request: any, ctx: any, routeContext: RouteContext<{ id: string }>) => {
  const { id } = await routeContext.params;
  const body = await request.json();
  const decision = body.decision || "approved";
  const decidedBy = body.decidedBy || ctx.userId || "system";
  const comment = body.comment || "";

  if (decision !== "approved" && decision !== "rejected") {
    return Response.json({ success: false, error: "Invalid decision" }, { status: 400 });
  }

  // 两阶段审批安全校验：如果是智能体演化方案（Harness Proposal），强制校验 ADMIN 权限；如果是普通工作流，允许 MEMBER 决策。
  const record = await prisma.approvalCheckpoint.findUnique({
    where: { checkpointId: id }
  });
  if (!record) {
    return Response.json({ success: false, error: "Checkpoint not found" }, { status: 404 });
  }
  const userRole = (ctx.role || "").toUpperCase();
  if (record.proposalId && userRole !== "ADMIN" && userRole !== "OWNER") {
    return Response.json({ success: false, error: "Forbidden: Only ADMIN/OWNER can approve Harness proposals" }, { status: 403 });
  }

  // 跨人审批安全校验：如果不是 ADMIN/OWNER (即角色为 MEMBER)，只允许确认/审批自己提交的任务工单，防止普通成员越权确认他人高危动作。
  if (userRole !== "ADMIN" && userRole !== "OWNER") {
    const requestLog = await prisma.auditLog.findFirst({
      where: {
        action: AuditAction.APPROVAL_REQUESTED,
        targetId: id,
        workspaceId: ctx.workspaceId
      },
      select: { actor: true }
    });
    const requestedBy = requestLog?.actor || "system";
    if (requestedBy !== ctx.userId) {
      return Response.json({ success: false, error: "Forbidden: MEMBER cannot approve tasks requested by other users" }, { status: 403 });
    }
  }

  const checkpoint = await decideApprovalCheckpoint(id, decision, decidedBy, comment, {
    writeAuditLog: async (input: any) => {
      const { writeAuditLog } = await import("@/lib/server/audit");
      await writeAuditLog(input);
    },
    recordProposalSnapshot: async (proposalId: string) => {
      const { prisma } = await import("@/lib/prisma");
      const proposal = await prisma.harnessProposal.findUnique({
        where: { id: proposalId },
        select: { workspaceId: true, affectedAgents: true }
      });
      if (!proposal) return;
      const { captureSnapshot } = await import("@/lib/server/harness-snapshot");
      let agentIds: string[] = [];
      try {
        agentIds = typeof proposal.affectedAgents === "string"
          ? JSON.parse(proposal.affectedAgents) || []
          : Array.isArray(proposal.affectedAgents) ? proposal.affectedAgents : [];
      } catch {};
      for (const agentId of agentIds.length > 0 ? agentIds : ["default"]) {
        await captureSnapshot({ workspaceId: proposal.workspaceId, agentId, proposalId, snapshotType: "pre-canary", createdBy: "system" });
      }
    },
    triggerCanary: async (proposalId: string) => {
      const { prisma } = await import("@/lib/prisma");
      const proposal = await prisma.harnessProposal.findUnique({
        where: { id: proposalId },
        select: { workspaceId: true, affectedAgents: true }
      });
      if (!proposal) return;
      const { startCanary } = await import("@/lib/server/canary");
      const { getLatestSnapshot } = await import("@/lib/server/harness-snapshot");
      let agentIds: string[] = [];
      try {
        agentIds = typeof proposal.affectedAgents === "string"
          ? JSON.parse(proposal.affectedAgents) || []
          : Array.isArray(proposal.affectedAgents) ? proposal.affectedAgents : [];
      } catch {};
      const targetAgentId = agentIds.length > 0 ? agentIds[0] : "default";
      const snapshot = await getLatestSnapshot(proposal.workspaceId, targetAgentId);
      if (!snapshot) return;
      await startCanary({ proposalId, workspaceId: proposal.workspaceId, agentId: targetAgentId, snapshotId: snapshot.snapshotId, startedBy: "system" });
    },
  });

  if (checkpoint.riskLevel === "high" || checkpoint.riskLevel === "critical") {
    await prisma.auditLog.create({
      data: {
        workspaceId: ctx.workspaceId,
        actor: ctx.userId || decidedBy || "system",
        action: "approval.decision",
        targetType: "approval",
        targetId: checkpoint.checkpointId,
        detail: `管理员决策高危审批点 (${checkpoint.riskLevel}) -> [${decision}]. 审批摘要: ${checkpoint.actionSummary}`,
        riskLevel: checkpoint.riskLevel === "critical" ? "high" : (checkpoint.riskLevel as any),
        automationLevel: checkpoint.automationLevel,
        triggeredBy: "user",
        status: "success",
        workflowRunId: checkpoint.workflowRunId || undefined
      }
    });
  }

  // ─── 审批后唤醒：Hermes 控制内核触发 WorkflowRun 恢复 ───────────────────
  if (decision === "approved" && checkpoint.workflowRunId) {
    try {
      const { resumeWorkflowRun } = await import(
        "@/lib/server/workflow-run-starter"
      );
      await resumeWorkflowRun(checkpoint.workflowRunId, {
        approvedBy: decidedBy,
        checkpointId: id,
        workspaceId: ctx.workspaceId,
        taskId: checkpoint.taskId ?? null,
        agentId: null,
      });
    } catch (resumeErr) {
      // resume 失败不阻断审批响应，但写入降级日志
      console.error(
        "[decide] WorkflowRun resume failed after approval:",
        resumeErr
      );
      await prisma.auditLog.create({
        data: {
          workspaceId: ctx.workspaceId,
          actor: decidedBy,
          action: "workflow.resume.failed",
          targetType: "workflow_run",
          targetId: checkpoint.workflowRunId,
          detail: `审批通过但 WorkflowRun 恢复失败：${String(resumeErr)}`,
          riskLevel: "medium",
          workflowRunId: checkpoint.workflowRunId,
        },
      });
    }
  }
  // ─── END 审批后唤醒 ────────────────────────────────────────────────────────

  // ─── Stage 1 P1 更新：InviteCampaign 创建审批钩子 ────────────────────────────
  // 仅当 inputSnapshot.type === INVITE_CAMPAIGN_CREATE_APPROVAL_TYPE 时激活 Campaign。
  // P1 更新：审批通过后签发 Token 并创建 InviteEmailOutbox（替代 P0 的
  //   TOKEN_DELIVERY_NOT_AVAILABLE_IN_P0）。
  // 严格 append-only：不触达既有 workflowRunId resume 路径。
  const inputSnapshot = checkpoint.inputSnapshot as Record<string, unknown> | null | undefined
  const snapshotType = inputSnapshot?.type
  const campaignIdFromSnapshot =
    typeof inputSnapshot?.campaignId === "string"
      ? (inputSnapshot.campaignId as string)
      : null

  if (
    decision === "approved" &&
    snapshotType === INVITE_CAMPAIGN_CREATE_APPROVAL_TYPE &&
    campaignIdFromSnapshot
  ) {
    try {
      const { activateInviteCampaign } = await import(
        "@/lib/server/invite/activate-campaign"
      )
      // P1：传递 issueTokens=true + baseUrl 以签发 Token 并创建 Email Outbox
      const baseUrl =
        process.env.NEXT_PUBLIC_BASE_URL ??
        `https://${process.env.VERCEL_URL ?? "localhost:3000"}`

      const result = await activateInviteCampaign({
        campaignId: campaignIdFromSnapshot,
        approvedBy: decidedBy,
        approvalCheckpointId: id,
        issueTokens: true,   // P1：激活时签发 token
        baseUrl,             // P1：用于构建 redeemUrl
      })

      if (result.kind === "already-active") {
        // 幂等返回：append 一条 audit 记录决策事实
        await prisma.auditLog.create({
          data: {
            workspaceId: ctx.workspaceId,
            actor: decidedBy,
            action: "invite.campaign.activate.noop",
            targetType: "InviteCampaign",
            targetId: campaignIdFromSnapshot,
            detail: `InviteCampaign 已是 ACTIVE 状态，本次审批已为幂等 noop`,
            riskLevel: "low",
            status: "success",
            contextSnapshot: {
              approvalCheckpointId: id,
              previousDecision: "already-active",
            },
          },
        })
      } else if (result.kind === "rejected-or-closed") {
        await prisma.auditLog.create({
          data: {
            workspaceId: ctx.workspaceId,
            actor: decidedBy,
            action: "invite.campaign.activate.skipped",
            targetType: "InviteCampaign",
            targetId: campaignIdFromSnapshot,
            detail: `InviteCampaign 状态为 ${result.status}，跳过激活`,
            riskLevel: "medium",
            status: "failed",
            contextSnapshot: {
              approvalCheckpointId: id,
              currentStatus: result.status,
            },
          },
        })
      }
      // result.kind === "not-found" 也写一条失败审计（防御性）
      else if (result.kind === "not-found") {
        await prisma.auditLog.create({
          data: {
            workspaceId: ctx.workspaceId,
            actor: decidedBy,
            action: "invite.campaign.activate.skipped",
            targetType: "InviteCampaign",
            targetId: campaignIdFromSnapshot,
            detail: `InviteCampaign 不存在`,
            riskLevel: "medium",
            status: "failed",
            contextSnapshot: {
              approvalCheckpointId: id,
            },
          },
        })
      }
    } catch (activateErr) {
      // 激活失败不阻断审批响应本身，但写降级审计
      console.error(
        "[decide] InviteCampaign activation failed:",
        activateErr,
      )
      await prisma.auditLog.create({
        data: {
          workspaceId: ctx.workspaceId,
          actor: decidedBy,
          action: "invite.campaign.activate.failed",
          targetType: "InviteCampaign",
          targetId: campaignIdFromSnapshot ?? "unknown",
          detail: `审批通过但 InviteCampaign 激活失败：${String(activateErr)}`,
          riskLevel: "high",
          status: "failed",
          contextSnapshot: {
            approvalCheckpointId: id,
            error: String(activateErr),
          },
        },
      })
    }
  }

  // 拒绝分支：若 approval 类型为 InviteCampaign 创建，拒绝时落 REJECTED 状态
  if (
    decision === "rejected" &&
    snapshotType === INVITE_CAMPAIGN_CREATE_APPROVAL_TYPE &&
    campaignIdFromSnapshot
  ) {
    try {
      const { rejectInviteCampaign } = await import(
        "@/lib/server/invite/reject-campaign"
      )
      await rejectInviteCampaign({
        campaignId: campaignIdFromSnapshot,
        rejectedBy: decidedBy,
        reason: comment,
        approvalCheckpointId: id,
      })
    } catch (rejectErr) {
      console.error(
        "[decide] InviteCampaign rejection failed:",
        rejectErr,
      )
      // 拒绝失败写降级审计
      await prisma.auditLog.create({
        data: {
          workspaceId: ctx.workspaceId,
          actor: decidedBy,
          action: "invite.campaign.reject.failed",
          targetType: "InviteCampaign",
          targetId: campaignIdFromSnapshot ?? "unknown",
          detail: `审批拒绝但 InviteCampaign 状态写入失败：${String(rejectErr)}`,
          riskLevel: "high",
          status: "failed",
          contextSnapshot: {
            approvalCheckpointId: id,
            error: String(rejectErr),
          },
        },
      })
    }
  }
  // ─── END Stage 3 P0 追加 ────────────────────────────────────────────────────

  return Response.json({ success: true, data: checkpoint });
}, "MEMBER");

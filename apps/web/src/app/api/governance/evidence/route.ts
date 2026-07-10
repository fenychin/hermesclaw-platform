/**
 * Governance Evidence Projection API
 *
 * P1-10 修复：为治理页面提供统一的后端投影 API
 * 返回输入、AI 决策、执行证据、人工控制点四类信息
 *
 * GET /api/governance/evidence?workflowRunId=xxx
 * GET /api/governance/evidence?agentId=xxx
 * GET /api/governance/evidence?proposalId=xxx
 */

import { withRBAC } from "@/lib/server/api-handler";
import { prisma } from "@/lib/prisma";
import { successResponse, errorResponse } from "@/lib/api-utils";

export const GET = withRBAC(async (request: Request, ctx) => {
  try {
    const { searchParams } = new URL(request.url);
    const workflowRunId = searchParams.get("workflowRunId");
    const agentId = searchParams.get("agentId");
    const proposalId = searchParams.get("proposalId");
    const workspaceId = ctx.workspaceId;

    if (!workflowRunId && !agentId && !proposalId) {
      return errorResponse("必须提供 workflowRunId、agentId 或 proposalId", 400);
    }

    const evidence: {
      input: Record<string, unknown> | null;
      aiDecision: Record<string, unknown> | null;
      executionEvidence: {
        events: unknown[];
        receipts: unknown[];
        summary: unknown | null;
        auditLogs: unknown[];
      };
      humanControl: {
        approvalCheckpoints: unknown[];
        pendingApprovals: number;
      };
    } = {
      input: null,
      aiDecision: null,
      executionEvidence: { events: [], receipts: [], summary: null, auditLogs: [] },
      humanControl: { approvalCheckpoints: [], pendingApprovals: 0 },
    };

    // 如果有 workflowRunId，直接查询关联证据
    if (workflowRunId) {
      // 校验 workspace 归属
      const run = await prisma.workflowRun.findUnique({
        where: { runId: workflowRunId },
        select: { workspaceId: true, inputContext: true, envelopeSnapshot: true, status: true, agentId: true },
      });
      if (!run) return errorResponse("WorkflowRun not found", 404);
      if (run.workspaceId !== workspaceId) return errorResponse("跨 workspace 访问被拒绝", 403);

      // 1. 输入：TaskEnvelope / inputContext
      const taskEnvelope = await prisma.taskEnvelope.findFirst({
        where: { workspaceId, workflowRunId },
      });
      evidence.input = {
        taskEnvelope: taskEnvelope ? {
          taskId: taskEnvelope.taskId,
          actionType: taskEnvelope.actionType,
          input: taskEnvelope.input,
          automationLevel: taskEnvelope.automationLevel,
          riskLevel: taskEnvelope.riskLevel,
          industryId: taskEnvelope.industryId,
          agentId: taskEnvelope.agentId,
        } : null,
        inputContext: run.inputContext,
      };

      // 2. AI 决策：policySnapshotVersion / automationLevel / riskLevel
      evidence.aiDecision = {
        policySnapshotVersion: taskEnvelope?.policySnapshotVersion ?? null,
        automationLevel: taskEnvelope?.automationLevel ?? null,
        riskLevel: taskEnvelope?.riskLevel ?? null,
        envelopeSnapshot: run.envelopeSnapshot,
        runStatus: run.status,
      };

      // 3. 执行证据
      const [events, receipts, summary, auditLogs] = await Promise.all([
        prisma.executionEvent.findMany({
          where: { workspaceId, workflowRunId },
          orderBy: { timestamp: "asc" },
          select: { eventId: true, eventType: true, status: true, timestamp: true, payload: true, connectorId: true, receiptHash: true },
        }),
        prisma.actionReceipt.findMany({
          where: { workspaceId, workflowRunId },
          select: { receiptId: true, receiptHash: true, connectorId: true, outcome: true, executedAt: true, durationMs: true, failureReason: true, errorCode: true, traceId: true },
        }),
        prisma.executionSummary.findFirst({
          where: { workspaceId, workflowRunId },
          select: { summaryId: true, finalStatus: true, eventCount: true, receiptHashes: true, startedAt: true, completedAt: true, error: true },
        }),
        prisma.auditLog.findMany({
          where: { workspaceId, workflowRunId },
          orderBy: { createdAt: "desc" },
          take: 50,
          select: { id: true, action: true, actor: true, riskLevel: true, automationLevel: true, traceId: true, status: true, detail: true, createdAt: true },
        }),
      ]);

      evidence.executionEvidence = { events, receipts, summary, auditLogs };

      // 4. 人工控制点
      const checkpoints = await prisma.approvalCheckpoint.findMany({
        where: { workspaceId, workflowRunId },
        orderBy: { requestedAt: "desc" },
        select: {
          checkpointId: true,
          decision: true,
          riskLevel: true,
          automationLevel: true,
          actionSummary: true,
          requestedAt: true,
          decidedAt: true,
          decidedBy: true,
          expiresAt: true,
          policySnapshotVersion: true,
        },
      });
      evidence.humanControl = {
        approvalCheckpoints: checkpoints,
        pendingApprovals: checkpoints.filter((c) => c.decision === "pending").length,
      };
    }

    // 如果有 agentId，查询 agent 相关证据
    if (agentId && !workflowRunId) {
      const agent = await prisma.agent.findFirst({
        where: { id: agentId, workspaceId },
        select: {
          id: true, name: true, status: true, automationLevel: true,
          harnessVersion: true, industryId: true, bindSkills: true, bindConnectors: true,
        },
      });
      if (!agent) return errorResponse("Agent not found", 404);

      evidence.input = { agent };
      evidence.aiDecision = {
        automationLevel: agent.automationLevel,
        harnessVersion: agent.harnessVersion,
        industryId: agent.industryId,
      };

      // 查询最近的 workflow runs
      const runs = await prisma.workflowRun.findMany({
        where: { workspaceId, agentId },
        orderBy: { createdAt: "desc" },
        take: 5,
        select: { runId: true, status: true, createdAt: true },
      });
      evidence.executionEvidence.events = runs;

      // 查询关联的 ApprovalCheckpoints (via proposals)
      const proposals = await prisma.harnessProposal.findMany({
        where: { workspaceId, agentId },
        orderBy: { createdAt: "desc" },
        take: 5,
        select: { proposalId: true, status: true, severity: true, title: true },
      });
      evidence.humanControl.approvalCheckpoints = proposals;
    }

    // 如果有 proposalId，查询 proposal 相关证据
    if (proposalId && !workflowRunId && !agentId) {
      const proposal = await prisma.harnessProposal.findFirst({
        where: {
          workspaceId,
          OR: [{ proposalId }, { id: proposalId }],
        },
      });
      if (!proposal) return errorResponse("Proposal not found", 404);

      evidence.input = { proposal };
      evidence.aiDecision = {
        policySnapshotVersion: null,
        automationLevel: null,
        riskLevel: proposal.severity,
      };

      // 查询关联的 canary / snapshot / rollback
      const [canary, snapshots, rollbacks, checkpoints] = await Promise.all([
        prisma.harnessCanary.findFirst({
          where: { workspaceId, proposalId: proposal.id },
          select: { canaryId: true, status: true, trafficPercent: true, startedAt: true, endsAt: true },
        }),
        prisma.harnessSnapshot.findMany({
          where: { workspaceId, proposalId: proposal.id },
          orderBy: { createdAt: "desc" },
          take: 5,
          select: { snapshotId: true, status: true, policySnapshotVersion: true, createdAt: true },
        }),
        prisma.harnessRollback.findMany({
          where: { workspaceId, proposalId: proposal.id },
          orderBy: { createdAt: "desc" },
          take: 5,
          select: { rollbackId: true, status: true, reason: true, triggeredBy: true, startedAt: true },
        }),
        prisma.approvalCheckpoint.findMany({
          where: { workspaceId, proposalId: proposal.id },
          orderBy: { requestedAt: "desc" },
          select: { checkpointId: true, decision: true, riskLevel: true, automationLevel: true, policySnapshotVersion: true, expiresAt: true, decidedBy: true },
        }),
      ]);

      evidence.executionEvidence = {
        events: [],
        receipts: [],
        summary: { canary, snapshots, rollbacks },
        auditLogs: [],
      };
      evidence.humanControl = {
        approvalCheckpoints: checkpoints,
        pendingApprovals: checkpoints.filter((c) => c.decision === "pending").length,
      };
    }

    return successResponse(evidence);
  } catch {
    return errorResponse("服务器内部错误", 500);
  }
}, "VIEWER");

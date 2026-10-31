/* eslint-disable @typescript-eslint/no-explicit-any, react-hooks/purity */
import { expireStaleCheckpoints } from "@/lib/server/approval";
import { prisma } from "@/lib/prisma";
import { auth } from "@/lib/auth";
import { AuditAction } from "@orrix/agent-os/event-contracts";
import { getApprovalEvidenceBatch } from "@/lib/server/evidence-helpers";
import ApprovalsClient from "./approvals-client";
import { safeAuth } from "@/lib/server/auth-safe";

export interface ApprovalCheckpoint {
  id: string;
  checkpointId: string;
  taskId?: string;
  workflowRunId?: string;
  proposalId?: string;
  riskLevel: "low" | "medium" | "high" | "critical";
  automationLevel: string;
  actionType: string;
  actionSummary: string;
  status: "pending" | "approved" | "rejected" | "changes_requested" | "expired" | "auto-approved";
  createdAt: string;
  expiresAt: string;
  requestedBy: string;
  remainingMs: number;
  policySnapshotVersion: string | null;
  auditTraceId: string | null;
  /** connector 激活类审批：从 inputSnapshot 提取的连接器 ID（后端 decide 路由回跳用） */
  connectorId?: string;
  /** 审批请求时的输入快照（connectorId 等业务上下文） */
  inputSnapshot?: Record<string, unknown> | null;
  /** M4：发布前检查清单快照（三拦截机器执行结果，发布审核工单展示） */
  checklist?: ApprovalChecklistItem[];
}

/** 发布审核检查清单项（与 @orrix/agent-os ApprovalChecklistItemSchema 对齐） */
export interface ApprovalChecklistItem {
  key: string;
  label: string;
  status: "pending" | "passed" | "failed" | "skipped";
  detail?: string;
}

export default async function ApprovalsPage() {
  const session = await safeAuth();
  const currentUser = {
    id: session?.user?.id || "unknown",
    email: session?.user?.email || "unknown",
    // ── v3.00.07-beta 修复：客户端 role 必须取 WorkspaceMember.role（大写 OWNER/ADMIN/MEMBER/VIEWER）
    //    而不是 session.user.role（来自 User 表，小写默认 "member"）。
    //    否则 admin 永远看不到批准按钮。
    role: (session?.user as any)?.workspaceRole || session?.user?.role || "VIEWER",
  };

  // default workspace 已退役：无会话/无成员关系时空字符串（服务端 fail-closed）
  let workspaceId = "";
  let workspaceRole = "VIEWER";
  if (session?.user?.id) {
    const member = await prisma.workspaceMember.findFirst({
      where: { userId: session.user.id },
      select: { workspaceId: true, role: true },
    });
    if (member) {
      workspaceId = member.workspaceId;
      workspaceRole = member.role || "MEMBER";
    }
  }
  // 注入最终生效的角色（覆盖 session 自带的错误值）
  currentUser.role = workspaceRole;

  // 1. 服务端先进行过期清洗（对齐 API /api/approvals 行为）
  try {
    await expireStaleCheckpoints(workspaceId);
  } catch (err) {
    console.error("[ApprovalsPage] expireStaleCheckpoints failed:", err);
  }

  // 2. 直取数据库 checkpoints
  const records = await prisma.approvalCheckpoint.findMany({
    where: { workspaceId },
    orderBy: { createdAt: "desc" },
    take: 50,
  });

  // 获取发起人映射
  const logs = records.length > 0 ? await prisma.auditLog.findMany({
    where: { 
      action: AuditAction.APPROVAL_REQUESTED,
      targetId: { in: records.map((r: { checkpointId: string }) => r.checkpointId) } 
    },
    select: { targetId: true, actor: true }
  }) : [];
  const logMap = new Map(logs.map((l) => [l.targetId, l.actor]));

  const now = Date.now();
  const evidenceBatch = await getApprovalEvidenceBatch(
    workspaceId,
    records.map((r) => r.checkpointId),
  );
  const initialCheckpoints: ApprovalCheckpoint[] = records.map((r) => {
    const ev = evidenceBatch[r.checkpointId];
    return {
      id: r.checkpointId,
      checkpointId: r.checkpointId,
      taskId: r.taskId ?? undefined,
      workflowRunId: r.workflowRunId ?? undefined,
      proposalId: r.proposalId ?? undefined,
      riskLevel: r.riskLevel as any,
      automationLevel: r.automationLevel,
      actionType: r.actionSummary?.split("：")[1] || r.actionSummary?.split(":")[1] || r.actionSummary,
      actionSummary: r.actionSummary,
      status: r.decision as any,
      createdAt: r.createdAt.toISOString(),
      expiresAt: r.expiresAt.toISOString(),
      requestedBy: logMap.get(r.checkpointId) || "system",
      remainingMs: Math.max(0, new Date(r.expiresAt).getTime() - now),
      policySnapshotVersion: ev?.policySnapshotVersion ?? null,
      auditTraceId: ev?.auditTraceId ?? null,
      // M4：检查清单 + 输入快照透传（与 GET /api/approvals 对齐；Json 列需经 unknown 中转）
      checklist: Array.isArray(r.checklist)
        ? (r.checklist as unknown as ApprovalChecklistItem[])
        : [],
      inputSnapshot: (r.inputSnapshot as Record<string, unknown> | null) ?? null,
    };
  });

  // 3. 直取 proposals 列表
  const proposalRecords = await prisma.harnessProposal.findMany({
    where: { workspaceId },
    orderBy: { createdAt: "desc" },
  });

  const initialProposals = proposalRecords.map((p: any) => ({
    id: p.id,
    proposalId: p.proposalId,
    workspaceId: p.workspaceId,
    triggeredBy: p.triggeredBy,
    triggerReason: p.triggerReason,
    problemStatement: p.problemStatement,
    evidence: p.evidence ?? [],
    proposedChange: p.proposedChange,
    requiresHumanApproval: p.requiresHumanApproval,
    estimatedImpact: p.estimatedImpact,
    affectedAgents: p.affectedAgents ?? [],
    rollbackPlan: p.rollbackPlan,
    status: p.status,
    reviewedBy: p.reviewedBy ?? null,
    reviewedAt: p.reviewedAt?.toISOString() ?? null,
    previousSnapshot: p.previousSnapshot ?? null,
    createdAt: p.createdAt.toISOString(),
    updatedAt: p.updatedAt.toISOString(),
    version: "1.0.0",
  }));

  return (
    <ApprovalsClient 
      initialCheckpoints={initialCheckpoints} 
      initialProposals={initialProposals}
      currentUser={currentUser}
    />
  );
}

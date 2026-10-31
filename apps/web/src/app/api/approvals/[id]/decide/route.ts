import { withRBAC } from "@/lib/server/api-handler";
import { decideApprovalCheckpoint, ApprovalConfirmationRequiredError } from "@/lib/server/approval";
import type { RouteContext } from "@/lib/server/api-handler";
import { prisma } from "@/lib/prisma";
import { AuditAction, ApprovalTriggerReason, INVITE_CAMPAIGN_CREATE_APPROVAL_TYPE, type CapabilityLifecycle } from "@orrix/agent-os/event-contracts";
import { checkAutomationGate } from "@/lib/server/guardrail";
// P0-E.1 修复：统一审计入口（替代 7 处 prisma.auditLog.create 直写）
import { writeAuditLog, createAuditEntry, updateAuditEntry } from "@/lib/server/audit";

/** 未知异常转可读消息：优先 Error.message，兼容带 message 字段的对象抛出，兜底 String() */
function toErrorMessage(e: unknown): string {
  if (e instanceof Error) return e.message || String(e);
  if (typeof e === "object" && e !== null && "message" in e) {
    const m = e.message;
    if (typeof m === "string" && m) return m;
  }
  return String(e);
}

/** 未知异常取名称（供审计 contextSnapshot 记录，兼容 Error.name 与对象 name 字段） */
function toErrorName(e: unknown): string | undefined {
  if (e instanceof Error) return e.name;
  if (typeof e === "object" && e !== null && "name" in e && typeof e.name === "string") return e.name;
  return undefined;
}

export const POST = withRBAC(async (request, ctx, routeContext: RouteContext<{ id: string }>) => {
  const { id } = await routeContext.params;
  const body = await request.json();
  const decision = body.decision || "approved";
  // P1 安全修复（2026-09-03）：decidedBy 一律取会话身份，禁止请求体伪造
  // （原 `body.decidedBy || ctx.userId` 允许调用者冒充他人在审计链中署名）。
  const decidedBy = ctx.userId || "system";
  const comment = body.comment || "";
  const confirmed = body.confirm === true;

  // M4：decision 词表扩展 changes_requested（退回修订，发布审核场景）
  if (decision !== "approved" && decision !== "rejected" && decision !== "changes_requested") {
    return Response.json({ success: false, error: "Invalid decision" }, { status: 400 });
  }

  // 两阶段审批安全校验：如果是智能体演化方案（Harness Proposal），强制校验 ADMIN 权限；如果是普通工作流，允许 MEMBER 决策。
  const record = await prisma.approvalCheckpoint.findUnique({
    where: { checkpointId: id }
  });
  if (!record) {
    return Response.json({ success: false, error: "Checkpoint not found" }, { status: 404 });
  }
  // P1 租户隔离修复（2026-09-03）：审批点按 workspaceId 归属校验。
  // 原先任何 workspace 的 ADMIN/OWNER 都能跨租户决策他人审批点并触发其副作用
  // （canary 启动、WorkflowRun 恢复、Campaign 激活等）。
  if (record.workspaceId !== ctx.workspaceId) {
    return Response.json({ success: false, error: "Checkpoint not found" }, { status: 404 });
  }
  const userRole = (ctx.role || "").toUpperCase();
  if (record.proposalId && userRole !== "ADMIN" && userRole !== "OWNER") {
    return Response.json({ success: false, error: "Forbidden: Only ADMIN/OWNER can approve Harness proposals" }, { status: 403 });
  }

  // M4：审批发起人解析——新数据读 requestedBy 列（createApprovalCheckpoint 落列），
  // 旧数据回退反查 APPROVAL_REQUESTED 审计；查不到按 "system" 兜底（fail-closed）
  let effectiveRequestedBy = record.requestedBy || null;
  if (!effectiveRequestedBy) {
    const requestLog = await prisma.auditLog.findFirst({
      where: {
        action: AuditAction.APPROVAL_REQUESTED,
        targetId: id,
        workspaceId: ctx.workspaceId
      },
      select: { actor: true }
    });
    effectiveRequestedBy = requestLog?.actor || "system";
  }

  // 跨人审批安全校验：如果不是 ADMIN/OWNER (即角色为 MEMBER)，只允许确认/审批自己提交的任务工单，防止普通成员越权确认他人高危动作。
  if (userRole !== "ADMIN" && userRole !== "OWNER") {
    if (effectiveRequestedBy !== ctx.userId) {
      return Response.json({ success: false, error: "Forbidden: MEMBER cannot approve tasks requested by other users" }, { status: 403 });
    }
  }

  // M4 自审隔离：发布审核（PUBLISH_REVIEW，riskLevel=high）发起人不得自审——
  // 防"自己提交自己放行"绕过三拦截门禁；对 ADMIN/OWNER/MEMBER 一致适用
  if (
    record.triggerReason === ApprovalTriggerReason.PUBLISH_REVIEW &&
    ctx.userId &&
    effectiveRequestedBy === ctx.userId
  ) {
    return Response.json({ success: false, error: "Forbidden: Publish review requires a reviewer other than the requester (self-approval blocked)" }, { status: 403 });
  }

  let checkpoint;
  try {
    checkpoint = await decideApprovalCheckpoint(id, decision, decidedBy, comment, {
    runL3Gate: async (input) => {
      const gate = await checkAutomationGate(input);
      return gate.ok ? { ok: true } : { ok: false, response: gate.response };
    },
    writeAuditLog: async (input) => {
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
      // v3.00.07-beta 修复：捕获快照失败不再让整个审批接口 500。
      // 原 bug：captureSnapshot 内部调 resolveWorkflowRunId（fail-closed）
      // 第一次 GovernanceRun 还没创建时可能抛错，事务内调用导致 500。
      // 现在：best-effort 兜底（与 activateSkillBindingByApproval 同级保护），
      // 快照失败审计落库，前端仍可继续推进。
      const failureAudits: Array<{ agentId: string; reason: string }> = [];
      for (const agentId of agentIds.length > 0 ? agentIds : ["default"]) {
        try {
          await captureSnapshot({ workspaceId: proposal.workspaceId, agentId, proposalId, snapshotType: "pre-canary", createdBy: "system" });
        } catch (snapErr) {
          const errMsg = toErrorMessage(snapErr);
          console.warn("[decide] captureSnapshot 失败（best-effort，不阻断审批）", {
            proposalId,
            agentId,
            error: errMsg,
          });
          failureAudits.push({ agentId, reason: errMsg });
        }
      }
      // 把快照失败汇总成可观测审计
      if (failureAudits.length > 0) {
        try {
          const { writeAuditLog } = await import("@/lib/server/audit");
          await writeAuditLog({
            actor: decidedBy,
            action: AuditAction.CANARY_SKIPPED,
            targetType: "proposal",
            targetId: proposalId,
            detail: `Pre-canary 快照捕获失败，共 ${failureAudits.length} 个 agentId 失败；Canary 启动将继续但缺少回滚基线`,
            riskLevel: "medium",
            workspaceId: ctx.workspaceId,
            contextSnapshot: { failures: failureAudits },
          });
        } catch { /* ignore secondary failure */ }
      }
    },
    triggerCanary: async (proposalId: string) => {
      const { prisma } = await import("@/lib/prisma");
      const proposal = await prisma.harnessProposal.findUnique({
        where: { id: proposalId },
        select: { workspaceId: true, affectedAgents: true, status: true, proposedChange: true }
      });

      // 写审计的便捷闭包（route 顶部 audit 用 AuditAction 枚举，此处统一）
      // 从 record 上层抓 workflowRunId（如有），让 canary 启动的所有审计都能溯源到顶层 workflowRun
      const linkedWorkflowRunId = record?.workflowRunId ?? undefined;
      const writeTriggerAudit = async (
        action: string,
        detail: string,
        riskLevel: "low" | "medium" | "high" | "critical",
        targetType: string = "proposal",
        contextSnapshot?: Record<string, unknown>,
      ) => {
        const { writeAuditLog } = await import("@/lib/server/audit");
        await writeAuditLog({
          actor: decidedBy,
          action,
          targetType,
          targetId: proposalId,
          detail,
          riskLevel: riskLevel === "critical" ? "high" : riskLevel,
          workspaceId: ctx.workspaceId,
          contextSnapshot,
          workflowRunId: linkedWorkflowRunId,
        });
      };

      if (!proposal) {
        await writeTriggerAudit(
          AuditAction.CANARY_SKIPPED,
          `提案不存在，跳过 canary 启动`,
          "low",
        );
        return;
      }

      // ── X 策略核心 v3.00.07-beta：调 startCanary 之前先把 HarnessProposal.status
      //    从 pending/draft 推到 approved，避免 canary.ts:160 强校验 ProposalNotApprovedError
      if (proposal.status === "pending" || proposal.status === "draft") {
        await prisma.harnessProposal.update({
          where: { id: proposalId },
          data: {
            status: "approved",
            reviewedBy: decidedBy,
            reviewedAt: new Date(),
          },
        });
        // 写一条审计留痕：明确「status 推进」动作，让审批闭环可追踪
        await writeTriggerAudit(
          AuditAction.APPROVAL_GRANTED,
          `审批通过后联动将 HarnessProposal.status 从 ${proposal.status} 推进到 approved，准备启动 Canary`,
          "low",
          "proposal",
          { stage: "x-strategy-status-push", fromStatus: proposal.status, toStatus: "approved" },
        );
      }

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
      if (!snapshot) {
        await writeTriggerAudit(
          AuditAction.CANARY_SKIPPED,
          `未找到 active 快照（agentId: ${targetAgentId}），跳过 canary 启动`,
          "medium",
        );
        return;
      }

      // ── 启动 canary，失败兜底不再 500 ──
      try {
        await startCanary({
          proposalId,
          workspaceId: proposal.workspaceId,
          agentId: targetAgentId,
          snapshotId: snapshot.snapshotId,
          startedBy: decidedBy,
        });
      } catch (canaryErr) {
        const errMsg = toErrorMessage(canaryErr);
        await writeTriggerAudit(
          AuditAction.CANARY_START_FAILED,
          `Canary 启动失败: ${errMsg}`,
          "high",
          "proposal",
          { errorName: toErrorName(canaryErr), errorMessage: errMsg },
        );
        // 静默吞掉：审批本身已成功落库，canary 失败不应回滚 approval.decision
      }
    },
  }, { confirmed });
  } catch (err) {
    if (err instanceof ApprovalConfirmationRequiredError) {
      return err.response;
    }
    throw err;
  }

  if (checkpoint.riskLevel === "high" || checkpoint.riskLevel === "critical") {
    // P0-E.1 #1 修复：success 路径 → writeAuditLog（critical → high 降级保留）
    await writeAuditLog({
      workspaceId: ctx.workspaceId,
      actor: ctx.userId || decidedBy || "system",
      action: AuditAction.APPROVAL_DECISION,
      targetType: "approval",
      targetId: checkpoint.checkpointId,
      detail: `管理员决策高危审批点 (${checkpoint.riskLevel}) -> [${decision}]. 审批摘要: ${checkpoint.actionSummary}`,
      riskLevel: checkpoint.riskLevel === "critical" ? "high" : (checkpoint.riskLevel as "low" | "medium" | "high"),
      automationLevel: checkpoint.automationLevel as "L1" | "L2" | "L3" | "L4",
      triggeredBy: "user",
      workflowRunId: checkpoint.workflowRunId || undefined,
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
      // P0-E.1 #2 修复：resume 失败降级日志 → writeAuditLog（事实记录，status=success）
      await writeAuditLog({
        workspaceId: ctx.workspaceId,
        actor: decidedBy,
        action: AuditAction.WORKFLOW_RESUME_FAILED,
        targetType: "workflow_run",
        targetId: checkpoint.workflowRunId,
        detail: `审批通过但 WorkflowRun 恢复失败：${String(resumeErr)}`,
        riskLevel: "medium",
        triggeredBy: "user",
        workflowRunId: checkpoint.workflowRunId || undefined,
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
        // P0-E.1 #3 修复：success 路径 → writeAuditLog
        await writeAuditLog({
          workspaceId: ctx.workspaceId,
          actor: decidedBy,
          action: AuditAction.INVITE_CAMPAIGN_ACTIVATE_NOOP,
          targetType: "InviteCampaign",
          targetId: campaignIdFromSnapshot,
          detail: `InviteCampaign 已是 ACTIVE 状态，本次审批已为幂等 noop`,
          riskLevel: "low",
          triggeredBy: "user",
          contextSnapshot: {
            approvalCheckpointId: id,
            previousDecision: "already-active",
          },
        });
      } else if (result.kind === "rejected-or-closed") {
        // P0-E.1 #4 修复：failed 路径 → createAuditEntry + updateAuditEntry 预记录模式
        const _entry = await createAuditEntry({
          workspaceId: ctx.workspaceId,
          actor: decidedBy,
          action: AuditAction.INVITE_CAMPAIGN_ACTIVATE_SKIPPED,
          targetType: "InviteCampaign",
          targetId: campaignIdFromSnapshot,
          detail: `InviteCampaign 状态为 ${result.status}，跳过激活`,
          riskLevel: "medium",
          triggeredBy: "user",
          contextSnapshot: {
            approvalCheckpointId: id,
            currentStatus: result.status,
          },
        });
        await updateAuditEntry({
          auditId: _entry.auditId,
          status: "failed",
        });
      }
      // result.kind === "not-found" 也写一条失败审计（防御性）
      else if (result.kind === "not-found") {
        // P0-E.1 #5 修复：failed 路径 → createAuditEntry + updateAuditEntry 预记录模式
        const _entry = await createAuditEntry({
          workspaceId: ctx.workspaceId,
          actor: decidedBy,
          action: AuditAction.INVITE_CAMPAIGN_ACTIVATE_SKIPPED,
          targetType: "InviteCampaign",
          targetId: campaignIdFromSnapshot,
          detail: `InviteCampaign 不存在`,
          riskLevel: "medium",
          triggeredBy: "user",
          contextSnapshot: {
            approvalCheckpointId: id,
          },
        });
        await updateAuditEntry({
          auditId: _entry.auditId,
          status: "failed",
        });
      }
    } catch (activateErr) {
      // 激活失败不阻断审批响应本身，但写降级审计
      console.error(
        "[decide] InviteCampaign activation failed:",
        activateErr,
      )
      // P0-E.1 #6 修复：failed 路径 → createAuditEntry + updateAuditEntry 预记录模式
      const _entry = await createAuditEntry({
        workspaceId: ctx.workspaceId,
        actor: decidedBy,
        action: AuditAction.INVITE_CAMPAIGN_ACTIVATE_FAILED,
        targetType: "InviteCampaign",
        targetId: campaignIdFromSnapshot ?? "unknown",
        detail: `审批通过但 InviteCampaign 激活失败：${String(activateErr)}`,
        riskLevel: "high",
        triggeredBy: "user",
        contextSnapshot: {
          approvalCheckpointId: id,
          error: String(activateErr),
        },
      })
      await updateAuditEntry({
        auditId: _entry.auditId,
        status: "failed",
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
      // P0-E.1 #7 修复：failed 路径 → createAuditEntry + updateAuditEntry 预记录模式
      const _entry = await createAuditEntry({
        workspaceId: ctx.workspaceId,
        actor: decidedBy,
        action: AuditAction.INVITE_CAMPAIGN_REJECT_FAILED,
        targetType: "InviteCampaign",
        targetId: campaignIdFromSnapshot ?? "unknown",
        detail: `审批拒绝但 InviteCampaign 状态写入失败：${String(rejectErr)}`,
        riskLevel: "high",
        triggeredBy: "user",
        contextSnapshot: {
          approvalCheckpointId: id,
          error: String(rejectErr),
        },
      })
      await updateAuditEntry({
        auditId: _entry.auditId,
        status: "failed",
      })
    }
  }
  // ─── N1 追加：Capability 生命周期转换审批回调（执行条件 1：三分支回归测试已通过） ───
  let lifecycleTransitionError: string | null = null
  if (
    decision === "approved" &&
    snapshotType === "capability.lifecycle.transition" &&
    typeof inputSnapshot?.implementationId === "string" &&
    typeof inputSnapshot?.to === "string"
  ) {
    try {
      const { executeLifecycleTransition } = await import(
        "@/lib/server/capability-registry/registry-service"
      );
      await executeLifecycleTransition(
        {
          workspaceId: ctx.workspaceId,
          actorId: decidedBy,
          role: ctx.role,
          policySnapshotVersion: checkpoint.policySnapshotVersion,
        },
        inputSnapshot.implementationId as string,
        inputSnapshot.to as CapabilityLifecycle,
      );
    } catch (lifecycleErr) {
      lifecycleTransitionError = String(lifecycleErr)
      console.error("[decide] capability lifecycle transition failed:", lifecycleErr);
      await writeAuditLog({
        workspaceId: ctx.workspaceId,
        actor: decidedBy,
        action: "capability.lifecycle.transition_failed",
        targetType: "capability",
        targetId: typeof inputSnapshot?.implementationId === "string" ? inputSnapshot.implementationId : "unknown",
        detail: `审批通过但生命周期迁移失败：${String(lifecycleErr)}`,
        riskLevel: "high",
        triggeredBy: "user",
      });
    }
  }
  // ─── N5 追加：能力晋升审批回调（scorecard 门禁已在提案时校验，审批通过即迁移）───
  let promotionTransitionError: string | null = null
  if (
    decision === "approved" &&
    snapshotType === "capability.promotion" &&
    typeof inputSnapshot?.implementationId === "string" &&
    typeof inputSnapshot?.to === "string"
  ) {
    try {
      const { executeLifecycleTransition } = await import(
        "@/lib/server/capability-registry/registry-service"
      );
      await executeLifecycleTransition(
        {
          workspaceId: ctx.workspaceId,
          actorId: decidedBy,
          role: ctx.role,
          policySnapshotVersion: checkpoint.policySnapshotVersion,
        },
        inputSnapshot.implementationId as string,
        inputSnapshot.to as CapabilityLifecycle,
      );
    } catch (promotionErr) {
      promotionTransitionError = String(promotionErr)
      console.error("[decide] capability promotion transition failed:", promotionErr);
      await writeAuditLog({
        workspaceId: ctx.workspaceId,
        actor: decidedBy,
        action: "capability.promotion.transition_failed",
        targetType: "capability",
        targetId: inputSnapshot.implementationId,
        detail: `审批通过但晋升迁移失败：${String(promotionErr)}`,
        riskLevel: "high",
        triggeredBy: "user",
      });
    }
  }
  // ─── N4 追加：Case 审批 Signal 回调（审批决定 → approval Signal → advanceCase）───
  let caseApprovalError: string | null = null
  if (
    snapshotType === "capability.case.approval" &&
    typeof inputSnapshot?.caseId === "string"
  ) {
    try {
      const { receiveCaseSignal } = await import("@/lib/server/case-runtime/case-workflow");
      await receiveCaseSignal(inputSnapshot.caseId as string, {
        signalId: `sig-approval-${id}`,
        caseId: inputSnapshot.caseId as string,
        type: "approval",
        idempotencyKey: `approval:${inputSnapshot.caseId}:${id}`,
        payload: { approved: decision === "approved" },
      });
    } catch (caseErr) {
      caseApprovalError = String(caseErr)
      console.error("[decide] capability case approval signal failed:", caseErr);
    }
  }
  // ─── END Stage 3 P0 追加 ────────────────────────────────────────────────────

  // W2d（2026-10-29 空间项目职责重划）：项目负责人转移 —— 审批通过后执行角色互换。
  // 执行体内部再校验决策者必须为 workspace ADMIN/OWNER（公司管理员审批，§6.5 跨人防御），
  // 失败仅记录（不回滚审批状态，人工可凭审计重试）。
  let ownerTransferError: string | null = null;
  if (decision === "approved" && record.triggerReason === ApprovalTriggerReason.PROJECT_OWNER_TRANSFER) {
    try {
      const { executeOwnerTransfer } = await import("@/lib/server/project-owner-transfer");
      await executeOwnerTransfer({
        checkpointId: id,
        workspaceId: ctx.workspaceId,
        decidedBy,
        deciderRole: ctx.role ?? null,
      });
    } catch (transferErr) {
      ownerTransferError = toErrorMessage(transferErr);
      console.error("[decide] project owner transfer execution failed:", ownerTransferError);
    }
  }

  // v3.44.10-dev 上线闭环：响应中携带 redirect 字段，告知前端下一步去哪
  // —— connector 激活类审批（inputSnapshot.connectorId 存在）→ 回 brain/connectors 触发自动激活
  // —— 其他类型（harness proposal / invite campaign / workflow run）→ 留 null，前端刷新列表即可
  const connectorIdFromSnapshot =
    (checkpoint as { inputSnapshot?: { connectorId?: string } | null }).inputSnapshot?.connectorId ?? null;
  const redirect = connectorIdFromSnapshot
    ? `/brain/connectors?approved=${encodeURIComponent(checkpoint.checkpointId)}&connector=${encodeURIComponent(connectorIdFromSnapshot)}`
    : null;

  return Response.json({ success: true, data: { ...checkpoint, lifecycleTransitionError, promotionTransitionError, ownerTransferError }, redirect });
}, "MEMBER");

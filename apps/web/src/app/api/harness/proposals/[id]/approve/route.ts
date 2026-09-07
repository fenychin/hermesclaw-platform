/**
 * POST /api/harness/proposals/[id]/approve — 提案审批
 *
 * Sprint 3 MVP：调用 hermes-kernel approveHarnessProposal()
 * — riskLevel ≥ high → status='canary' + canaryStartedAt
 * — riskLevel < high → status='active'
 * 所有决策自动写入 AuditLog。
 *
 * v3.44.x P0 治理缺口复盘修复(2026-07):
 *   P0-1: 联动 decideApprovalCheckpoint —— 修复前 ApprovalCheckpoint 永远停在 pending,72h 后被 expire
 *   P0-2: 调用 checkAutomationGate 做 L4 门禁 —— 修复前 ADMIN 可绕过 L4 强约束
 *   P0-3: 允许 draft → pending 自动迁移 —— 修复前 hermes-kernel 要求 status==="pending" 但 proposal-engine 创建时 status="draft",矛盾
 */
import { prisma } from "@/lib/prisma";
import { withRBAC, type RouteContext } from "@/lib/server/api-handler";
import { actorFromSession, writeAuditLog } from "@/lib/server/audit";
import type { WorkspaceContext } from "@/lib/workspace";
import { ApiResponse } from "@/lib/server/api-response";
import { approveHarnessProposal } from "@orrix/agent-os/kernel";
import { checkAutomationGate } from "@/lib/server/guardrail";
import {
  decideApprovalCheckpoint,
  ApprovalConfirmationRequiredError,
} from "@/lib/server/approval";
import { z } from "zod";

const ApproveProposalSchema = z.object({
  confirmText: z.string().optional(),
  /** L3 二次确认标志 —— 与 /api/approvals/[id]/decide 保持一致 */
  confirm: z.boolean().optional(),
});

/** 把 DB JSON 列安全读取为普通对象（排除 null / 数组 / 标量） */
function toRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

export const POST = withRBAC(
  async (
    req: Request,
    ctx: WorkspaceContext,
    routeCtx: RouteContext<{ id: string }>,
  ) => {
    const { id } = await routeCtx.params;
    const actor = await actorFromSession();

    let body: z.infer<typeof ApproveProposalSchema> = {};
    try {
      const raw = await req.json();
      const parsed = ApproveProposalSchema.safeParse(raw);
      if (parsed.success) body = parsed.data;
    } catch {
      /* no body */
    }

    // 查找提案 ID（支持 HEP-xxx 格式或内部 cuid）
    const queryWhere = id.startsWith("HEP-")
      ? { proposalId: id, workspaceId: ctx.workspaceId }
      : { id, workspaceId: ctx.workspaceId };

    const proposal = await prisma.harnessProposal.findFirst({
      where: queryWhere,
    });
    if (!proposal) return ApiResponse.error("提案不存在", 404);

    // ─── P0-2 修复:L4 门禁(必须在 approveHarnessProposal 之前) ──────────────
    // 修复前:approve/route.ts 完全不调用 checkAutomationGate,ADMIN 可绕过 L4 强约束
    // 修复后:L4 → 硬拒绝 403 + L4_FORBIDDEN + 友好 message(AGENTS.md §4.7)
    const proposedChange: Record<string, unknown> = toRecord(proposal.proposedChange) ?? {};
    const proposalRiskLevel = typeof proposedChange.riskLevel === "string" ? proposedChange.riskLevel : "low";
    const proposalAutomationLevel = typeof proposedChange.automationLevel === "string" ? proposedChange.automationLevel : "L2";

    const gate = await checkAutomationGate({
      automationLevel: proposalAutomationLevel,
      riskLevel: proposalRiskLevel,
      confirmed: body.confirm === true,
      actionName: `审批提案:${proposal.problemStatement ?? proposal.proposalId}`,
    });

    if (!gate.ok) {
      // L4 → gate.response 是 403 + { error:"L4_FORBIDDEN", message:"..." }
      // L3 + !confirmed → gate.response 是 409 + { requiresConfirmation:true }
      // 两种情况都直接透传 gate.response 给客户端
      return gate.response as Response;
    }

    // ─── P0-3 修复:draft → pending 状态迁移 ──────────────────────────────
    // 修复前:hermes-kernel approveHarnessProposal 要求 status==="pending",
    //        但 proposal-engine.ts:152 创建时 status="draft",导致提案永远无法被 approve
    // 修复后:approve 路由在调用 kernel 前自动 draft → pending 迁移
    if (proposal.status === "draft") {
      await prisma.harnessProposal.update({
        where: { id: proposal.id },
        data: {
          status: "pending",
          // 保留 reviewedBy/reviewedAt 为 null,审批通过后再写入
        },
      });
    }

    // 调用 kernel 审批逻辑（含 canary 判定 + AuditLog 写入）
    const result = await approveHarnessProposal(
      {
        proposalId: proposal.id,
        workspaceId: ctx.workspaceId,
        actor,
        reason: body.confirmText,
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
      return ApiResponse.error(result.message, 400);
    }

    // ─── P0-1 修复:联动 decideApprovalCheckpoint ─────────────────────────
    // 修复前:approve/route.ts 只更新 HarnessProposal,ApprovalCheckpoint 永远停在 pending
    //        72h 后被 expireStaleCheckpoints 标记为 expired,治理留痕断裂
    // 修复后:approve 成功后,反查关联的 ApprovalCheckpoint,同步调用 decideApprovalCheckpoint
    //        使 checkpoint.decision=approved + 写入 APPROVAL_GRANTED 审计
    if (result.newStatus === "approved" || result.newStatus === "canary" || result.newStatus === "active") {
      try {
        const linkedCheckpoint = await prisma.approvalCheckpoint.findFirst({
          where: {
            proposalId: proposal.id,
            workspaceId: ctx.workspaceId,
            decision: "pending", // 只处理 pending 状态(幂等防御)
          },
          orderBy: { requestedAt: "desc" },
        });

        if (linkedCheckpoint) {
          await decideApprovalCheckpoint(
            linkedCheckpoint.checkpointId,
            "approved",
            actor,
            {
              // approve 阶段已过 checkAutomationGate(包括 L4 拒绝 + L3 二次确认)
              // 此处直接返回 ok:true,避免重复 gate 导致 confirmed 透传丢失
              runL3Gate: async () => ({ ok: true as const }),
              writeAuditLog: async (input) => {
                await writeAuditLog(input);
              },
            },
            undefined,
            { confirmed: true },
          );
        }
      } catch (err) {
        // 联动失败不阻断 approve 主流程(提案已 approve 成功),但写降级日志
        console.error("[harness-approve-api] P0-1 联动 decideApprovalCheckpoint 失败:", err);
        await writeAuditLog({
          workspaceId: ctx.workspaceId,
          actor: "system",
          action: "approval.link_failed",
          targetType: "proposal",
          targetId: proposal.id,
          detail: `approve 后联动 decideApprovalCheckpoint 失败: ${err instanceof Error ? err.message : String(err)}`,
          riskLevel: "high",
          triggeredBy: "system",
          contextSnapshot: { proposalId: proposal.id, errorCode: "APPROVAL_LINK_FAILED" },
        }).catch(() => { /* 审计失败不掩盖原始错误 */ });
      }
    }

    // 🔗 贯通自演化升级审批数据链：若提案状态变更为 canary，强制进行系统快照并物理启动 Canary 进程
    if (result.newStatus === "canary") {
      try {
        const { captureSnapshot } = await import("@/lib/server/harness-snapshot");
        const { startCanary } = await import("@/lib/server/canary");
        const { getLatestSnapshot } = await import("@/lib/server/harness-snapshot");

        let agentIds: string[] = [];
        try {
          agentIds = typeof proposal.affectedAgents === "string"
            ? JSON.parse(proposal.affectedAgents) || []
            : Array.isArray(proposal.affectedAgents) ? proposal.affectedAgents : [];
        } catch {}

        // 1. 捕获升级前安全备份快照
        for (const agentId of agentIds.length > 0 ? agentIds : ["default"]) {
          await captureSnapshot({
            workspaceId: proposal.workspaceId,
            agentId,
            proposalId: proposal.id,
            snapshotType: "pre-canary",
            createdBy: "system",
          });
        }

        // 2. 物理唤醒并运行 Canary 灰度监测
        const targetAgentId = agentIds.length > 0 ? agentIds[0] : "default";
        const snapshot = await getLatestSnapshot(proposal.workspaceId, targetAgentId);
        if (snapshot) {
          await startCanary({
            proposalId: proposal.id,
            workspaceId: proposal.workspaceId,
            agentId: targetAgentId,
            snapshotId: snapshot.snapshotId,
            startedBy: "system",
          });
        }
      } catch (err) {
        console.error("[harness-approve-api] 触发快照或启动 Canary 失败:", err);
      }
    }

    return ApiResponse.ok({
      proposalId: proposal.proposalId,
      status: result.newStatus,
      approvedAt: new Date().toISOString(),
      message: result.message,
    });
  },
  "ADMIN",
);

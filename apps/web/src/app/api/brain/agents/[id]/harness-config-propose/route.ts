/**
 * POST /api/brain/agents/[id]/harness-config-propose - 提交 Harness 配置变更提案（整段快照）
 *
 * 三域归属：Hermes Core 控制核 - HarnessProposal 生命周期（复用既有 propose/审批/激活/apply 链路）
 *
 * 输入：{ harnessConfig: { before, after }（整段快照）, reason, confirm }
 * 输出：proposalId（HEP-{timestamp}）
 *
 * 变更粒度：整段快照（用户已确认）。proposedChange.harnessConfig = { before, after }，
 *   审批通过/Canary 晋级后由 applyProposalChangesIfAny 写入 Agent.harnessConfigJson（运行时载体），
 *   回滚读 before 快照。
 */
import { prisma } from "@/lib/prisma";
import crypto from "crypto";
import { ApiResponse } from "@/lib/server/api-response";
import { withRBAC, type RouteContext } from "@/lib/server/api-handler";
import { createAuditEntry, updateAuditEntry } from "@/lib/server/audit";
import { checkAutomationGate } from "@/lib/server/guardrail";
import { createApprovalCheckpoint } from "@/lib/server/approval";
import { ApprovalTriggerReason } from "@orrix/agent-os/event-contracts";
import type { Prisma } from "@/generated/prisma-v3/client";

export const POST = withRBAC(
  async (
    req: Request,
    ctx,
    routeCtx: RouteContext<{ id: string }>,
  ) => {
    try {
      const { id: agentId } = await routeCtx.params;
      const agent = await prisma.agent.findUnique({
        where: { id: agentId, workspaceId: ctx.workspaceId },
      });
      if (!agent) return ApiResponse.error("智能体不存在", 404);

      // 1. 解析并校验 body（整段快照 before/after 必须为对象）
      let body: {
        harnessConfig?: { before: Record<string, unknown>; after: Record<string, unknown> }
        reason?: unknown
        confirm?: unknown
      };
      try { body = await req.json(); }
      catch { return ApiResponse.error("请求体 JSON 解析失败", 400); }
      const harnessConfig = body?.harnessConfig;
      if (!harnessConfig || typeof harnessConfig.before !== "object" || harnessConfig.before === null || typeof harnessConfig.after !== "object" || harnessConfig.after === null) {
        return ApiResponse.error("harnessConfig 需包含 before / after 两个整段快照对象", 400);
      }
      const reason = (typeof body?.reason === "string" && body.reason.trim()) ? body.reason.trim() : "手动调整 Harness 配置";
      const confirm = body?.confirm === true;

      // 2. 自动化门禁（配置变更按 L2 / medium 治理）
      const gate = await checkAutomationGate({ automationLevel: "L2", riskLevel: "medium", confirmed: confirm, actionName: "提交 Harness 配置变更提案" });
      if (!gate.ok) return gate.response;

      // 3. 二阶段审计：预记录
      const auditEntry = await createAuditEntry({
        actor: gate.actor,
        action: "agent.propose",
        targetType: "agent",
        targetId: agentId,
        detail: `Harness 配置变更提案：${reason}`,
        riskLevel: "medium",
        workspaceId: ctx.workspaceId,
        automationLevel: "L2",
        triggeredBy: "user",
        contextSnapshot: { proposalType: "harness_config", agentId },
      });

      // 4. 创建提案（整段快照）
      const proposalId = `HEP-${Date.now()}`;
      const title = `修改智能体「${agent.name}」Harness 配置`;
      let proposalDbId: string;
      try {
        const created = await prisma.harnessProposal.create({
          data: {
            id: crypto.randomUUID(),
            proposalId,
            workspaceId: ctx.workspaceId,
            title,
            severity: "medium",
            proposalType: "harness_config",
            triggeredBy: "manual",
            triggerReason: reason,
            problemStatement: `智能体 ${agent.name} 的 Harness 配置将按整段快照变更（窗口/阈值/触发器/记忆策略/最大等级/审批要求）`,
            evidence: [reason],
            proposedChange: {
              targetComponent: "harness_config",
              description: `调整 ${agent.name} 的运行时 Harness 配置（整段快照）`,
              automationLevel: "L2",
              riskLevel: "medium",
              agentId,
              harnessConfig: {
                before: harnessConfig.before as Prisma.InputJsonValue,
                after: harnessConfig.after as Prisma.InputJsonValue,
              },
            },
            requiresHumanApproval: true,
            estimatedImpact: "调整评估窗口/KPI 阈值/记忆策略/最大自动等级等运行时参数",
            affectedAgents: JSON.stringify([agentId]),
            rollbackPlan: "恢复 before 整段快照（应用快照回滚）",
            status: "pending",
            previousSnapshot: JSON.stringify({ agentId, harnessConfig: harnessConfig.before }),
            signalSnapshot: JSON.stringify({}),
          },
        });
        proposalDbId = created.id;
        await prisma.agent.update({
          where: { id: agentId },
          data: { latestProposalId: proposalId, latestProposalStatus: "pending", harnessStatus: "pending_proposal" },
        });
      } catch (createErr) {
        await updateAuditEntry({ auditId: auditEntry.auditId, status: "failed", detail: createErr instanceof Error ? createErr.message : "未知错误" });
        throw createErr;
      }

      // 5. 创建审批检查点（medium -> 加入人工审批，触发后走既有 decide/activate/apply）
      try {
        await createApprovalCheckpoint({
          proposalId: proposalDbId,
          workspaceId: ctx.workspaceId,
          triggerReason: ApprovalTriggerReason.AUTOMATION_LEVEL_L3_L4,
          riskLevel: "medium",
          automationLevel: "L2",
          actionSummary: title,
          inputSnapshot: { agentId, agentName: agent.name, reason },
          policySnapshotVersion: agent.harnessVersion ?? "v1.0.0",
          expiresAt: new Date(Date.now() + 72 * 60 * 60 * 1000),
          creator: gate.actor,
        });
      } catch { /* 审批检查点可后续补建，不阻断 */ }

      await updateAuditEntry({ auditId: auditEntry.auditId, status: "success" });
      return ApiResponse.ok({ proposalId });
    } catch (error) {
      return ApiResponse.error("服务器内部错误");
    }
  },
  "MEMBER",
);

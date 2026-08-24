/**
 * 晋升编排的真实写依赖（N5 follow-up：prisma 适配器）
 *
 * 实现 PromotionWriteDeps：
 *   - createApprovalCheckpoint：复用 approval.ts（禁用 AI 自动审批，强制人类审批）
 *   - writeAuditLog：复用 fail-closed auditedRegistryWrite（能力域审计 + 平台审计同事务）
 *
 * 三域归属：Hermes Control Kernel 治理面写路径（经审批，不触发任何 Edge 调用）。
 */
import { auditedRegistryWrite } from "../fail-closed-audit"
import { ApprovalTriggerReason } from "@orrix/agent-os/event-contracts"
import type { PromotionWriteDeps } from "./promotion-proposal"

interface PromotionAuditPayload {
  eventType?: string
  capabilityId?: string
  implementationId?: string
  payload?: Record<string, unknown>
}

/**
 * 构造真实 PromotionWriteDeps（闭包 workspaceId/actorId，禁止来自请求体）。
 */
export function createPrismaPromotionWrites(ctx: {
  workspaceId: string
  actorId: string
}): PromotionWriteDeps {
  return {
    async createApprovalCheckpoint(input) {
      const { createApprovalCheckpoint } = await import("@/lib/server/approval")
      const { writeAuditLog } = await import("@/lib/server/audit")
      const checkpoint = await createApprovalCheckpoint(
        {
          workspaceId: input.workspaceId,
          triggerReason: ApprovalTriggerReason.CAPABILITY_PROMOTION,
          riskLevel: input.riskLevel,
          automationLevel: input.automationLevel,
          actionSummary: input.actionSummary,
          inputSnapshot: input.inputSnapshot,
          policySnapshotVersion: input.policySnapshotVersion,
          expiresAt: input.expiresAt,
          creator: input.creator,
          proposalId: input.proposalId,
        },
        {
          writeAuditLog: async (auditInput) => {
            await writeAuditLog(auditInput)
          },
          // 禁用 AI 自动审批，强制人类审批（对齐契约 §5 Owner 审批 + 无自动晋升）
          tryAiSafetyAutoApprove: undefined,
        },
      )
      return { checkpointId: checkpoint.checkpointId }
    },

    async writeAuditLog(input) {
      const event = input as PromotionAuditPayload
      await auditedRegistryWrite(
        {
          workspaceId: ctx.workspaceId,
          actorId: ctx.actorId,
          audit: {
            eventType: event.eventType ?? "capability.promotion",
            capabilityId: event.capabilityId,
            implementationId: event.implementationId,
            payload: event.payload ?? {},
          },
          platform: {
            action: event.eventType ?? "capability.promotion",
            targetType: "capability",
            targetId: event.implementationId ?? event.capabilityId ?? "unknown",
            riskLevel: "medium",
          },
        },
        async () => undefined,
      )
    },
  }
}

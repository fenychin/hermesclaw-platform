/**
 * 能力事故写入方（N5 follow-up：补上「待写入方」之一）
 *
 * 记录硬门禁事故（security/compliance/cross-tenant/forged-receipt），
 * 写入 capability.incident.<type> 能力域审计事件（fail-closed 双写）。
 * 被 prisma-datasource.getSafetyIncidents 读取，触发 Scorecard 安全维度 + 硬门禁一票否决。
 *
 * 三域归属：Hermes Control Kernel 治理面写路径（经审批，不触发任何 Edge 调用）。
 */
import { auditedRegistryWrite } from "../fail-closed-audit"
import { HARD_BLOCK_INCIDENTS, incidentEventType } from "./promotion-gate"

/** 事故记录参数（type 必须 ∈ HARD_BLOCK_INCIDENTS，reason 必填）。 */
export interface CapabilityIncidentInput {
  implementationId: string
  capabilityId?: string
  type: string
  reason: string
}

/**
 * 记录一条能力事故（fail-closed：审计写入失败则整体回滚并抛错）。
 * 事故 type 越界或 reason 为空 → 抛错（禁止静默写入无效事故）。
 */
export async function recordCapabilityIncident(
  ctx: { workspaceId: string; actorId: string },
  input: CapabilityIncidentInput,
): Promise<void> {
  if (!(HARD_BLOCK_INCIDENTS as readonly string[]).includes(input.type)) {
    throw new Error(`INVALID_INCIDENT_TYPE: ${input.type}（允许 ${HARD_BLOCK_INCIDENTS.join("/")}）`)
  }
  if (!input.reason || !input.reason.trim()) {
    throw new Error("INCIDENT_REASON_REQUIRED: reason 必填")
  }

  const eventType = incidentEventType(input.type)
  await auditedRegistryWrite(
    {
      workspaceId: ctx.workspaceId,
      actorId: ctx.actorId,
      audit: {
        eventType,
        capabilityId: input.capabilityId,
        implementationId: input.implementationId,
        payload: {
          implementationId: input.implementationId,
          type: input.type,
          reason: input.reason,
        },
      },
      platform: {
        action: eventType,
        targetType: "capability",
        targetId: input.implementationId,
        detail: `能力事故 ${input.type}: ${input.reason}`,
        riskLevel: "high",
      },
    },
    async () => undefined,
  )
}

/**
 * 路由决策审计（read-path best-effort，N2-3）
 *
 * 与 fail-closed-audit.ts（写路径 fail-closed）不同：resolve 是**只读路径**，
 * 路由审计失败**不阻断**响应（记为降级告警），与写路径的 fail-closed 区分
 * （N1-F1 语境，见 docs/verification/TECH_DEBT.md）。
 *
 * 审计载荷规则（契约 §10）：payload 只存结构化元数据，payloadHash 存 sha256 前 16 位，
 * 不存 Prompt / 知识库 / 客户数据原文。
 */
import { createHash } from "crypto"
import { prisma } from "@/lib/prisma"
import type { Prisma } from "@/generated/prisma-v3/client"

export interface RouteAuditEvent {
  eventType: "capability.route.selected" | "capability.route.candidate_excluded"
  capabilityId: string
  implementationId?: string
  /** 结构化元数据，禁止敏感原文。 */
  payload: Record<string, unknown>
}

function hashPayload(payload: Record<string, unknown>): string {
  return createHash("sha256").update(JSON.stringify(payload)).digest("hex").slice(0, 16)
}

/**
 * 写一条路由审计事件（best-effort：失败仅降级告警，不抛错、不阻断只读响应）。
 * 双写：OrrixCapabilityAuditEvent（能力域审计）+ 既有 AuditLog（平台审计）。
 */
export async function writeRouteAudit(
  opts: { workspaceId: string; actorId: string; event: RouteAuditEvent },
): Promise<void> {
  try {
    await prisma.orrixCapabilityAuditEvent.create({
      data: {
        workspaceId: opts.workspaceId || null,
        eventType: opts.event.eventType,
        capabilityId: opts.event.capabilityId,
        implementationId: opts.event.implementationId ?? null,
        actorId: opts.actorId,
        payloadHash: hashPayload(opts.event.payload),
        payload: opts.event.payload as Prisma.InputJsonValue,
      },
    })

    await prisma.auditLog.create({
      data: {
        actor: opts.actorId,
        action: opts.event.eventType,
        targetType: "capability",
        targetId: opts.event.implementationId ?? opts.event.capabilityId,
        detail: null,
        riskLevel: "low",
        workspaceId: opts.workspaceId,
        status: "success",
        contextSnapshot: opts.event.payload as Prisma.InputJsonValue,
      },
    })
  } catch (e) {
    // read-path 审计失败不阻断（best-effort）
    console.warn(
      `[route-audit] ${opts.event.eventType} 写入失败（降级）:`,
      e instanceof Error ? e.message : e,
    )
  }
}

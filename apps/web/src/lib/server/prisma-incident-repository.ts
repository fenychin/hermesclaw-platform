/**
 * Prisma Incident Repository —— M9 Incident 持久化适配器
 *
 * 将 runtime-incident-monitor 的抽象 IncidentRepositoryPort 适配到 Prisma。
 * 该模块位于 apps/web 层，runtime-pool 包不直接依赖 Prisma。
 *
 * @module apps/web
 */

import { prisma } from "../prisma"
import { AlarmChannel } from "@orrix/agent-os/runtime-pool"
import type { Prisma } from "@/generated/prisma-v3/client"
import type {
  RuntimeIncidentType,
  RuntimeIncidentSeverity,
  RuntimeIncidentStatus,
} from "@orrix/agent-os/event-contracts"
import type {
  IncidentRepositoryPort,
  AlarmDispatcherPort,
  CreateIncidentInput,
  UpdateIncidentInput,
  RuntimeIncident,
} from "@orrix/agent-os/runtime-pool"

/**
 * Prisma 实现的 Incident 仓库。
 */
export function createPrismaIncidentRepository(): IncidentRepositoryPort {
  return {
    async createIncident(input: CreateIncidentInput) {
      // 复用 Prisma cuid 自动生成（与现有 init migration 中的 cuid 形态一致）
      const created = await prisma.runtimeIncident.create({
        data: {
          incidentId: `inc-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          workspaceId: input.workspaceId,
          runtimeId: input.runtimeId,
          type: input.type,
          severity: input.severity,
          reason: input.reason,
          status: "open",
          relatedLeaseId: input.relatedLeaseId,
          relatedCheckpointId: input.relatedCheckpointId,
        },
      })
      return { incidentId: created.incidentId }
    },

    async updateIncident(incidentId, patch) {
      const data: Prisma.RuntimeIncidentUpdateInput = {}
      if (patch.status !== undefined) data.status = patch.status
      if (patch.alarmChannel !== undefined)
        data.alarmChannel =
          patch.alarmChannel === AlarmChannel.WEBHOOK ? "webhook" : patch.alarmChannel
      if (patch.alarmSentAt !== undefined) data.alarmSentAt = patch.alarmSentAt
      if (patch.fallbackStrategy !== undefined) data.fallbackStrategy = patch.fallbackStrategy
      if (patch.fallbackProviderId !== undefined) data.fallbackProviderId = patch.fallbackProviderId
      if (patch.switchResult !== undefined) data.switchResult = patch.switchResult as Prisma.InputJsonValue
      if (patch.resolvedBy !== undefined) data.resolvedBy = patch.resolvedBy
      if (patch.resolution !== undefined) data.resolution = patch.resolution
      if (patch.resolvedAt !== undefined) data.resolvedAt = patch.resolvedAt

      await prisma.runtimeIncident.update({
        where: { incidentId },
        data,
      })
    },

    async listIncidents(filter) {
      const where: Prisma.RuntimeIncidentWhereInput = {}
      if (filter.workspaceId) where.workspaceId = filter.workspaceId
      if (filter.status) where.status = filter.status
      if (filter.severity) where.severity = filter.severity
      if (filter.sinceMs !== undefined) {
        where.openedAt = { gte: new Date(Date.now() - filter.sinceMs) }
      }

      const records = await prisma.runtimeIncident.findMany({
        where,
        orderBy: { openedAt: "desc" },
        take: filter.limit ?? 50,
      })

      return records.map((r): RuntimeIncident => ({
        incidentId: r.incidentId,
        runtimeId: r.runtimeId,
        workspaceId: r.workspaceId,
        type: (r.type ?? "manual") as RuntimeIncidentType,
        severity: r.severity as RuntimeIncidentSeverity,
        reason: r.reason,
        status: r.status as RuntimeIncidentStatus,
        alarmChannel: r.alarmChannel ?? undefined,
        alarmSentAt: r.alarmSentAt?.toISOString() ?? undefined,
        fallbackStrategy: r.fallbackStrategy ?? undefined,
        fallbackProviderId: r.fallbackProviderId ?? undefined,
        switchResult: (r.switchResult as Record<string, unknown>) ?? undefined,
        relatedLeaseId: r.relatedLeaseId ?? undefined,
        relatedCheckpointId: r.relatedCheckpointId ?? undefined,
        resolvedBy: r.resolvedBy ?? undefined,
        resolution: r.resolution ?? undefined,
        resolvedAt: r.resolvedAt?.toISOString() ?? undefined,
        openedAt: r.openedAt.toISOString(),
        version: "1.0.0",
      }))
    },
  }
}
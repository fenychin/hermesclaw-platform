/**
 * Scorecard 真实 DB 数据源（N5 follow-up：prisma 适配器）
 *
 * 实现 ScorecardDataSource 的 prisma 读取：
 *   - getRuntimeStatus：最新 OrrixCapabilityRuntimeStatus（workspace 隔离）
 *   - getSafetyIncidents：OrrixCapabilityAuditEvent 中硬门禁事故事件 → 事故类型
 *   - getHistoricalEpochs：OrrixCaseCheckpoint（能力版本冻结）+ OrrixCaseEpoch（状态）
 *     → EpochRecord{ capabilities, quality }（只读离线，禁止触发真实执行）
 *
 * 三域归属：Hermes Control Kernel 治理面只读投影，零副作用。
 */
import { prisma } from "@/lib/prisma"
import type {
  CapabilityRuntimeStatusV1,
} from "@orrix/agent-os/event-contracts"
import type { ScorecardDataSource } from "./scorecard-builder"
import type { EpochRecord } from "./attribution"
import { INCIDENT_EVENT_PREFIX } from "./promotion-gate"

/** 事故事件类型 → 事故类型（security/compliance/cross-tenant/forged-receipt）。 */
function incidentTypeFromEventType(eventType: string): string | null {
  if (!eventType.startsWith(INCIDENT_EVENT_PREFIX)) return null
  return eventType.slice(INCIDENT_EVENT_PREFIX.length)
}

/** workspace 隔离条件（模板级 null + 同 workspace 可读）。 */
function workspaceScope(workspaceId: string) {
  return { OR: [{ workspaceId: null }, { workspaceId }] }
}

/** Epoch 状态 → quality（0..1）；无 quality 的状态返回 null（跳过，不凑数）。 */
const EPOCH_QUALITY_BY_STATUS: Record<string, number | null> = {
  COMPLETED: 1,
  FAILED: 0,
  CANCELLED: 0,
  // RUNNING / AT_RISK / 其它：无终态质量，跳过
}

interface FrozenVersions {
  capabilityVersions?: Record<string, string>
}

/**
 * 构造真实 Scorecard 数据源（只读）。
 * @param workspaceId 服务端解析的 workspace（禁止来自请求体）。
 */
export function createPrismaScorecardDataSource(workspaceId: string): ScorecardDataSource {
  return {
    async getRuntimeStatus(implementationId): Promise<CapabilityRuntimeStatusV1 | null> {
      const row = await prisma.orrixCapabilityRuntimeStatus.findFirst({
        where: { implementationId, ...workspaceScope(workspaceId) },
        orderBy: { observedAt: "desc" },
      })
      return row ? (row.payload as unknown as CapabilityRuntimeStatusV1) : null
    },

    async getSafetyIncidents(implementationId): Promise<string[]> {
      const rows = await prisma.orrixCapabilityAuditEvent.findMany({
        where: {
          implementationId,
          ...workspaceScope(workspaceId),
          eventType: { startsWith: INCIDENT_EVENT_PREFIX },
        },
        orderBy: { createdAt: "desc" },
        take: 50,
      })
      const incidents = new Set<string>()
      for (const row of rows) {
        const type = incidentTypeFromEventType(row.eventType)
        if (type) incidents.add(type)
      }
      return [...incidents]
    },

    async getHistoricalEpochs(capabilityId): Promise<EpochRecord[]> {
      // 注意：capabilityId 不用于 SQL 过滤 —— 消融归因需要「含 vs 不含」该能力的两类
      // Epoch 样本对比，故读取全部 checkpoint（bounded），由 ablationAttribution 自行分组。
      // 跨 workspace 语义（capabilityId 全局唯一，归因是语义质量问题非租户隔离问题；
      // EpochRecord 仅含能力 ID + 0..1 质量，无敏感原文）。
      void capabilityId
      const checkpoints = await prisma.orrixCaseCheckpoint.findMany({
        orderBy: { createdAt: "desc" },
        take: 200,
      })

      // 批量取 (caseId, epochNo) 对应的 epoch 状态
      const pairs = checkpoints.map((c) => ({ caseId: c.caseId, epochNo: c.epochNo }))
      const statusByKey = new Map<string, string>()
      if (pairs.length > 0) {
        const epochs = await prisma.orrixCaseEpoch.findMany({
          where: { OR: pairs },
          select: { caseId: true, epochNo: true, status: true },
        })
        for (const e of epochs) {
          statusByKey.set(`${e.caseId}:${e.epochNo}`, e.status)
        }
      }

      // frozenVersions.capabilityVersions 以 implementationId 为键（compiler 冻结块），
      // 归因需语义 capabilityId —— 批量映射 implementationId → capabilityId。
      const implIds = new Set<string>()
      for (const c of checkpoints) {
        const frozen = c.frozenVersions as unknown as FrozenVersions | null
        for (const id of Object.keys(frozen?.capabilityVersions ?? {})) implIds.add(id)
      }
      const implIdToCapId = new Map<string, string>()
      if (implIds.size > 0) {
        const impls = await prisma.orrixCapabilityImplementation.findMany({
          where: { implementationId: { in: [...implIds] } },
          select: { implementationId: true, capabilityId: true },
        })
        for (const i of impls) implIdToCapId.set(i.implementationId, i.capabilityId)
      }

      const records: EpochRecord[] = []
      for (const c of checkpoints) {
        const frozen = c.frozenVersions as unknown as FrozenVersions | null
        const rawKeys = Object.keys(frozen?.capabilityVersions ?? {})
        // implementationId → capabilityId；查不到（历史/种子数据）时回退原键
        const capabilities = rawKeys.map((k) => implIdToCapId.get(k) ?? k)
        if (capabilities.length === 0) continue
        const status = statusByKey.get(`${c.caseId}:${c.epochNo}`) ?? ""
        // 优先读 Checkpoint.contextSnapshot.quality（0..1，终态回填），缺省回退状态二值
        const snapshot = c.contextSnapshot as Record<string, unknown> | null
        const storedQuality = typeof snapshot?.quality === "number" ? (snapshot.quality as number) : undefined
        const quality = storedQuality !== undefined ? storedQuality : EPOCH_QUALITY_BY_STATUS[status]
        if (quality === undefined || quality === null) continue
        records.push({ capabilities, quality })
      }
      return records
    },
  }
}

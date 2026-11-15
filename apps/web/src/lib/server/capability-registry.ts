import { prisma } from "@/lib/prisma"
import { writeAuditLog } from "@/lib/server/audit"
import type { Prisma, CapabilityVersion } from "@/generated/prisma-v3/client"
import type {
  CapabilityRegistration,
  CapabilityDescriptor,
  ResolvedCapability,
  CapabilityType,
  CapabilityStatus,
  HealthStatus
} from "@orrix/agent-os/event-contracts"
import type { RuntimePoolManager, RuntimeBindingSnapshot } from "@orrix/agent-os/runtime-pool"

// 健康度计算阈值（顶层常量，不得内联）
export const HEALTH_SUCCESS_RATE_HEALTHY = 0.95     // 成功率 >= 95% → healthy
export const HEALTH_SUCCESS_RATE_DEGRADED = 0.80    // 成功率 >= 80% → degraded
export const HEALTH_MAX_LATENCY_DEGRADED_MS = 3000  // 平均延迟 > 3s → degraded
export const HEALTH_MAX_LATENCY_UNHEALTHY_MS = 8000 // 平均延迟 > 8s → unhealthy
export const HEALTH_CHECK_WINDOW_MS = 24 * 60 * 60 * 1000  // 滚动 24h 统计窗口
export { CAPABILITY_REGISTRY_CONTRACT_VERSION as CAPABILITY_REGISTRY_VERSION } from "@/lib/server/contract-versions"

// 错误类型
export class CapabilityNotFoundError extends Error {
  constructor(capabilityId: string, version?: string) {
    super(`Capability not found: ${capabilityId}${version ? `@${version}` : ''}`)
    this.name = 'CapabilityNotFoundError'
  }
}

export class CapabilityAlreadyRegisteredError extends Error {
  constructor(capabilityId: string, version: string) {
    super(`Capability already registered: ${capabilityId}@${version}`)
    this.name = 'CapabilityAlreadyRegisteredError'
  }
}

export class CapabilityYankedError extends Error {
  constructor(capabilityId: string, version: string) {
    super(`Capability ${capabilityId}@${version} has been yanked and cannot be used`)
    this.name = 'CapabilityYankedError'
  }
}

export class InvalidVersionError extends Error {
  constructor(version: string) {
    super(`Invalid semver version: ${version}`)
    this.name = 'InvalidVersionError'
  }
}

export interface RegistryDeps {
  prisma?: typeof prisma
  writeAuditLog?: typeof writeAuditLog
}

import { parseSemver, compareSemver } from "./utils/semver"
export { parseSemver, compareSemver }

/**
 * 注册一个新的能力版本
 */
export async function registerCapability(
  input: Omit<CapabilityRegistration, 'healthStatus' | 'successCount' | 'failureCount' | 'avgLatencyMs' | 'lastHealthCheckAt' | 'status'>,
  deps?: RegistryDeps
): Promise<CapabilityRegistration> {
  const activePrisma = deps?.prisma || prisma
  const activeWriteAuditLog = deps?.writeAuditLog || writeAuditLog

  // 1. 校验 version 为合法 semver 格式 (X.Y.Z)
  if (!parseSemver(input.version)) {
    throw new InvalidVersionError(input.version)
  }

  // 2. 检查 capabilityId + version 是否已在**当前工作空间**注册
  // 2026-11-15：唯一性改为 workspace 维度 —— 不同工作空间可各自安装同一能力
  // （官方办公应用 MCP），此前全局判重会让后安装的工作空间静默跳过写库。
  const existing = await activePrisma.capabilityVersion.findFirst({
    where: {
      capabilityId: input.capabilityId,
      version: input.version,
      workspaceId: input.workspaceId,
    }
  })
  if (existing) {
    throw new CapabilityAlreadyRegisteredError(input.capabilityId, input.version)
  }

  // 3. 若为该 capabilityId 的首个版本，检查 Skill/Connector/Workflow 表中是否存在对应 ID
  const anyVersion = await activePrisma.capabilityVersion.findFirst({
    where: { capabilityId: input.capabilityId }
  })

  if (!anyVersion) {
    let exists = false
    if (input.capabilityType === 'skill') {
      const dbSkill = await activePrisma.skill.findUnique({ where: { id: input.capabilityId } })
      if (dbSkill) exists = true
    } else if (input.capabilityType === 'connector') {
      // R-04 修复（2026-07-19）：扩展 connector 查找方式以支持 REAL_CONNECTORS 注册
      //   capabilityId 形如 "connector:${connectorType}"（如 "connector:email"）
      //   1. 旧路径：按 id == capabilityId 查（兼容测试创建的 stub 记录）
      //   2. 新路径：按 config JSON 中的 registryType 字段查（REAL_CONNECTORS 实际存储方式）
      //      registryType 存储在 Connector.config JSON 中（见 real-connectors.ts）
      const dbConnById = await activePrisma.connector.findUnique({ where: { id: input.capabilityId } })
      if (dbConnById) {
        exists = true
      } else {
        // 新路径：从 capabilityId 提取 connectorType，按 config.registryType 反查
        const connectorType = input.capabilityId.startsWith('connector:')
          ? input.capabilityId.slice('connector:'.length)
          : null
        if (connectorType) {
          // PostgreSQL JSON path 查询：config->>'registryType' == connectorType
          const dbConnByRegistry = await activePrisma.connector.findFirst({
            where: {
              workspaceId: input.workspaceId,
              config: { path: ['registryType'], equals: connectorType },
            },
          })
          if (dbConnByRegistry) exists = true
        }
      }
    } else if (input.capabilityType === 'workflow') {
      const dbWorkflow = await activePrisma.workflow.findUnique({ where: { id: input.capabilityId } })
      if (dbWorkflow) exists = true
    }

    // 'mcp' 类型无底层关联表（A 套 OpenClaw MCP registry 桥接，M12/B.2），
    // capabilityId 形如 "mcp:${serverName}"，注册来源即权威，不要求关联记录
    if (!exists && input.capabilityType !== 'mcp') {
      throw new CapabilityNotFoundError(input.capabilityId)
    }
  }

  // 4. 写入 CapabilityVersion 记录（status='active'）
  const created = await activePrisma.capabilityVersion.create({
    data: {
      capabilityId: input.capabilityId,
      capabilityType: input.capabilityType as string,
      version: input.version,
      workspaceId: input.workspaceId,
      displayName: input.displayName || '',
      description: input.description || '',
      inputSchema: input.inputSchema as Prisma.InputJsonValue,
      outputSchema: input.outputSchema as Prisma.InputJsonValue,
      tags: JSON.stringify(input.tags),
      status: 'active',
      changelog: input.changelog || '',
      publishedAt: input.publishedAt || new Date(),
      publishedBy: input.publishedBy || 'system'
    }
  })

  // 5. 写入 AuditLog
  await activeWriteAuditLog({
    actor: input.publishedBy || 'system',
    action: 'capability.registered',
    targetType: 'capability',
    targetId: input.capabilityId,
    detail: `Registered capability ${input.capabilityId}@${input.version} (${input.capabilityType})`,
    riskLevel: 'low',
    workspaceId: input.workspaceId
  })

  // 6. 返回 CapabilityRegistration 对象
  return {
    capabilityId: created.capabilityId,
    capabilityType: created.capabilityType as CapabilityType,
    version: created.version,
    workspaceId: created.workspaceId,
    displayName: created.displayName,
    description: created.description,
    inputSchema: created.inputSchema as Record<string, unknown>,
    outputSchema: created.outputSchema as Record<string, unknown>,
    tags: JSON.parse(created.tags),
    status: created.status as CapabilityStatus,
    healthStatus: created.healthStatus as HealthStatus,
    successCount: created.successCount,
    failureCount: created.failureCount,
    avgLatencyMs: created.avgLatencyMs,
    lastHealthCheckAt: created.lastHealthCheckAt || undefined,
    changelog: created.changelog,
    publishedAt: created.publishedAt,
    publishedBy: created.publishedBy,
    deprecatedAt: created.deprecatedAt || undefined,
    deprecatedBy: created.deprecatedBy || undefined,
    deprecationReason: created.deprecationReason || undefined
  }
}

/**
 * 根据描述符解析能力，用于 Agent 调用前的能力发现
 */
export async function resolveCapability(
  descriptor: CapabilityDescriptor,
  deps?: RegistryDeps
): Promise<ResolvedCapability> {
  const activePrisma = deps?.prisma || prisma
  const activeWriteAuditLog = deps?.writeAuditLog || writeAuditLog

  let record: CapabilityVersion | null = null

  // 1. 若 descriptor.version 为空，解析为该 capabilityId 下 semver 最高的 status='active' 版本
  if (!descriptor.version) {
    const activeVersions = await activePrisma.capabilityVersion.findMany({
      where: {
        capabilityId: descriptor.capabilityId,
        workspaceId: descriptor.workspaceId,
        status: 'active'
      }
    })

    if (activeVersions.length === 0) {
      throw new CapabilityNotFoundError(descriptor.capabilityId)
    }

    // 按 semver 语义从高到低排序，取得最高的版本
    activeVersions.sort((a, b) => compareSemver(b.version, a.version))
    record = activeVersions[0]
  } else {
    // 2. 若指定 version，按 workspace 维度精确查询（同一版本可在多工作空间共存）
    record = await activePrisma.capabilityVersion.findFirst({
      where: {
        capabilityId: descriptor.capabilityId,
        version: descriptor.version,
        workspaceId: descriptor.workspaceId
      }
    })

    if (!record) {
      throw new CapabilityNotFoundError(descriptor.capabilityId, descriptor.version)
    }
  }

  // 3. 若 status='yanked'，抛出 CapabilityYankedError
  if (record.status === 'yanked') {
    throw new CapabilityYankedError(record.capabilityId, record.version)
  }

  // 4. 若 status='deprecated'，写入一条 WARNING 级别的 AuditLog 且不阻断调用
  if (record.status === 'deprecated') {
    await activeWriteAuditLog({
      actor: 'system',
      action: 'capability.warning',
      targetType: 'capability',
      targetId: record.capabilityId,
      detail: `WARNING: Calling deprecated capability ${record.capabilityId}@${record.version}`,
      riskLevel: 'low',
      workspaceId: record.workspaceId
    })
  }

  // 转换为注册对象
  const registration: CapabilityRegistration = {
    capabilityId: record.capabilityId,
    capabilityType: record.capabilityType as CapabilityType,
    version: record.version,
    workspaceId: record.workspaceId,
    displayName: record.displayName,
    description: record.description,
    inputSchema: record.inputSchema as Record<string, unknown>,
    outputSchema: record.outputSchema as Record<string, unknown>,
    tags: JSON.parse(record.tags),
    status: record.status as CapabilityStatus,
    healthStatus: record.healthStatus as HealthStatus,
    successCount: record.successCount,
    failureCount: record.failureCount,
    avgLatencyMs: record.avgLatencyMs,
    lastHealthCheckAt: record.lastHealthCheckAt || undefined,
    changelog: record.changelog,
    publishedAt: record.publishedAt,
    publishedBy: record.publishedBy,
    deprecatedAt: record.deprecatedAt || undefined,
    deprecatedBy: record.deprecatedBy || undefined,
    deprecationReason: record.deprecationReason || undefined
  }

  // 5. 返回 ResolvedCapability
  let endpoint: string | undefined = undefined
  let skillHandler: string | undefined = undefined

  if (registration.capabilityType === 'skill') {
    skillHandler = registration.capabilityId
  } else if (registration.capabilityType === 'connector') {
    const conn = await activePrisma.connector.findUnique({ where: { id: registration.capabilityId } })
    if (conn) {
      endpoint = ((conn as Record<string, unknown>).endpoint as string | undefined) || undefined
    }
  } else if (registration.capabilityType === 'workflow') {
    skillHandler = registration.capabilityId
  }

  return {
    registration,
    endpoint,
    skillHandler
  }
}

/**
 * 记录一次能力调用结果（遥测写入）
 */
export async function recordCapabilityUsage(
  input: {
    capabilityId: string
    capabilityType: CapabilityType
    version: string
    workspaceId: string
    agentId?: string
    taskId?: string
    status: 'success' | 'failure' | 'timeout'
    latencyMs: number
    errorCode?: string
  },
  deps?: RegistryDeps
): Promise<void> {
  const activePrisma = deps?.prisma || prisma
  try {
    await activePrisma.capabilityUsageLog.create({
      data: {
        capabilityId: input.capabilityId,
        capabilityType: input.capabilityType,
        version: input.version,
        workspaceId: input.workspaceId,
        agentId: input.agentId || null,
        taskId: input.taskId || null,
        status: input.status,
        latencyMs: input.latencyMs,
        errorCode: input.errorCode || null
      }
    })
  } catch (error) {
    console.error('[recordCapabilityUsage] Failed to record usage telemetry:', error)
  }
}

/**
 * 基于 CapabilityUsageLog 滚动统计，刷新能力健康度
 */
export async function refreshCapabilityHealth(
  workspaceId?: string,
  capabilityId?: string,
  deps?: RegistryDeps
): Promise<{ refreshed: number; degraded: number; unhealthy: number }> {
  const activePrisma = deps?.prisma || prisma
  const activeWriteAuditLog = deps?.writeAuditLog || writeAuditLog

  const whereClause: Prisma.CapabilityVersionWhereInput = { status: 'active' }
  if (workspaceId) whereClause.workspaceId = workspaceId
  if (capabilityId) whereClause.capabilityId = capabilityId

  const activeVersions = await activePrisma.capabilityVersion.findMany({
    where: whereClause
  })

  let refreshed = 0
  let degraded = 0
  let unhealthy = 0

  const startTime = new Date(Date.now() - HEALTH_CHECK_WINDOW_MS)

  for (const versionRecord of activeVersions) {
    const logs = await activePrisma.capabilityUsageLog.findMany({
      where: {
        capabilityId: versionRecord.capabilityId,
        version: versionRecord.version,
        calledAt: { gte: startTime }
      }
    })

    let successCount = 0
    let failureCount = 0
    let avgLatencyMs = 0
    let healthStatus: HealthStatus = 'unknown'

    if (logs.length > 0) {
      successCount = logs.filter(l => l.status === 'success').length
      failureCount = logs.filter(l => l.status === 'failure' || l.status === 'timeout').length
      avgLatencyMs = logs.reduce((acc, curr) => acc + curr.latencyMs, 0) / logs.length

      const successRate = successCount / logs.length

      if (successRate >= HEALTH_SUCCESS_RATE_HEALTHY && avgLatencyMs < HEALTH_MAX_LATENCY_DEGRADED_MS) {
        healthStatus = 'healthy'
      } else if (successRate >= HEALTH_SUCCESS_RATE_DEGRADED || avgLatencyMs < HEALTH_MAX_LATENCY_UNHEALTHY_MS) {
        healthStatus = 'degraded'
      } else {
        healthStatus = 'unhealthy'
      }
    }

    const oldStatus = versionRecord.healthStatus as HealthStatus

    await activePrisma.capabilityVersion.update({
      where: { id: versionRecord.id },
      data: {
        successCount,
        failureCount,
        avgLatencyMs,
        lastHealthCheckAt: new Date(),
        healthStatus
      }
    })

    refreshed++
    if (healthStatus === 'degraded') {
      degraded++
    } else if (healthStatus === 'unhealthy') {
      unhealthy++
    }

    // 若健康度从 healthy/unknown 变为 unhealthy，写入 AuditLog
    if ((oldStatus === 'healthy' || oldStatus === 'unknown') && healthStatus === 'unhealthy') {
      await activeWriteAuditLog({
        actor: 'system',
        action: 'capability.health.degraded',
        targetType: 'capability',
        targetId: versionRecord.capabilityId,
        detail: `Capability ${versionRecord.capabilityId}@${versionRecord.version} health degraded from ${oldStatus} to unhealthy (successRate: ${Math.round((successCount/logs.length)*100)}%, latency: ${Math.round(avgLatencyMs)}ms)`,
        riskLevel: 'medium',
        workspaceId: versionRecord.workspaceId
      })
    }
  }

  return {
    refreshed,
    degraded,
    unhealthy
  }
}

/**
 * 将某版本能力标记为 deprecated
 */
export async function deprecateCapability(
  capabilityId: string,
  version: string,
  reason: string,
  deprecatedBy: string,
  deps?: RegistryDeps,
  /** 2026-11-15：同一 capabilityId@version 可在多工作空间共存，需显式限定 */
  workspaceId?: string
): Promise<CapabilityRegistration> {
  const activePrisma = deps?.prisma || prisma
  const activeWriteAuditLog = deps?.writeAuditLog || writeAuditLog

  const record = await activePrisma.capabilityVersion.findFirst({
    where: {
      capabilityId,
      version,
      ...(workspaceId ? { workspaceId } : {})
    },
    orderBy: { createdAt: "asc" }
  })

  if (!record) {
    throw new CapabilityNotFoundError(capabilityId, version)
  }

  const updated = await activePrisma.capabilityVersion.update({
    where: { id: record.id },
    data: {
      status: 'deprecated',
      deprecatedAt: new Date(),
      deprecatedBy,
      deprecationReason: reason
    }
  })

  await activeWriteAuditLog({
    actor: deprecatedBy,
    action: 'capability.deprecated',
    targetType: 'capability',
    targetId: capabilityId,
    detail: `Deprecated capability ${capabilityId}@${version}. Reason: ${reason}`,
    riskLevel: 'medium',
    workspaceId: record.workspaceId
  })

  return {
    capabilityId: updated.capabilityId,
    capabilityType: updated.capabilityType as CapabilityType,
    version: updated.version,
    workspaceId: updated.workspaceId,
    displayName: updated.displayName,
    description: updated.description,
    inputSchema: updated.inputSchema as Record<string, unknown>,
    outputSchema: updated.outputSchema as Record<string, unknown>,
    tags: JSON.parse(updated.tags),
    status: updated.status as CapabilityStatus,
    healthStatus: updated.healthStatus as HealthStatus,
    successCount: updated.successCount,
    failureCount: updated.failureCount,
    avgLatencyMs: updated.avgLatencyMs,
    lastHealthCheckAt: updated.lastHealthCheckAt || undefined,
    changelog: updated.changelog,
    publishedAt: updated.publishedAt,
    publishedBy: updated.publishedBy,
    deprecatedAt: updated.deprecatedAt || undefined,
    deprecatedBy: updated.deprecatedBy || undefined,
    deprecationReason: updated.deprecationReason || undefined
  }
}

/**
 * 紧急下线（yanked）
 */
export async function yankCapability(
  capabilityId: string,
  version: string,
  reason: string,
  yankedBy: string,
  deps?: RegistryDeps,
  /** 2026-11-15：同一 capabilityId@version 可在多工作空间共存，需显式限定 */
  workspaceId?: string
): Promise<CapabilityRegistration> {
  const activePrisma = deps?.prisma || prisma
  const activeWriteAuditLog = deps?.writeAuditLog || writeAuditLog

  const record = await activePrisma.capabilityVersion.findFirst({
    where: {
      capabilityId,
      version,
      ...(workspaceId ? { workspaceId } : {})
    },
    orderBy: { createdAt: "asc" }
  })

  if (!record) {
    throw new CapabilityNotFoundError(capabilityId, version)
  }

  const updated = await activePrisma.capabilityVersion.update({
    where: { id: record.id },
    data: {
      status: 'yanked',
      deprecatedAt: new Date(),
      deprecatedBy: yankedBy,
      deprecationReason: reason
    }
  })

  await activeWriteAuditLog({
    actor: yankedBy,
    action: 'capability.yanked',
    targetType: 'capability',
    targetId: capabilityId,
    detail: `Emergency yanked capability ${capabilityId}@${version}. Reason: ${reason}`,
    riskLevel: 'high',
    workspaceId: record.workspaceId
  })

  return {
    capabilityId: updated.capabilityId,
    capabilityType: updated.capabilityType as CapabilityType,
    version: updated.version,
    workspaceId: updated.workspaceId,
    displayName: updated.displayName,
    description: updated.description,
    inputSchema: updated.inputSchema as Record<string, unknown>,
    outputSchema: updated.outputSchema as Record<string, unknown>,
    tags: JSON.parse(updated.tags),
    status: updated.status as CapabilityStatus,
    healthStatus: updated.healthStatus as HealthStatus,
    successCount: updated.successCount,
    failureCount: updated.failureCount,
    avgLatencyMs: updated.avgLatencyMs,
    lastHealthCheckAt: updated.lastHealthCheckAt || undefined,
    changelog: updated.changelog,
    publishedAt: updated.publishedAt,
    publishedBy: updated.publishedBy,
    deprecatedAt: updated.deprecatedAt || undefined,
    deprecatedBy: updated.deprecatedBy || undefined,
    deprecationReason: updated.deprecationReason || undefined
  }
}

// ============================================================
// M3 新增：Capability ↔ Runtime 绑定
// ============================================================

/**
 * 路由策略 —— 描述一个 capability 应绑定到哪个 runtime 实例。
 *
 * 当前 MVP 阶段 routingPolicy 格式：
 *   { "runtimeId": "mock-rt-1" }
 *
 * M5+ 阶段扩展为包含亲和性规则、负载均衡权重等字段。
 */
export interface RoutingPolicy {
  /** 目标 runtime 实例 ID。 */
  runtimeId: string
}

/**
 * Capability 绑定解析结果。
 *
 * 三种语义状态（必须严格区分，不能重叠）：
 * - **已绑定 + runtime 健康**：boundRuntimeId 非空 + runtimeHealthStatus = healthy/degraded
 * - **已绑定 + runtime 不可用**：boundRuntimeId 非空 + runtimeHealthStatus = unavailable
 *   （例如 runtime 已被 M2 回收但绑定记录未清理）
 * - **未绑定**：boundRuntimeId = null + runtimeHealthStatus = null
 *   （该 capability 尚未通过 bindRuntimeToCapability 建立绑定）
 */
export interface CapabilityBindingResolution {
  /** 能力键。 */
  capabilityKey: string
  /** 工作区 ID。 */
  workspaceId: string
  /** 绑定的 runtime 实例 ID（null 表示"未绑定"）。 */
  boundRuntimeId: string | null
  /** 绑定记录的创建时间（null 表示"未绑定"）。 */
  boundAt: Date | null
  /** 当前绑定的 provider 版本。 */
  providerVersion: string | null
  /**
   * Runtime 实例的健康状态。
   * - null：未绑定（没有 RuntimeBinding 记录）
   * - "unknown"：已绑定但 RuntimePoolManager 从未收到此 runtime 的心跳
   * - "healthy" / "degraded" / "unavailable"：来自 RuntimePoolManager 查询
   */
  runtimeHealthStatus: "healthy" | "degraded" | "unavailable" | "unknown" | null
  /**
   * 该 capability 对此 workspace 的可用性。
   *
   * - "available"：已绑定 + runtime 健康 + 能力就绪，可正常调用
   * - "partial"：已绑定 + runtime 健康 + 但具体能力方法（如 memory/skill）
   *   在当前版本中未实现（底层 SDK/agent 版本不支持该工具集），
   *   调用方预期收到 NOT_SUPPORTED 状态
   * - "unavailable"：已绑定但 runtime 不可用（崩溃/超时）
   * - "unbound"：未绑定
   *
   * M5 新增 "partial" 状态，用于 hermes.memory / hermes.skill 能力键。
   */
  capabilityEffectiveStatus: "available" | "partial" | "unavailable" | "unbound"
  /**
   * 当 capabilityEffectiveStatus 为 "partial" 或 "unavailable" 时，
   * 提供人类可读的原因说明。
   *
   * M5 阶段：hermes.memory / hermes.skill 固定携带说明原因。
   */
  reason?: string
  /** 活跃租约数量（仅已绑定时有效）。 */
  activeLeaseCount: number | null
  /** 最近一次心跳时间。 */
  lastHeartbeatAt: Date | null
}

/**
 * 将一个 capability 绑定到指定的 runtime 实例。
 *
 * 本函数将绑定关系持久化到数据库 RuntimeBinding 表（M0 已定义），
 * 但绑定的 runtime 实时健康状态由 RuntimePoolManager 运行时查询获得。
 * 两者分属不同存储层：
 * - RuntimeBinding 记录（数据库）：绑定关系的持久化真相源
 * - runtime 健康状态（内存态 RuntimePoolManager）：绑定的实时有效性
 *
 * @param capabilityKey - 能力键
 * @param workspaceId - 工作区 ID
 * @param routingPolicy - 路由策略（至少包含 runtimeId 字段）
 * @param deps - 可选依赖注入（含 runtimePoolManager）
 * @returns 新创建的 RuntimeBinding 记录
 */
export async function bindRuntimeToCapability(
  capabilityKey: string,
  workspaceId: string,
  routingPolicy: RoutingPolicy,
  deps?: RegistryDeps & { runtimePoolManager?: RuntimePoolManager }
): Promise<{ bindingId: string; capabilityKey: string; workspaceId: string; runtimeId: string; createdAt: Date }> {
  const activePrisma = deps?.prisma || prisma
  const activeWriteAuditLog = deps?.writeAuditLog || writeAuditLog

  // 1. 校验 capability 存在且处于 active 状态
  const capability = await activePrisma.capabilityVersion.findFirst({
    where: {
      capabilityId: capabilityKey,
      workspaceId,
      status: { in: ["active", "deprecated"] } // deprecated 仍允许绑定（降级警告）
    }
  })
  if (!capability) {
    throw new CapabilityNotFoundError(capabilityKey)
  }

  // 2. 删除同 capability 的旧绑定（一个 capability 同时只能绑定一个 runtime）
  await activePrisma.runtimeBinding.deleteMany({
    where: { capabilityKey, workspaceId }
  })

  // 3. 写入新绑定记录
  const bindingId = `bind-${capabilityKey}-${Date.now()}`
  const created = await activePrisma.runtimeBinding.create({
    data: {
      bindingId,
      capabilityKey,
      providerVersion: capability.version,
      workspaceId,
      routingPolicy: routingPolicy as unknown as Prisma.InputJsonValue,
    }
  })

  // 4. 写入审计日志
  await activeWriteAuditLog({
    actor: "system",
    action: "capability.bound",
    targetType: "runtime-binding",
    targetId: bindingId,
    detail: `绑定了 capability ${capabilityKey} → runtime ${routingPolicy.runtimeId} (workspace: ${workspaceId})`,
    riskLevel: "low",
    workspaceId,
  })

  return {
    bindingId: created.bindingId,
    capabilityKey: created.capabilityKey,
    workspaceId: created.workspaceId,
    runtimeId: routingPolicy.runtimeId,
    createdAt: created.createdAt,
  }
}

/**
 * 判断指定 capabilityKey 是否为已知的能力缺口（M5 阶段）。
 *
 * hermes mcp serve 当前版本未暴露 memory 读写和通用 skill 执行 MCP 工具，
 * 即使 runtime 健康 + 绑定存在，这些能力在此阶段也只能返回 partial 状态。
 *
 * 当 Hermes 侧未来版本补齐这些 MCP 工具后，只需从此集合中移除对应 capabilityKey
 * 即可自动恢复为正常健康检查逻辑。
 */
function isPartialCapability(capabilityKey: string): boolean {
  const PARTIAL_CAPABILITIES = new Set([
    "hermes.memory",
    "hermes.skill",
  ])
  return PARTIAL_CAPABILITIES.has(capabilityKey)
}

/** 返回指定 partial capability 的原因说明。 */
function getPartialCapabilityReason(capabilityKey: string): string {
  if (capabilityKey === "hermes.memory") {
    return `Phase 3 D1-a 桥接器已承载精确 key 记忆读写（经 hermes.memory remote-call 可 success），pattern 检索上游暂不支持，整体维持 partial；调用方按降级协议回退 hermes.kernel.memory（Prisma MemoryService 兜底）`
  }
  if (capabilityKey === "hermes.skill") {
    return `当前 Runtime MCP 服务未暴露通用 skill 执行 MCP 工具，此能力计划在 M5b 里程碑中通过反向 MCP client 集成补齐`
  }
  return `capability ${capabilityKey} 当前不可用，原因待确认`
}

/**
 * 解析 capability 的当前绑定状态。
 *
 * 综合两个数据源：
 * 1. **Prisma RuntimeBinding 表（数据库持久化）**：绑定关系是否存在
 * 2. **RuntimePoolManager.getBindingSnapshot（内存态运行时查询）**：runtime 实时健康
 *
 * ## 跨存储层一致性说明
 *
 * 当前 M2 的 RuntimePoolManager 是内存态实现（进程重启后数据丢失），而
 * RuntimeBinding 是 Prisma 持久化记录。这意味着：
 * - 进程重启后，RuntimeBinding 记录仍在，但 RuntimePoolManager 中的租约/心跳
 *   数据全部丢失 → resolveCapabilityBinding 会返回 runtimeHealthStatus: "unknown"
 * - 这是 M2→M3 过渡期的已知限制，不是 bug。M6 阶段 RuntimePoolManager 切换
 *   Prisma 持久化后，两个数据源的一致性将由数据库事务保证。
 *
 * @param capabilityKey - 能力键
 * @param workspaceId - 工作区 ID
 * @param deps - 可选依赖注入（含 runtimePoolManager）
 * @returns 绑定解析结果
 */
export async function resolveCapabilityBinding(
  capabilityKey: string,
  workspaceId: string,
  deps?: RegistryDeps & { runtimePoolManager?: RuntimePoolManager }
): Promise<CapabilityBindingResolution> {
  const activePrisma = deps?.prisma || prisma
  const activeWriteAuditLog = deps?.writeAuditLog || writeAuditLog
  const poolManager = deps?.runtimePoolManager

  // 1. 查询数据库中的绑定记录
  const binding = await activePrisma.runtimeBinding.findFirst({
    where: { capabilityKey, workspaceId }
  })

  // 2. 未绑定：返回明确的"unbound"语义
  if (!binding) {
    return {
      capabilityKey,
      workspaceId,
      boundRuntimeId: null,
      boundAt: null,
      providerVersion: null,
      runtimeHealthStatus: null,
      capabilityEffectiveStatus: "unbound",
      reason: `capability ${capabilityKey} 尚未绑定到任何 runtime 实例`,
      activeLeaseCount: null,
      lastHeartbeatAt: null,
    }
  }

  // 3. 从 routingPolicy 中提取 runtimeId
  const policy = binding.routingPolicy as Record<string, unknown> | null
  const boundRuntimeId = (policy?.runtimeId as string) ?? null

  // 4. 查询 RuntimePoolManager 获取实时健康状态
  let snapshot: RuntimeBindingSnapshot | null = null
  if (poolManager && boundRuntimeId) {
    snapshot = await poolManager.getBindingSnapshot(workspaceId, capabilityKey)
  }

  // 5. M5：检查是否为已知能力缺口的 capability（memory / skill 在当前 hermes mcp serve 中未实现）
  if (isPartialCapability(capabilityKey)) {
    const reason = getPartialCapabilityReason(capabilityKey)
    return {
      capabilityKey,
      workspaceId,
      boundRuntimeId,
      boundAt: binding.createdAt,
      providerVersion: binding.providerVersion,
      runtimeHealthStatus: snapshot?.runtimeHealthStatus ?? "unknown",
      capabilityEffectiveStatus: "partial",
      reason,
      activeLeaseCount: snapshot?.activeLeaseCount ?? null,
      lastHeartbeatAt: snapshot?.lastHeartbeatAt ?? null,
    }
  }

  // 6. 综合判断
  let runtimeHealthStatus: "healthy" | "degraded" | "unavailable" | "unknown" = "unknown"
  let capabilityEffectiveStatus: "available" | "partial" | "unavailable" | "unbound" = "unavailable"
  let reason: string | undefined

  if (snapshot) {
    // runtime 在 RuntimePoolManager 中有记录
    runtimeHealthStatus = snapshot.runtimeHealthStatus
    if (runtimeHealthStatus === "healthy" || runtimeHealthStatus === "degraded") {
      capabilityEffectiveStatus = "available"
    } else if (runtimeHealthStatus === "unavailable") {
      capabilityEffectiveStatus = "unavailable"
      reason = `runtime ${boundRuntimeId} 不可用 (status: ${runtimeHealthStatus})`
      // 写入审计日志：runtime 不可用但绑定记录尚存
      await activeWriteAuditLog({
        actor: "system",
        action: "capability.binding.not_found",
        targetType: "runtime-binding",
        targetId: binding.bindingId,
        detail: `capability ${capabilityKey} 的绑定 runtime ${boundRuntimeId} 不可用 (status: ${runtimeHealthStatus})`,
        riskLevel: "medium",
        workspaceId,
      })
    } else {
      // unknown 状态：runtime 存在但无心跳数据
      capabilityEffectiveStatus = "unavailable"
      reason = `runtime ${boundRuntimeId} 存在但无心跳数据`
    }
  } else {
    // RuntimePoolManager 中没有此 runtime 的任何记录
    // 绑定存在但 runtime 不存在（可能已被回收但绑定未清理）
    runtimeHealthStatus = "unavailable"
    capabilityEffectiveStatus = "unavailable"
    reason = `runtime ${boundRuntimeId ?? "unknown"} 在 RuntimePoolManager 中无记录，可能已被回收`

    await activeWriteAuditLog({
      actor: "system",
      action: "capability.binding.not_found",
      targetType: "runtime-binding",
      targetId: binding.bindingId,
      detail: `capability ${capabilityKey} 的绑定记录存在但 RuntimePoolManager 查询不到 runtime ${boundRuntimeId ?? "unknown"}，可能已被回收`,
      riskLevel: "medium",
      workspaceId,
    })
  }

  return {
    capabilityKey,
    workspaceId,
    boundRuntimeId,
    boundAt: binding.createdAt,
    providerVersion: binding.providerVersion,
    runtimeHealthStatus,
    capabilityEffectiveStatus,
    reason,
    activeLeaseCount: snapshot?.activeLeaseCount ?? null,
    lastHeartbeatAt: snapshot?.lastHeartbeatAt ?? null,
  }
}

/**
 * 查找指定 workspace 中所有存在 RuntimeBinding 的 capability。
 *
 * @param workspaceId - 工作区 ID
 * @param deps - 可选依赖注入
 * @returns 绑定记录列表
 */
export async function listBoundCapabilities(
  workspaceId: string,
  deps?: RegistryDeps
): Promise<Array<{ capabilityKey: string; bindingId: string; runtimeId: string | null }>> {
  const activePrisma = deps?.prisma || prisma
  const bindings = await activePrisma.runtimeBinding.findMany({
    where: { workspaceId }
  })

  return bindings.map((b) => {
    const policy = b.routingPolicy as Record<string, unknown> | null
    return {
      capabilityKey: b.capabilityKey,
      bindingId: b.bindingId,
      runtimeId: (policy?.runtimeId as string) ?? null,
    }
  })
}

// ============================================================
// 原有函数继续
// ============================================================
export async function listCapabilities(
  workspaceId: string,
  options?: {
    capabilityType?: CapabilityType
    status?: CapabilityStatus
    healthStatus?: HealthStatus
    tags?: string[]
    page?: number
    pageSize?: number
  },
  deps?: RegistryDeps
): Promise<{ capabilities: CapabilityRegistration[]; total: number }> {
  const activePrisma = deps?.prisma || prisma
  const page = options?.page || 1
  const pageSize = options?.pageSize || 10
  const skip = (page - 1) * pageSize

  const whereClause: Prisma.CapabilityVersionWhereInput = { workspaceId }
  if (options?.capabilityType) {
    whereClause.capabilityType = options.capabilityType
  }
  if (options?.status) {
    whereClause.status = options.status
  }
  if (options?.healthStatus) {
    whereClause.healthStatus = options.healthStatus
  }

  // 标签过滤：任意一个 tag 匹配即返回。tags 存储为 JSON 字符串
  if (options?.tags && options.tags.length > 0) {
    whereClause.OR = options.tags.map(tag => ({
      tags: { contains: tag }
    }))
  }

  const [records, total] = await Promise.all([
    activePrisma.capabilityVersion.findMany({
      where: whereClause,
      orderBy: { version: 'desc' }, // 或者 createdAt
      skip,
      take: pageSize
    }),
    activePrisma.capabilityVersion.count({
      where: whereClause
    })
  ])

  const capabilities = records.map(record => ({
    capabilityId: record.capabilityId,
    capabilityType: record.capabilityType as CapabilityType,
    version: record.version,
    workspaceId: record.workspaceId,
    displayName: record.displayName,
    description: record.description,
    inputSchema: record.inputSchema as Record<string, unknown>,
    outputSchema: record.outputSchema as Record<string, unknown>,
    tags: JSON.parse(record.tags),
    status: record.status as CapabilityStatus,
    healthStatus: record.healthStatus as HealthStatus,
    successCount: record.successCount,
    failureCount: record.failureCount,
    avgLatencyMs: record.avgLatencyMs,
    lastHealthCheckAt: record.lastHealthCheckAt || undefined,
    changelog: record.changelog,
    publishedAt: record.publishedAt,
    publishedBy: record.publishedBy,
    deprecatedAt: record.deprecatedAt || undefined,
    deprecatedBy: record.deprecatedBy || undefined,
    deprecationReason: record.deprecationReason || undefined
  }))

  return {
    capabilities,
    total
  }
}

/**
 * 将某版本能力重新恢复为 active 状态
 */
export async function reactivateCapability(
  capabilityId: string,
  version: string,
  activatedBy: string,
  deps?: RegistryDeps,
  /** 2026-11-15：同一 capabilityId@version 可在多工作空间共存，需显式限定 */
  workspaceId?: string
): Promise<CapabilityRegistration> {
  const activePrisma = deps?.prisma || prisma
  const activeWriteAuditLog = deps?.writeAuditLog || writeAuditLog

  const record = await activePrisma.capabilityVersion.findFirst({
    where: {
      capabilityId,
      version,
      ...(workspaceId ? { workspaceId } : {})
    },
    orderBy: { createdAt: "asc" }
  })

  if (!record) {
    throw new CapabilityNotFoundError(capabilityId, version)
  }

  const updated = await activePrisma.capabilityVersion.update({
    where: { id: record.id },
    data: {
      status: 'active',
      deprecatedAt: null,
      deprecatedBy: null,
      deprecationReason: null
    }
  })

  await activeWriteAuditLog({
    actor: activatedBy,
    action: 'capability.reactivated',
    targetType: 'capability',
    targetId: capabilityId,
    detail: `Reactivated capability ${capabilityId}@${version}.`,
    riskLevel: 'medium',
    workspaceId: record.workspaceId
  })

  return {
    capabilityId: updated.capabilityId,
    capabilityType: updated.capabilityType as CapabilityType,
    version: updated.version,
    workspaceId: updated.workspaceId,
    displayName: updated.displayName,
    description: updated.description,
    inputSchema: updated.inputSchema as Record<string, unknown>,
    outputSchema: updated.outputSchema as Record<string, unknown>,
    tags: JSON.parse(updated.tags),
    status: updated.status as CapabilityStatus,
    healthStatus: updated.healthStatus as HealthStatus,
    successCount: updated.successCount,
    failureCount: updated.failureCount,
    avgLatencyMs: updated.avgLatencyMs,
    lastHealthCheckAt: updated.lastHealthCheckAt || undefined,
    changelog: updated.changelog,
    publishedAt: updated.publishedAt,
    publishedBy: updated.publishedBy,
    deprecatedAt: updated.deprecatedAt || undefined,
    deprecatedBy: updated.deprecatedBy || undefined,
    deprecationReason: updated.deprecationReason || undefined
  }
}


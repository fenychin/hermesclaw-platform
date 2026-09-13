/**
 * Session Migration Adapter — M4 双写过渡适配层
 *
 * ## 职责
 *
 * 本适配器是新三表（HermesCognitiveSession / OpenClawDeliverySession /
 * WorkflowSession）与旧 store（OrchestrationSession / LiveBrowserSession /
 * WorkflowRun.sessionId）之间的桥接层。
 *
 * ## 双写策略（AGENTS.md §12.2 + m0-session-migration-plan.md §3）
 *
 * - **写路径**：新代码路径同时写入新三表和旧 store。任一侧写入失败不阻塞另一侧；
 *   新表写入成功是最高优先级（因为新表是未来的真相源）。
 * - **读路径**：优先从新表读取，新表无记录时降级读旧 store（fallback 命中记录日志）。
 * - **不一致日志**：所有双写不一致的情况必须记录到 AuditLog + logger.warn。
 *
 * ## 边界约束
 *
 * - 本文件属于 apps/web 集成层，禁止 import hermes-kernel 或 openclaw-adapter
 *   的内部实现。
 * - 本文件通过 prisma v2 client 读写 DB，不直接操作前端 Zustand store。
 * - 本阶段不删除旧表字段、不修改 orchestrator.ts 的核心逻辑（只在调用点接入）。
 *
 * ## 迁移阶段
 *
 * M4：本文件上线 → 双写开始 → 回填脚本 → 一致性校验 → 切换读路径 → 旧字段废弃
 *
 * @module session-migration-adapter
 */

import { prisma } from "@/lib/prisma"
import { writeAuditLog } from "@/lib/server/audit"
import { logger } from "@/lib/logger"
import type { AuditRiskLevel } from "@/types"
import type { Prisma } from "@/generated/prisma-v3/client"
import { emitEvent } from "@orrix/agent-os/adapter"
import { EXECUTION_EVENT_VERSION } from "@orrix/agent-os/event-contracts"
import {
  validateChannelMetadataWithVersion,
  CHANNEL_METADATA_SCHEMA_VERSION,
} from "@orrix/agent-os/event-contracts"

// ============================================================
// 类型定义
// ============================================================

/** 三表中的认知会话写入参数。 */
export interface CognitiveSessionInput {
  cognitiveSessionId: string // 旧 OrchestrationSession.sessionId → 新 cognitiveSessionId
  workspaceId: string
  orchestratorAgentId?: string
  subAgentIds?: string[]
  mode?: string
  goal?: string
  inputContext?: Record<string, unknown>
  status?: string
  agentId?: string
  userId?: string
  runtimeLeaseId?: string
  memoryRefs?: string[]
  policySnapshotVersion?: string
  contextSnapshot?: Record<string, unknown>
  createdBy?: string
}

/** 三表中的投递会话写入参数。 */
export interface DeliverySessionInput {
  deliverySessionId: string // 旧 LiveBrowserSession.sessionId → 新 deliverySessionId
  workspaceId: string
  channelType?: string
  channelId?: string
  deviceId?: string
  connectorIds?: string[]
  runtimeId?: string
  leaseId?: string
  status?: string
  userId?: string
  /** 渠道特有元数据 —— 写入前必须通过 validateChannelMetadataWithVersion 校验 */
  channelMetadata?: Record<string, unknown>
  /** 写入时使用的 metadata schema 版本（默认 CHANNEL_METADATA_SCHEMA_VERSION） */
  channelMetadataSchemaVersion?: string
  workflowSessionId?: string
}

/** 三表中的工作流会话写入参数。 */
export interface WorkflowSessionInput {
  workflowSessionId: string // 新生成的业务主键
  workspaceId: string
  workflowRunId: string // WorkflowRun.runId
  cognitiveSessionId?: string
  deliverySessionIds?: string[]
  taskId?: string
  industryId?: string
  agentId?: string
  status?: string
}

// ============================================================
// 内部配置常量
// ============================================================

/** 当旧 store 写入失败时，是否继续（true = 不抛异常，仅记日志）。始终为 true。 */
const OLD_STORE_WRITE_FAILURE_NON_BLOCKING = true

/** 新表写入失败时最大重试次数。 */
const MAX_NEW_TABLE_RETRIES = 2

// ============================================================
// 双写失败计数器（子任务1 补充要求1）
//
// 观察期内每日检查此计数器是否为 0，而不是等 7 天后一次性做一致性校验。
// 计数器为内存计数（进程级），配合每日 cron /api/cron/session-dualwrite-check
// 轮询 getDualWriteFailureStats() 并写入 AuditLog。
// ============================================================

interface DualWriteFailureEntry {
  workspaceId: string
  targetType: 'orchestration_session' | 'live_browser_session' | 'workflow_run'
  targetId: string
  error: string
  occurredAt: Date
}

const dualWriteFailures: DualWriteFailureEntry[] = []

/**
 * 记录一次双写失败（仅内存，不持久化；持久化由 logInconsistency 的 AuditLog 负责）。
 */
function recordDualWriteFailure(entry: Omit<DualWriteFailureEntry, 'occurredAt'>) {
  dualWriteFailures.push({ ...entry, occurredAt: new Date() })
  // 补充要求1：额外触发 logger.warn，避免静默丢失
  logger.warn(
    `[SessionMigration][DUAL_WRITE_FAILURE] ${entry.targetType} 旧表写入失败`,
    {
      service: 'session-migration-adapter',
      workspaceId: entry.workspaceId,
      targetType: entry.targetType,
      targetId: entry.targetId,
      error: entry.error,
    }
  )
}

/**
 * 获取双写失败统计（供每日 cron 检查）。
 *
 * @param since 仅统计此时间之后的失败（默认最近 24h）
 * @returns 按 workspaceId 分组的失败计数
 */
export function getDualWriteFailureStats(since?: Date): Record<string, number> {
  const threshold = since ?? new Date(Date.now() - 24 * 60 * 60 * 1000)
  const stats: Record<string, number> = {}
  for (const entry of dualWriteFailures) {
    if (entry.occurredAt >= threshold) {
      stats[entry.workspaceId] = (stats[entry.workspaceId] ?? 0) + 1
    }
  }
  return stats
}

/**
 * 清空双写失败记录（每日 cron 检查后调用，防止内存无限增长）。
 */
export function clearDualWriteFailures() {
  dualWriteFailures.length = 0
}

// ============================================================
// 辅助：不一致日志记录
// ============================================================

async function logInconsistency(params: {
  actor: string
  action: string
  targetType: string
  targetId: string
  detail: string
  workspaceId: string
  riskLevel?: AuditRiskLevel
}) {
  logger.warn(`[SessionMigration][INCONSISTENCY] ${params.detail}`, {
    service: "session-migration-adapter",
    action: params.action,
    targetType: params.targetType,
    targetId: params.targetId,
    workspaceId: params.workspaceId,
  })

  try {
    await writeAuditLog({
      actor: params.actor,
      action: `session.migration.${params.action}`,
      targetType: params.targetType,
      targetId: params.targetId,
      detail: params.detail,
      riskLevel: params.riskLevel || "medium",
      workspaceId: params.workspaceId,
      triggeredBy: "system",
    })
  } catch {
    // 审计日志写入失败不阻断主流程
    logger.error("[SessionMigration] 审计日志写入失败", {
      service: "session-migration-adapter",
      targetId: params.targetId,
    })
  }
}

// ============================================================
// 读路径：readSessionWithFallback
// ============================================================

export interface SessionReadResult {
  source: "new_table" | "old_store_fallback"
  cognitiveSession?: Awaited<ReturnType<typeof prisma.hermesCognitiveSession.findUnique>>
  deliverySession?: Awaited<ReturnType<typeof prisma.openClawDeliverySession.findUnique>>
  workflowSession?: Awaited<ReturnType<typeof prisma.workflowSession.findUnique>>
  /** 旧 OrchestrationSession 的完整记录（fallback 时返回） */
  legacyOrchestration?: Awaited<ReturnType<typeof prisma.orchestrationSession.findUnique>>
}

/**
 * 读取认知会话：优先新表，降级旧 store。
 *
 * @param cognitiveSessionId - 认知会话 ID（同旧的 sessionId）
 * @param workspaceId - 租户隔离（必须）
 * @returns 包含 source 标记和实际数据的读取结果
 */
export async function readCognitiveSessionWithFallback(
  cognitiveSessionId: string,
  workspaceId: string,
): Promise<SessionReadResult> {
  // 1. 优先读新表
  const fromNew = await prisma.hermesCognitiveSession.findFirst({
    where: { cognitiveSessionId, workspaceId },
  })

  if (fromNew) {
    return { source: "new_table", cognitiveSession: fromNew }
  }

  // 2. 降级读旧表
  const fromLegacy = await prisma.orchestrationSession.findFirst({
    where: { sessionId: cognitiveSessionId, workspaceId },
  })

  if (fromLegacy) {
    logger.info("[SessionMigration][FALLBACK] 认知会话从旧表命中", {
      service: "session-migration-adapter",
      action: "session.migration.fallback-read",
      cognitiveSessionId,
      workspaceId,
    })

    // 异步记录 fallback 命中（供统计）
    void logInconsistency({
      actor: "system",
      action: "fallback-read.cognitive",
      targetType: "hermes_cognitive_session",
      targetId: cognitiveSessionId,
      detail: `cognitiveSessionId=${cognitiveSessionId} 从旧 OrchestrationSession 降级读取，尚未回填`,
      workspaceId,
      riskLevel: "low",
    }).catch(() => {})

    return {
      source: "old_store_fallback",
      legacyOrchestration: fromLegacy,
    }
  }

  return { source: "old_store_fallback" }
}

/**
 * 读取投递会话：优先新表，降级旧 LiveBrowserSession。
 */
export async function readDeliverySessionWithFallback(
  deliverySessionId: string,
  workspaceId: string,
): Promise<SessionReadResult> {
  // 1. 优先读新表
  const fromNew = await prisma.openClawDeliverySession.findFirst({
    where: { deliverySessionId, workspaceId },
  })

  if (fromNew) {
    return { source: "new_table", deliverySession: fromNew }
  }

  // 2. 降级读旧 LiveBrowserSession
  const fromLegacy = await prisma.liveBrowserSession.findFirst({
    where: { sessionId: deliverySessionId, workspaceId },
  })

  if (fromLegacy) {
    logger.info("[SessionMigration][FALLBACK] 投递会话从旧表命中", {
      service: "session-migration-adapter",
      deliverySessionId,
      workspaceId,
    })

    void logInconsistency({
      actor: "system",
      action: "fallback-read.delivery",
      targetType: "openclaw_delivery_session",
      targetId: deliverySessionId,
      detail: `deliverySessionId=${deliverySessionId} 从旧 LiveBrowserSession 降级读取，尚未回填`,
      workspaceId,
      riskLevel: "low",
    }).catch(() => {})

    return { source: "old_store_fallback" }
  }

  return { source: "old_store_fallback" }
}

/**
 * 读取工作流会话：优先新表查询。
 * 无旧 store fallback（WorkflowSession 是新概念，无旧表对应）。
 */
export async function readWorkflowSession(
  workflowRunId: string,
  workspaceId: string,
): Promise<SessionReadResult> {
  const fromNew = await prisma.workflowSession.findFirst({
    where: { workflowRunId, workspaceId },
  })

  if (fromNew) {
    return { source: "new_table", workflowSession: fromNew }
  }

  return { source: "old_store_fallback" }
}

// ============================================================
// 写路径：writeSessionDual（三表各自双写）
// ============================================================

/**
 * 双写认知会话：同时写入 HermesCognitiveSession（新）和 OrchestrationSession（旧）。
 *
 * **故障策略**：
 * - 新表写入优先，失败后重试 MAX_NEW_TABLE_RETRIES 次，仍失败则抛异常
 * - 旧表写入失败不阻塞返回（新表成功 = 写入成功），但记录不一致日志
 * - 旧表写入在 catch 中静默：唯一目的是保持双写窗口期内旧代码仍可读
 */
export async function writeCognitiveSessionDual(
  input: CognitiveSessionInput,
): Promise<{ cognitiveSession: Awaited<ReturnType<typeof prisma.hermesCognitiveSession.create>> }> {
  // 1. 写入新表（优先，带重试）
  let cognitiveSession: Awaited<ReturnType<typeof prisma.hermesCognitiveSession.create>> | null = null
  let lastError: unknown = null

  for (let attempt = 0; attempt <= MAX_NEW_TABLE_RETRIES; attempt++) {
    try {
      cognitiveSession = await prisma.hermesCognitiveSession.upsert({
        where: { cognitiveSessionId: input.cognitiveSessionId },
        create: {
          cognitiveSessionId: input.cognitiveSessionId,
          workspaceId: input.workspaceId,
          orchestratorAgentId: input.orchestratorAgentId,
          subAgentIds: JSON.stringify(input.subAgentIds ?? []),
          mode: input.mode,
          goal: input.goal,
          inputContext: (input.inputContext ?? {}) as Prisma.InputJsonValue,
          status: input.status ?? "initializing",
          agentId: input.agentId,
          userId: input.userId,
          runtimeLeaseId: input.runtimeLeaseId,
          memoryRefs: input.memoryRefs as Prisma.InputJsonValue,
          policySnapshotVersion: input.policySnapshotVersion,
          contextSnapshot: input.contextSnapshot as Prisma.InputJsonValue,
          createdBy: input.createdBy ?? "system",
        },
        update: {
          // 已有记录则更新状态和可覆盖字段
          status: input.status ?? "active",
          goal: input.goal,
          inputContext: (input.inputContext ?? {}) as Prisma.InputJsonValue,
          memoryRefs: input.memoryRefs as Prisma.InputJsonValue,
          policySnapshotVersion: input.policySnapshotVersion,
          contextSnapshot: input.contextSnapshot as Prisma.InputJsonValue,
        },
      })
      lastError = null
      break
    } catch (err) {
      lastError = err
      if (attempt < MAX_NEW_TABLE_RETRIES) {
        const delayMs = Math.pow(2, attempt) * 100 // 100ms, 200ms
        await new Promise((r) => setTimeout(r, delayMs))
      }
    }
  }

  if (!cognitiveSession || lastError) {
    const errMsg = lastError instanceof Error ? lastError.message : String(lastError)
    logger.error("[SessionMigration] 新表 HermesCognitiveSession 写入失败（重试耗尽）", {
      service: "session-migration-adapter",
      cognitiveSessionId: input.cognitiveSessionId,
      workspaceId: input.workspaceId,
      error: errMsg,
    })
    throw new Error(`HermesCognitiveSession 写入失败: ${errMsg}`)
  }

  // 2. 写入旧表（非阻塞）
  if (OLD_STORE_WRITE_FAILURE_NON_BLOCKING) {
    try {
      const existing = await prisma.orchestrationSession.findUnique({
        where: { sessionId: input.cognitiveSessionId },
      })

      if (existing) {
        await prisma.orchestrationSession.update({
          where: { sessionId: input.cognitiveSessionId },
          data: {
            status: mapCognitiveStatusToOrchStatus(input.status ?? "initializing"),
            goal: input.goal ?? existing.goal,
            inputContext: (input.inputContext ?? existing.inputContext) as Prisma.InputJsonValue,
          },
        })
      } else {
        // 新 session 创建到旧表（保持双写）
        await prisma.orchestrationSession.create({
          data: {
            sessionId: input.cognitiveSessionId,
            workspaceId: input.workspaceId,
            workflowRunId: "", // 旧表必填，新架构中由 WorkflowSession 管理
            orchestratorAgentId: input.orchestratorAgentId ?? "system",
            subAgentIds: JSON.stringify(input.subAgentIds ?? []),
            mode: input.mode ?? "sequential",
            status: mapCognitiveStatusToOrchStatus(input.status ?? "initializing"),
            goal: input.goal ?? "",
            inputContext: (input.inputContext ?? {}) as Prisma.InputJsonValue,
            createdBy: input.createdBy ?? "system",
          },
        })
      }
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err)
      await logInconsistency({
        actor: "system",
        action: "dual-write.cognitive.old-store-failed",
        targetType: "orchestration_session",
        targetId: input.cognitiveSessionId,
        detail: `新表 HermesCognitiveSession 写入成功，但旧表 OrchestrationSession 写入失败: ${errMsg}`,
        workspaceId: input.workspaceId,
        riskLevel: "high",
      })
      // 补充要求1：记录到双写失败计数器 + logger.warn
      recordDualWriteFailure({
        workspaceId: input.workspaceId,
        targetType: "orchestration_session",
        targetId: input.cognitiveSessionId,
        error: errMsg,
      })
    }
  }

  // 3. 发射 session.created 事件（M11.2 / Capability #2 真实 producer）
  emitSessionEvent({
    eventType: "session.created",
    sessionId: input.cognitiveSessionId,
    workspaceId: input.workspaceId,
    source: "cognitive",
    userId: input.userId,
  })

  return { cognitiveSession }
}

/**
 * 双写投递会话：同时写入 OpenClawDeliverySession（新）和 LiveBrowserSession（旧）。
 */
export async function writeDeliverySessionDual(
  input: DeliverySessionInput,
): Promise<{ deliverySession: Awaited<ReturnType<typeof prisma.openClawDeliverySession.create>> }> {
  // 0. 渠道元数据校验（写入前必须先过 Zod discriminated union）
  let validatedMetadata: unknown = undefined
  let schemaVersion: string | undefined = undefined
  if (input.channelMetadata) {
    const result = validateChannelMetadataWithVersion(
      input.channelMetadata,
      input.channelType ?? "browser",
      input.channelMetadataSchemaVersion,
    )
    validatedMetadata = result.metadata
    schemaVersion = result.schemaVersion
  }

  // 1. 写入新表（优先，带重试）
  let deliverySession: Awaited<ReturnType<typeof prisma.openClawDeliverySession.create>> | null = null
  let lastError: unknown = null

  for (let attempt = 0; attempt <= MAX_NEW_TABLE_RETRIES; attempt++) {
    try {
      deliverySession = await prisma.openClawDeliverySession.upsert({
        where: { deliverySessionId: input.deliverySessionId },
        create: {
          deliverySessionId: input.deliverySessionId,
          workspaceId: input.workspaceId,
          channelType: input.channelType ?? "browser",
          channelId: input.channelId,
          deviceId: input.deviceId,
          connectorIds: JSON.stringify(input.connectorIds ?? []),
          runtimeId: input.runtimeId,
          leaseId: input.leaseId,
          status: input.status ?? "opening",
          userId: input.userId,
          channelMetadata: validatedMetadata as Prisma.InputJsonValue,
          channelMetadataSchemaVersion: schemaVersion,
          workflowSessionId: input.workflowSessionId,
        },
        update: {
          status: input.status ?? "active",
          channelMetadata: validatedMetadata as Prisma.InputJsonValue,
          channelMetadataSchemaVersion: schemaVersion,
          runtimeId: input.runtimeId,
          leaseId: input.leaseId,
          lastHeartbeatAt: new Date(),
        },
      })
      lastError = null
      break
    } catch (err) {
      lastError = err
      if (attempt < MAX_NEW_TABLE_RETRIES) {
        const delayMs = Math.pow(2, attempt) * 100
        await new Promise((r) => setTimeout(r, delayMs))
      }
    }
  }

  if (!deliverySession || lastError) {
    const errMsg = lastError instanceof Error ? lastError.message : String(lastError)
    logger.error("[SessionMigration] 新表 OpenClawDeliverySession 写入失败（重试耗尽）", {
      service: "session-migration-adapter",
      deliverySessionId: input.deliverySessionId,
      workspaceId: input.workspaceId,
      error: errMsg,
    })
    throw new Error(`OpenClawDeliverySession 写入失败: ${errMsg}`)
  }

  // 2. 写入旧表（非阻塞）
  if (OLD_STORE_WRITE_FAILURE_NON_BLOCKING) {
    try {
      const existing = await prisma.liveBrowserSession.findUnique({
        where: { sessionId: input.deliverySessionId },
      })

      if (!existing) {
        // 注意：LiveBrowserSession 需要 profileId 必填字段，新投递会话可能没有
        // 这里只在存在的旧记录上更新，不创建新的旧记录（新渠道类型如 whatsapp 没有 LiveBrowserSession 等效表）
        const channelType = input.channelType ?? "browser"
        if (channelType === "browser" && input.channelMetadata) {
          const meta = input.channelMetadata as Record<string, unknown>
          const profileId = meta.profileId as string | undefined
          if (profileId) {
            await prisma.liveBrowserSession.create({
              data: {
                sessionId: input.deliverySessionId,
                profileId,
                workspaceId: input.workspaceId,
                userId: input.userId ?? "system",
                status: mapDeliveryStatusToLiveStatus(input.status ?? "opening"),
                startedAt: new Date(),
                expiresAt: new Date(Date.now() + 30 * 60 * 1000), // 默认 30min
              },
            })
          }
        }
      } else {
        // 2026-09-13 修复（用户实测「不停刷新 / 页面没了 / 没法登录」的一环）：
        //   这里曾无条件写入 status = mapDeliveryStatusToLiveStatus(input.status ?? "active")。
        //   但调用方（/api/browser/profiles/[id]/session）在浏览器**已经真的起来**之后
        //   才做双写，而它在 step 388 已把该行置为 "running"；双写传的却是 status:"opening"
        //   → 映射回 "starting" → **把 running 覆盖回 starting**。
        //   实测后果：2026-09-11 起所有浏览器会话在库里永远停在 "starting"（3 天无一例外），
        //   UI/服务端都以为会话没起来，用户重开面板就可能再建会话 →
        //   /session/acquire → pkill chromium → 正在用的浏览器被重启，登录过程被打断。
        //   现在改为**单调不回退**：只有映射后的状态比当前状态更靠后才写入，
        //   其余情况只更新 lastHeartbeatAt（镜像的时效性仍然保留）。
        const mirrored = mapDeliveryStatusToLiveStatus(input.status ?? "active")
        const currentRank = LIVE_STATUS_RANK[existing.status] ?? -1
        const mirroredRank = LIVE_STATUS_RANK[mirrored] ?? -1
        const mirrorData: { lastHeartbeatAt: Date; status?: string } = { lastHeartbeatAt: new Date() }
        if (mirroredRank > currentRank) {
          mirrorData.status = mirrored
        }
        await prisma.liveBrowserSession.update({
          where: { sessionId: input.deliverySessionId },
          data: mirrorData,
        })
      }
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err)
      await logInconsistency({
        actor: "system",
        action: "dual-write.delivery.old-store-failed",
        targetType: "live_browser_session",
        targetId: input.deliverySessionId,
        detail: `新表 OpenClawDeliverySession 写入成功，但旧表 LiveBrowserSession 写入失败: ${errMsg}`,
        workspaceId: input.workspaceId,
        riskLevel: "high",
      })
      // 补充要求1：记录到双写失败计数器 + logger.warn
      recordDualWriteFailure({
        workspaceId: input.workspaceId,
        targetType: "live_browser_session",
        targetId: input.deliverySessionId,
        error: errMsg,
      })
    }
  }

  // 3. 发射 session.created 事件（M11.2 / Capability #2 真实 producer）
  emitSessionEvent({
    eventType: "session.created",
    sessionId: input.deliverySessionId,
    workspaceId: input.workspaceId,
    source: "delivery",
    userId: input.userId,
  })

  return { deliverySession }
}

/**
 * 双写工作流会话：同时写入 WorkflowSession（新）和 WorkflowRun.sessionId（旧）。
 *
 * WorkflowSession 是新概念，唯一"旧"写入点是 WorkflowRun.sessionId 字段。
 */
export async function writeWorkflowSessionDual(
  input: WorkflowSessionInput,
): Promise<{ workflowSession: Awaited<ReturnType<typeof prisma.workflowSession.create>> }> {
  // 1. 写入新表（优先，带重试）
  let workflowSession: Awaited<ReturnType<typeof prisma.workflowSession.create>> | null = null
  let lastError: unknown = null

  for (let attempt = 0; attempt <= MAX_NEW_TABLE_RETRIES; attempt++) {
    try {
      workflowSession = await prisma.workflowSession.upsert({
        where: { workflowRunId: input.workflowRunId },
        create: {
          workflowSessionId: input.workflowSessionId,
          workspaceId: input.workspaceId,
          workflowRunId: input.workflowRunId,
          cognitiveSessionId: input.cognitiveSessionId,
          deliverySessionIds: JSON.stringify(input.deliverySessionIds ?? []),
          taskId: input.taskId,
          industryId: input.industryId,
          agentId: input.agentId,
          status: input.status ?? "pending",
          startedAt: input.status === "running" ? new Date() : undefined,
        },
        update: {
          status: input.status ?? "running",
          cognitiveSessionId: input.cognitiveSessionId,
          deliverySessionIds: JSON.stringify(input.deliverySessionIds ?? []),
          completedAt: input.status === "completed" || input.status === "failed" ? new Date() : undefined,
        },
      })
      lastError = null
      break
    } catch (err) {
      lastError = err
      if (attempt < MAX_NEW_TABLE_RETRIES) {
        const delayMs = Math.pow(2, attempt) * 100
        await new Promise((r) => setTimeout(r, delayMs))
      }
    }
  }

  if (!workflowSession || lastError) {
    const errMsg = lastError instanceof Error ? lastError.message : String(lastError)
    logger.error("[SessionMigration] 新表 WorkflowSession 写入失败（重试耗尽）", {
      service: "session-migration-adapter",
      workflowSessionId: input.workflowSessionId,
      workspaceId: input.workspaceId,
      error: errMsg,
    })
    throw new Error(`WorkflowSession 写入失败: ${errMsg}`)
  }

  // 2. 写入旧 WorkflowRun.sessionId（非阻塞）
  if (OLD_STORE_WRITE_FAILURE_NON_BLOCKING) {
    try {
      await prisma.workflowRun.update({
        where: { runId: input.workflowRunId },
        data: { sessionId: input.cognitiveSessionId }, // 旧字段指向 cognitiveSessionId
      })
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err)
      await logInconsistency({
        actor: "system",
        action: "dual-write.workflow.old-store-failed",
        targetType: "workflow_run",
        targetId: input.workflowRunId,
        detail: `新表 WorkflowSession 写入成功，但旧 WorkflowRun.sessionId 更新失败: ${errMsg}`,
        workspaceId: input.workspaceId,
        riskLevel: "high",
      })
      // 补充要求1：记录到双写失败计数器 + logger.warn
      recordDualWriteFailure({
        workspaceId: input.workspaceId,
        targetType: "workflow_run",
        targetId: input.workflowRunId,
        error: errMsg,
      })
    }
  }

  return { workflowSession }
}

// ============================================================
// 批量读：用于回填和校验脚本
// ============================================================

/**
 * 获取指定 workspace 下的全部旧 OrchestrationSession 记录。
 * 供回填脚本使用。
 */
export async function listLegacyOrchestrationSessions(workspaceId: string) {
  return prisma.orchestrationSession.findMany({
    where: { workspaceId },
    include: { subAgentTasks: false },
    orderBy: { createdAt: "asc" },
  })
}

/**
 * 获取指定 workspace 下的全部旧 LiveBrowserSession 记录。
 * 供回填脚本使用。
 */
export async function listLegacyLiveBrowserSessions(workspaceId: string) {
  return prisma.liveBrowserSession.findMany({
    where: { workspaceId },
    orderBy: { createdAt: "asc" },
  })
}

/**
 * 获取指定 workspace 下的全部 WorkflowRun 记录。
 * 供回填脚本使用（为每条 WorkflowRun 创建 WorkflowSession）。
 */
export async function listWorkflowRunsForBackfill(workspaceId: string) {
  return prisma.workflowRun.findMany({
    where: { workspaceId },
    orderBy: { createdAt: "asc" },
  })
}

// ============================================================
// 统计辅助
// ============================================================

/**
 * 获取双写期间的流量统计（新表 vs 旧表的记录数对比）。
 */
export async function getMigrationStats(workspaceId: string) {
  const [newCognitive, oldOrch, newDelivery, oldLive, newWorkflow, oldWorkflowRuns] =
    await Promise.all([
      prisma.hermesCognitiveSession.count({ where: { workspaceId } }),
      prisma.orchestrationSession.count({ where: { workspaceId } }),
      prisma.openClawDeliverySession.count({ where: { workspaceId } }),
      prisma.liveBrowserSession.count({ where: { workspaceId } }),
      prisma.workflowSession.count({ where: { workspaceId } }),
      prisma.workflowRun.count({ where: { workspaceId } }),
    ])

  return {
    cognitive: { newTable: newCognitive, oldTable: oldOrch, diff: newCognitive - oldOrch },
    delivery: { newTable: newDelivery, oldTable: oldLive, diff: newDelivery - oldLive },
    workflow: { newTable: newWorkflow, oldWorkflowRuns },
  }
}

// ============================================================
// 内部辅助函数
// ============================================================

/**
 * 将 HermesCognitiveSession 状态映射到旧 OrchestrationSession 状态。
 * 处理语义差异（如新表有 "paused" 但旧表没有）。
 */
function mapCognitiveStatusToOrchStatus(cognitiveStatus: string): string {
  const map: Record<string, string> = {
    initializing: "initializing",
    active: "running",
    running: "running",
    paused: "waiting-human", // 旧表无 paused，映射为 waiting-human
    completed: "completed",
    failed: "failed",
    cancelled: "cancelled",
  }
  return map[cognitiveStatus] || "initializing"
}

/**
 * 将 OpenClawDeliverySession 状态映射到旧 LiveBrowserSession 状态。
 */
function mapDeliveryStatusToLiveStatus(deliveryStatus: string): string {
  const map: Record<string, string> = {
    opening: "starting",
    active: "running",
    closing: "stopping",
    closed: "stopped",
  }
  return map[deliveryStatus] || "starting"
}

/**
 * LiveBrowserSession 生命周期顺序（越大越"靠后"）。
 *
 * 2026-09-13 新增：用于让"镜像写入"保持**单调不回退**。
 *   LiveBrowserSession.status 的真相源是浏览器会话路由（启动成功置 running、
 *   生命周期收尾置 stopping/stopped/expired/failed）。而 M4 双写只是把投递会话的
 *   状态**镜像**过来，它的 input.status 往往还是 "opening" → 映射成 "starting"。
 *   若镜子无条件写入，就会把已经 running 的行打回 starting（见下方调用点的事故说明）。
 */
const LIVE_STATUS_RANK: Record<string, number> = {
  starting: 0,
  idle: 1,
  running: 2,
  stopping: 3,
  stopped: 4,
  expired: 4,
  failed: 4,
}

// ============================================================
// Session 生命周期事件发射（M11.2 / Capability #2 真实 producer）
// ============================================================

/**
 * SessionPayloadSchema（packages/event-contracts/src/shared.ts）的真实 producer。
 *
 * - writeCognitiveSessionDual / writeDeliverySessionDual 创建成功 → emit `session.created`
 * - updateDeliverySession 在 sessions-service 内调用本函数 → emit `session.ended` / `session.expired`
 *
 * 走的是 @orrix/agent-os/adapter 的 emitEvent → localSsePublisher
 * （CLAUDE.md §3.2：apps/web 集成层可调用 openclaw-adapter 公共 API）。
 */
export function emitSessionEvent(params: {
  eventType: "session.created" | "session.resumed" | "session.ended" | "session.expired"
  sessionId: string
  workspaceId: string
  source: "cognitive" | "delivery"
  userId?: string
  expiresAt?: string
}): void {
  const { eventType, sessionId, workspaceId, source, userId, expiresAt } = params

  try {
    emitEvent({
      eventId: `evt-${crypto.randomUUID()}`,
      taskId: sessionId,
      workflowRunId: sessionId,
      runtimeId: "openclaw-runtime",
      eventType,
      status: eventType === "session.created" || eventType === "session.resumed"
        ? "started"
        : eventType === "session.ended"
          ? "completed"
          : "failed",
      timestamp: new Date().toISOString(),
      payload: {
        sessionId,
        source: source === "cognitive" ? "api" : "api", // SessionPayloadSchema.source: web/mobile/api/cron
        userId,
        expiresAt,
        // 业务诊断字段：标注此事件来自 session-migration-adapter 的双写链路
        _origin: "session-migration-adapter",
        _sessionKind: source,
      },
      version: EXECUTION_EVENT_VERSION,
    })
  } catch (err) {
    // 事件发射失败不阻塞双写主流程（事件是可观测性副产物）
    logger.warn("[SessionMigration] SessionEvent 发射失败（非阻塞）", {
      service: "session-migration-adapter",
      sessionId,
      eventType,
      error: err instanceof Error ? err.message : String(err),
    })
  }
}

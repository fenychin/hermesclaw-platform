/**
 * RuntimeIncidentMonitor —— M9 阶段 Incident 可观测性核心
 *
 * 三域归属：Hermes Kernel（Harness Runtime 治理联动）
 *
 * 负责监控 runtime 实例的异常事件，按三类事件分类生成 Incident 记录：
 *
 * 1. **自动可恢复故障**（"A 类：自动 fallback"）
 *    - 心跳超时但进程仍存活 / 进程短暂崩溃后重启
 *    - 行为：生成 Incident（severity=medium 或 high），自动 fallback provider
 *    - 不需要审批，30 秒内完成恢复
 *
 * 2. **需要人工介入的故障**（"B 类：报警等待"）
 *    - 连续多次 fallback 失败 / fallback provider 也不可用
 *    - 行为：生成 Incident（severity=critical），触发报警（webhook），
 *      不自动执行进一步的破坏性操作，等待人工决策
 *
 * 3. **涉及资源边界的 provider 切换**（"C 类：审批场景"）
 *    - 切换到成本更高的备用 provider / 跨 workspace 借用资源
 *    - 行为：生成 Incident（severity=high），创建 ApprovalCheckpoint，
 *      接入 M7 审批链路（前置任务 B 已修复真实接线）
 *
 * 设计要点：
 * - 复用 HeartbeatMonitor 检测心跳超时（M6 报告：healthCheck 只能检测进程存在，
 *   不能检测进程响应；本设计不再依赖 healthCheck，避免该盲区）
 * - 报警通道与 fallback 路由通过回调注入（保持包边界——runtime-pool 不直接
 *   调 web 服务）；具体实现由 apps/web 注入
 * - 不破坏 30 秒响应窗口：自动 fallback 路径不经过审批
 *
 * @module hermes-runtime-pool
 */

import type {
  RuntimeIncident,
  RuntimeIncidentType,
  RuntimeIncidentSeverity,
  RuntimeIncidentStatus,
} from "@hermesclaw/event-contracts"

// ============================================================
// 类型
// ============================================================

/** 事件分类常量（M9 三类事件）。 */
export const IncidentClassification = {
  /** A 类：自动可恢复故障（心跳超时/进程崩溃）→ 自动 fallback */
  AUTO_RECOVERABLE: "auto_recoverable",
  /** B 类：需要人工介入的故障（fallback 连续失败）→ 报警不自动 */
  HUMAN_INTERVENTION_REQUIRED: "human_intervention_required",
  /** C 类：资源边界的 provider 切换 → 接入审批 */
  RESOURCE_BOUNDARY: "resource_boundary",
} as const
export type IncidentClassification =
  (typeof IncidentClassification)[keyof typeof IncidentClassification]

/**
 * Incident 报警通道。
 *
 * v3.00.18.04-beta 扩展:新增 feishu/wecom/schedule_notification 三个通道,
 * 支持定时任务结果多通道分发。
 *   - feishu: 飞书 webhook(机器人)
 *   - wecom: 企业微信 webhook(机器人)
 *   - schedule_notification: 定时任务执行结果通知(由 user-cron-runner 调用)
 */
export const AlarmChannel = {
  WEBHOOK: "webhook",
  EMAIL: "email",
  FEISHU: "feishu",
  WECOM: "wecom",
  SCHEDULE_NOTIFICATION: "schedule_notification",
  NONE: "none",
} as const
export type AlarmChannel = (typeof AlarmChannel)[keyof typeof AlarmChannel]

/** Fallback 策略。 */
export const FallbackStrategy = {
  /** 重试当前 provider（适用于瞬时故障）。 */
  SAME_PROVIDER_RETRY: "same_provider_retry",
  /** 切换到备用 provider（适用于 provider 持续不可用）。 */
  SWITCH_PROVIDER: "switch_provider",
  /** 升级到人工决策（适用于 fallback 资源边界）。 */
  ESCALATE: "escalate",
} as const
export type FallbackStrategy = (typeof FallbackStrategy)[keyof typeof FallbackStrategy]

/**
 * Incident 持久化仓库接口。
 * Runtime Pool 包不直接依赖 Prisma；具体实现由 apps/web 注入。
 */
export interface IncidentRepositoryPort {
  /**
   * 创建 Incident 记录并返回 incidentId。
   * @throws 当持久化失败时抛出
   */
  createIncident(input: CreateIncidentInput): Promise<{ incidentId: string }>

  /**
   * 更新 Incident（status、fallback 切换结果、解决信息等）。
   */
  updateIncident(
    incidentId: string,
    patch: UpdateIncidentInput,
  ): Promise<void>

  /**
   * 列出 workspace 的 incident（用于调试与前端展示）。
   */
  listIncidents(filter: {
    workspaceId?: string
    status?: RuntimeIncidentStatus
    severity?: RuntimeIncidentSeverity
    sinceMs?: number
    limit?: number
  }): Promise<RuntimeIncident[]>
}

/** 创建 Incident 输入。 */
export interface CreateIncidentInput {
  workspaceId: string
  runtimeId: string
  type: RuntimeIncidentType
  severity: RuntimeIncidentSeverity
  reason: string
  relatedLeaseId?: string
  relatedCheckpointId?: string
}

/** 更新 Incident 输入。 */
export interface UpdateIncidentInput {
  status?: RuntimeIncidentStatus
  alarmChannel?: AlarmChannel
  alarmSentAt?: Date
  fallbackStrategy?: FallbackStrategy
  fallbackProviderId?: string
  switchResult?: Record<string, unknown>
  resolvedBy?: string
  resolution?: string
  resolvedAt?: Date
}

/**
 * Fallback 决策输入。
 */
export interface FallbackDecisionInput {
  /** 当前主 provider ID（不可用）。 */
  primaryProviderId: string
  /** 候选 provider 列表（含成本与 capability 信息）。 */
  candidates: Array<{
    providerId: string
    costMultiplier: number // 1.0 = 同成本；>1 表示更高成本
    sameWorkspace: boolean // false 表示跨 workspace 借用资源
    available: boolean
  }>
  /** 当前 incident 严重度。 */
  severity: RuntimeIncidentSeverity
  /** 当前已经连续 fallback 失败次数。 */
  consecutiveFallbackFailures: number
}

/**
 * Fallback 决策结果。
 */
export interface FallbackDecision {
  /** 事件分类。 */
  classification: IncidentClassification
  /** Fallback 策略。 */
  strategy: FallbackStrategy
  /** 选中的 provider（switch_provider 场景）。 */
  providerId?: string
  /** 决策原因（业务语言，可作为 Incident.reason）。 */
  reason: string
}

/**
 * 报警回调端口。
 */
export interface AlarmDispatcherPort {
  /**
   * 发送报警通知。
   * @returns 实际投递是否成功（失败也不阻塞 Incident 流程）
   */
  dispatch(input: {
    workspaceId: string
    severity: RuntimeIncidentSeverity
    channel: AlarmChannel
    title: string
    body: string
    incidentId: string
  }): Promise<{ delivered: boolean; error?: string }>
}

// ============================================================
// 实现
// ============================================================

/**
 * 默认 Fallback 路由决策器。
 *
 * 决策规则（与 CLAUDE.md / M9 任务清单一致）：
 * 1. 候选 provider 都不可用 → 升级（classification=B, strategy=escalate）
 * 2. 候选 provider 全部 sameWorkspace 但有可用 → 切换（classification=A, strategy=switch_provider）
 * 3. 候选 provider 包含 crossWorkspace 或成本倍数 > 1.5 → 审批（classification=C, strategy=switch_provider）
 * 4. 候选 provider 全部 costMultiplier <= 1.0 → 切换（classification=A, strategy=switch_provider）
 * 5. consecutiveFallbackFailures >= 3 → 升级（classification=B, strategy=escalate）
 */
export function decideFallback(input: FallbackDecisionInput): FallbackDecision {
  const available = input.candidates.filter((c) => c.available)
  if (available.length === 0) {
    return {
      classification: IncidentClassification.HUMAN_INTERVENTION_REQUIRED,
      strategy: FallbackStrategy.ESCALATE,
      reason: "所有候选 provider 不可用，需人工决策",
    }
  }

  if (input.consecutiveFallbackFailures >= 3) {
    return {
      classification: IncidentClassification.HUMAN_INTERVENTION_REQUIRED,
      strategy: FallbackStrategy.ESCALATE,
      reason: `连续 ${input.consecutiveFallbackFailures} 次 fallback 失败，需人工介入`,
    }
  }

  // 优先选择同 workspace 的最低成本 provider
  const sortedByCost = [...available].sort((a, b) => a.costMultiplier - b.costMultiplier)
  const preferred = sortedByCost.find((c) => c.sameWorkspace) ?? sortedByCost[0]

  // 跨 workspace 或高成本 → 资源边界场景，需审批
  if (!preferred.sameWorkspace || preferred.costMultiplier > 1.5) {
    return {
      classification: IncidentClassification.RESOURCE_BOUNDARY,
      strategy: FallbackStrategy.SWITCH_PROVIDER,
      providerId: preferred.providerId,
      reason: `切换到 ${
        preferred.sameWorkspace ? "高成本" : "跨 workspace"
      } provider (cost=${preferred.costMultiplier}x)，需审批`,
    }
  }

  // 同 workspace 且成本可接受 → 自动可恢复
  return {
    classification: IncidentClassification.AUTO_RECOVERABLE,
    strategy: FallbackStrategy.SWITCH_PROVIDER,
    providerId: preferred.providerId,
    reason: `切换到备用 provider ${preferred.providerId} (cost=${preferred.costMultiplier}x)`,
  }
}

/**
 * 默认报警决策器。
 *
 * 规则：
 * - critical: webhook（最强）
 * - high: webhook
 * - medium: 不报警（仅记录）
 * - low: 不报警
 */
export function decideAlarm(
  severity: RuntimeIncidentSeverity,
): { shouldAlarm: boolean; channel: AlarmChannel } {
  switch (severity) {
    case "critical":
    case "high":
      return { shouldAlarm: true, channel: AlarmChannel.WEBHOOK }
    case "medium":
    case "low":
    default:
      return { shouldAlarm: false, channel: AlarmChannel.NONE }
  }
}

/**
 * RuntimeIncidentMonitor —— Incident 监控器主类。
 *
 * 协调 heartbeat 检查、分类决策、报警触发与 fallback 路由。
 *
 * 调用方（RuntimePoolManager 或独立 scheduler）周期性调用 scan()，
 * monitor 检测超时并按上述三类分类生成 Incident 记录。
 */
export class RuntimeIncidentMonitor {
  private readonly repo: IncidentRepositoryPort
  private readonly alarm: AlarmDispatcherPort

  /** 当前累计的连续 fallback 失败次数（runtimeId → count）。 */
  private readonly consecutiveFailures = new Map<string, number>()

  /** 已生成的 incidentId（去重：同一 runtime 在短时间内不重复开 incident）。 */
  private readonly openIncidentsByRuntime = new Map<string, string>()

  /** Incident 重新开启冷却时间（默认 60 秒）。 */
  private readonly reopenCooldownMs: number

  /** 上次 incident 时间戳（runtimeId → ms epoch）。 */
  private readonly lastIncidentAt = new Map<string, number>()

  constructor(opts: {
    repo: IncidentRepositoryPort
    alarm: AlarmDispatcherPort
    reopenCooldownMs?: number
  }) {
    this.repo = opts.repo
    this.alarm = opts.alarm
    this.reopenCooldownMs = opts.reopenCooldownMs ?? 60_000
  }

  /**
   * 扫描一个 runtime 的心跳状态，必要时生成 Incident。
   *
   * @returns 若生成了新 Incident 则返回 incidentId，否则返回 null
   */
  async scanRuntime(input: {
    runtimeId: string
    workspaceId: string
    lastHeartbeatAt: Date | null
    /** 当前是否被认定为"进程不可用"（外部探测信号）。 */
    processAlive: boolean
    /** 已连续心跳超时次数（外部累计）。 */
    consecutiveTimeouts: number
    /** 候选 fallback providers。 */
    candidates: FallbackDecisionInput["candidates"]
  }): Promise<{
    incidentId: string | null
    classification: IncidentClassification
    decision: FallbackDecision
  }> {
    const now = Date.now()
    const elapsedSinceLastHeartbeat = input.lastHeartbeatAt
      ? now - input.lastHeartbeatAt.getTime()
      : Infinity

    // 判定条件：心跳超时（>=30s）或进程不可用
    const isHeartbeatTimeout = elapsedSinceLastHeartbeat >= 30_000
    const isProcessCrash = !input.processAlive

    if (!isHeartbeatTimeout && !isProcessCrash) {
      return {
        incidentId: null,
        classification: IncidentClassification.AUTO_RECOVERABLE,
        decision: {
          classification: IncidentClassification.AUTO_RECOVERABLE,
          strategy: FallbackStrategy.SAME_PROVIDER_RETRY,
          reason: "无异常",
        },
      }
    }

    // 冷却期内不重复开 incident
    const lastAt = this.lastIncidentAt.get(input.runtimeId) ?? 0
    if (now - lastAt < this.reopenCooldownMs) {
      const existingId = this.openIncidentsByRuntime.get(input.runtimeId)
      return {
        incidentId: existingId ?? null,
        classification: IncidentClassification.AUTO_RECOVERABLE,
        decision: {
          classification: IncidentClassification.AUTO_RECOVERABLE,
          strategy: FallbackStrategy.SAME_PROVIDER_RETRY,
          reason: "冷却期内，复用已开 incident",
        },
      }
    }

    // 决定 severity
    const severity: RuntimeIncidentSeverity = isProcessCrash ? "critical" : "high"
    const type: RuntimeIncidentType = isProcessCrash ? "process_crash" : "heartbeat_timeout"
    const reason = isProcessCrash
      ? `Runtime ${input.runtimeId} 进程崩溃（连续 ${input.consecutiveTimeouts} 次心跳缺失）`
      : `Runtime ${input.runtimeId} 心跳超时 ${elapsedSinceLastHeartbeat}ms`

    // 1. 创建 incident
    const { incidentId } = await this.repo.createIncident({
      workspaceId: input.workspaceId,
      runtimeId: input.runtimeId,
      type,
      severity,
      reason,
    })

    this.openIncidentsByRuntime.set(input.runtimeId, incidentId)
    this.lastIncidentAt.set(input.runtimeId, now)

    // 2. 决策 fallback 路由
    const decision = decideFallback({
      primaryProviderId: "primary",
      candidates: input.candidates,
      severity,
      consecutiveFallbackFailures: input.consecutiveTimeouts,
    })

    // 3. 报警（按 severity）
    const alarmDecision = decideAlarm(severity)
    if (alarmDecision.shouldAlarm) {
      const dispatchResult = await this.alarm.dispatch({
        workspaceId: input.workspaceId,
        severity,
        channel: alarmDecision.channel,
        title: `Runtime Incident: ${reason}`,
        body: `incidentId=${incidentId}, runtimeId=${input.runtimeId}, classification=${decision.classification}`,
        incidentId,
      })
      await this.repo.updateIncident(incidentId, {
        alarmChannel: dispatchResult.delivered ? alarmDecision.channel : AlarmChannel.NONE,
        alarmSentAt: dispatchResult.delivered ? new Date() : undefined,
      })
    }

    // 4. 记录 fallback 决策
    await this.repo.updateIncident(incidentId, {
      fallbackStrategy: decision.strategy,
      fallbackProviderId: decision.providerId,
    })

    return { incidentId, classification: decision.classification, decision }
  }

  /**
   * 报告 fallback 切换结果（供调用方在执行完切换后调用）。
   */
  async reportFallbackResult(
    runtimeId: string,
    incidentId: string,
    result: { success: boolean; newProviderId?: string; error?: string },
  ): Promise<void> {
    await this.repo.updateIncident(incidentId, {
      switchResult: result as Record<string, unknown>,
      status: result.success ? "auto_resolved" : "escalated",
      resolvedBy: result.success ? "runtime" : "system",
      resolvedAt: new Date(),
      resolution: result.success
        ? `Fallback switched to ${result.newProviderId}`
        : `Fallback failed: ${result.error}`,
    })
    if (result.success) {
      this.consecutiveFailures.set(runtimeId, 0)
      this.openIncidentsByRuntime.delete(runtimeId)
    } else {
      this.consecutiveFailures.set(
        runtimeId,
        (this.consecutiveFailures.get(runtimeId) ?? 0) + 1,
      )
    }
  }

  /**
   * 列出当前 monitor 缓存的 open incident（测试用）。
   */
  listOpenIncidents(): Array<{ runtimeId: string; incidentId: string }> {
    return Array.from(this.openIncidentsByRuntime.entries()).map(([runtimeId, incidentId]) => ({
      runtimeId,
      incidentId,
    }))
  }
}
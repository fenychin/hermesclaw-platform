/**
 * Mock 心跳发射器（M11 阶段 — §L.3.3 修复）
 *
 * ⚠️ P2-2 修复：此模块为 demo 模式，仅应在非生产环境使用。
 *    生产环境调用方应检查 NODE_ENV 后再引入。
 *    P0-9 已在 /api/runtime/leases 响应中标注 heartbeatMode:"demo"。
 *
 * 职责：
 * - 每个活跃 Runtime 实例每 5 秒写入一行 RuntimeHeartbeat（满足 §3.6 心跳可观测）
 * - 同步更新 RuntimeInstance.lastHeartbeatAt
 * - emit `runtime.heartbeat` RuntimeEvent（SSE 推送给 Runtime 页面订阅者）
 * - 状态在 healthy / degraded / blocked 间随机波动（90% / 8% / 2%），让动效真实
 *
 * 治理对齐（AGENTS.md）：
 * - §3.4：每次写操作返回 receipt（runtimeHeartbeat.id 即为 receipt，由 Prisma 隐式提供）
 * - §3.6：runtime.heartbeat 事件推入 AuditLog（通过 emitRuntimeEvent + 未来 §L.3.7 串联）
 * - §3.5 推理透明化 Fail-safe 原则：emitter 异常仅 console.error，不抛出
 * - §9.5：dev-only 模块必须强制 NODE_ENV 门禁
 *
 * 范围限制（避免与 §L.3.7 审计串联重叠）：
 * - MVP 阶段直接 emit RuntimeEvent，由前端 SSE 通道消费
 * - 审计串联（writeAuditLog 注入 auditLogWriter）由后续 P1 工作完成
 *
 * P1-W1 修复（2026-07-25）：
 * - 2.1 生产硬断言：模块顶层加 NODE_ENV=production 守卫，防止误加载
 * - 3.3 ExecutionEvent：emitHeartbeat 内补 prisma.executionEvent.create，与 lease 事件对齐
 *
 * @module apps/web
 */

import { prisma } from "@/lib/prisma"
import { logger } from "@/lib/logger"
import { emitRuntimeEvent } from "./runtime-events-emitter"
import { collectProcessMetrics, deriveStatusFromMetrics } from "./process-metrics" // K-10+K-11 修复（用户批 K10-A + B1）：补缺失的 process-metrics 全部 imports

// P1-2.1 + P3-L2 修复：生产环境保护
// 调用方（leases/route.ts、disconnect/route.ts、terminate/route.ts）已在调用点做 NODE_ENV 门禁，
// 此处为防御性二次保护：即使调用方漏检，模块加载时也不会让整个 route chunk 崩溃。
// —— 旧实现用顶层 throw，会导致 import 此模块的任何 chunk 加载失败（连带崩溃）；
//   现改为标记位 + no-op export：生产环境下所有 export 函数静默 no-op，
//   并在首次调用时 logger.error 提示，既保护生产又不破坏模块图。
const IS_PRODUCTION = process.env.NODE_ENV === "production"
let productionWarningLogged = false

function warnProductionAndNoop(label: string): void {
  if (IS_PRODUCTION && !productionWarningLogged) {
    productionWarningLogged = true
    logger.error(
      "[mock-heartbeat-emitter] 此模块为 dev-only，禁止在生产环境调用。" +
      `调用方: ${label}。请检查调用方是否漏了 NODE_ENV 门禁，或改用真实心跳采集器。`,
    )
  }
}

// ============================================================
// 顶层常量（禁止函数内硬编码）
// ============================================================

/** 心跳发射间隔（毫秒）。M11 演示数据，与 §3.6 实际部署的 30s 阈值兼容。 */
const HEARTBEAT_INTERVAL_MS = 5_000

/** 状态分布（保证 healthy 主导，体现"健康 Mock"语义）。 */
const STATUS_PROBABILITY = {
  healthy: 0.9,
  degraded: 0.08,
  blocked: 0.02,
} as const

// ============================================================
// 单例状态
// ============================================================

/** runtimeId → setInterval handle 映射（单例，进程级）。 */
const emitters = new Map<string, NodeJS.Timeout>()

/** 模块启动时间（用于计算 uptime）。 */
const moduleStartTime = Date.now()

// ============================================================
// 状态采样（确定性 + 随机扰动）
// ============================================================

/** 根据概率分布采样当前 heartbeat status。 */
function sampleStatus(): "healthy" | "degraded" | "blocked" {
  const r = Math.random()
  if (r < STATUS_PROBABILITY.blocked) return "blocked"
  if (r < STATUS_PROBABILITY.blocked + STATUS_PROBABILITY.degraded) return "degraded"
  return "healthy"
}

/** 生成 CPU/MEM/queue 指标（真实进程采集 — 步骤 2 升级）。
 *  旧 mock 分布（90/8/2）已被 process-metrics.ts 替换；
 *  保留此函数以兼容未来 dev 环境强制 mock 模式。 */
function sampleMetricsSync() {
  return {
    cpuPct: Math.round((20 + Math.random() * 30) * 10) / 10, // 20% - 50%
    memoryMb: Math.round(256 + Math.random() * 512), // 256 - 768 MB
    queueDepth: Math.floor(Math.random() * 5), // 0 - 4
  }
}

// ============================================================
// 公开 API
// ============================================================

/**
 * 启动指定 runtime 的心跳发射器。
 *
 * 幂等保护：若已存在 emitter，stop 后再 start，避免重复。
 *
 * @param runtimeId - Runtime 实例 ID
 * @param workspaceId - 所属 workspace
 */
export function startMockHeartbeatEmitter(
  runtimeId: string,
  workspaceId: string,
): void {
  // P3-L2 守卫：生产环境静默 no-op（不破坏模块图，但首调时告警一次）
  if (IS_PRODUCTION) {
    warnProductionAndNoop("startMockHeartbeatEmitter")
    return
  }
  // 幂等：若已有 emitter，先 stop
  if (emitters.has(runtimeId)) {
    stopMockHeartbeatEmitter(runtimeId)
  }

  /** 立即推一帧（满足"创建后立刻看到心跳"）。 */
  void emitHeartbeatSample(runtimeId, workspaceId)

  const handle = setInterval(() => {
    void emitHeartbeatSample(runtimeId, workspaceId)
  }, HEARTBEAT_INTERVAL_MS)

  emitters.set(runtimeId, handle)
  logger.info("[mock-heartbeat] 启动 emitter", {
    runtimeId,
    workspaceId,
    intervalMs: HEARTBEAT_INTERVAL_MS,
    totalEmitters: emitters.size,
  })
}

/**
 * 停止指定 runtime 的心跳发射器。
 */
export function stopMockHeartbeatEmitter(runtimeId: string): void {
  // P3-L2 守卫：生产环境静默 no-op
  if (IS_PRODUCTION) {
    warnProductionAndNoop("stopMockHeartbeatEmitter")
    return
  }
  const handle = emitters.get(runtimeId)
  if (handle) {
    clearInterval(handle)
    emitters.delete(runtimeId)
    logger.info("[mock-heartbeat] 停止 emitter", {
      runtimeId,
      totalEmitters: emitters.size,
    })
  }
}

/**
 * 停止所有 emitter（用于 graceful shutdown / 测试清理）。
 */
export function stopAllMockHeartbeatEmitters(): void {
  // P3-L2 守卫：生产环境静默 no-op
  if (IS_PRODUCTION) {
    warnProductionAndNoop("stopAllMockHeartbeatEmitters")
    return
  }
  for (const [runtimeId, handle] of emitters) {
    clearInterval(handle)
    logger.info("[mock-heartbeat] shutdown emitter", { runtimeId })
  }
  emitters.clear()
}

/** 获取当前 emitter 数量（用于调试与健康检查）。 */
export function getActiveEmitterCount(): number {
  return emitters.size
}

// ============================================================
// 内部：实际心跳写库 + 事件发射
// ============================================================

/**
 * 写一行 RuntimeHeartbeat + 同步 RuntimeInstance.lastHeartbeatAt + emit RuntimeEvent。
 *
 * Fail-safe：所有异常仅 console.error，不抛出（防止破坏定时器循环）。
 *
 * 2026-09-08 蓝端修复：更名为 emitHeartbeatSample 并导出 —— 本函数已在
 * K-10+K-11 升级中改用 process-metrics 真实进程采集（非 mock 随机数），
 * 生产环境 runtime-heartbeat-emitter 复用同一采样逻辑，保证 dev/prod 心跳语义一致。
 */
export async function emitHeartbeatSample(
  runtimeId: string,
  workspaceId: string,
): Promise<void> {
  try {
    // 步骤 2 升级：使用真实进程指标（替换旧 mock 随机采样）
    const realMetrics = await collectProcessMetrics()
    const status = deriveStatusFromMetrics(realMetrics)
    const recordedAt = new Date()
    const heartbeatId = `hb-${runtimeId}-${recordedAt.getTime()}`

    // 1. 写 RuntimeHeartbeat 表
    await prisma.runtimeHeartbeat.create({
      data: {
        heartbeatId,
        runtimeId,
        workspaceId,
        cpuPct: realMetrics.cpuPct,
        memoryMb: realMetrics.memoryMb,
        fdCount: realMetrics.fdCount,
        queueDepth: realMetrics.queueDepth,
        status,
        recordedAt,
      },
    })

    // 2. 同步更新 RuntimeInstance.lastHeartbeatAt + status
    await prisma.runtimeInstance.updateMany({
      where: { runtimeId },
      data: {
        lastHeartbeatAt: recordedAt,
        status: status === "healthy" ? "healthy" : status === "blocked" ? "dead" : "degraded",
      },
    })

    // 3. emit RuntimeEvent（推送给 SSE 订阅者）
    emitRuntimeEvent({
      eventId: `evt-${heartbeatId}`,
      eventType: "runtime.heartbeat",
      runtimeId,
      workspaceId,
      payload: {
        status,
        cpuPct: realMetrics.cpuPct,
        memoryMb: realMetrics.memoryMb,
        heapUsedMb: realMetrics.heapUsedMb,
        fdCount: realMetrics.fdCount,
        queueDepth: realMetrics.queueDepth,
        uptimeSec: realMetrics.uptimeSec,
        recordedAt: recordedAt.toISOString(),
        source: "process-metrics", // 标识真实采集，前端可展示
      },
      timestamp: recordedAt.toISOString(),
      version: "1.0",
    })

    // P1-3.3 修复：补写 ExecutionEvent（runtime.heartbeat 落库）
    // 此前仅通过 emitRuntimeEvent 推 SSE，未落库，构成"假事件"
    // AGENTS.md §3.6 要求 runtime.heartbeat 事件必须落入 AuditLog/ExecutionEvent
    try {
      await prisma.executionEvent.create({
        data: {
          eventId: `evt_heartbeat_${heartbeatId}_${Date.now()}`,
          taskId: `heartbeat-${runtimeId}`,
          workflowRunId: `runtime-heartbeat-${workspaceId}`,
          runtimeId,
          eventType: "runtime.heartbeat",
          status: status === "blocked" ? "failed" : "completed",
          timestamp: recordedAt,
          payload: {
            heartbeatId,
            status,
            cpuPct: realMetrics.cpuPct,
            memoryMb: realMetrics.memoryMb,
            fdCount: realMetrics.fdCount,
            queueDepth: realMetrics.queueDepth,
            source: "process-metrics",
          },
          version: "1.0",
          workspaceId,
        },
      })
    } catch (eventErr) {
      // Fail-safe：ExecutionEvent 写入失败不阻断心跳循环
      logger.error("[mock-heartbeat] Failed to write ExecutionEvent", {
        action: "heartbeat.execution_event.write_failed",
        runtimeId,
        heartbeatId,
        errorMessage: eventErr instanceof Error ? eventErr.message : String(eventErr),
      })
    }
  } catch (err) {
    // Fail-safe：定时器循环必须继续
    logger.error("[mock-heartbeat] emitHeartbeat 异常", {
      runtimeId,
      error: err instanceof Error ? err.message : String(err),
    })
  }
}

/**
 * 发射 lease 状态变更事件（被 API 路由直接调用）。
 *
 * 不写心跳表，仅用于通知前端列表增删。
 */
export function emitLeaseEvent(
  eventType: "runtime.lease.granted" | "runtime.lease.reclaimed",
  runtimeId: string,
  workspaceId: string,
  payload: Record<string, unknown>,
): void {
  try {
    emitRuntimeEvent({
      eventId: `evt-${eventType}-${runtimeId}-${Date.now()}`,
      eventType,
      runtimeId,
      workspaceId,
      payload,
      timestamp: new Date().toISOString(),
      version: "1.0",
    })
  } catch (err) {
    logger.error("[mock-heartbeat] emitLeaseEvent 异常", {
      runtimeId,
      eventType,
      error: err instanceof Error ? err.message : String(err),
    })
  }
}

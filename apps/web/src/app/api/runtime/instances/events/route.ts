/**
 * M11 API: Runtime 实例状态 SSE 推送（§L.3.3 修复 — 真实 SSE 推送）
 *
 * 替代 `useRuntimeInstances` 的 10s 轮询，改为 EventSource 实时订阅。
 *
 * 数据流：
 * - 前端 EventSource → 本路由 (SSE 订阅) → subscribeRuntimeEvents 注册
 * - mock-heartbeat-emitter 写库 + emitRuntimeEvent → 广播至所有订阅者
 * - 客户端 useRuntimeInstancesSSE 收到事件 → 更新本地 state
 *
 * 首屏策略（避免「订阅 5s 内空白」）：
 * - 路由启动时立即推一帧 `runtime.snapshot` 事件（含所有 active leases 当前最新状态）
 * - 之后由 mock-heartbeat-emitter 推送 runtime.heartbeat
 * - 客户端收到 snapshot 后立即渲染，收到 heartbeat 后增量更新
 *
 * 治理对齐（AGENTS.md）：
 * - §3.1 必备字段：runtimeId / workspaceId / eventType / timestamp / version
 * - §3.6 第一条：Runtime Pool 通道与 ExecutionEvent 通道独立
 * - 速率限制：每 IP 每分钟 60 次连接（dev 环境）/ 15 次（prod），与现有 SSE 路由对齐
 *
 * @module apps/web
 */

import { NextRequest } from "next/server"
import { prisma } from "@/lib/prisma"
import { auth } from "@/lib/auth"
import { logger } from "@/lib/logger"
import { rateLimit } from "@/lib/rate-limit"
import {
  subscribeRuntimeEvents,
  unsubscribeRuntimeEvents,
} from "@/lib/server/runtime/runtime-events-emitter"
import type { RuntimeEvent } from "@/lib/server/runtime/runtime-events-emitter"

/** SSE 协议心跳（保活）。每 30s 推一帧。 */
const KEEPALIVE_INTERVAL_MS = 30_000
/** 事件版本。 */
const EVENT_VERSION = "1.0"

export async function GET(req: NextRequest): Promise<Response> {
  // 1. 鉴权
  const session = await auth()
  if (!session?.user) {
    return new Response(JSON.stringify({ error: "Unauthorized" }), {
      status: 401,
      headers: { "Content-Type": "application/json" },
    })
  }

  // 2. 速率限制（与 /api/openclaw/events 对齐）
  const ip = req.headers.get("x-forwarded-for") || "unknown"
  const limit = process.env.NODE_ENV === "development" ? 60 : 15
  if (!rateLimit(ip, limit, 60_000)) {
    return new Response(JSON.stringify({ error: "SSE 连接过于频繁" }), {
      status: 429,
      headers: { "Content-Type": "application/json" },
    })
  }

  // 3. 解析 workspaceId
  const { searchParams } = new URL(req.url)
  const workspaceId = searchParams.get("workspaceId") ?? "default"

  // 4. 注册 SSE controller
  const connectionId = crypto.randomUUID()
  const encoder = new TextEncoder()
  let keepaliveTimer: ReturnType<typeof setInterval> | null = null

  const stream = new ReadableStream({
    async start(controller) {
      // 4a. 订阅 runtime 事件
      subscribeRuntimeEvents(connectionId, controller, { workspaceId })

      // 4b. 推首帧：当前所有 active leases 快照（满足"订阅即看到"）
      try {
        const snapshot = await buildSnapshotEvent(workspaceId)
        if (snapshot) {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(snapshot)}\n\n`))
        }
      } catch (err) {
        logger.error("[SSE /api/runtime/instances/events] snapshot 失败", {
          workspaceId,
          error: err instanceof Error ? err.message : String(err),
        })
      }

      // 4c. SSE 协议层 keepalive（避免代理切断）
      controller.enqueue(encoder.encode(`:ok ${connectionId}\n\n`))
      keepaliveTimer = setInterval(() => {
        try {
          controller.enqueue(encoder.encode(`:keepalive ${Date.now()}\n\n`))
        } catch {
          // controller 已关闭，下次 cancel 触发清理
        }
      }, KEEPALIVE_INTERVAL_MS)
    },
    cancel() {
      if (keepaliveTimer) {
        clearInterval(keepaliveTimer)
        keepaliveTimer = null
      }
      unsubscribeRuntimeEvents(connectionId)
      logger.info("[SSE /api/runtime/instances/events] 连接关闭", { connectionId })
    },
  })

  return new Response(stream, {
    status: 200,
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  })
}

/**
 * 构建首屏 snapshot 事件：聚合 workspace 内所有 active leases + 最新 heartbeat。
 */
async function buildSnapshotEvent(workspaceId: string): Promise<RuntimeEvent | null> {
  const activeLeases = await prisma.runtimeLease.findMany({
    where: { workspaceId, status: "granted" },
  })
  if (activeLeases.length === 0) return null

  const runtimeIds = Array.from(new Set(activeLeases.map((l) => l.runtimeId)))
  const heartbeats = await prisma.runtimeHeartbeat.findMany({
    where: { runtimeId: { in: runtimeIds } },
    orderBy: { recordedAt: "desc" },
  })
  const hbMap = new Map<string, (typeof heartbeats)[number]>()
  for (const h of heartbeats) {
    if (!hbMap.has(h.runtimeId)) hbMap.set(h.runtimeId, h)
  }

  return {
    eventId: `snapshot-${workspaceId}-${Date.now()}`,
    eventType: "runtime.lease.granted", // 复用事件类型，前端按 payload.kind 区分
    runtimeId: runtimeIds[0] ?? "snapshot",
    workspaceId,
    payload: {
      kind: "snapshot",
      leases: activeLeases.map((lease) => {
        const hb = hbMap.get(lease.runtimeId)
        return {
          leaseId: lease.leaseId,
          runtimeId: lease.runtimeId,
          workspaceId: lease.workspaceId,
          capabilityKey: lease.capabilityKey,
          leaseMode: lease.leaseMode,
          grantedAt: lease.grantedAt.toISOString(),
          expiresAt: lease.expiresAt.toISOString(),
          status: lease.status,
          lastHeartbeatAt: hb?.recordedAt?.toISOString() ?? null,
          cpuPct: hb?.cpuPct ?? null,
          memoryMb: hb?.memoryMb ?? null,
          queueDepth: hb?.queueDepth ?? null,
          runtimeStatus: hb?.status ?? "unknown",
        }
      }),
    },
    timestamp: new Date().toISOString(),
    version: EVENT_VERSION,
  }
}

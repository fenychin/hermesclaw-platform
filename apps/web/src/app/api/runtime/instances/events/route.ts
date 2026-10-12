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
import { logger } from "@/lib/logger"
import { rateLimit } from "@/lib/rate-limit"
import { buildWorkspaceContext } from "@/lib/workspace"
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
  // 1. 鉴权 + workspace 上下文（统一走 buildWorkspaceContext）
  //    P0-H1 修复（2026-07-30）：此前仅校验登录态，且信任 query.workspaceId，
  //    导致任何已登录用户传 ?workspaceId=ws-other-tenant 即可订阅他人 workspace 的实时事件。
  //    现统一改为：workspaceId 必须来自 ctx（经 RBAC + 成员关系校验），并显式校验
  //    query.workspaceId（若提供）必须与 ctx.workspaceId 一致，否则拒绝。
  const ctx = await buildWorkspaceContext(req)
  if (!ctx.userId || ctx.userId === "anonymous") {
    return new Response(JSON.stringify({ error: "Unauthorized" }), {
      status: 401,
      headers: { "Content-Type": "application/json" },
    })
  }

  // 2. 速率限制（与 /api/openclaw/events 对齐）
  // P0-M3 修复（2026-07-30）：已登录用户以 userId 为主限流 key，
  //   —— 旧实现按 IP 限流，多用户共享 NAT（公司/校园出口）会互相挤占额度；
  //   —— 且 401 未登录流量可在限流前返回，被未认证流量打满 60 次/分钟额度。
  //   现以 userId 为主 key（已登录用户唯一且不可伪造），IP 仅作未登录场景 fallback。
  const rateLimitKey = ctx.userId && ctx.userId !== "dev-bypass-user"
    ? `sse:user:${ctx.userId}`
    : `sse:ip:${req.headers.get("x-forwarded-for") || "unknown"}`
  const limit = process.env.NODE_ENV === "development" ? 60 : 15
  if (!rateLimit(rateLimitKey, limit, 60_000)) {
    return new Response(JSON.stringify({ error: "SSE 连接过于频繁" }), {
      status: 429,
      headers: { "Content-Type": "application/json" },
    })
  }

  // 3. workspaceId 必须来自 ctx（经成员关系校验），query 仅作显式跨租户防御
  const workspaceId = ctx.workspaceId
  const { searchParams } = new URL(req.url)
  const queryWorkspaceId = searchParams.get("workspaceId")
  if (queryWorkspaceId && queryWorkspaceId !== workspaceId) {
    logger.warn("[SSE /api/runtime/instances/events] 跨租户订阅尝试被拒绝", {
      ctxWorkspaceId: workspaceId,
      queryWorkspaceId,
      userId: ctx.userId,
    })
    return new Response(
      JSON.stringify({ error: "Forbidden: workspaceId 与当前会话不匹配" }),
      { status: 403, headers: { "Content-Type": "application/json" } },
    )
  }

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
        // B3 配套：null 表示无 active lease，仍推一个空 snapshot 事件
        //   —— 前端收到 runtime.snapshot + payload.leases=[] 即可清除 loading 态，
        //   避免无 lease 时前端一直显示 "加载中" 直到首次 heartbeat（可能要等 5s+）。
        const snapshotEvent: RuntimeEvent = snapshot ?? {
          eventId: `snapshot-${workspaceId}-${Date.now()}`,
          eventType: "runtime.snapshot",
          runtimeId: "snapshot",
          workspaceId,
          payload: { kind: "snapshot", leases: [] },
          timestamp: new Date().toISOString(),
          version: EVENT_VERSION,
        }
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(snapshotEvent)}\n\n`))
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
 *
 * B2 修复（2026-07-30）：此前 RuntimeHeartbeat.findMany 无 limit，
 *   每个 runtime 的全部历史心跳都会被加载（5s 一条，运行 1 天 = 17280 条/runtime）。
 *   现改用 distinct [runtimeId] + orderBy recordedAt desc，让 DB 只返回每个 runtime 最新一条。
 *
 * B3 修复（2026-07-30）：eventType 从复用 "runtime.lease.granted" 改为独立 "runtime.snapshot"。
 *   —— 旧实现前端必须检查 payload.kind === "snapshot" 才能区分，与单条 granted 事件混淆；
 *   —— 现独立 eventType，前端按 event.eventType === "runtime.snapshot" 直接路由，语义清晰。
 *
 * 返回 null 表示无 active lease —— 调用方应总是推一个空 snapshot（避免前端一直 loading）。
 */
async function buildSnapshotEvent(workspaceId: string): Promise<RuntimeEvent | null> {
  const activeLeases = await prisma.runtimeLease.findMany({
    where: { workspaceId, status: "granted" },
  })
  if (activeLeases.length === 0) return null

  const runtimeIds = Array.from(new Set(activeLeases.map((l) => l.runtimeId)))
  // B2: distinct [runtimeId] 让 Postgres 只返回每个 runtime 的第一条（配合 desc 即最新一条）
  const heartbeats = await prisma.runtimeHeartbeat.findMany({
    where: { runtimeId: { in: runtimeIds } },
    distinct: ["runtimeId"],
    orderBy: { recordedAt: "desc" },
  })
  const hbMap = new Map<string, (typeof heartbeats)[number]>()
  for (const h of heartbeats) {
    hbMap.set(h.runtimeId, h)
  }

  return {
    eventId: `snapshot-${workspaceId}-${Date.now()}`,
    eventType: "runtime.snapshot",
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

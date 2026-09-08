/**
 * M11 API: 手动断开 Runtime 租约（"断开"入口 — §L.3.2 修复）
 *
 * 与 §L.3.2「手动终止」区分：
 * - **手动终止** (POST /api/runtime/instances/[id]/terminate): 高危审批流，riskLevel=high
 * - **手动断开** (本路由): L3 级二次确认，riskLevel=medium，直接调 reclaimLease 语义
 *
 * 治理对齐（AGENTS.md）：
 * - §3.4 幂等：已 expired 的 lease 重复请求直接返回 idempotency="reused"
 * - §3.6 事件：emit runtime.lease.reclaimed
 * - §6.2 审计：writeAuditLog(action="runtime.lease.reclaimed", riskLevel="medium")
 * - §3.5 Fast-fail：disconnect 失败立即返回错误，不重试
 *
 * 薄门卫原则：业务逻辑委托 lib/server/* 服务。
 *
 * P1-W1 修复（2026-07-25）：
 * - 1.2 RBAC：改用 withRBAC(handler, "MEMBER")，workspaceId 从 ctx 取，不再信任 body
 * - 2.1 Mock 门禁：stopMockHeartbeatEmitter 调用前加 NODE_ENV 门禁
 * - 3.2 ExecutionEvent：补 runtime.lease.reclaimed 事件落库
 *
 * @module apps/web
 */

import { NextResponse } from "next/server"
import { z } from "zod"
import { prisma } from "@/lib/prisma"
import { writeAuditLog } from "@/lib/server/audit"
import { logger } from "@/lib/logger"
import { withRBAC } from "@/lib/server/api-handler"
import type { WorkspaceContext } from "@/lib/workspace"
import {
  stopMockHeartbeatEmitter,
  emitLeaseEvent,
} from "@/lib/server/runtime/mock-heartbeat-emitter"

const BodySchema = z.object({
  reason: z.string().optional(),
})

/**
 * dev 模式下的会话兜底（与 leases/route.ts 一致）
 */
function getDevActor(): string {
  if (process.env.NODE_ENV !== "production") {
    return "dev@hermesclaw.local"
  }
  return "unknown"
}

export const POST = withRBAC(async (
  request: Request,
  ctx: WorkspaceContext,
  routeContext: { params: Promise<{ id: string }> },
) => {
  const workspaceId = ctx.workspaceId

  const { id: leaseId } = await routeContext.params
  if (!leaseId) {
    return NextResponse.json({ success: false, error: "Missing leaseId" }, { status: 400 })
  }

  const body = await request.json().catch(() => ({}))
  const parsed = BodySchema.safeParse(body)
  if (!parsed.success) {
    return NextResponse.json({ success: false, error: "Invalid body" }, { status: 400 })
  }
  const { reason } = parsed.data

  // 1. 查 lease
  const lease = await prisma.runtimeLease.findUnique({ where: { leaseId } })
  if (!lease) {
    return NextResponse.json(
      { success: false, error: `Lease ${leaseId} not found` },
      { status: 404 },
    )
  }

  // §6.5 跨租户防御：校验 workspace 归属
  // P1-1.2 修复：workspaceId 来自 ctx（经 RBAC 校验），不再信任 body
  if (lease.workspaceId !== workspaceId) {
    return NextResponse.json(
      { success: false, error: "Lease does not belong to this workspace" },
      { status: 403 },
    )
  }

  // 2. 幂等短路：已 expired/rejected 状态直接返回
  if (lease.status === "expired" || lease.status === "rejected") {
    return NextResponse.json({
      success: true,
      data: {
        leaseId,
        status: lease.status,
        idempotency: "reused",
      },
    })
  }

  // 3. 更新 lease 状态为 expired
  await prisma.runtimeLease.update({
    where: { leaseId },
    data: {
      status: "expired",
      reason: reason ?? "manual disconnect (L3)",
    },
  })

  // 4. 同步更新 RuntimeInstance 状态为 draining（区别于 dead）
  await prisma.runtimeInstance.updateMany({
    where: { runtimeId: lease.runtimeId },
    data: { status: "draining" },
  })

  // 5. 停止该 runtime 的心跳 emitter（dev mock / 生产 process-metrics 两种模式）
  // P1-2.1 修复 + 2026-09-08 蓝端修复：生产环境现在由 runtime-heartbeat-emitter 供心跳，
  //   断开时必须同步停止，否则产生幽灵心跳。
  if (process.env.NODE_ENV !== "production") {
    stopMockHeartbeatEmitter(lease.runtimeId)
  } else {
    const { stopRuntimeHeartbeatEmitter } = await import(
      "@/lib/server/runtime/runtime-heartbeat-emitter"
    )
    stopRuntimeHeartbeatEmitter(lease.runtimeId)
  }

  const reclaimedAt = new Date()

  // 6. emit reclaimed 事件
  emitLeaseEvent("runtime.lease.reclaimed", lease.runtimeId, workspaceId, {
    leaseId,
    reason: reason ?? "manual disconnect",
    reclaimedAt: reclaimedAt.toISOString(),
  })

  // P1-3.2 修复：补写 ExecutionEvent（runtime.lease.reclaimed 落库）
  // 此前仅通过 emitLeaseEvent 推 SSE，未落库，构成"假事件"
  try {
    await prisma.executionEvent.create({
      data: {
        eventId: `evt_lease_reclaimed_${leaseId}_${Date.now()}`,
        taskId: `lease-${leaseId}`,
        workflowRunId: `runtime-lease-${workspaceId}`,
        runtimeId: lease.runtimeId,
        eventType: "runtime.lease.reclaimed",
        status: "completed",
        timestamp: reclaimedAt,
        payload: {
          leaseId,
          runtimeId: lease.runtimeId,
          reason: reason ?? "manual disconnect (L3)",
          reclaimedAt: reclaimedAt.toISOString(),
        },
        version: "1.0",
        workspaceId,
      },
    })
  } catch (eventErr) {
    logger.error("[POST /api/runtime/leases/[id]/disconnect] Failed to write ExecutionEvent", {
      action: "lease.reclaimed.execution_event.write_failed",
      leaseId,
      workspaceId,
      errorMessage: eventErr instanceof Error ? eventErr.message : String(eventErr),
    })
  }

  // 7. 写 AuditLog
  await writeAuditLog({
    actor: ctx.userId ?? getDevActor(),
    action: "runtime.lease.reclaimed",
    targetType: "runtime-lease",
    targetId: leaseId,
    detail: `租约断开: runtimeId=${lease.runtimeId}, capability=${lease.capabilityKey ?? "unknown"}, reason=${reason ?? "manual disconnect (L3)"}`,
    workspaceId,
    riskLevel: "medium",
  })

  return NextResponse.json({
    success: true,
    data: {
      leaseId,
      runtimeId: lease.runtimeId,
      status: "expired",
      idempotency: "fresh",
    },
  })
}, "MEMBER")

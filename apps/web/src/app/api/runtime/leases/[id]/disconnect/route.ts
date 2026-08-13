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
 * @module apps/web
 */

import { NextResponse } from "next/server"
import { z } from "zod"
import { auth } from "@/lib/auth"
import { prisma } from "@/lib/prisma"
import { writeAuditLog } from "@/lib/server/audit"
import { logger } from "@/lib/logger"
import {
  stopMockHeartbeatEmitter,
  emitLeaseEvent,
} from "@/lib/server/runtime/mock-heartbeat-emitter"

const BodySchema = z.object({
  workspaceId: z.string().min(1),
  reason: z.string().optional(),
})

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const session = await auth()
    // §L.14：dev 模式免登录
    if (!session?.user && process.env.NODE_ENV === "production") {
      return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 })
    }

    const { id: leaseId } = await params
    if (!leaseId) {
      return NextResponse.json({ success: false, error: "Missing leaseId" }, { status: 400 })
    }

    const body = await request.json().catch(() => ({}))
    const parsed = BodySchema.safeParse(body)
    if (!parsed.success) {
      return NextResponse.json({ success: false, error: "Invalid body" }, { status: 400 })
    }
    const { workspaceId, reason } = parsed.data

    // 1. 查 lease
    const lease = await prisma.runtimeLease.findUnique({ where: { leaseId } })
    if (!lease) {
      return NextResponse.json(
        { success: false, error: `Lease ${leaseId} not found` },
        { status: 404 },
      )
    }

    // §6.5 跨租户防御：校验 workspace 归属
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

    // 5. 停止该 runtime 的 mock heartbeat emitter
    stopMockHeartbeatEmitter(lease.runtimeId)

    // 6. emit reclaimed 事件
    emitLeaseEvent("runtime.lease.reclaimed", lease.runtimeId, workspaceId, {
      leaseId,
      reason: reason ?? "manual disconnect",
      reclaimedAt: new Date().toISOString(),
    })

    // 7. 写 AuditLog
    await writeAuditLog({
      actor: session?.user?.email ?? session?.user?.id ?? "dev@hermesclaw.local",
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
  } catch (err: any) {
    logger.error("[POST /api/runtime/leases/[id]/disconnect] 异常", {
      error: err?.message ?? String(err),
    })
    return NextResponse.json(
      { success: false, error: err?.message ?? "Internal error" },
      { status: 500 },
    )
  }
}

/**
 * M8 API: 手动终止 runtime 实例（创建 Runtime 审批请求）
 *
 * 任务 2：/settings/runtime 页面"手动终止"按钮触发的 API。
 *
 * **M7 红线**：此 API 不直接执行终止，而是创建审批请求。
 * 必须先审批通过后由 resolveRuntimeApproval 触发真正的 executor。
 * 若绕过审批直接执行，视为不合格实现。
 *
 * P0-H2/H3 修复（2026-07-30）：
 * - H2 此前 BodySchema 直接信任 body.workspaceId / body.requestedBy，
 *   且 lease 查询只按 runtimeId 不校验归属，构成跨租户越权 + 身份伪造。
 *   现统一改为：workspaceId 取 ctx.workspaceId，requestedBy 取 ctx.userId，
 *   lease 查询条件加入 workspaceId，并在 lease 不归属当前 workspace 时返回 404（不暴露存在性）。
 * - H3 此前用 session.user.role（全局角色）做检查，与项目其它 runtime 路由不一致。
 *   现统一改为 withRBAC(handler, "ADMIN")，由 buildWorkspaceContext 校验 workspace 成员关系
 *   + hasMinRole 校验 workspace 内角色（ADMIN/OWNER 才可发起终止）。
 *
 * 断点1 修复（2026-07-30）：
 * - 此前 requestRuntimeApproval 未传 executor，导致审批通过后 executeApprovedRuntimeAction
 *   走 defaultExecutor 占位分支，RuntimeInstance 不会真正变 dead，前端 SSE 也收不到 reclaimed 事件。
 * - 现补全 terminateExecutor：审批通过后真正更新 DB + emit 事件 + 写审计，形成完整闭环。
 *
 * @module apps/web
 */

import { NextResponse } from "next/server"
import { z } from "zod"
import { RuntimeRiskyOperation, requestRuntimeApproval, type RuntimeApprovalExecutor } from "@/lib/server/runtime-approval-binding"
import { prisma } from "@/lib/prisma"
import { withRBAC, type RouteContext } from "@/lib/server/api-handler"
import { writeAuditLog } from "@/lib/server/audit"
import { logger } from "@/lib/logger"
import { emitRuntimeEvent } from "@/lib/server/runtime/runtime-events-emitter"

const BodySchema = z.object({
  reason: z.string().optional(),
})

/**
 * Terminate Executor —— 审批通过后真正执行终止。
 *
 * 由 executeApprovedRuntimeAction 在审批通过后调用（decide route 内同步等待）。
 *
 * 闭环动作：
 * 1. 幂等防御：已 dead / 不存在 → 直接返回成功
 * 2. RuntimeInstance.status = "dead" + lastHeartbeatAt = now
 * 3. RuntimeLease.status = "expired"（terminate 语义，复用 expired 状态）
 * 4. dev 环境：停止 mock heartbeat emitter（动态 import 避免生产污染）
 * 5. emit runtime.lease.reclaimed 事件 → 前端 SSE 收到后移除卡片
 * 6. 写 ExecutionEvent（事件落库，避免"假事件"）
 * 7. 写 AuditLog（riskLevel=high，与终止语义对齐）
 *
 * Fail-safe：所有副作用的异常都被捕获，不阻断主流程；
 *           主流程（DB 更新）失败则返回 success=false，由 executeApprovedRuntimeAction 写 failed 状态。
 */
const terminateExecutor: RuntimeApprovalExecutor = async (req) => {
  const runtimeId = req.payload.runtimeId as string | undefined
  if (!runtimeId) {
    return { success: false, error: "Missing runtimeId in approval payload" }
  }

  // 1. 幂等防御
  const instance = await prisma.runtimeInstance.findUnique({
    where: { runtimeId },
    select: { status: true, workspaceId: true },
  })
  if (!instance) {
    // 已被清理（如手动删库），视为已终止
    return {
      success: true,
      result: { runtimeId, note: "Instance already removed", terminatedAt: new Date().toISOString() },
    }
  }
  if (instance.status === "dead") {
    return {
      success: true,
      result: { runtimeId, note: "Instance already dead", terminatedAt: new Date().toISOString() },
    }
  }

  // 跨租户防御（defense-in-depth）：审批通过后再次校验 workspace 归属
  if (instance.workspaceId !== req.workspaceId) {
    logger.error("[terminateExecutor] 跨租户终止尝试被拒绝", {
      runtimeId,
      instanceWorkspaceId: instance.workspaceId,
      approvalWorkspaceId: req.workspaceId,
      checkpointId: req.checkpointId,
    })
    return { success: false, error: "Workspace mismatch" }
  }

  const now = new Date()

  // B4 修复（2026-07-30）：多步 DB 写入包在事务里保证原子性
  //   —— 此前 RuntimeInstance.update 和 RuntimeLease.updateMany 是两步独立写入，
  //   若第一步成功第二步失败（DB 抖动 / 连接断开），会导致 instance=dead 但 lease 仍 granted，
  //   前端 SSE 会持续显示一个"已死实例的活跃租约"（数据不一致）。
  //   现用 prisma.$transaction 保证两步要么全成功要么全回滚。
  const leaseUpdate = await prisma.$transaction(async (tx) => {
    // 2. 更新 RuntimeInstance.status = "dead"
    await tx.runtimeInstance.update({
      where: { runtimeId },
      data: { status: "dead", lastHeartbeatAt: now },
    })

    // 3. 更新所有 granted 的 lease 为 expired（terminate 语义）
    const result = await tx.runtimeLease.updateMany({
      where: { runtimeId, status: "granted" },
      data: { status: "expired", reason: "manual terminate (approved)" },
    })
    return result
  })

  // 4. 停止心跳 emitter（dev mock / 生产 process-metrics 两种模式）
  //    动态 import 避免生产环境加载 dev-only 模块
  //    2026-09-08 蓝端修复：生产环境由 runtime-heartbeat-emitter 供心跳，终止时同步停止
  if (process.env.NODE_ENV !== "production") {
    try {
      const { stopMockHeartbeatEmitter } = await import("@/lib/server/runtime/mock-heartbeat-emitter")
      stopMockHeartbeatEmitter(runtimeId)
    } catch (err) {
      // Fail-safe：emitter 停止失败不阻断主流程
      logger.warn("[terminateExecutor] stopMockHeartbeatEmitter 失败（已忽略）", {
        runtimeId,
        error: err instanceof Error ? err.message : String(err),
      })
    }
  } else {
    try {
      const { stopRuntimeHeartbeatEmitter } = await import(
        "@/lib/server/runtime/runtime-heartbeat-emitter"
      )
      stopRuntimeHeartbeatEmitter(runtimeId)
    } catch (err) {
      // Fail-safe：emitter 停止失败不阻断主流程
      logger.warn("[terminateExecutor] stopRuntimeHeartbeatEmitter 失败（已忽略）", {
        runtimeId,
        error: err instanceof Error ? err.message : String(err),
      })
    }
  }

  // 5. emit runtime.lease.reclaimed 事件 → 前端 SSE 移除卡片
  //    用底层 emitRuntimeEvent（不依赖 mock-heartbeat-emitter 模块）
  try {
    emitRuntimeEvent({
      eventId: `evt-runtime.lease.reclaimed-${runtimeId}-${now.getTime()}`,
      eventType: "runtime.lease.reclaimed",
      runtimeId,
      workspaceId: req.workspaceId,
      payload: {
        leaseId: req.payload.leaseId ?? null,
        reason: "manual terminate (approved)",
        reclaimedAt: now.toISOString(),
        checkpointId: req.checkpointId,
      },
      timestamp: now.toISOString(),
      version: "1.0",
    })
  } catch (err) {
    // Fail-safe：事件推送失败不阻断主流程
    logger.warn("[terminateExecutor] emitRuntimeEvent 失败（已忽略）", {
      runtimeId,
      error: err instanceof Error ? err.message : String(err),
    })
  }

  // 6. 写 ExecutionEvent（事件落库，避免"假事件"）
  try {
    await prisma.executionEvent.create({
      data: {
        eventId: `evt_terminate_executed_${req.checkpointId}_${now.getTime()}`,
        taskId: `terminate-${runtimeId}`,
        workflowRunId: `runtime-terminate-${req.workspaceId}`,
        runtimeId,
        eventType: "runtime.lease.reclaimed",
        status: "completed",
        timestamp: now,
        payload: {
          runtimeId,
          checkpointId: req.checkpointId,
          reason: "manual terminate (approved)",
          leaseCountExpired: leaseUpdate.count,
          decidedBy: req.decidedBy ?? null,
        },
        version: "1.0",
        workspaceId: req.workspaceId,
      },
    })
  } catch (err) {
    // Fail-safe：ExecutionEvent 写入失败不阻断主流程
    logger.error("[terminateExecutor] ExecutionEvent 写入失败", {
      action: "terminate.execution_event.write_failed",
      runtimeId,
      checkpointId: req.checkpointId,
      error: err instanceof Error ? err.message : String(err),
    })
  }

  // 7. 写 AuditLog（riskLevel=high，与终止语义对齐）
  try {
    await writeAuditLog({
      actor: req.decidedBy ?? "system",
      action: "runtime.instance.terminated",
      targetType: "runtime-instance",
      targetId: runtimeId,
      detail: `Runtime 实例已终止（审批通过）: runtimeId=${runtimeId}, checkpointId=${req.checkpointId}, expiredLeases=${leaseUpdate.count}`,
      riskLevel: "high",
      workspaceId: req.workspaceId,
      contextSnapshot: {
        operationType: req.operationType,
        checkpointId: req.checkpointId,
        decidedBy: req.decidedBy ?? null,
      },
    })
  } catch (err) {
    // Fail-safe：审计写入失败不阻断主流程（但需记录，便于后续追溯）
    logger.error("[terminateExecutor] writeAuditLog 失败", {
      action: "terminate.audit_log.write_failed",
      runtimeId,
      checkpointId: req.checkpointId,
      error: err instanceof Error ? err.message : String(err),
    })
  }

  return {
    success: true,
    result: {
      runtimeId,
      status: "dead",
      expiredLeaseCount: leaseUpdate.count,
      terminatedAt: now.toISOString(),
    },
  }
}

export const POST = withRBAC<RouteContext<{ id: string }>>(async (
  request: Request,
  ctx,
  routeContext,
) => {
  const { id: runtimeId } = await routeContext.params
  if (!runtimeId) {
    return NextResponse.json(
      { success: false, error: "Missing runtimeId" },
      { status: 400 },
    )
  }

  const body = await request.json().catch(() => ({}))
  const parsed = BodySchema.safeParse(body)
  if (!parsed.success) {
    return NextResponse.json(
      { success: false, error: "Invalid body" },
      { status: 400 },
    )
  }

  // 1. 校验 runtime 实例存在 + 跨租户防御（P0-H2 修复）
  //    workspaceId 必须来自 ctx（经 RBAC 校验），不再信任 body
  //    lease 不归属当前 workspace 时返回 404（不暴露存在性，避免枚举攻击）
  const lease = await prisma.runtimeLease.findFirst({
    where: { runtimeId, workspaceId: ctx.workspaceId, status: "granted" },
  })
  if (!lease) {
    return NextResponse.json(
      { success: false, error: `Runtime instance ${runtimeId} not found or not active` },
      { status: 404 },
    )
  }

  // 2. 校验 runtime 健康状态（健康实例才需要审批，dead 实例不需要）
  //    注意：这里只判断"是否在审批列表里存在"，但不拒绝 — 因为部署环境
  //    可能一时查不到 heartbeat（DB 异步写入）。即使查不到 heartbeat，
  //    也允许发起审批（user 自己应该知道 instance 是否健康）。

  // 3. 创建 Runtime 审批请求（事前阻塞）
  //    P0-H2 修复：requestedBy 取自 ctx.userId（真实登录身份），不再信任 body
  //    断点1 修复：传入 terminateExecutor，审批通过后由 decide route 调用
  //    executeApprovedRuntimeAction 触发真正执行
  const request_ = await requestRuntimeApproval(
    RuntimeRiskyOperation.MANUAL_TERMINATE_HEALTHY_RUNTIME,
    ctx.workspaceId,
    ctx.userId ?? "unknown",
    { runtimeId, leaseId: lease.leaseId, reason: parsed.data.reason ?? "" },
    terminateExecutor,
  )

  return NextResponse.json({
    success: true,
    data: {
      approvalId: request_.checkpointId,
      status: request_.status,
      domain: request_.domain,
      operationType: request_.operationType,
      message: `Runtime 审批请求已创建。runtime ${runtimeId} 需审批通过后才会真正终止。`,
      expiresAt: request_.expiresAt,
    },
  })
}, "ADMIN")

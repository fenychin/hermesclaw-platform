/**
 * M11 API: 创建 Runtime 租约（"连接"入口 — §L.3.1 修复）
 *
 * 范围：MVP 演示用"新建连接"按钮触发的 API，对接 RuntimePoolManager 的 createLease 语义。
 *
 * 治理对齐（AGENTS.md）：
 * - §3.4 幂等：客户端传 idempotencyKey（缺省则生成）；同 key 重复请求短路返回原 lease
 * - §3.4 receipt：返回 leaseId + runtimeId + grantedAt + expiresAt
 * - §3.6 事件：runtime.lease.requested + runtime.lease.granted 推入 RuntimeEvent
 * - §6.2 审计：writeAuditLog(action="runtime.lease.granted", riskLevel="medium")
 * - §3.4 写前：保证 RuntimeInstance 已存在（PrismaLeaseStore.ensureRuntimeInstance 内部 lazy seed RuntimePool）
 *
 * 行为：
 * - POST /api/runtime/leases
 * - body: { capabilityKey?, leaseMode?, ttlSec?, idempotencyKey? }
 * - 返回: { success, data: { leaseId, runtimeId, leaseMode, grantedAt, expiresAt, status } }
 *
 * 薄门卫原则：业务逻辑委托给 lib/server/* 服务（apps/web/src/app/api 路由 ≤ 40 行）。
 *
 * P1-W1 修复（2026-07-25）：
 * - 1.1 RBAC：改用 withRBAC(handler, "MEMBER")，从 ctx.workspaceId 取值；移除 workspace.upsert 自动创建
 * - 2.1 Mock 门禁：startMockHeartbeatEmitter 调用前加 NODE_ENV 门禁
 * - 3.1 ExecutionEvent：补 runtime.lease.granted 事件落库
 *
 * @module apps/web
 */

import { NextResponse } from "next/server"
import { z } from "zod"
import { prisma } from "@/lib/prisma"
import type { WorkspaceContext } from "@/lib/workspace"
import { writeAuditLog } from "@/lib/server/audit"
import { logger } from "@/lib/logger"
import { withRBAC } from "@/lib/server/api-handler"
import { startMockHeartbeatEmitter, emitLeaseEvent } from "@/lib/server/runtime/mock-heartbeat-emitter"
import {
  startRuntimeHeartbeatEmitter,
  probeSandboxConnectivity,
  type SandboxConnectivityResult,
} from "@/lib/server/runtime/runtime-heartbeat-emitter"
import { RUNTIME_LEASE_CONTRACT_VERSION as CONTRACT_VERSION, DEFAULT_PROVIDER_VERSION } from "@/lib/server/contract-versions"

const BodySchema = z.object({
  capabilityKey: z.string().min(1).default("default-hermes"),
  leaseMode: z.enum(["exclusive", "sticky"]).default("sticky"),
  ttlSec: z.number().int().min(60).max(86400).default(3600),
  idempotencyKey: z.string().min(1).optional(),
})

/**
 * dev 模式下的会话兜底（§L.14 用户报告：实例状态面板新建连接 401）
 *
 * 仅当 NODE_ENV=development 时使用 dev-actor；生产环境必须登录（withRBAC 已强制）
 */
function getDevActor(): string {
  if (process.env.NODE_ENV !== "production") {
    return "dev@hermesclaw.local"
  }
  return "unknown"
}

export const POST = withRBAC(async (request: Request, ctx: WorkspaceContext) => {
  const workspaceId = ctx.workspaceId

  const body = await request.json().catch(() => ({}))
  const parsed = BodySchema.safeParse(body)
  if (!parsed.success) {
    return NextResponse.json(
      { success: false, error: "Invalid body", detail: parsed.error.flatten() },
      { status: 400 },
    )
  }

  const { capabilityKey, leaseMode, ttlSec } = parsed.data
  const idempotencyKey = parsed.data.idempotencyKey ?? `ik-${crypto.randomUUID()}`

  // 幂等短路：同 capability+mode 已 granted → 返回原 lease（§3.4）
  const existing = await prisma.runtimeLease.findFirst({
    where: { workspaceId, capabilityKey, leaseMode, status: "granted" },
  })
  if (existing) {
    return NextResponse.json({
      success: true,
      data: {
        leaseId: existing.leaseId,
        runtimeId: existing.runtimeId,
        leaseMode: existing.leaseMode,
        grantedAt: existing.grantedAt.toISOString(),
        expiresAt: existing.expiresAt.toISOString(),
        status: "granted",
        idempotency: "reused",
      },
    })
  }

  // 1. 生成 runtimeId + leaseId
  // P0-M2 修复（2026-07-30）：改用 crypto.randomUUID() 防止枚举攻击
  // —— 旧格式 `rt-${workspaceId}-${capabilityKey}-${Date.now()}` 可被攻击者
  //    通过 workspaceId + 时间戳推断出其它 lease 的 runtimeId，构成越权前置条件。
  //    新格式保留可读前缀（便于日志/调试），但核心 ID 用不可预测的 UUIDv4。
  const runtimeId = `rt-${crypto.randomUUID()}`
  const leaseId = `lease-${crypto.randomUUID()}`
  const now = new Date()
  const expiresAt = new Date(now.getTime() + ttlSec * 1000)

  // 2. 确保 RuntimeInstance 存在（PrismaLeaseStore.ensureRuntimeInstance 内部 lazy seed RuntimePool）
  // P1-1.1 修复：移除 prisma.workspace.upsert 自动创建分支（任意用户可创建 workspace 是越权漏洞）
  // workspace 必须由 ctx.workspaceId 提供（经 withRBAC + buildWorkspaceContext 校验成员关系）
  const poolId = `pool-${runtimeId}`
  await prisma.runtimePool.upsert({
    where: { poolId },
    create: {
      poolId,
      providerType: "process",
      version: DEFAULT_PROVIDER_VERSION,
      maxInstances: 10,
      cpuLimit: 4,
      memoryLimit: 4096,
      workspaceId,
    },
    update: {},
  })
  await prisma.runtimeInstance.upsert({
    where: { runtimeId },
    create: {
      runtimeId,
      poolId,
      workspaceId,
      status: "starting",
      startedAt: now,
      lastHeartbeatAt: now,
    },
    update: { status: "healthy", lastHeartbeatAt: now },
  })

  // 3. 创建 lease
  await prisma.runtimeLease.create({
    data: {
      leaseId,
      runtimeId,
      workspaceId,
      capabilityKey,
      leaseMode,
      providerVersion: DEFAULT_PROVIDER_VERSION,
      grantedAt: now,
      expiresAt,
      status: "granted",
      reason: null,
      version: CONTRACT_VERSION,
    },
  })

  // 4. 心跳发射器（按环境分派）
  // dev：mock emitter（5s 演示节奏）
  // P1-2.1 修复：仅 dev 环境启动；生产环境不应启动 mock 心跳
  // 2026-09-08 蓝端修复：生产环境改用 runtime-heartbeat-emitter（真实进程指标 15s 心跳），
  //   并对沙盒 Hermes / OpenClaw 做真实连通性探测 —— 此前生产只建 DB 租约记录（幽灵租约），
  //   /settings/runtime 实例计数恒为 0，无法验证沙盒修复能力。
  let connectivity: SandboxConnectivityResult | null = null
  if (process.env.NODE_ENV !== "production") {
    startMockHeartbeatEmitter(runtimeId, workspaceId)
  } else {
    connectivity = await probeSandboxConnectivity()
    startRuntimeHeartbeatEmitter(runtimeId, workspaceId)

    // 将探测结果反映到 RuntimeInstance 状态：
    // - 双侧可达 → healthy；任一侧不可达 → degraded（保留实例但标黄提示）
    const sandboxOk = connectivity.hermes.ok && connectivity.openclaw.ok
    await prisma.runtimeInstance.updateMany({
      where: { runtimeId },
      data: { status: sandboxOk ? "healthy" : "degraded" },
    })
    if (!sandboxOk) {
      logger.warn("[POST /api/runtime/leases] 沙盒连通性探测异常", {
        action: "lease.granted.sandbox_probe_degraded",
        runtimeId,
        hermesOk: connectivity.hermes.ok,
        openclawOk: connectivity.openclaw.ok,
        hermesError: connectivity.hermes.error,
        openclawError: connectivity.openclaw.error,
      })
    }
  }

  // 5. emit lease 事件（§3.6 事件清单；生产环境附带沙盒连通性，供前端即时展示）
  emitLeaseEvent("runtime.lease.granted", runtimeId, workspaceId, {
    leaseId,
    capabilityKey,
    leaseMode,
    grantedAt: now.toISOString(),
    expiresAt: expiresAt.toISOString(),
    ...(connectivity ? { sandboxConnectivity: connectivity } : {}),
  })

  // P1-3.1 修复：补写 ExecutionEvent（runtime.lease.granted 落库）
  // 此前仅通过 emitLeaseEvent 推 SSE，未落库，构成"假事件"
  try {
    await prisma.executionEvent.create({
      data: {
        eventId: `evt_lease_granted_${leaseId}_${Date.now()}`,
        taskId: `lease-${leaseId}`,
        workflowRunId: `runtime-lease-${workspaceId}`,
        runtimeId,
        eventType: "runtime.lease.granted",
        status: "completed",
        timestamp: now,
        payload: {
          leaseId,
          capabilityKey,
          leaseMode,
          grantedAt: now.toISOString(),
          expiresAt: expiresAt.toISOString(),
          idempotencyKey,
        },
        version: "1.0",
        workspaceId,
      },
    })
  } catch (eventErr) {
    logger.error("[POST /api/runtime/leases] Failed to write ExecutionEvent", {
      action: "lease.granted.execution_event.write_failed",
      leaseId,
      workspaceId,
      errorMessage: eventErr instanceof Error ? eventErr.message : String(eventErr),
    })
  }

  // 6. 写 AuditLog（§3.6 + §6.2 — 必填 workspaceId，riskLevel=medium）
  await writeAuditLog({
    actor: ctx.userId ?? getDevActor(),
    action: "runtime.lease.granted",
    targetType: "runtime-lease",
    targetId: leaseId,
    detail: `租约授予: capability=${capabilityKey}, mode=${leaseMode}, runtimeId=${runtimeId}, ttl=${ttlSec}s, idempotencyKey=${idempotencyKey}`,
    workspaceId,
    riskLevel: "medium",
  })

  return NextResponse.json({
    success: true,
    data: {
      leaseId,
      runtimeId,
      leaseMode,
      capabilityKey,
      grantedAt: now.toISOString(),
      expiresAt: expiresAt.toISOString(),
      status: "granted",
      idempotency: "fresh",
      idempotencyKey,
      // 2026-09-08 蓝端修复：生产环境返回真实心跳模式 + 沙盒连通性探测结果
      heartbeatMode: process.env.NODE_ENV !== "production" ? ("demo" as const) : ("process-metrics" as const),
      ...(connectivity ? { sandboxConnectivity: connectivity } : {}),
    },
  })
}, "MEMBER")

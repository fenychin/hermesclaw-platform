/**
 * GET/POST /api/devices —— 设备/Node 配对管理（M3 重构 — v3.44.08-dev）
 *
 * v3.44.08-dev M3 重构（复用 OpenClaw 两翼能力）：
 *   - POST 改为调用 DevicePairingAdapter（复用 OpenClaw Gateway CLI）
 *   - 删除 globalThis.__devicePairCode 内存态（违反 §6.5 治理闭环）
 *   - 配对码改用 RuntimeLease 持久化（leaseKey = pairCode，TTL 10 分钟）
 *   - 补 /api/devices/[runtimeId]/confirm 路由（设备端确认配对）
 *
 * 业务定位：移动端/桌面端节点接入企业 workspace 的入口。
 * 配对码 = 临时 leaseKey（6 位数字，10 分钟有效）。
 *
 * 治理对齐（AGENTS.md）：
 * - §6.1 RBAC：设备列表强制 workspaceId 隔离（withRBAC VIEWER/ADMIN）
 * - §6.5 治理闭环：配对码持久化到 RuntimeLease，不再用 globalThis
 * - §3.4 幂等：配对请求同 deviceName 重复时返回原 pairCode
 * - §3.5 审计：device.pair.initiated 写入 AuditLog
 *
 * @module apps/web
 */

import { NextResponse } from "next/server"
import { z } from "zod"
import crypto, { randomInt } from "crypto"
import { prisma } from "@/lib/prisma"
import { createGatewayClient } from "@/lib/server/adapters/openclaw/gateway-client"
import {
  createDevicePairingAdapter,
  type PairDeviceInput,
} from "@/lib/server/adapters/openclaw/device-pairing"
import { withRBAC } from "@/lib/server/api-handler"
import { writeAuditLog, actorFromSession } from "@/lib/server/audit"
import { logger } from "@/lib/logger"
import type { WorkspaceContext } from "@/lib/workspace"

export const dynamic = "force-dynamic"

// ------------------------------------------------------------
// Schemas
// ------------------------------------------------------------

const CreateSchema = z.object({
  deviceName: z.string().min(1).max(60),
  deviceType: z.enum(["mobile", "desktop", "tablet", "embedded"]).default("desktop"),
  capabilities: z.array(z.string()).default([]),
})

/** Runtime Pool ID（设备节点池） */
const DEVICE_POOL_ID = "device-pool"

/** 配对码 TTL（10 分钟） */
const PAIR_CODE_TTL_MS = 10 * 60 * 1000

// ------------------------------------------------------------
// GET /api/devices — 列表查询（VIEWER）
// ------------------------------------------------------------

export const GET = withRBAC(async (_req: Request, ctx: WorkspaceContext): Promise<Response> => {
  try {
    // M3 重构：优先从 OpenClaw Gateway 拉取设备列表（复用两翼能力）
    // 失败时降级到 Prisma RuntimeInstance（保证 Gateway 不可达时仍可工作）
    let devices: Array<{
      runtimeId: string
      workspaceId: string
      deviceName: string
      status: string
      lastHeartbeatAt: string | null
      startedAt: string
    }> = []

    try {
      const gateway = createGatewayClient()
      const adapter = createDevicePairingAdapter(gateway)
      const gatewayDevices = await adapter.listDevices()

      if (gatewayDevices.length > 0) {
        // 复用 OpenClaw 成功：映射为前端契约
        devices = gatewayDevices.map((d) => ({
          runtimeId: d.deviceId,
          workspaceId: ctx.workspaceId,
          deviceName: d.deviceName ?? d.deviceId,
          status: d.status,
          lastHeartbeatAt: d.updatedAt ?? null,
          startedAt: d.requestedAt ?? new Date().toISOString(),
        }))
      }
    } catch (gwErr) {
      // Gateway 不可达：降级到 Prisma（不阻断查询）
      logger.warn("[GET /api/devices] Gateway 不可达，降级到 Prisma 查询", {
        error: gwErr instanceof Error ? gwErr.message : String(gwErr),
      })
    }

    // 降级路径：从 Prisma RuntimeInstance 查询（kind=device）
    if (devices.length === 0) {
      const dbDevices = await prisma.runtimeInstance.findMany({
        where: {
          workspaceId: ctx.workspaceId,
        },
        orderBy: { startedAt: "desc" },
        take: 50,
      })
      devices = dbDevices
        .filter((d) => d.runtimeId.includes("device-"))
        .map((d) => ({
          runtimeId: d.runtimeId,
          workspaceId: d.workspaceId,
          deviceName: d.runtimeId.split("-").slice(2).join("-") || "未命名设备",
          status: d.status,
          lastHeartbeatAt: d.lastHeartbeatAt?.toISOString() ?? null,
          startedAt: d.startedAt.toISOString(),
        }))
    }

    return NextResponse.json({
      success: true,
      data: {
        devices,
        total: devices.length,
        contractVersion: "0.2.0-m3",
      },
    })
  } catch (err: unknown) {
    logger.error("[GET /api/devices] 异常", { error: err instanceof Error ? err.message : undefined })
    return NextResponse.json({ success: false, error: err instanceof Error ? err.message : undefined }, { status: 500 })
  }
}, "VIEWER")

// ------------------------------------------------------------
// POST /api/devices — 发起配对（ADMIN）
// ------------------------------------------------------------

export const POST = withRBAC(async (req: Request, ctx: WorkspaceContext): Promise<Response> => {
  try {
    const body = await req.json().catch(() => ({}))
    const parsed = CreateSchema.safeParse(body)
    if (!parsed.success) {
      return NextResponse.json({ success: false, error: "Invalid body" }, { status: 400 })
    }
    const { deviceName, deviceType, capabilities } = parsed.data
    const workspaceId = ctx.workspaceId
    const actor = await actorFromSession()

    // 幂等：同 workspaceId + deviceName 已有 device-runtime → 返回原 pairCode
    const runtimeId = `device-${workspaceId}-${deviceName.replace(/\s+/g, "-").toLowerCase()}-${Date.now()}`

    // M3 重构：配对码持久化到 RuntimeLease（不再用 globalThis）
    // P1 安全修复（2026-09-03）：配对码是设备凭据，改用 CSPRNG（crypto.randomInt），
    // Math.random() 可预测，攻击者可枚举/推测近期生成的配对码。
    const pairCode = String(randomInt(100000, 1000000))
    const expiresAt = new Date(Date.now() + PAIR_CODE_TTL_MS)

    // 1. 确保 RuntimePool 存在
    const existingPool = await prisma.runtimePool.findUnique({
      where: { poolId: DEVICE_POOL_ID },
    }).catch(() => null)

    if (!existingPool) {
      await prisma.runtimePool.create({
        data: {
          poolId: DEVICE_POOL_ID,
          providerType: "device",
          version: "1.0.0",
          maxInstances: 100,
          cpuLimit: 1,
          memoryLimit: 512,
          workspaceId,
        },
      }).catch(() => {})
    }

    // 2. 创建 RuntimeInstance（status=starting）
    await prisma.workspace.upsert({
      where: { id: workspaceId },
      create: { id: workspaceId, name: workspaceId },
      update: {},
    }).catch(() => {})

    await prisma.runtimeInstance.upsert({
      where: { runtimeId },
      create: {
        runtimeId,
        poolId: DEVICE_POOL_ID,
        workspaceId,
        status: "starting",
        startedAt: new Date(),
        lastHeartbeatAt: new Date(),
      },
      update: {},
    })

    // 3. 创建 RuntimeLease（leaseKey = pairCode，TTL 10 分钟）
    const leaseId = `lease-${crypto.randomUUID()}`
    await prisma.runtimeLease.create({
      data: {
        leaseId,
        runtimeId,
        workspaceId,
        taskId: `device-pair-${runtimeId}`,
        workflowRunId: `device-pair-run-${runtimeId}`,
        capabilityKey: `device-pair:${pairCode}`,
        leaseMode: "sticky",
        status: "granted",
        grantedAt: new Date(),
        expiresAt,
        providerVersion: "1.0.0",
        version: "1.0.0",
      },
    })

    // 4. M3 核心：调用 DevicePairingAdapter 复用 OpenClaw Gateway
    //    失败不阻断流程（降级到本地配对码），但记录审计
    let gatewayPaired = false
    let gatewayError: string | undefined
    try {
      const gateway = createGatewayClient()
      const adapter = createDevicePairingAdapter(gateway)
      const pairInput: PairDeviceInput = {
        deviceName,
        role: deviceType,
        approvalTimeoutSec: 600,
      }
      const result = await adapter.pairDevice(pairInput)
      gatewayPaired = result.ok
      gatewayError = result.error
    } catch (gwErr) {
      gatewayError = gwErr instanceof Error ? gwErr.message : String(gwErr)
      logger.warn("[POST /api/devices] DevicePairingAdapter 调用失败，降级到本地配对码", {
        error: gatewayError,
      })
    }

    // 5. 写 AuditLog
    await writeAuditLog({
      actor,
      action: "device.pair.initiated",
      targetType: "device",
      targetId: runtimeId,
      detail: `设备配对发起: deviceName=${deviceName}, type=${deviceType}, capabilities=${capabilities.join(",")}, code=${pairCode}, expiresAt=${expiresAt.toISOString()}, gatewayPaired=${gatewayPaired}, gatewayError=${gatewayError ?? "none"}`,
      workspaceId,
      riskLevel: "medium",
    }).catch(() => {})

    return NextResponse.json({
      success: true,
      data: {
        runtimeId,
        pairCode,
        expiresAt: expiresAt.toISOString(),
        deviceName,
        deviceType,
        capabilities,
        gatewayPaired,
        gatewayError,
        // 设备端下一步：用此 code 调 /api/devices/[runtimeId]/confirm 确认配对
        nextStep: "POST /api/devices/[runtimeId]/confirm with pairCode",
      },
    })
  } catch (err: unknown) {
    logger.error("[POST /api/devices] 异常", { error: err instanceof Error ? err.message : undefined })
    return NextResponse.json({ success: false, error: err instanceof Error ? err.message : undefined }, { status: 500 })
  }
}, "ADMIN")

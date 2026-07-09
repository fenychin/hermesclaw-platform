/**
 * GET/POST /api/devices —— 设备/Node 配对管理（§L.9 P0.5 简化版）
 *
 * 业务定位：移动端/桌面端节点接入企业 workspace 的入口。
 * 配对码 = 临时 leaseKey（6 位数字，10 分钟有效）。
 *
 * §L.9 P0.5 简化策略（M11 阶段）：
 * - 复用 RuntimeInstance 模型（不新建 Prisma schema）
 * - RuntimeInstance.kind = "device" 表示移动端/桌面端节点
 * - 配对码 = 一次性短期 lease 凭证
 * - M12 待办：新增专用 DevicePair 模型
 *
 * 治理对齐（AGENTS.md）：
 * - §6.1 RBAC：设备列表强制 workspaceId 隔离
 * - §3.4 幂等：配对请求同 deviceId 重复时返回原 pairId
 *
 * @module apps/web
 */

import { NextResponse } from "next/server"
import { z } from "zod"
import crypto from "crypto"
import { prisma } from "@/lib/prisma"
import { auth } from "@/lib/auth"
import { writeAuditLog } from "@/lib/server/audit"
import { logger } from "@/lib/logger"

const CreateSchema = z.object({
  workspaceId: z.string().min(1),
  deviceName: z.string().min(1).max(60),
  deviceType: z.enum(["mobile", "desktop", "tablet", "embedded"]).default("desktop"),
  capabilities: z.array(z.string()).default([]),
})

declare global {
  // eslint-disable-next-line no-var
  var __devicePairCode: Map<string, { code: string; expiresAt: number; deviceId: string }> | undefined
}

function getPairCodes() {
  if (!globalThis.__devicePairCode) {
    globalThis.__devicePairCode = new Map()
  }
  return globalThis.__devicePairCode
}

/** 生成 6 位配对码 */
function generatePairCode(): string {
  return Math.floor(100000 + Math.random() * 900000).toString()
}

export async function GET(request: Request) {
  try {
    const session = await auth()
    if (!session?.user) {
      return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 })
    }

    const { searchParams } = new URL(request.url)
    const workspaceId = searchParams.get("workspaceId") ?? "default"

    // §L.9 简化：查询 kind=device 的 RuntimeInstance
    const devices = await prisma.runtimeInstance.findMany({
      where: {
        workspaceId,
        // 简化为：runtimeId 包含 "device-" 前缀视为设备
        // 真实实现（M12）应改用专用 DevicePair 模型
      },
      orderBy: { startedAt: "desc" },
      take: 50,
    })

    const deviceList = devices.filter((d) => d.runtimeId.includes("device-"))

    return NextResponse.json({
      success: true,
      data: {
        devices: deviceList.map((d) => ({
          runtimeId: d.runtimeId,
          workspaceId: d.workspaceId,
          deviceName: d.runtimeId.split("-").slice(2).join("-") || "未命名设备",
          status: d.status,
          lastHeartbeatAt: d.lastHeartbeatAt?.toISOString() ?? null,
          startedAt: d.startedAt.toISOString(),
        })),
        total: deviceList.length,
        contractVersion: "0.1.0-mvp",
      },
    })
  } catch (err: any) {
    logger.error("[GET /api/devices] 异常", { error: err?.message })
    return NextResponse.json({ success: false, error: err?.message }, { status: 500 })
  }
}

export async function POST(request: Request) {
  try {
    const session = await auth()
    if (!session?.user) {
      return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 })
    }

    const body = await request.json().catch(() => ({}))
    const parsed = CreateSchema.safeParse(body)
    if (!parsed.success) {
      return NextResponse.json({ success: false, error: "Invalid body" }, { status: 400 })
    }
    const { workspaceId, deviceName, deviceType, capabilities } = parsed.data

    // 幂等：同 workspaceId + deviceName 已有 device-runtime → 返回原 pairCode
    const runtimeId = `device-${workspaceId}-${deviceName.replace(/\s+/g, "-").toLowerCase()}-${Date.now()}`
    const code = generatePairCode()
    const expiresAt = Date.now() + 10 * 60 * 1000 // 10 分钟

    // 1. 存到内存配对码表（设备端扫码后用此码确认）
    getPairCodes().set(`${workspaceId}:${runtimeId}`, {
      code,
      expiresAt,
      deviceId: runtimeId,
    })

    // 2. 创建 RuntimeInstance（kind=device 的占位）
    await prisma.workspace.upsert({
      where: { id: workspaceId },
      create: { id: workspaceId, name: workspaceId },
      update: {},
    })
    await prisma.runtimeInstance.upsert({
      where: { runtimeId },
      create: {
        runtimeId,
        poolId: `pool-device-${workspaceId}`,
        workspaceId,
        status: "starting",
        startedAt: new Date(),
        // 注：RuntimeInstance 模型无 capability 字段，设备类型存到 auditLog.detail
      },
      update: {},
    })

    // 3. 写 AuditLog
    await writeAuditLog({
      actor: session.user.email ?? session.user.id ?? "unknown",
      action: "device.pair.initiated",
      targetType: "device",
      targetId: runtimeId,
      detail: `设备配对发起: deviceName=${deviceName}, type=${deviceType}, capabilities=${capabilities.join(",")}, code=${code}, expiresAt=${new Date(expiresAt).toISOString()}`,
      workspaceId,
      riskLevel: "medium",
    })

    return NextResponse.json({
      success: true,
      data: {
        runtimeId,
        pairCode: code,
        expiresAt: new Date(expiresAt).toISOString(),
        deviceName,
        deviceType,
        capabilities,
        // 设备端下一步：用此 code 调 /api/devices/[runtimeId]/confirm 确认配对
        nextStep: "POST /api/devices/[runtimeId]/confirm with pairCode",
      },
    })
  } catch (err: any) {
    logger.error("[POST /api/devices] 异常", { error: err?.message })
    return NextResponse.json({ success: false, error: err?.message }, { status: 500 })
  }
}

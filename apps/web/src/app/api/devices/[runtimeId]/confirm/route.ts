/**
 * POST /api/devices/[runtimeId]/confirm — 设备端确认配对（M3 补齐 — v3.44.08-dev）
 *
 * 业务流程：
 *   1. 管理员 POST /api/devices → 生成 pairCode + RuntimeLease（status=granted）
 *   2. 设备端输入 pairCode → 调本路由确认配对
 *   3. 校验 pairCode 与 RuntimeLease.capabilityKey 匹配 + 未过期
 *   4. 更新 RuntimeInstance status=healthy + RuntimeLease status=active
 *   5. 调用 DevicePairingAdapter.approveDevice 同步到 OpenClaw Gateway
 *
 * 治理对齐（AGENTS.md）：
 * - §6.1 RBAC：VIEWER 即可确认（设备端无需 ADMIN 权限）
 * - §3.4 幂等：已确认的设备重复调用返回原结果
 * - §3.5 审计：device.pair.confirmed 写入 AuditLog
 *
 * @module apps/web
 */

import { NextResponse } from "next/server"
import { z } from "zod"
import { prisma } from "@/lib/prisma"
import { createGatewayClient } from "@/lib/server/adapters/openclaw/gateway-client"
import { createDevicePairingAdapter } from "@/lib/server/adapters/openclaw/device-pairing"
import { withRBAC } from "@/lib/server/api-handler"
import { writeAuditLog, actorFromSession } from "@/lib/server/audit"
import { logger } from "@/lib/logger"
import type { WorkspaceContext } from "@/lib/workspace"

export const dynamic = "force-dynamic"

// ------------------------------------------------------------
// Schemas
// ------------------------------------------------------------

const ConfirmSchema = z.object({
  pairCode: z.string().regex(/^\d{6}$/, "pairCode 必须为 6 位数字"),
  deviceInfo: z
    .object({
      os: z.string().optional(),
      version: z.string().optional(),
      model: z.string().optional(),
    })
    .optional(),
})

interface Params {
  runtimeId: string
}

type RouteCtx = { params: Promise<Params> }

// ------------------------------------------------------------
// POST /api/devices/[runtimeId]/confirm
// ------------------------------------------------------------

export const POST = withRBAC<RouteCtx>(
  async (req: Request, ctx: WorkspaceContext, routeCtx: RouteCtx): Promise<Response> => {
    const { runtimeId } = await routeCtx.params

    if (!runtimeId) {
      return NextResponse.json(
        { success: false, error: "缺少 runtimeId" },
        { status: 400 },
      )
    }

    let body: unknown
    try {
      body = await req.json()
    } catch {
      return NextResponse.json(
        { success: false, error: "请求体格式错误" },
        { status: 400 },
      )
    }

    const parsed = ConfirmSchema.safeParse(body)
    if (!parsed.success) {
      return NextResponse.json(
        { success: false, error: parsed.error.issues[0]?.message ?? "参数校验失败" },
        { status: 400 },
      )
    }

    const { pairCode, deviceInfo } = parsed.data
    const actor = await actorFromSession()

    try {
      // 1. 查询 RuntimeInstance
      const instance = await prisma.runtimeInstance.findUnique({
        where: { runtimeId },
      })

      if (!instance) {
        return NextResponse.json(
          { success: false, error: `设备 ${runtimeId} 不存在` },
          { status: 404 },
        )
      }

      // 幂等：已确认的设备重复调用返回原结果
      if (instance.status === "healthy") {
        return NextResponse.json({
          success: true,
          data: {
            runtimeId,
            status: "confirmed",
            message: "设备已确认配对（幂等返回）",
          },
        })
      }

      // 2. 校验 pairCode 与 RuntimeLease.capabilityKey 匹配
      const lease = await prisma.runtimeLease.findFirst({
        where: {
          runtimeId,
          workspaceId: ctx.workspaceId,
          capabilityKey: `device-pair:${pairCode}`,
        },
        orderBy: { grantedAt: "desc" },
      })

      if (!lease) {
        // 写审计：配对码不匹配
        await writeAuditLog({
          actor,
          action: "device.pair.confirm_failed",
          targetType: "device",
          targetId: runtimeId,
          detail: `配对码不匹配或不存在: pairCode=${pairCode}`,
          workspaceId: ctx.workspaceId,
          riskLevel: "high",
        }).catch(() => {})

        return NextResponse.json(
          { success: false, error: "配对码不匹配或不存在" },
          { status: 400 },
        )
      }

      // 3. 校验未过期
      if (lease.expiresAt && lease.expiresAt < new Date()) {
        await writeAuditLog({
          actor,
          action: "device.pair.confirm_expired",
          targetType: "device",
          targetId: runtimeId,
          detail: `配对码已过期: pairCode=${pairCode}, expiresAt=${lease.expiresAt.toISOString()}`,
          workspaceId: ctx.workspaceId,
          riskLevel: "medium",
        }).catch(() => {})

        return NextResponse.json(
          { success: false, error: "配对码已过期，请重新发起配对" },
          { status: 410 },
        )
      }

      // 4. 更新 RuntimeInstance status=healthy
      await prisma.runtimeInstance.update({
        where: { runtimeId },
        data: {
          status: "healthy",
          lastHeartbeatAt: new Date(),
        },
      })

      // 5. 更新 RuntimeLease status=active
      await prisma.runtimeLease.update({
        where: { leaseId: lease.leaseId },
        data: { status: "active" },
      })

      // 6. M3 核心：调用 DevicePairingAdapter.approveDevice 同步到 OpenClaw Gateway
      //    失败不阻断本地配对完成，但记录审计
      let gatewayApproved = false
      let gatewayError: string | undefined
      try {
        const gateway = createGatewayClient()
        const adapter = createDevicePairingAdapter(gateway)
        const result = await adapter.approveDevice(runtimeId)
        gatewayApproved = result.ok
        gatewayError = result.error
      } catch (gwErr) {
        gatewayError = gwErr instanceof Error ? gwErr.message : String(gwErr)
        logger.warn("[POST /api/devices/confirm] DevicePairingAdapter.approveDevice 失败", {
          error: gatewayError,
        })
      }

      // 7. 写 AuditLog
      await writeAuditLog({
        actor,
        action: "device.pair.confirmed",
        targetType: "device",
        targetId: runtimeId,
        detail: `设备配对确认: pairCode=${pairCode}, deviceInfo=${JSON.stringify(deviceInfo ?? {})}, gatewayApproved=${gatewayApproved}, gatewayError=${gatewayError ?? "none"}`,
        workspaceId: ctx.workspaceId,
        riskLevel: "medium",
      }).catch(() => {})

      return NextResponse.json({
        success: true,
        data: {
          runtimeId,
          status: "confirmed",
          confirmedAt: new Date().toISOString(),
          gatewayApproved,
          gatewayError,
        },
      })
    } catch (err) {
      const message =
        err instanceof Error
          ? err.message
          : typeof err === "object" && err !== null && "message" in err
            ? String(err.message)
            : undefined
      logger.error("[POST /api/devices/confirm] 异常", { error: message })
      return NextResponse.json(
        { success: false, error: message },
        { status: 500 },
      )
    }
  },
  "VIEWER",
)

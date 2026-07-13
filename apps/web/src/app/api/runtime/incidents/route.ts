/**
 * M9: GET /api/runtime/incidents —— 列出 workspace 的 incident 记录
 *
 * @module apps/web
 */

import { NextResponse } from "next/server"
import { auth } from "@/lib/auth"
import { prisma } from "@/lib/prisma"
import { buildWorkspaceContext } from "@/lib/workspace"

export async function GET(request: Request) {
  try {
    const session = await auth()
    if (!session?.user) {
      return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 })
    }

    // 关键修复：workspaceId 必须来自 ctx，禁止使用请求参数的 workspaceId
    const ctx = await buildWorkspaceContext(request)
    const url = new URL(request.url)
    const _noUse = url.searchParams.get("workspaceId") // 忽略，始终使用 ctx.workspaceId
    const status = url.searchParams.get("status") ?? undefined
    const severity = url.searchParams.get("severity") ?? undefined
    const limit = parseInt(url.searchParams.get("limit") ?? "50", 10)

    const where: any = { workspaceId: ctx.workspaceId }
    if (status) where.status = status
    if (severity) where.severity = severity

    const records = await prisma.runtimeIncident.findMany({
      where,
      orderBy: { openedAt: "desc" },
      take: Math.min(limit, 200),
    })

    const total = await prisma.runtimeIncident.count({ where })

    return NextResponse.json({
      success: true,
      data: {
        incidents: records.map((r) => ({
          incidentId: r.incidentId,
          runtimeId: r.runtimeId,
          workspaceId: r.workspaceId,
          type: r.type,
          severity: r.severity,
          reason: r.reason,
          status: r.status,
          alarmChannel: r.alarmChannel,
          alarmSentAt: r.alarmSentAt?.toISOString(),
          fallbackStrategy: r.fallbackStrategy,
          fallbackProviderId: r.fallbackProviderId,
          switchResult: r.switchResult,
          relatedLeaseId: r.relatedLeaseId,
          relatedCheckpointId: r.relatedCheckpointId,
          resolvedBy: r.resolvedBy,
          resolution: r.resolution,
          resolvedAt: r.resolvedAt?.toISOString(),
          openedAt: r.openedAt.toISOString(),
        })),
        total,
      },
    })
  } catch (err: any) {
    return NextResponse.json(
      { success: false, error: err.message ?? "Internal error" },
      { status: 500 },
    )
  }
}
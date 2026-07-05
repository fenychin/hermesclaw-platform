/**
 * M9: GET /api/runtime/incidents —— 列出 workspace 的 incident 记录
 *
 * @module apps/web
 */

import { NextResponse } from "next/server"
import { auth } from "@/lib/auth"
import { prisma } from "@/lib/prisma"

export async function GET(request: Request) {
  try {
    const session = await auth()
    if (!session?.user) {
      return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 })
    }

    const url = new URL(request.url)
    const workspaceId = url.searchParams.get("workspaceId") ?? "default"
    const status = url.searchParams.get("status") ?? undefined
    const severity = url.searchParams.get("severity") ?? undefined
    const limit = parseInt(url.searchParams.get("limit") ?? "50", 10)

    const where: any = { workspaceId }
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
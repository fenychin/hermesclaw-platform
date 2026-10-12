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

    const where: { workspaceId: string; status?: string; severity?: string } = { workspaceId: ctx.workspaceId }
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
  } catch (err: unknown) {
    return NextResponse.json(
      { success: false, error: err instanceof Error ? err.message : "Internal error" },
      { status: 500 },
    )
  }
}

/**
 * PATCH /api/runtime/incidents —— 人工解决/升级/关闭 incident（消费闭环）
 *
 * P2 修复：先前 incident 只写不读不关，Restart 成功后由运行时自动关闭（auto_resolved），
 * 但再无人工通道。本端点补全人工消费链路，仅 OWNER/ADMIN 可操作。
 *
 * 请求体：{ incidentId, action?: "resolve" | "escalate" | "dismiss", resolution?: string }
 *  - resolve  → status: "resolved"
 *  - escalate → status: "escalated"
 *  - dismiss  → status: "false_positive"
 *
 * 强制按 ctx.workspaceId 隔离（禁止跨 workspace 关闭）。
 */
export async function PATCH(request: Request) {
  try {
    const session = await auth()
    if (!session?.user) {
      return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 })
    }

    const ctx = await buildWorkspaceContext(request)

    let body: unknown
    try {
      body = await request.json()
    } catch {
      return NextResponse.json({ success: false, error: "Invalid JSON body" }, { status: 400 })
    }

    const { incidentId, action, resolution } = (body ?? {}) as {
      incidentId?: string
      action?: string
      resolution?: string
    }
    if (!incidentId) {
      return NextResponse.json({ success: false, error: "incidentId is required" }, { status: 400 })
    }

    // 仅 OWNER/ADMIN 可关闭/升级 incident
    const member = await prisma.workspaceMember.findFirst({
      where: { workspaceId: ctx.workspaceId, userId: ctx.userId, role: { in: ["ADMIN", "OWNER"] } },
      select: { role: true },
    })
    if (!member) {
      return NextResponse.json({ success: false, error: "Forbidden: Only OWNER/ADMIN can resolve incidents" }, { status: 403 })
    }

    const statusMap: Record<string, string> = {
      resolve: "resolved",
      escalate: "escalated",
      dismiss: "false_positive",
    }
    const status = statusMap[action ?? "resolve"] ?? "resolved"

    const resolved = await prisma.runtimeIncident.updateMany({
      where: { incidentId, workspaceId: ctx.workspaceId },
      data: {
        status,
        resolvedBy: "user",
        resolution: resolution || `人工${action === "escalate" ? "升级" : action === "dismiss" ? "忽略" : "解决"}`,
        resolvedAt: new Date(),
      },
    })

    if (resolved.count === 0) {
      return NextResponse.json({ success: false, error: "Incident not found in this workspace" }, { status: 404 })
    }

    const { writeAuditLog } = await import("@/lib/server/audit")
    await writeAuditLog({
      actor: ctx.userId ?? "unknown",
      action: `runtime.incident.${action === "escalate" ? "escalate" : action === "dismiss" ? "dismiss" : "resolve"}`,
      targetType: "runtime_incident",
      targetId: incidentId,
      detail: `人工${action === "escalate" ? "升级" : action === "dismiss" ? "忽略" : "解决"} incident: ${resolution || ""}`,
      riskLevel: "medium",
      workspaceId: ctx.workspaceId,
      contextSnapshot: { incidentId, status, resolvedBy: "user", action: action ?? "resolve" },
    }).catch(() => {})

    return NextResponse.json({ success: true, data: { incidentId, status, resolvedBy: "user", resolvedAt: new Date().toISOString() } })
  } catch (err: unknown) {
    return NextResponse.json(
      { success: false, error: err instanceof Error ? err.message : String(err) },
      { status: 500 },
    )
  }
}
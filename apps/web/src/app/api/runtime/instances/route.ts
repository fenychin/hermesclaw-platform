/**
 * M8 API: 获取指定 workspace 的活跃 Runtime 实例状态
 *
 * 数据来源：
 * - RuntimeLease 表（DB 持久化的租约记录）
 * - RuntimeHeartbeat 表（DB 持久化的心跳记录）
 * - RuntimeBinding 表（capabilityKey 映射）
 *
 * M8 关键设计：
 * - 即使 PoolManager 未注入到 apps/web（生产中是单进程），DB 表也有完整记录可读
 * - 通过 lastHeartbeatAt 距今时间判断 health：>30s → degraded，>120s → unavailable
 * - 区分 Hermes / OpenClaw：runtimeId 以 `openclaw-` 开头视为 OpenClaw 实例
 *
 * @module apps/web
 */

import { NextResponse } from "next/server"
import { z } from "zod"
import { auth } from "@/lib/auth"
import { prisma } from "@/lib/prisma"
import { buildWorkspaceContext } from "@/lib/workspace"

const QuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
})

/**
 * 根据心跳时间计算健康度（与 RuntimePoolManager.getBindingSnapshot 的逻辑一致）
 */
function deriveHealthFromHeartbeat(
  status: string | undefined,
  lastProgressAt: Date | null,
): "healthy" | "degraded" | "unavailable" | "unknown" {
  if (!status || !lastProgressAt) return "unknown"
  if (status === "dead") return "unavailable"
  if (status === "degraded" || status === "blocked") return "degraded"
  if (status === "draining") return "degraded"
  const ageMs = Date.now() - lastProgressAt.getTime()
  if (ageMs > 120000) return "unavailable"
  if (ageMs > 30000) return "degraded"
  return "healthy"
}

export async function GET(request: Request) {
  try {
    const session = await auth()
    if (!session?.user) {
      return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 })
    }

    // 关键修复：workspaceId 必须来自 ctx，禁止使用请求参数的 workspaceId
    const ctx = await buildWorkspaceContext(request)
    const { searchParams } = new URL(request.url)
    const parsed = QuerySchema.safeParse({
      limit: searchParams.get("limit") ?? "50",
    })
    if (!parsed.success) {
      return NextResponse.json({ success: false, error: "Invalid query" }, { status: 400 })
    }

    // 1. 列出活跃租约
    const activeLeases = await prisma.runtimeLease.findMany({
      where: { workspaceId: ctx.workspaceId, status: "granted" },
      orderBy: { grantedAt: "desc" },
      take: parsed.data.limit,
    })

    // 2. 读取心跳记录
    // 性能修复（2026-09-03）：心跳表只增不减，原先全量拉取后在内存按 runtimeId 去重。
    // 现改为 orderBy desc + distinct 按 runtimeId 取最新一条，并设 take 上限。
    const runtimeIds = Array.from(new Set(activeLeases.map((l) => l.runtimeId)))
    const heartbeats = runtimeIds.length > 0
      ? await prisma.runtimeHeartbeat.findMany({
          where: { runtimeId: { in: runtimeIds } },
          orderBy: { recordedAt: "desc" },
          distinct: ["runtimeId"],
          take: parsed.data.limit,
        })
      : []
    const heartbeatMap = new Map<string, typeof heartbeats[number]>()
    for (const h of heartbeats) {
      if (!heartbeatMap.has(h.runtimeId)) {
        heartbeatMap.set(h.runtimeId, h)
      }
    }

    // 3. capabilityKey 直接从 RuntimeLease.capabilityKey 读取（M6 已持久化）
    //    无需再查 RuntimeBinding

    // 4. 读取运行时事件（OpenClaw 关联）
    const openclawConnections = runtimeIds.length > 0
      ? await prisma.runtimeIncident.findMany({
          where: { runtimeId: { in: runtimeIds }, resolvedAt: null },
        })
      : []
    const incidentMap = new Map<string, number>()
    for (const inc of openclawConnections) {
      incidentMap.set(inc.runtimeId, (incidentMap.get(inc.runtimeId) ?? 0) + 1)
    }

    // 5. 组装视图
    const instances = activeLeases.map((lease) => {
      const hb = heartbeatMap.get(lease.runtimeId)
      const isOpenclaw = lease.runtimeId.startsWith("openclaw-")
      const lastHeartbeat = hb?.recordedAt ?? null
      const health = deriveHealthFromHeartbeat(hb?.status, lastHeartbeat)

      return {
        leaseId: lease.leaseId,
        runtimeId: lease.runtimeId,
        workspaceId: lease.workspaceId,
        leaseMode: lease.leaseMode,
        capabilityKey: lease.capabilityKey ?? null,
        executionDomain: isOpenclaw ? "openclaw" : "hermes",
        runtimeHealthStatus: health,
        lastHeartbeatAt: lastHeartbeat,
        isDraining: hb?.status === "draining",
        activeLeaseCount: 1,
        openIncidentCount: incidentMap.get(lease.runtimeId) ?? 0,
        cpuPct: hb?.cpuPct ?? null,
        memoryMb: hb?.memoryMb ?? null,
        queueDepth: hb?.queueDepth ?? null,
        fdCount: hb?.fdCount ?? null,
        grantedAt: lease.grantedAt,
        expiresAt: lease.expiresAt,
      }
    })

    return NextResponse.json({
      success: true,
      data: {
        instances,
        total: instances.length,
        dataSource: "db-only",
        note: "Runtime 实例状态从 RuntimeLease + RuntimeHeartbeat + RuntimeBinding 三张 DB 表组合得出。M8 演示期间 PoolManager 内存态数据未注入到 apps/web。",
      },
    })
  } catch (err) {
    return NextResponse.json(
      { success: false, error: err instanceof Error ? err.message : "Internal error" },
      { status: 500 },
    )
  }
}
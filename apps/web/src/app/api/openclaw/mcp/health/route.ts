/**
 * /api/openclaw/mcp/health —— MCP Server 批量健康巡检
 *
 * - POST     对全部已注册 MCP Server 执行巡检（VIEWER），结果落库 McpHealthCheck
 * - GET      查询最近一次巡检汇总 + 每 Server 最新结果（VIEWER）
 *
 * 2026-09-01：新增（Q2 打通 MCP 健康巡检）。
 *   - 与 /api/openclaw/mcp/[name] POST（单 Server probe）互补：
 *     单 probe 返回能力清单详情，本路由返回全量健康汇总 + 历史落库。
 *   - 定时巡检由 /api/cron/user-cron-tick 内联扫描（30min 节流 + env 开关），
 *     不经此路由（cron 无 session，走 verifyCronSecret）。
 *
 * 静态段 /mcp/health 优先于动态段 /mcp/[name]（Next.js App Router 路由优先级）。
 *
 * 三域归属：OpenClaw 执行域（MCP Server 注册表由 OpenClaw Gateway 管理）。
 */

import { NextResponse } from "next/server"
import { randomUUID } from "crypto"
import {
  probeAllMcpServers,
  type McpHealthSummary,
  type McpProbeResult,
} from "@/lib/server/adapters/openclaw/mcp-registry"
import { withRBAC } from "@/lib/server/api-handler"
import { writeAuditLog, createAuditEntry, updateAuditEntry } from "@/lib/server/audit"
import { prisma } from "@/lib/prisma"
import type { WorkspaceContext } from "@/lib/workspace"

export const dynamic = "force-dynamic"

/** 单 Server 巡检结果落库（失败不阻塞整体响应）。 */
async function persistHealthChecks(
  summary: McpHealthSummary,
  source: "manual" | "scheduled",
  workspaceId: string | null,
): Promise<void> {
  try {
    await prisma.mcpHealthCheck.createMany({
      data: summary.results.map((r: McpProbeResult) => ({
        checkId: `mhc-${randomUUID()}`,
        serverName: r.name,
        transport: r.transport,
        ok: r.ok,
        connected: r.connected,
        toolsCount: r.toolsCount,
        resourcesCount: r.resourcesCount,
        latencyMs: r.latencyMs,
        error: r.error ?? null,
        source,
        workspaceId,
      })),
    })
  } catch {
    // 落库失败不阻塞巡检响应（append-only 历史非致命）
  }
}

// ------------------------------------------------------------
// POST /api/openclaw/mcp/health
// ------------------------------------------------------------

export const POST = withRBAC(async (_req: Request, ctx: WorkspaceContext): Promise<Response> => {
  // 预执行审计（治理留痕：巡检本身只读，但产出落库，需可追溯）
  const audit = await createAuditEntry({
    workspaceId: ctx.workspaceId,
    actor: "system",
    action: "mcp.health.scan_started",
    targetType: "mcp_server",
    targetId: "all",
    detail: "MCP 全量健康巡检开始",
    riskLevel: "low",
    triggeredBy: "system",
  }).catch(() => null)

  try {
    const summary = await probeAllMcpServers({ scheduled: false })
    await persistHealthChecks(summary, "manual", ctx.workspaceId)

    if (audit) {
      await updateAuditEntry({
        auditId: audit.auditId,
        status: "success",
        detail: `巡检完成：${summary.healthy}/${summary.total} 健康`,
      }).catch(() => {})
    }

    // AGENTS.md §6.2：操作留痕
    void writeAuditLog({
      actor: "system",
      action: "mcp.health.scan_completed",
      targetType: "mcp_server",
      targetId: "all",
      detail: `MCP 全量巡检：${summary.healthy}/${summary.total} 健康`,
      riskLevel: "low",
      workspaceId: ctx.workspaceId,
    })

    return NextResponse.json({ ok: true, data: summary })
  } catch (err) {
    if (audit) {
      await updateAuditEntry({
        auditId: audit.auditId,
        status: "failed",
        detail: `巡检失败：${err instanceof Error ? err.message : String(err)}`,
      }).catch(() => {})
    }
    return NextResponse.json(
      {
        ok: false,
        error: {
          message: "MCP 健康巡检失败",
          reason: err instanceof Error ? err.message : String(err),
          nextStep: "请检查网关服务是否在线后重试",
        },
      },
      { status: 500 },
    )
  }
}, "VIEWER")

// ------------------------------------------------------------
// GET /api/openclaw/mcp/health
// ------------------------------------------------------------

export const GET = withRBAC(async (_req: Request, ctx: WorkspaceContext): Promise<Response> => {
  try {
    // 每 Server 最新一条巡检结果（serverName 去重取 MAX(createdAt)）
    const latestPerServer = await prisma.mcpHealthCheck.findMany({
      orderBy: { createdAt: "desc" },
      take: 200,
    })
    const seen = new Set<string>()
    const latest = latestPerServer.filter((row) => {
      if (seen.has(row.serverName)) return false
      seen.add(row.serverName)
      return true
    })

    // 最近一次批量巡检时间（source 任一，取全表最新一条的 createdAt）
    const lastScan = latestPerServer[0]?.createdAt ?? null

    return NextResponse.json({
      ok: true,
      data: {
        lastScanAt: lastScan,
        servers: latest.map((row) => ({
          serverName: row.serverName,
          ok: row.ok,
          connected: row.connected,
          toolsCount: row.toolsCount,
          resourcesCount: row.resourcesCount,
          latencyMs: row.latencyMs,
          error: row.error,
          source: row.source,
          checkedAt: row.createdAt,
        })),
        workspaceId: ctx.workspaceId,
      },
    })
  } catch (err) {
    return NextResponse.json(
      {
        ok: false,
        error: {
          message: "查询 MCP 巡检历史失败",
          reason: err instanceof Error ? err.message : String(err),
          nextStep: "请稍后重试",
        },
      },
      { status: 500 },
    )
  }
}, "VIEWER")

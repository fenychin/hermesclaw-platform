/**
 * GET /api/cron/search-cache-cleanup — 自动清理过期 SearchCacheEntry
 *
 * P3-3.2 修复(2026-07-17): URL 缓存接线 + cron 注册 (同批交付, 不可拆分)。
 *   清理 expiresAt < now() 的 SearchCacheEntry 记录, 避免缓存表无限增长。
 *
 * 三域归属：OpenClaw Execution Runtime (执行层缓存生命周期管理)
 *
 * 鉴权：Bearer CRON_SECRET (与 expire-leases / expire-approvals 一致)
 * 命名：maintenance.search-cache-cleanup.completed | failed
 * 频率：每小时 (由 vercel.json crons 调度)
 */

import { ApiResponse } from "@/lib/server/api-response"
import { writeAuditLog } from "@/lib/server/audit"
import { logger } from "@/lib/logger"
import { NextResponse } from "next/server"
import { prisma } from "@/lib/prisma"

export async function GET(req: Request) {
  try {
    const authHeader = req.headers.get("Authorization")
    const { searchParams } = new URL(req.url)
    const secret = process.env.CRON_SECRET || "dev_secret"
    if (authHeader !== `Bearer ${secret}` && searchParams.get("secret") !== secret) {
      return ApiResponse.apiError("Unauthorized", 401, "UNAUTHORIZED")
    }

    // 清理过期缓存 (expiresAt < now)
    // Prisma deleteMany 不支持 take 限制, 一次性删除所有匹配行。
    // 缓存表 TTL 最短 15min, cron 每小时执行一次, 单次清理量可控;
    // 若未来缓存表规模显著增长, 可改为 findMany(take) + deleteMany(ids) 分批。
    const result = await prisma.searchCacheEntry.deleteMany({
      where: { expiresAt: { lt: new Date() } },
    })
    const deleted = result.count

    if (deleted > 0) {
      logger.info("[search-cache-cleanup] 清理过期缓存", { deleted })
    }

    void writeAuditLog({
      actor: "system",
      action: "maintenance.search-cache-cleanup.completed",
      targetType: "cron",
      targetId: "search-cache-cleanup",
      detail: `Expired SearchCacheEntry sweep completed. Deleted: ${deleted}`,
      riskLevel: "low",
      workspaceId: "system",
      contextSnapshot: {
        deleted,
      },
    })

    return ApiResponse.ok({ deleted })
  } catch (err: unknown) {
    const errorMessage = err instanceof Error ? err.message : String(err)
    logger.error("CRON search-cache-cleanup: failed", { error: errorMessage })

    void writeAuditLog({
      actor: "system",
      action: "maintenance.search-cache-cleanup.failed",
      targetType: "cron",
      targetId: "search-cache-cleanup",
      detail: `Expired SearchCacheEntry sweep failed: ${errorMessage}`,
      riskLevel: "medium",
      workspaceId: "system",
    })

    return NextResponse.json(
      {
        success: false,
        error: { code: "CRON_SEARCH_CACHE_CLEANUP_FAILED", message: errorMessage },
      },
      { status: 200 },
    )
  }
}

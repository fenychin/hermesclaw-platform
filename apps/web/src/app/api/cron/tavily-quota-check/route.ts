/**
 * Tavily Quota Monitor — 定时检查 Tavily API 使用情况并告警
 *
 * Phase 2.5.2: 基于 getTavilyUsageStats() 实现 quota 监控和告警机制。
 * 每 15 分钟由 Cron 调度（/api/cron/tavily-quota-check）。
 *
 * 三域原则：OpenClaw Execution Runtime（观测层）
 * - 仅做数据采集与告警发射
 * - 不做策略决策（如自动禁用搜索功能）
 *
 * P1-004 修复：添加 CRON_SECRET 鉴权（AGENTS.md §6.1 RBAC）
 */

import { NextResponse } from "next/server"
import type { NextRequest } from "next/server"
import { getTavilyUsageStats, getTavilyCacheStats, isTavilyAvailable } from "@hermesclaw/openclaw-adapter"
import { writeAuditLog } from "@/lib/server/audit"
import { logger } from "@/lib/logger"

// ─── 鉴权 ─────────────────────────────────────────────────────────────
// P1-004 修复：与其他 cron route 保持一致的 CRON_SECRET 校验
const CRON_SECRET = process.env.CRON_SECRET || "dev_secret"

function checkCronSecret(request: NextRequest): boolean {
  const authHeader = request.headers.get("authorization")
  const url = new URL(request.url)
  const querySecret = url.searchParams.get("secret")
  if (authHeader === `Bearer ${CRON_SECRET}`) return true
  if (querySecret === CRON_SECRET) return true
  return false
}

// ─── 告警阈值 ─────────────────────────────────────────────────────────

/** 错误率告警阈值（超过此值触发告警） */
const ERROR_RATE_THRESHOLD = 0.2 // 20%
/** 调用量告警阈值（接近 quota 上限时触发） */
const QUOTA_WARNING_THRESHOLD = 800 // 月 quota 约 1000，800 时预警
/** 缓存命中率下限（低于此值提示优化空间） */
const CACHE_HIT_RATE_THRESHOLD = 0.3 // 30%

export const dynamic = "force-dynamic"

export async function GET(request: NextRequest) {
  // P1-004 修复：CRON_SECRET 鉴权
  if (!checkCronSecret(request)) {
    return NextResponse.json(
      { status: "error", message: "Unauthorized: CRON_SECRET required" },
      { status: 401 },
    )
  }

  try {
    if (!isTavilyAvailable()) {
      return NextResponse.json(
        { status: "skipped", reason: "TAVILY_API_KEY 未配置" },
        { status: 200 },
      )
    }

    const stats = getTavilyUsageStats()
    const cacheStats = getTavilyCacheStats()
    const alerts: string[] = []

    // ─── 检查 1: 错误率 ─────────────────────────────────────────
    if (stats.errorRate > ERROR_RATE_THRESHOLD) {
      const alert = `Tavily 错误率过高: ${(stats.errorRate * 100).toFixed(1)}% (阈值: ${ERROR_RATE_THRESHOLD * 100}%)`
      alerts.push(alert)
      logger.warn("[tavily-quota-check] 错误率告警", {
        errorRate: stats.errorRate,
        totalCalls: stats.totalApiCalls + stats.totalApiErrors,
      })
      void writeAuditLog({
        actor: "system",
        action: "tavily.quota.error_rate_alert",
        targetType: "search",
        targetId: "tavily-monitor",
        detail: alert,
        riskLevel: "medium",
        workspaceId: "system",
      }).catch(() => {})
    }

    // ─── 检查 2: 调用量预警 ─────────────────────────────────────
    if (stats.totalApiCalls > QUOTA_WARNING_THRESHOLD) {
      const alert = `Tavily 调用量接近 quota 上限: ${stats.totalApiCalls} 次 (预警阈值: ${QUOTA_WARNING_THRESHOLD})`
      alerts.push(alert)
      logger.warn("[tavily-quota-check] 调用量预警", {
        totalApiCalls: stats.totalApiCalls,
      })
      void writeAuditLog({
        actor: "system",
        action: "tavily.quota.usage_alert",
        targetType: "search",
        targetId: "tavily-monitor",
        detail: alert,
        riskLevel: "low",
        workspaceId: "system",
      }).catch(() => {})
    }

    // ─── 检查 3: 缓存命中率 ─────────────────────────────────────
    if (cacheStats.hitRate < CACHE_HIT_RATE_THRESHOLD && cacheStats.size > 10) {
      const alert = `Tavily 缓存命中率偏低: ${(cacheStats.hitRate * 100).toFixed(1)}% (建议阈值: ${CACHE_HIT_RATE_THRESHOLD * 100}%)`
      alerts.push(alert)
      logger.info("[tavily-quota-check] 缓存命中率提示", {
        hitRate: cacheStats.hitRate,
        cacheSize: cacheStats.size,
      })
    }

    // ─── 返回巡检结果 ───────────────────────────────────────────
    const result = {
      status: alerts.length > 0 ? "alert" : "healthy",
      timestamp: new Date().toISOString(),
      stats: {
        totalApiCalls: stats.totalApiCalls,
        totalApiErrors: stats.totalApiErrors,
        totalCachedCalls: stats.totalCachedCalls,
        errorRate: stats.errorRate,
      },
      cacheStats: {
        size: cacheStats.size,
        hitRate: cacheStats.hitRate,
        hits: cacheStats.hits,
        misses: cacheStats.misses,
      },
      alerts,
    }

    if (alerts.length > 0) {
      logger.warn("[tavily-quota-check] 巡检发现告警", { alerts })
    } else {
      logger.info("[tavily-quota-check] 巡检正常", {
        totalCalls: stats.totalApiCalls,
        errorRate: stats.errorRate,
      })
    }

    return NextResponse.json(result, { status: 200 })
  } catch (error) {
    logger.error("[tavily-quota-check] 巡检失败", {
      error: error instanceof Error ? error.message : String(error),
    })
    return NextResponse.json(
      { status: "error", message: "巡检失败" },
      { status: 500 },
    )
  }
}



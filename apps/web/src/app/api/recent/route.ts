/**
 * /api/recent — 最近记录聚合端点（v0.2）
 *
 * v0.1 → v0.2 变更（2026-07-21）：
 *  - 新增 `q` query 参数：搜索词，对 Conversation.title / AuditLog.detail 做 contains 模糊匹配
 *  - 新增 `limit` query 参数：拉取条数，默认 100，上限 200（原硬编码 50）
 *  - type 参数保留不变（9 选 1）
 *
 * 2026-10-19 修复：鉴权从手写 buildWorkspaceContext + try/catch 迁移到标准 withRBAC。
 *  历史缺陷：未登录时 buildWorkspaceContext 抛 UnauthorizedError 被业务 catch 吞成
 *  500「服务器内部错误」（P0 语义错误，冒烟测试 §C 发现，与 AGENTS.md §13.8.4 验收
 *  口径对齐 —— 未登录必须 401）。
 *
 * 缓存策略：ETag + Cache-Control private max-age=5
 *
 * @example
 *   GET /api/recent                              → 默认 100 条
 *   GET /api/recent?type=conversation            → 仅对话，100 条
 *   GET /api/recent?q=电池                       → title 含"电池"的记录
 *   GET /api/recent?type=conversation&q=电池&limit=50
 *   GET /api/recent?limit=500                    → 自动截断到 200
 */
import { logger } from '@/lib/logger'
import { successResponse, errorResponse } from "@/lib/api-utils"
import { withRBAC } from "@/lib/server/api-handler"
import { getRecentRecords } from "@/lib/server/recent-service"
import type { WorkspaceContext } from "@/lib/workspace"

export const GET = withRBAC(async (request: Request, ctx: WorkspaceContext) => {
  try {
    const { searchParams } = new URL(request.url)
    const type = searchParams.get("type") ?? "all"
    // v0.2 — 新增 q 与 limit 参数
    const q = searchParams.get("q") ?? undefined
    const limitRaw = searchParams.get("limit")
    const limit = limitRaw ? Number(limitRaw) : undefined

    const { records } = await getRecentRecords(
      ctx.workspaceId,
      type,
      ctx.userId,
      { searchTerm: q, limit },
    )

    // 弱 ETag：基于记录数 + 最新时间 + 搜索参数（避免不同搜索条件命中同一 ETag）
    // 注：对 q 做 encodeURIComponent，避免非 ASCII 字符（如中文）进入 HTTP 头
    //     导致 Node.js 抛出 ERR_INVALID_CHAR → 路由 catch 返回 500
    const latest = records[0]?.timestamp ?? "empty"
    const qPart = q ? encodeURIComponent(q) : ""
    const etag = `"${records.length}-${latest}-${type}-${qPart}-${limit ?? ""}"`
    if (request.headers.get("if-none-match") === etag) {
      return new Response(null, { status: 304 })
    }

    const res = successResponse({ records })
    res.headers.set("ETag", etag)
    res.headers.set("Cache-Control", "private, max-age=5, stale-while-revalidate=10")
    return res
  } catch (error) {
    // 记录完整错误对象便于排查（原实现仅记录固定字符串，无法定位根因）
    // 注：鉴权错误（401/403）已由 withRBAC 前置处理，此处仅兜底业务异常
    logger.error("GET /api/recent: 失败", {
      message: error instanceof Error ? error.message : String(error),
      stack: error instanceof Error ? error.stack : undefined,
    })
    return errorResponse("服务器内部错误")
  }
}, "MEMBER")

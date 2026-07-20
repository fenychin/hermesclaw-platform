/**
 * Deep Research API — 深度研究端点
 *
 * Phase 2.3: 当 frontendPrimary === "deep_research" 时，
 * 走多轮迭代搜索 + 综合报告生成路径，而非普通搜索任务。
 *
 * 三域边界：apps/web 路由薄壳。
 */

import { z } from "zod"
import { logger } from "@/lib/logger"
import { successResponse, errorResponse } from "@/lib/api-utils"
import { withRBAC } from "@/lib/server/api-handler"
import type { WorkspaceContext } from "@/lib/workspace"
import { executeDeepResearch } from "@/lib/server/search/deep-research-engine"

const DeepResearchSchema = z.object({
  query: z.string().min(1, "query 不能为空"),
  maxIterations: z.number().int().min(1).max(10).optional(),
  days: z.number().int().min(1).max(30).optional(),
  /**
   * Phase A：对话框勾选的连接器 ID 列表。
   * 透传到 executeDeepResearch 引擎，在 executeSearchRound 中并行调用
   * connector-data-source 适配层获取连接器数据作为额外证据源。
   * 支持：conn-real-github / conn-builtin-http / conn-email / OAuth 类。
   */
  connectorIds: z.array(z.string()).optional(),
})

export const POST = withRBAC<{ params: Promise<Record<string, string>> }>(
  async (request: Request, ctx: WorkspaceContext) => {
    const rawBody = await request.json().catch(() => null)
    if (!rawBody) return errorResponse("请求体无效", 400)
    const parsed = DeepResearchSchema.safeParse(rawBody)
    if (!parsed.success) {
      const detail = parsed.error.issues
        .map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`)
        .join("; ")
      return errorResponse(`参数校验失败: ${detail}`, 400)
    }

    try {
      const result = await executeDeepResearch(parsed.data.query, {
        maxIterations: parsed.data.maxIterations,
        days: parsed.data.days,
        connectorIds: parsed.data.connectorIds,
        workspaceId: ctx.workspaceId,
        actor: ctx.userId,
      })

      return successResponse({
        topic: result.topic,
        totalRounds: result.totalRounds,
        synthesis: result.synthesis,
        sourceUrls: result.sourceUrls,
        totalDurationMs: result.totalDurationMs,
        mode: result.mode,
        rounds: result.rounds.map((r) => ({
          round: r.round,
          queries: r.queries,
          findings: r.findings,
          durationMs: r.durationMs,
        })),
        // Phase D：返回连接器数据源使用情况，供前端审计展示
        connectorSources: result.connectorSources ?? [],
        // Phase UX-7.1 修复：返回社交媒体平台抓取统计，供前端审计展示
        // 之前遗漏导致字段在 API 边界被裁剪，前端永远拿不到
        socialMediaStats: result.socialMediaStats ?? [],
      })
    } catch (err) {
      logger.error("[search/deep-research] 深度研究失败", {
        error: err instanceof Error ? err.message : String(err),
      })
      return errorResponse("深度研究执行失败", 500)
    }
  },
  "MEMBER",
)

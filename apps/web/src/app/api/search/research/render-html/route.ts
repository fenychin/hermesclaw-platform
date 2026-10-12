/**
 * Deep Research · Stage 4: RenderHtml（HTML 报告生成）—— 异步 Job 版
 *
 * 2026-09-01 根因修复：原为同步 HTTP 长请求（LLM 生成最长 150~300s），中间代理
 * （宝塔反代 / Nginx router-3000）读超时掐断连接 → 浏览器 "Failed to fetch"；
 * Z.AI 偶发超 150s 预算则整体硬失败。现改为：
 * - POST：参数校验 + 审计 + 启动后台 Job，立即返回（缓存命中 done / 否则 running + cacheKey）
 * - GET ?key=<cacheKey>：短轮询 running / done / failed / not_found
 *
 * 生成、校验、缓存逻辑见 lib/server/research/render-html-job.ts
 *
 * 安全约束（CLAUDE.md §14 红线）：LLM 输出经 RenderHtmlResponseSchema 契约校验，
 * 前端组装的 HTML 在 <iframe sandbox=""> 内渲染（禁止 JS）。
 *
 * 三域边界：Hermes 路由薄壳（参数校验 + Job 编排 + 审计）
 */

import {
  RenderHtmlRequestSchema,
  RenderHtmlCacheKeySchema,
  AuditAction,
} from "@orrix/agent-os/event-contracts"
import { withRBAC } from "@/lib/server/api-handler"
import { successResponse, errorResponse } from "@/lib/api-utils"
import { logger } from "@/lib/logger"
import { writeAuditLog } from "@/lib/server/audit"
import { startRenderHtmlJob, pollRenderHtmlJob, SYNTHESIS_TOTAL_LIMIT } from "@/lib/server/research/render-html-job"
import type { WorkspaceContext } from "@/lib/workspace"

// 2026-09-01 harness 补齐：异步 Job 在本进程内后台生成（LLM 最长 150~300s），
// maxDuration 决定响应返回后函数可继续存活的时长，缺失会导致后台 Job 被提前冻结
export const maxDuration = 330

export const POST = withRBAC<{ params: Promise<Record<string, string>> }>(
  async (request: Request, ctx: WorkspaceContext) => {
    const rawBody = await request.json().catch(() => null)
    if (!rawBody) return errorResponse("请求体无效", 400)

    const parsed = RenderHtmlRequestSchema.safeParse(rawBody)
    if (!parsed.success) {
      const detail = parsed.error.issues
        .map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`)
        .join("; ")
      return errorResponse(`参数校验失败: ${detail}`, 400)
    }

    const { synthesis, topic, sourceUrls, language, model } = parsed.data

    void writeAuditLog({
      action: AuditAction.RESEARCH_REPORT_COMPOSED,
      actor: ctx.userId ?? "anonymous",
      targetType: "research_session",
      targetId: `render_html:${ctx.workspaceId}:${Date.now()}`,
      detail: `HTML 报告生成: ${topic.slice(0, 100)}`,
      workspaceId: ctx.workspaceId,
      triggeredBy: "user",
      contextSnapshot: {
        stage: "render_html",
        topic,
        truncated: synthesis.length > SYNTHESIS_TOTAL_LIMIT,
        sourceCount: sourceUrls.length,
      },
    }).catch((err) => logger.warn("[research/render-html] 审计写入失败", { err }))

    const result = await startRenderHtmlJob({
      workspaceId: ctx.workspaceId ?? "",
      userId: ctx.userId,
      synthesis,
      topic,
      sourceUrls,
      language,
      model,
    })
    return successResponse(result)
  },
  "MEMBER",
)

export const GET = withRBAC<{ params: Promise<Record<string, string>> }>(
  async (request: Request, ctx: WorkspaceContext) => {
    const url = new URL(request.url)
    const key = url.searchParams.get("key") ?? ""
    const keyCheck = RenderHtmlCacheKeySchema.safeParse(key)
    if (!keyCheck.success) {
      return errorResponse("参数校验失败: key 必须是 sha256 十六进制", 400)
    }
    const result = await pollRenderHtmlJob(keyCheck.data, ctx.workspaceId ?? "")
    return successResponse(result)
  },
  "MEMBER",
)

/**
 * Search Dispatch API — 派发联网搜索任务
 *
 * 三域边界：apps/web 路由薄壳。
 * - 委派至 _lib/dispatch-core.ts
 * - 仅做鉴权 / 参数校验 / 错误响应包装
 * - 不在路由层重复落库逻辑（CLAUDE.md §9）
 *
 * 行为兼容：保持与原版 100% 等价，11 个 dispatch 单测不变
 */

import { z } from "zod"
import { logger } from "@/lib/logger"
import { successResponse, errorResponse } from "@/lib/api-utils"
import { withRBAC } from "@/lib/server/api-handler"
import type { WorkspaceContext } from "@/lib/workspace"
import {
  dispatchSearchCore,
  DispatchCoreError,
} from "@/app/api/search/_lib/dispatch-core"

const DispatchSchema = z.object({
  query: z.string().min(1, "query 不能为空"),
  mode: z
    .enum([
      "direct_url_fetch",
      "company_discovery",
      "official_website_validation",
      "social_footprint_search",
      "industry_research",
    ])
    .optional(),
  workflowRunId: z.string().min(1).optional(),
  // traceId 必填：保证审计日志与 ReasoningTrace 可双向追溯
  traceId: z
    .string()
    .min(1, "traceId 不能为空，请先在前端生成追踪 ID"),
  industryId: z.string().optional(),
  agentId: z.string().optional(),
  maxResults: z.number().int().positive().max(50).optional(),
  depth: z.enum(["quick", "standard", "deep"]).optional(),
  allowedDomains: z.array(z.string()).optional(),
  blockedDomains: z.array(z.string()).optional(),
  browserProfileId: z.string().optional(),
  idempotencyKey: z.string().min(1).max(128).optional(),
  // SEARCH-P2-#100：前端一级 mode（颗粒度信号），与 mode 字段正交
  frontendPrimary: z
    .enum(["search", "deep_research", "model_committee", "step_by_step"])
    .default("search"),
})

export const POST = withRBAC<{ params: Promise<Record<string, string>> }>(
  async (request: Request, ctx: WorkspaceContext) => {
    const rawBody = await request.json().catch(() => null)
    if (!rawBody) return errorResponse("请求体无效", 400)
    const parsed = DispatchSchema.safeParse(rawBody)
    if (!parsed.success) {
      const detail = parsed.error.issues
        .map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`)
        .join("; ")
      return errorResponse(`参数校验失败: ${detail}`, 400)
    }

    try {
      const result = await dispatchSearchCore(parsed.data, ctx)
      return successResponse({
        taskId: result.taskId,
        workflowRunId: result.workflowRunId,
        traceId: result.traceId,
        intent: result.intent,
        policy: result.policy,
        plan: result.plan,
        approvalCheckpointId: result.approvalCheckpointId,
        envelope: result.envelope,
        ...(result.idempotentReplay !== undefined
          ? { idempotentReplay: result.idempotentReplay }
          : {}),
      })
    } catch (err) {
      if (err instanceof DispatchCoreError) {
        return errorResponse(err.message, err.status)
      }
      // P4-5: 检测上游搜索引擎 429 限流, 映射为 user-facing 消息而非通用 500
      const errMsg = err instanceof Error ? err.message : String(err)
      if (errMsg.startsWith("rate_limited:")) {
        logger.warn("[search/dispatch] 搜索引擎限流", { error: errMsg })
        return errorResponse("搜索引擎请求过于频繁，请稍后重试", 429)
      }
      logger.error("[search/dispatch] 派发失败", {
        error: errMsg,
      })
      return errorResponse("搜索任务派发失败", 500)
    }
  },
  "MEMBER",
)

/**
 * Search Runs API — MVP "联网搜索入口 UX 收敛版" 配套端点
 *
 * POST /api/search/runs
 *   入参：{ query, depthMode: "standard" | "enhanced" }
 *   行为：等价于 /api/search/dispatch，但入参语义不同（depthMode 而非 depth 字符串），
 *         便于前端 new SearchEntryBar 不关心 hermes-kernel 内部档名。
 *         委派至 _lib/dispatch-core.ts，行为完全等价于 dispatch。
 */

import { z } from "zod"
import { logger } from "@/lib/logger"
import { successResponse, errorResponse } from "@/lib/api-utils"
import { withRBAC } from "@/lib/server/api-handler"
import type { WorkspaceContext } from "@/lib/workspace"
import {
  dispatchSearchCore,
  DispatchCoreError,
  mapDepthModeToInternal,
} from "@/app/api/search/_lib/dispatch-core"

const RunsRequestSchema = z.object({
  query: z.string().min(1, "query 不能为空"),
  /** MVP 收敛档位（2 档），与顶层 ExecutionDepthToggle 对齐 */
  depthMode: z.enum(["standard", "enhanced"]).default("standard"),
  workflowRunId: z.string().min(1).optional(),
  traceId: z
    .string()
    .min(1, "traceId 不能为空，请先在前端生成追踪 ID"),
  industryId: z.string().optional(),
  agentId: z.string().optional(),
  maxResults: z.number().int().positive().max(50).optional(),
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
    const parsed = RunsRequestSchema.safeParse(rawBody)
    if (!parsed.success) {
      const detail = parsed.error.issues
        .map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`)
        .join("; ")
      return errorResponse(`参数校验失败: ${detail}`, 400)
    }

    const input = parsed.data
    try {
      const result = await dispatchSearchCore(
        {
          query: input.query,
          depth: mapDepthModeToInternal(input.depthMode),
          workflowRunId: input.workflowRunId,
          traceId: input.traceId,
          industryId: input.industryId,
          agentId: input.agentId,
          maxResults: input.maxResults,
          allowedDomains: input.allowedDomains,
          blockedDomains: input.blockedDomains,
          browserProfileId: input.browserProfileId,
          idempotencyKey: input.idempotencyKey,
          // SEARCH-P2-#100：runs 路由也接受 frontendPrimary，与 dispatch 路由保持一致
          frontendPrimary: input.frontendPrimary,
        },
        ctx,
      )
      return successResponse({
        taskId: result.taskId,
        workflowRunId: result.workflowRunId,
        traceId: result.traceId,
        depthMode: input.depthMode,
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
      const rawMessage = err instanceof Error ? err.message : String(err)
      const rawStack = err instanceof Error ? err.stack : undefined
      // 截断 rawMessage 到 1500 字符（避免 Next.js Response 体积爆炸）
      const detail = rawMessage.slice(0, 1500)
      logger.error("[search/runs] 派发失败", {
        error: rawMessage,
        stack: rawStack,
      })
      // 把内部错误细节回传给前端（仅 dev/内网；生产应受 workspace 权限控制）
      return errorResponse(
        `搜索任务派发失败: ${detail}`,
        500,
      )
    }
  },
  "MEMBER",
)

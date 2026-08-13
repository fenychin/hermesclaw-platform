/**
 * POST /api/conversations/respond
 *
 * Domain: Hermes — 回答编排控制层
 *
 * HermesClaw V3 第 1 批新增的结构化回答通道（SSE）。
 * 由 Hermes Conversation Orchestrator 控制全流程：
 *   intent 判定 → answerMode 决策 → Answer Composition → Quality Evaluation → AnswerViewModel
 *
 * 权限：MEMBER 及以上（withRBAC）
 * Feature flag：CONVERSATION_ANSWER_RUNTIME_V1（服务端门禁，关闭时返回 503）
 * 幂等：requestId（客户端提供，服务端记录于审计 contextSnapshot）
 *
 * 兼容策略：
 * - /api/chat 保持不变，作为立即回滚路径
 * - feature flag 关闭时，前端应继续调用 /api/chat
 * - 不允许两个 API 调用并行导致重复模型响应
 *
 * 安全：
 * - workspaceId 从服务端 WorkspaceContext 获取，不信任前端
 * - 拒绝接受 client 提交的 riskLevel/automationLevel/approvalStatus/taskId/workflowRunId
 * - 所有写操作有 AuditLog
 */
import { z } from "zod"
import { withRBAC } from "@/lib/server/api-handler"
import { respondToConversation } from "@/lib/server/conversation-orchestrator"
import { writeAuditLog, actorFromSession } from "@/lib/server/audit"
import { AuditAction } from "@hermesclaw/event-contracts"
import { logger } from "@/lib/logger"
// CHAT-P0-OBSERVABILITY：复用现有熔断器与审计，不新增安全决策或事件类型
import {
  isContextInjectionBlocked,
  getCircuitBreakerState,
} from "@/lib/server/context-security/emergency-circuit-breaker"
import { auditContextInjectionBlocked } from "@/lib/server/context-security/audit-recorder"

// ============================================================
// 请求体 Schema（Zod 校验）
// ============================================================

/**
 * 请求体 schema。
 *
 * 拒绝接受 client 提交的治理字段（riskLevel/automationLevel/approvalStatus/
 * taskId/workflowRunId/traceId/receiptId）—— 这些由 Hermes 服务端注入。
 */
const RespondRequestSchema = z.object({
  conversationId: z.string().min(1).max(200),
  messageId: z.string().min(1).max(200).optional(),
  userQuery: z.string().min(1).max(10_000),
  answerModeHint: z.enum(["brief", "standard", "deep"]).optional(),
  selectedModelId: z.string().max(200).optional(),
  attachmentRefs: z
    .array(
      z.object({
        fileId: z.string().min(1).max(200),
        name: z.string().min(1).max(240),
        mimeType: z.string().min(1).max(100),
      }),
    )
    .max(10)
    .optional(),
  requestId: z.string().min(1).max(200),
})

// ============================================================
// Feature flag 门禁
// ============================================================

/**
 * 服务端 feature flag 门禁。
 *
 * 不能仅靠客户端 NEXT_PUBLIC_ 变量；服务端必须独立校验。
 * 关闭时返回 503，避免前端误用新通道。
 */
function isAnswerRuntimeEnabled(): boolean {
  return process.env.CONVERSATION_ANSWER_RUNTIME_V1 === "true"
}

// ============================================================
// SSE 响应头
// ============================================================

const SSE_HEADERS: Record<string, string> = {
  "Content-Type": "text/event-stream",
  "Cache-Control": "no-cache, no-transform",
  Connection: "keep-alive",
  "X-Accel-Buffering": "no",
}

// ============================================================
// Route Handler（withRBAC MEMBER 权限校验）
// ============================================================

export const POST = withRBAC<unknown>(
  async (request, ctx) => {
    // ─── 1. Feature flag 服务端门禁 ───
    if (!isAnswerRuntimeEnabled()) {
      return Response.json(
        {
          success: false,
          error: "FEATURE_DISABLED",
          message: "回答运行时 V1 未启用，请使用 /api/chat",
        },
        { status: 503 },
      )
    }

    // ─── 2. 解析并校验请求体 ───
    let body: unknown
    try {
      body = await request.json()
    } catch {
      return Response.json(
        { success: false, error: "INVALID_JSON", message: "请求体不是合法 JSON" },
        { status: 400 },
      )
    }

    const parseResult = RespondRequestSchema.safeParse(body)
    if (!parseResult.success) {
      return Response.json(
        {
          success: false,
          error: "INVALID_PAYLOAD",
          message: "请求参数校验失败",
          details: parseResult.error.issues.map((i) => ({
            path: i.path,
            message: i.message,
          })),
        },
        { status: 400 },
      )
    }

    const input = parseResult.data

    // ─── 3. 幂等检查（requestId 短期去重） ───
    // 本批采用简单内存去重（30 秒窗口），防止前端重复提交导致重复模型响应
    // 生产环境可替换为 Redis 去重
    if (isDuplicateRequestId(input.requestId)) {
      return Response.json(
        {
          success: false,
          error: "DUPLICATE_REQUEST",
          message: "重复请求，请勿重复提交",
        },
        { status: 409 },
      )
    }

    // ─── 4. 写入 requestId 审计（幂等留痕） ───
    try {
      const actor = await actorFromSession()
      await writeAuditLog({
        actor,
        action: AuditAction.ANSWER_COMPOSITION_STARTED,
        targetType: "answer",
        targetId: input.requestId,
        workspaceId: ctx.workspaceId,
        riskLevel: "low",
        contextSnapshot: {
          conversationId: input.conversationId,
          requestId: input.requestId,
          phase: "api_entry",
          queryLength: input.userQuery.length,
        },
      })
    } catch (error) {
      // 审计失败不阻断主流程
      logger.error("[/api/conversations/respond] 入口审计写入失败", {
        requestId: input.requestId,
        error: error instanceof Error ? error.message : "未知错误",
      })
    }

    // ─── 5. 熔断器检查（EmergencyCircuitBreaker） ───
    // CHAT-P0-OBSERVABILITY：熔断器 tripped 时返回 SSE answer.started + answer.failed，
    // 让前端显示明确的失败状态（AnswerErrorCard）而非静默挂起或空 planning 卡片。
    // 安全决策不变：仅复用 isContextInjectionBlocked() 的现有判定，不修改熔断器逻辑。
    if (isContextInjectionBlocked()) {
      const cbState = getCircuitBreakerState()
      const traceId = input.requestId

      // 复用现有审计事件（不新增事件类型），记录拦截证据
      try {
        auditContextInjectionBlocked({
          traceId,
          feature: "conversations.respond",
          reason: cbState.reason ?? "CIRCUIT_BREAKER_TRIPPED",
          trippedAt: cbState.trippedAt ?? new Date().toISOString(),
          workspaceId: ctx.workspaceId,
        })
      } catch (auditError) {
        // 审计失败不阻断安全拦截（Fail Closed）：拦截仍生效，仅记录日志
        logger.error(
          "[/api/conversations/respond] 熔断拦截审计写入失败",
          {
            requestId: input.requestId,
            error:
              auditError instanceof Error
                ? auditError.message
                : "未知错误",
          },
        )
      }

      // 构造 SSE 失败流：answer.started → answer.failed → [DONE]
      // answer.started 让前端建立 answerId/traceId 上下文，
      // answer.failed 触发 FAILED action 显示 AnswerErrorCard。
      const blockedAnswerId = `blocked-${input.requestId}`
      const failureStream = new ReadableStream<Uint8Array>({
        start(controller) {
          const encoder = new TextEncoder()
          const send = (event: unknown) => {
            controller.enqueue(
              encoder.encode(`data: ${JSON.stringify(event)}\n\n`),
            )
          }
          send({
            type: "answer.started",
            answerId: blockedAnswerId,
            traceId,
            governance: { blocked: true, reason: "CONTEXT_BLOCKED" },
          })
          send({
            type: "answer.failed",
            error: {
              code: "CONTEXT_BLOCKED",
              message:
                "上下文安全熔断已触发，暂时无法生成回答，请联系管理员或等待审批恢复",
              retryable: true,
            },
          })
          controller.enqueue(encoder.encode("data: [DONE]\n\n"))
          controller.close()
        },
      })

      return new Response(failureStream, {
        status: 200,
        headers: SSE_HEADERS,
      })
    }

    // ─── 6. 调用 Orchestrator 生成 SSE 流 ───
    try {
      const stream = await respondToConversation(
        {
          conversationId: input.conversationId,
          messageId: input.messageId,
          userQuery: input.userQuery,
          answerModeHint: input.answerModeHint,
          selectedModelId: input.selectedModelId,
          attachmentRefs: input.attachmentRefs,
          requestId: input.requestId,
          signal: request.signal,
        },
        {
          workspaceId: ctx.workspaceId,
          role: ctx.role,
          userId: ctx.userId,
          industryId: ctx.industryId,
        },
      )

      return new Response(stream, {
        status: 200,
        headers: SSE_HEADERS,
      })
    } catch (error) {
      logger.error("[/api/conversations/respond] Orchestrator 启动失败", {
        requestId: input.requestId,
        error: error instanceof Error ? error.message : "未知错误",
      })

      return Response.json(
        {
          success: false,
          error: "ANSWER_RUNTIME_ERROR",
          message: "回答运行时启动失败",
        },
        { status: 500 },
      )
    }
  },
  "MEMBER",
)

// ============================================================
// 简单内存幂等去重
// ============================================================

/** requestId 去重缓存（30 秒窗口） */
const requestIdCache = new Map<string, number>()
const DEDUP_WINDOW_MS = 30_000

/**
 * 检查 requestId 是否在去重窗口内重复。
 *
 * 简单实现：内存 Map + 定期清理。
 * 生产环境应替换为 Redis 分布式去重。
 */
function isDuplicateRequestId(requestId: string): boolean {
  const now = Date.now()

  // 清理过期条目
  for (const [id, ts] of requestIdCache.entries()) {
    if (now - ts > DEDUP_WINDOW_MS) {
      requestIdCache.delete(id)
    }
  }

  if (requestIdCache.has(requestId)) {
    return true
  }

  requestIdCache.set(requestId, now)
  return false
}

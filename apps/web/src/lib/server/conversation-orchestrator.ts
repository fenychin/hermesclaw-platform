/**
 * Conversation Orchestrator —— Hermes 回答编排主服务
 *
 * 落地 HermesClaw V3 第 1 批 E1 节。
 * 域：Hermes（Answer Composition 控制内核）。
 *
 * 职责：
 * 1. 从服务端 WorkspaceContext 获取 workspaceId（不信任前端）
 * 2. 创建 answerId / traceId / messageId
 * 3. 写 answer.composition.started 审计
 * 4. Hermes 判定 intent 和 answerMode
 * 5. 安全策略：chat/analysis/task 允许（task 自「对话即交付」重构 97faf462 起走受控交付管道）；research/code_review/workspace_analysis 阻断
 * 6. 阻断时返回 blocked AnswerViewModel
 * 7. 允许意图调用 AnswerCompositionService
 * 8. 异常处理：不泄露内部错误，写 answer.composition.failed，SSE 返回 answer.failed
 *
 * 禁止：
 * - 创建伪 TaskEnvelope
 * - 伪造 ExecutionEvent / ActionReceipt
 * - 自动执行外部副作用
 * - 泄露内部错误详情给客户端
 */
import crypto from "crypto"
import {
  ANSWER_COMPOSITION_VERSION,
  AuditAction,
  type AnswerGovernance,
  type AnswerMode,
  type AnswerStreamEvent,
  type AnswerViewModel,
  type ConversationIntent,
} from "@orrix/agent-os/event-contracts"
import { writeAuditLog, actorFromSession } from "@/lib/server/audit"
import { logger } from "@/lib/logger"
import { composeAnswer } from "./answer-composition-service"
import { auditEvidenceAttached } from "./answer-evidence-service"
import {
  persistAnswerSnapshot,
  findAnswerSnapshotByRequestId,
} from "./answer-persistence"

// ============================================================
// 类型定义
// ============================================================

export interface RespondToConversationInput {
  conversationId: string
  messageId?: string
  userQuery: string
  answerModeHint?: AnswerMode
  selectedModelId?: string
  attachmentRefs?: Array<{ fileId: string; name: string; mimeType: string }>
  /** 幂等键 */
  requestId: string
  /** 第 2 批新增：AbortSignal（客户端断开时触发取消） */
  signal?: AbortSignal
}

// ============================================================
// 并发控制（第 2 批新增）
// ============================================================

/**
 * 同一 conversationId 的活跃请求集合。
 *
 * 防止同一对话的并发请求导致重复模型响应。
 * 活跃请求完成后自动清理。
 */
const activeConversationRequests = new Map<string, AbortController>()

/**
 * 注册并检查并发请求。
 *
 * 若同一 conversationId 已有活跃请求，返回 false（拒绝并发）。
 * 否则注册新请求，返回 controller 供调用方管理。
 *
 * @returns { allowed: boolean; controller: AbortController }
 */
function registerConversationRequest(
  conversationId: string,
): { allowed: boolean; controller: AbortController } {
  if (activeConversationRequests.has(conversationId)) {
    return { allowed: false, controller: new AbortController() }
  }
  const controller = new AbortController()
  activeConversationRequests.set(conversationId, controller)
  return { allowed: true, controller }
}

/**
 * 注销已完成的对话请求。
 */
function unregisterConversationRequest(conversationId: string): void {
  activeConversationRequests.delete(conversationId)
}

export interface OrchestratorWorkspaceContext {
  workspaceId: string
  role: string
  userId?: string
  industryId?: string
}

// ============================================================
// Intent 判定（规则型，零 LLM 延迟）
// ============================================================

/** research 意图关键词 */
const RESEARCH_PATTERNS: RegExp[] = [
  /(搜索|查找最新|最新新闻|research|调研一下|帮我研究|deep\s*research|联网搜索)/i,
  /(竞品分析|市场分析|市场调研|industry\s*research)/i,
]

/** code_review 意图关键词 */
const CODE_REVIEW_PATTERNS: RegExp[] = [
  /(代码审查|代码review|code\s*review|审查代码|review\s*code|代码评审)/i,
]

/** workspace_analysis 意图关键词 */
const WORKSPACE_ANALYSIS_PATTERNS: RegExp[] = [
  /(工作区分析|项目分析|workspace\s*analysis|分析项目|分析工作区)/i,
  /(分析代码库|代码库分析|repo\s*analysis)/i,
]

/** task 意图关键词（需要外部执行） */
const TASK_PATTERNS: RegExp[] = [
  /(创建|修改|重构|部署|发布|发送|删除|写入|更新|执行|调用|触发)(代码|文件|邮件|消息|数据|任务|工作流|API|接口)/i,
  /(edit|write|create|refactor|deploy|send|delete|update|execute|call|trigger)/i,
  // P2：增长意图（获客 / 营销工作室）→ task 执行意图（ExecutionProposal 闭环）；「内容工厂」为历史词保留兼容
  /(获客|线索|开发信|询盘|外展|内容工厂|营销工作室|成片|反拆|爆款|视频生成)/i,
]

/**
 * 规则型意图分类器。
 *
 * 优先级：task > code_review > workspace_analysis > research > analysis > chat
 * 命中即返回；未命中返回 chat。
 */
export function classifyConversationIntent(userQuery: string): ConversationIntent {
  // task 优先级最高（包含外部执行动作）
  if (TASK_PATTERNS.some((p) => p.test(userQuery))) return "task"

  // code_review
  if (CODE_REVIEW_PATTERNS.some((p) => p.test(userQuery))) return "code_review"

  // workspace_analysis
  if (WORKSPACE_ANALYSIS_PATTERNS.some((p) => p.test(userQuery)))
    return "workspace_analysis"

  // research
  if (RESEARCH_PATTERNS.some((p) => p.test(userQuery))) return "research"

  // analysis（分析类，但仍为纯文本）
  if (/(分析|对比|评估|比较|analyse|analyze|compare|evaluate)/i.test(userQuery))
    return "analysis"

  return "chat"
}

// ============================================================
// AnswerMode 判定（E2 节）
// ============================================================

/**
 * 规则型回答模式判定。
 *
 * - 用户明确要求"简短、只要结论、TLDR" → brief
 * - 用户要求"详细、完整、深度、架构、计划、比较" → deep
 * - 其他 → standard
 *
 * 用户 hint 优先级最高。
 */
export function decideAnswerMode(
  userQuery: string,
  hint?: AnswerMode,
): AnswerMode {
  if (hint) return hint

  if (/(简短|只要结论|TLDR|tldr|简单说|简要|brief)/i.test(userQuery))
    return "brief"

  if (/(详细|完整|深度|架构|计划|比较|全面|深入|deep|detailed|comprehensive)/i.test(
    userQuery,
  ))
    return "deep"

  return "standard"
}

// ============================================================
// 安全策略：判断 intent 是否允许本批处理
// ============================================================

/** 本批允许处理的 intent（P2：task 放行，经 ExecutionProposal 受控闭环） */
const ALLOWED_INTENTS: ReadonlySet<ConversationIntent> = new Set([
  "chat",
  "analysis",
  "task",
])

/**
 * 判断 intent 是否本批允许处理。
 *
 * - chat / analysis / task：允许（task 自「对话即交付」重构 97faf462 起由 composeAnswer 受控管道交付）
 * - research / code_review / workspace_analysis：阻断（需后续受控工作流）
 */
export function isIntentAllowed(intent: ConversationIntent): boolean {
  return ALLOWED_INTENTS.has(intent)
}

// ============================================================
// Governance 构造
// ============================================================

/**
 * 构造治理字段（Hermes 服务端注入）。
 *
 * 本批所有回答 automationLevel=L1, riskLevel=low, receiptCompleteness=not_applicable。
 * approvalStatus：allowed → not_required；blocked → blocked。
 */
function buildGovernance(
  traceId: string,
  intent: ConversationIntent,
  allowed: boolean,
): AnswerGovernance {
  return {
    automationLevel: "L1",
    riskLevel: "low",
    approvalStatus: allowed ? "not_required" : "blocked",
    eventStreamStatus: "not_started",
    receiptCompleteness: "not_applicable",
    auditTraceId: traceId,
    // taskId / workflowRunId / approvalCheckpointId 本批不设置
  }
}

// ============================================================
// 阻断回答构造
// ============================================================

/**
 * 构造阻断回答（intent 不被本批允许时）。
 *
 * 不创建 TaskEnvelope；不伪造 ExecutionEvent / ActionReceipt。
 * 明确说明需后续受控工作流支持。
 */
function buildBlockedAnswer(
  input: RespondToConversationInput,
  ctx: OrchestratorWorkspaceContext,
  answerId: string,
  traceId: string,
  messageId: string,
  intent: ConversationIntent,
  governance: AnswerGovernance,
): AnswerViewModel {
  const now = new Date().toISOString()
  const intentLabels: Record<ConversationIntent, string> = {
    chat: "聊天",
    analysis: "分析",
    research: "研究",
    code_review: "代码审查",
    workspace_analysis: "工作区分析",
    task: "任务执行",
  }

  return {
    version: ANSWER_COMPOSITION_VERSION,
    answerId,
    conversationId: input.conversationId,
    messageId,
    status: "blocked",
    executiveSummary: [
      `当前请求被识别为"${intentLabels[intent]}"意图，本批回答通道暂不支持此类操作。`,
      "该请求需要后续受控工作流（ORRIX Core + ORRIX Edge）支持，已阻断以避免未授权执行。",
    ],
    sections: [
      {
        sectionId: `sec-${answerId}-blocked`,
        heading: "阻断说明",
        bodyMarkdown: `系统识别当前请求可能涉及外部执行操作（意图：${intentLabels[intent]}）。

**当前批次限制**：
- 仅处理纯文本问答（chat）和分析类问题（analysis）
- 不执行外部动作（搜索、代码审查、工作区分析、任务执行等）
- 不创建伪任务或伪造执行证据

**建议操作**：
- 重新表述为纯问答形式
- 等待后续批次支持受控工作流

**TraceId**：${traceId}`,
        importance: "primary" as const,
        collapsible: false,
        defaultExpanded: true,
        evidenceIds: [],
      },
    ],
    tables: [],
    evidence: [],
    unverifiedClaims: [
      "当前请求被阻断，无法验证用户意图的完整执行路径",
    ],
    governance: {
      ...governance,
      eventStreamStatus: "not_started",
    },
    quality: {
      structureScore: 0.8,
      readabilityScore: 0.9,
      evidenceCoverageScore: 0.5,
      formatValid: true,
      fallbackApplied: false,
      issues: [`intent=${intent} 本批不支持，已阻断`],
    },
    executionCandidates: [],
    createdAt: now,
    completedAt: now,
  }
}

// ============================================================
// 主函数：respondToConversation
// ============================================================

/**
 * 响应对话请求（Hermes 控制内核入口）。
 *
 * 第 2 批增量：
 * - 幂等重放：requestId 命中已有快照时直接返回 answer.completed
 * - AbortSignal 透传：客户端断开时取消 LLM 调用，写 answer.stream.cancelled
 * - 快照持久化：终事件后持久化 AnswerViewModel 到 AnswerSnapshot 表
 * - 并发控制：同一 conversationId 不允许并发请求
 *
 * 返回 SSE ReadableStream，事件序列：
 *   answer.started
 *     → answer.status(planning)
 *     → [blocked] answer.status(approval_required) → answer.partial
 *     → [allowed] answer.status(composing) → answer.status(evaluating)
 *        → answer.delta* → answer.completed | answer.partial | answer.cancelled
 *     → [error] answer.failed
 *
 * 所有异常不泄露内部错误详情；保持 audit traceId。
 */
export async function respondToConversation(
  input: RespondToConversationInput,
  workspaceCtx: OrchestratorWorkspaceContext,
): Promise<ReadableStream<Uint8Array>> {
  // ─── 0. 幂等重放检查（第 2 批新增） ───
  const existingSnapshot = await findAnswerSnapshotByRequestId(
    input.requestId,
    workspaceCtx.workspaceId,
  )

  // ─── 1. 生成标识符 ───
  const answerId = existingSnapshot?.answerId ?? `ans-${crypto.randomUUID()}`
  const traceId = existingSnapshot?.traceId ?? `trace-${crypto.randomUUID()}`
  const messageId = input.messageId || existingSnapshot?.messageId || `msg-${crypto.randomUUID()}`
  const actor = await actorFromSession().catch(() => "system")

  // ─── 2. 写 answer.composition.started 审计（仅新请求） ───
  if (!existingSnapshot) {
    await writeStartedAudit(input, workspaceCtx, answerId, traceId, messageId, actor)
  }

  // ─── 3. 构造 SSE 流 ───
  const encoder = new TextEncoder()

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const enqueue = (event: AnswerStreamEvent) => {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`))
      }

      // ─── 3a. 幂等重放：直接返回已有快照 ───
      if (existingSnapshot) {
        // 写 answer.idempotency.replayed 审计（第 2 批新增）
        try {
          await writeAuditLog({
            actor,
            action: AuditAction.ANSWER_IDEMPOTENCY_REPLAYED,
            targetType: "answer",
            targetId: existingSnapshot.answerId,
            workspaceId: workspaceCtx.workspaceId,
            traceId: existingSnapshot.traceId,
            riskLevel: "low",
            contextSnapshot: {
              conversationId: existingSnapshot.conversationId,
              messageId: existingSnapshot.messageId,
              requestId: input.requestId,
              status: existingSnapshot.status,
              replayed: true,
            },
          })
        } catch (error) {
          logger.error("[conversation-orchestrator] 幂等重放审计写入失败", {
            answerId: existingSnapshot.answerId,
            traceId: existingSnapshot.traceId,
            error: error instanceof Error ? error.message : "未知错误",
          })
        }

        const governance = buildGovernance(traceId, "chat", true)
        enqueue({
          type: "answer.started",
          answerId,
          traceId,
          governance,
        })
        enqueue({
          type: "answer.status",
          status: "completed",
          label: "幂等重放：返回已有快照",
        })
        enqueue({
          type: "answer.completed",
          answer: existingSnapshot.answerViewModel,
        })
        controller.enqueue(encoder.encode("data: [DONE]\n\n"))
        controller.close()
        return
      }

      // ─── 3b. 并发控制（第 2 批新增） ───
      const { allowed: concurrencyAllowed, controller: convController } =
        registerConversationRequest(input.conversationId)

      if (!concurrencyAllowed) {
        enqueue({
          type: "answer.started",
          answerId,
          traceId,
          governance: buildGovernance(traceId, "chat", false),
        })
        enqueue({
          type: "answer.failed",
          error: {
            code: "CONVERSATION_BUSY",
            message: "该对话已有正在进行的请求，请等待完成后再试",
            retryable: true,
          },
        })
        controller.enqueue(encoder.encode("data: [DONE]\n\n"))
        controller.close()
        return
      }

      // 合并外部 signal 到并发 controller
      if (input.signal) {
        if (input.signal.aborted) {
          convController.abort()
        } else {
          input.signal.addEventListener("abort", () => convController.abort())
        }
      }

      try {
        // ─── 4. 判定 intent 和 answerMode ───
        const intent = classifyConversationIntent(input.userQuery)
        const answerMode = decideAnswerMode(input.userQuery, input.answerModeHint)
        const allowed = isIntentAllowed(intent)
        const governance = buildGovernance(traceId, intent, allowed)

        // ─── 5. 发送 answer.started ───
        enqueue({
          type: "answer.started",
          answerId,
          traceId,
          governance,
        })

        // ─── 6. 发送 answer.status(planning) ───
        enqueue({
          type: "answer.status",
          status: "planning",
          label: `意图：${intent}；模式：${answerMode}`,
        })

        // ─── 7. 阻断路径 ───
        if (!allowed) {
          enqueue({
            type: "answer.status",
            status: "approval_required",
            label: `意图 ${intent} 本批不支持，已阻断`,
          })

          const blockedAnswer = buildBlockedAnswer(
            input,
            workspaceCtx,
            answerId,
            traceId,
            messageId,
            intent,
            governance,
          )

          // 写 partial 审计
          await writePartialAudit(
            workspaceCtx,
            answerId,
            traceId,
            messageId,
            input.conversationId,
            intent,
            answerMode,
            actor,
            `intent=${intent} 本批阻断`,
          )

          // 第 2 批新增：持久化快照
          await persistAnswerSnapshot({
            workspaceId: workspaceCtx.workspaceId,
            answerId,
            conversationId: input.conversationId,
            messageId,
            requestId: input.requestId,
            traceId,
            answer: blockedAnswer,
            actor,
          }).catch((err) => {
            logger.error("[conversation-orchestrator] blocked 快照持久化失败", {
              answerId,
              traceId,
              error: err instanceof Error ? err.message : "未知错误",
            })
          })

          enqueue({
            type: "answer.partial",
            answer: blockedAnswer,
            reason: `意图 ${intent} 需后续受控工作流支持`,
          })

          controller.enqueue(encoder.encode("data: [DONE]\n\n"))
          controller.close()
          return
        }

        // ─── 8. 允许路径：调用 AnswerCompositionService ───
        enqueue({
          type: "answer.status",
          status: "composing",
          label: "正在生成结构化回答",
        })

        const result = await composeAnswer({
          answerId,
          conversationId: input.conversationId,
          messageId,
          traceId,
          workspaceId: workspaceCtx.workspaceId,
          actor,
          userQuery: input.userQuery,
          intent,
          answerMode,
          governance,
          attachmentRefs: input.attachmentRefs,
          selectedModelId: input.selectedModelId,
          industryId: workspaceCtx.industryId,
          signal: convController.signal,
          timeoutMs: 30_000,
        })

        // ─── 8a. 检查是否被取消（第 2 批新增） ───
        if (result.aborted || convController.signal.aborted) {
          // 写 answer.stream.cancelled 审计
          await writeStreamCancelledAudit(
            workspaceCtx,
            answerId,
            traceId,
            messageId,
            input.conversationId,
            actor,
            "客户端断开或超时",
          )

          enqueue({
            type: "answer.cancelled",
            answerId,
            traceId,
            reason: "回答生成被取消（客户端断开或超时）",
          })

          controller.enqueue(encoder.encode("data: [DONE]\n\n"))
          controller.close()
          return
        }

        // 写 evidence 审计
        if (result.answer.evidence.length > 0) {
          await auditEvidenceAttached({
            actor,
            workspaceId: workspaceCtx.workspaceId,
            traceId,
            answerId,
            evidence: result.answer.evidence,
          })
        }

        // ─── 9. 发送 answer.status(evaluating) ───
        enqueue({
          type: "answer.status",
          status: "evaluating",
          label: "质量评估完成",
        })

        // ─── 10. 发送 answer.delta（按 section 分块） ───
        for (const section of result.answer.sections) {
          enqueue({
            type: "answer.delta",
            sectionId: section.sectionId,
            delta: section.bodyMarkdown,
          })
        }

        // ─── 11. 发送终事件 + 持久化快照 ───
        if (result.answer.status === "completed") {
          // 写 completed 审计
          await writeCompletedAudit(
            workspaceCtx,
            answerId,
            traceId,
            messageId,
            input.conversationId,
            intent,
            answerMode,
            actor,
            result.answer.quality,
          )

          // 第 2 批新增：持久化快照
          await persistAnswerSnapshot({
            workspaceId: workspaceCtx.workspaceId,
            answerId,
            conversationId: input.conversationId,
            messageId,
            requestId: input.requestId,
            traceId,
            answer: result.answer,
            actor,
          }).catch((err) => {
            logger.error("[conversation-orchestrator] completed 快照持久化失败", {
              answerId,
              traceId,
              error: err instanceof Error ? err.message : "未知错误",
            })
          })

          enqueue({
            type: "answer.completed",
            answer: result.answer,
          })
        } else {
          // partial
          await writePartialAudit(
            workspaceCtx,
            answerId,
            traceId,
            messageId,
            input.conversationId,
            intent,
            answerMode,
            actor,
            result.fallbackApplied
              ? "降级输出（fallback）"
              : result.qualityReport.shouldBePartial
                ? "质量评估未达标"
                : "部分降级",
          )

          // 第 2 批新增：持久化 partial 快照
          await persistAnswerSnapshot({
            workspaceId: workspaceCtx.workspaceId,
            answerId,
            conversationId: input.conversationId,
            messageId,
            requestId: input.requestId,
            traceId,
            answer: result.answer,
            actor,
          }).catch((err) => {
            logger.error("[conversation-orchestrator] partial 快照持久化失败", {
              answerId,
              traceId,
              error: err instanceof Error ? err.message : "未知错误",
            })
          })

          enqueue({
            type: "answer.partial",
            answer: result.answer,
            reason: result.fallbackApplied
              ? "模型调用失败，已降级为 fallback 回答"
              : result.qualityReport.shouldBePartial
                ? "质量评估未达标，降级为 partial"
                : "部分降级",
          })
        }

        controller.enqueue(encoder.encode("data: [DONE]\n\n"))
        controller.close()
      } catch (error) {
        // ─── 12. 检查是否为取消 ───
        if (convController.signal.aborted) {
          await writeStreamCancelledAudit(
            workspaceCtx,
            answerId,
            traceId,
            messageId,
            input.conversationId,
            actor,
            error instanceof Error ? error.message : "客户端断开",
          )

          enqueue({
            type: "answer.cancelled",
            answerId,
            traceId,
            reason: "回答生成被取消",
          })
        } else {
          // ─── 13. 异常处理：不泄露内部错误 ───
          logger.error("[conversation-orchestrator] 回答编排失败", {
            answerId,
            traceId,
            error: error instanceof Error ? error.message : "未知错误",
          })

          // 写 failed 审计
          await writeFailedAudit(
            workspaceCtx,
            answerId,
            traceId,
            messageId,
            input.conversationId,
            actor,
            error instanceof Error ? error.message : "未知错误",
          )

          enqueue({
            type: "answer.failed",
            error: {
              code: "ANSWER_COMPOSITION_FAILED",
              message: "回答生成失败，请稍后重试",
              retryable: true,
            },
          })
        }

        controller.enqueue(encoder.encode("data: [DONE]\n\n"))
        controller.close()
      } finally {
        // ─── 14. 注销并发请求 ───
        unregisterConversationRequest(input.conversationId)
      }
    },
  })

  return stream
}

// ============================================================
// 审计函数
// ============================================================

/** 写 answer.composition.started 审计 */
async function writeStartedAudit(
  input: RespondToConversationInput,
  ctx: OrchestratorWorkspaceContext,
  answerId: string,
  traceId: string,
  messageId: string,
  actor: string,
): Promise<void> {
  try {
    await writeAuditLog({
      actor,
      action: AuditAction.ANSWER_COMPOSITION_STARTED,
      targetType: "answer",
      targetId: answerId,
      workspaceId: ctx.workspaceId,
      traceId,
      riskLevel: "low",
      contextSnapshot: {
        conversationId: input.conversationId,
        messageId,
        requestId: input.requestId,
        // 仅记录查询长度和 hash，不记录完整内容
        queryLength: input.userQuery.length,
        queryHash: crypto
          .createHash("sha256")
          .update(input.userQuery)
          .digest("hex")
          .slice(0, 16),
        hasAttachments: (input.attachmentRefs?.length ?? 0) > 0,
      },
    })
  } catch (error) {
    logger.error("[conversation-orchestrator] started 审计写入失败", {
      answerId,
      traceId,
      error: error instanceof Error ? error.message : "未知错误",
    })
  }
}

/** 写 answer.composition.completed 审计 */
async function writeCompletedAudit(
  ctx: OrchestratorWorkspaceContext,
  answerId: string,
  traceId: string,
  messageId: string,
  conversationId: string,
  intent: ConversationIntent,
  answerMode: AnswerMode,
  actor: string,
  quality: AnswerViewModel["quality"],
): Promise<void> {
  try {
    await writeAuditLog({
      actor,
      action: AuditAction.ANSWER_COMPOSITION_COMPLETED,
      targetType: "answer",
      targetId: answerId,
      workspaceId: ctx.workspaceId,
      traceId,
      riskLevel: "low",
      contextSnapshot: {
        conversationId,
        messageId,
        intent,
        answerMode,
        status: "completed",
        structureScore: quality.structureScore,
        readabilityScore: quality.readabilityScore,
        evidenceCoverageScore: quality.evidenceCoverageScore,
        formatValid: quality.formatValid,
        fallbackApplied: quality.fallbackApplied,
        issueCount: quality.issues.length,
      },
    })
  } catch (error) {
    logger.error("[conversation-orchestrator] completed 审计写入失败", {
      answerId,
      traceId,
      error: error instanceof Error ? error.message : "未知错误",
    })
  }
}

/** 写 answer.composition.partial 审计 */
async function writePartialAudit(
  ctx: OrchestratorWorkspaceContext,
  answerId: string,
  traceId: string,
  messageId: string,
  conversationId: string,
  intent: ConversationIntent,
  answerMode: AnswerMode,
  actor: string,
  reason: string,
): Promise<void> {
  try {
    await writeAuditLog({
      actor,
      action: AuditAction.ANSWER_COMPOSITION_PARTIAL,
      targetType: "answer",
      targetId: answerId,
      workspaceId: ctx.workspaceId,
      traceId,
      riskLevel: "low",
      contextSnapshot: {
        conversationId,
        messageId,
        intent,
        answerMode,
        status: "partial",
        reason,
      },
    })
  } catch (error) {
    logger.error("[conversation-orchestrator] partial 审计写入失败", {
      answerId,
      traceId,
      error: error instanceof Error ? error.message : "未知错误",
    })
  }
}

/** 写 answer.composition.failed 审计 */
async function writeFailedAudit(
  ctx: OrchestratorWorkspaceContext,
  answerId: string,
  traceId: string,
  messageId: string,
  conversationId: string,
  actor: string,
  errorMessage: string,
): Promise<void> {
  try {
    await writeAuditLog({
      actor,
      action: AuditAction.ANSWER_COMPOSITION_FAILED,
      targetType: "answer",
      targetId: answerId,
      workspaceId: ctx.workspaceId,
      traceId,
      riskLevel: "medium",
      contextSnapshot: {
        conversationId,
        messageId,
        status: "failed",
        // 仅记录错误类型和长度，不泄露完整错误详情
        errorType: errorMessage.slice(0, 50),
      },
    })
  } catch (error) {
    logger.error("[conversation-orchestrator] failed 审计写入失败", {
      answerId,
      traceId,
      error: error instanceof Error ? error.message : "未知错误",
    })
  }
}

/**
 * 写 answer.stream.cancelled 审计（第 2 批新增）。
 *
 * 客户端断开 / AbortSignal 触发 / 超时时记录。
 */
async function writeStreamCancelledAudit(
  ctx: OrchestratorWorkspaceContext,
  answerId: string,
  traceId: string,
  messageId: string,
  conversationId: string,
  actor: string,
  reason: string,
): Promise<void> {
  try {
    await writeAuditLog({
      actor,
      action: AuditAction.ANSWER_STREAM_CANCELLED,
      targetType: "answer",
      targetId: answerId,
      workspaceId: ctx.workspaceId,
      traceId,
      riskLevel: "low",
      contextSnapshot: {
        conversationId,
        messageId,
        status: "cancelled",
        reason: reason.slice(0, 100),
      },
    })
  } catch (error) {
    logger.error("[conversation-orchestrator] cancelled 审计写入失败", {
      answerId,
      traceId,
      error: error instanceof Error ? error.message : "未知错误",
    })
  }
}

// ============================================================
// 导出辅助函数（供测试使用）
// ============================================================

export { buildBlockedAnswer as _buildBlockedAnswerForTest }

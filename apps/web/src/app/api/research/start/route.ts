/**
 * PR-3 — POST /api/research/start
 *
 * 接收 ResearchRequestInput,内部:
 *  1. RBAC=MEMBER
 *  2. workspaceId 隔离
 *  3. idempotencyKey 去重(同 key 不重开 workflow)
 *  4. 调 research-orchestrator(8 节点 workflow)
 *  5. 同步返回 {  workflowRunId, traceId, status } 或 { status: 'awaiting_approval', approvalCheckpointId }
 *
 * ⚠️ 不发起任何搜索 / connector call(由 orchestrator 内部走 OpenClaw)
 */

import { z } from "zod"
import { prisma } from "@/lib/prisma"
import { logger } from "@/lib/logger"
import { successResponse, errorResponse } from "@/lib/api-utils"
import { withRBAC } from "@/lib/server/api-handler"
import type { WorkspaceContext } from "@/lib/workspace"
import { auth } from "@/lib/auth"
import { writeAuditLog, actorFromSession } from "@/lib/server/audit"
import {
  ResearchRequestInputSchema,
  AuditAction,
  type ResearchRunResult,
} from "@orrix/agent-os/event-contracts"
import { runResearchOrchestrator } from "@/lib/server/workflow/research-orchestrator"
import { selectModel } from "@/lib/server/model-router"
import { callLlmText } from "@/lib/server/llm-provider"
import { auditedWrite } from "@/lib/server/audited-write"

const RequestSchema = ResearchRequestInputSchema.extend({
  idempotencyKey: z.string().min(1).max(128).optional(),
})

export const POST = withRBAC<{ params: Promise<Record<string, string>> }>(
  async (request: Request, ctx: WorkspaceContext) => {
    try {
      const raw = await request.json().catch(() => null)
      if (!raw) return errorResponse("请求体无效", 400)
      const parsed = RequestSchema.safeParse(raw)
      if (!parsed.success) {
        const detail = parsed.error.issues
          .map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`)
          .join("; ")
        return errorResponse(`参数校验失败: ${detail}`, 400)
      }
      const input = parsed.data

      // 1) idempotency 防重
      if (input.idempotencyKey) {
        const existing = await prisma.workflowRun.findFirst({
          where: {
            workspaceId: ctx.workspaceId,
            inputContext: {
              path: ["idempotencyKey"],
              equals: input.idempotencyKey,
            },
          },
          orderBy: { startedAt: "desc" },
        })
        if (existing) {
          // idempotency hit;不写 log(避免 verbosity)
          return successResponse({
            taskId: (existing.inputContext as { taskId?: string })?.taskId ?? "",
            workflowRunId: existing.runId,
            traceId: (existing.inputContext as { traceId?: string })?.traceId ?? "",
            status: existing.status,
            idempotencyReplayed: true,
          })
        }
      }

      // 1) 提前声明标识符 — 供后续 audit/RBAC 引用
      const actor = await actorFromSession()
      const traceId = `trace-${crypto.randomUUID()}`
      const taskId = `task-${crypto.randomUUID()}`
      const workflowRunId = `wfr-${crypto.randomUUID()}`

      // 2) M3 RBAC 强化:workspaceId 必须从 session/membership 派生,
      //    调用方不得通过 HTTP body 注入 workspaceId(此路由不解析 body 中的 workspaceId)
      //    by RBAC 中间件已保证 ctx.workspaceId 来自 session,这里再做一次 membership 反查:
      const sessionUserId = (await auth())?.user?.id ?? ""
      const membership = sessionUserId
        ? await prisma.workspaceMember.findFirst({
            where: { workspaceId: ctx.workspaceId, userId: sessionUserId },
          })
        : null
      if (!membership) {
        await writeAuditLog({
          actor: actor ?? "system",
          action: AuditAction.RBAC_DENIED,
          targetType: "research_run",
          targetId: workflowRunId,
          workspaceId: ctx.workspaceId,
          riskLevel: "high",
          contextSnapshot: {
            failureReason: "workspace_membership_missing",
            requestedWorkspaceId: ctx.workspaceId,
            sessionUserId,
          },
          detail: `research.start 被拒绝: 当前 session 不是 workspace ${ctx.workspaceId} 成员`,
          workflowRunId,
          traceId,
        })
        return errorResponse("当前会话无权访问该 workspace", 403)
      }
      // 检查是否需要审批(L3/L4 + high/critical)
      const needsApproval = input.automationLevel === "L3" || input.automationLevel === "L4"
        || input.riskLevel === "high" || input.riskLevel === "critical"
      if (needsApproval && !["ADMIN", "OWNER"].includes(membership.role)) {
        await writeAuditLog({
          actor: actor ?? "system",
          action: AuditAction.APPROVAL_REQUESTED,
          targetType: "research_run",
          targetId: workflowRunId,
          workspaceId: ctx.workspaceId,
          riskLevel: "high",
          contextSnapshot: {
            automationLevel: input.automationLevel,
            riskLevel: input.riskLevel,
            membershipRole: membership.role,
            reason: "L3/L4/high/critical needs ApprovalCheckpoint",
          },
          detail: `research.start 触发审批: automationLevel=${input.automationLevel}, riskLevel=${input.riskLevel}`,
          workflowRunId,
          traceId,
        })
      }

      // 写 research.requested audit
      await auditedWrite(
        {
          actor,
          action: AuditAction.RESEARCH_REQUESTED,
          targetType: "research_run",
          targetId: workflowRunId,
          workspaceId: ctx.workspaceId,
          riskLevel: input.riskLevel === "critical" ? "high" : input.riskLevel === "high" ? "high" : "low",
          automationLevel: input.automationLevel === "L4" ? "L4" : input.automationLevel === "L3" ? "L3" : "L2",
          triggeredBy: "user",
          traceId,
          workflowRunId,
          detail: `ResearchRequestInput 收到: query="${input.query.slice(0, 80)}"`,
          contextSnapshot: {
            taskId,
            query: input.query.slice(0, 200),
            audience: input.audience,
            purpose: input.purpose,
            depth: input.depth,
            chartPolicy: input.chartPolicy,
            industryId: input.industryId ?? "generic",
            idempotencyKey: input.idempotencyKey ?? null,
          },
        },
        async () => null,
      )

      // 3) 启动 workflow(同步执行,因为我们的 8 节点足够快;真实生产可改 fire-and-forget)
      let result: ResearchRunResult
      try {
        result = await runResearchOrchestrator({
          request: input,
          idempotencyKey: input.idempotencyKey,
          workspaceId: ctx.workspaceId,
          llmComplete: async (prompt: string): Promise<string> => {
            const decision = await selectModel({
              taskType: "analysis",
              riskLevel: input.riskLevel === "critical" ? "high" : input.riskLevel,
              estimatedTokens: Math.ceil(prompt.length / 4),
              workspaceId: ctx.workspaceId,
            })
            return callLlmText({
              provider: decision.provider,
              model: decision.model,
              systemPrompt: "You are a research assistant. Respond with valid JSON only.",
              userPrompt: prompt,
              maxTokens: 4096,
            })
          },
          publishEvent: undefined,
        })
      } catch (err) {
        logger.error("research: orchestrator 失败")
        return errorResponse(
          `workflow 执行失败: ${err instanceof Error ? err.message : String(err)}`,
          500,
        )
      }

      // 4) 同步响应
      return successResponse({
        taskId: result.taskId,
        workflowRunId: result.workflowRunId,
        traceId: result.traceId,
        status: result.status,
        reportId: result.reportId,
        reportRevision: result.reportRevision,
        qualityStatus: result.qualityStatus,
        qualityScore: result.qualityScore,
        qualityIssues: result.qualityIssues,
        approvalCheckpointId: result.approvalCheckpointId,
        evaluationReportId: result.evaluationReportId,
        executionSummaryId: result.executionSummaryId,
        rewriteCount: result.rewriteCount,
        previousRevisionId: result.previousRevisionId,
        failureReason: result.failureReason,
      })
    } catch (err) {
      logger.error("research: start 路由异常")
      return errorResponse(
        `research.start 内部错误: ${err instanceof Error ? err.message : String(err)}`,
        500,
      )
    }
  },
  "MEMBER",
)

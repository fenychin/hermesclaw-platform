/**
 * Search Dispatch API — 派发联网搜索任务
 *
 * 三域边界：apps/web 路由薄壳。
 * - 仅做鉴权 / 参数校验 / 写 AuditLog
 * - 所有控制逻辑（意图路由 / 策略 / 计划）走 hermes-kernel
 * - 不直接 import 执行层 engine
 */

import { z } from "zod"
import { Prisma } from "@/generated/prisma-v2/client"
import { prisma } from "@/lib/prisma"
import { logger } from "@/lib/logger"
import { successResponse, errorResponse } from "@/lib/api-utils"
import { withRBAC } from "@/lib/server/api-handler"
import type { WorkspaceContext } from "@/lib/workspace"
import { writeAuditLog, actorFromSession, createAuditEntry, updateAuditEntry } from "@/lib/server/audit"
import {
  createSearchIntentRouter,
  createSearchPolicy,
  createSearchWorkflowPlanner,
  buildSearchTaskEnvelope,
  resolveFailureAction,
} from "@hermesclaw/hermes-kernel"

const DispatchSchema = z.object({
  query: z.string().min(1, "query 不能为空"),
  mode: z.enum([
    "direct_url_fetch",
    "company_discovery",
    "official_website_validation",
    "social_footprint_search",
    "industry_research",
  ]).optional(),
  workflowRunId: z.string().min(1).optional(),
  // traceId 必填：保证审计日志与 ReasoningTrace 可双向追溯
  traceId: z.string().min(1, "traceId 不能为空，请先在前端生成追踪 ID"),
  industryId: z.string().optional(),
  agentId: z.string().optional(),
  maxResults: z.number().int().positive().max(50).optional(),
  depth: z.enum(["quick", "standard", "deep"]).optional(),
  allowedDomains: z.array(z.string()).optional(),
  blockedDomains: z.array(z.string()).optional(),
  browserProfileId: z.string().optional(),
})

export const POST = withRBAC<{ params: Promise<Record<string, string>> }>(
  async (request: Request, ctx: WorkspaceContext) => {
    const rawBody = await request.json().catch(() => null)
    if (!rawBody) return errorResponse("请求体无效", 400)
    const parsed = DispatchSchema.safeParse(rawBody)
    if (!parsed.success) {
      // 暴露字段路径（如 "traceId: 不能为空"），便于前端定位缺字段
      const detail = parsed.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`).join("; ")
      return errorResponse(`参数校验失败: ${detail}`, 400)
    }
    const input = parsed.data

    // 1. workspaceMaxAutomationLevel 注入策略引擎
    let workspaceAutomation: "L1" | "L2" | "L3" | "L4" | undefined
    try {
      const ws = await prisma.workspaceSettings.findUnique({
        where: { workspaceId: ctx.workspaceId },
        select: { defaultModel: true },
      })
      workspaceAutomation = (ws?.defaultModel as "L1" | "L2" | "L3" | "L4") ?? undefined
    } catch {
      // ignore
    }

    // 2. Hermes 内核：意图路由 + 策略 + 计划
    const router = createSearchIntentRouter()
    const policy = createSearchPolicy({ workspaceMaxAutomationLevel: workspaceAutomation })
    const intent = router.route({ rawText: input.query, mode: input.mode })

    if (input.maxResults) intent.maxResults = input.maxResults
    if (input.depth) intent.depth = input.depth
    if (input.allowedDomains) intent.allowedDomains = input.allowedDomains
    if (input.blockedDomains) intent.blockedDomains = input.blockedDomains

    const policyResult = policy.evaluate(intent)
    const planner = createSearchWorkflowPlanner()
    const { plan } = planner.plan(intent, policyResult)

    // 3. 任务标识生成（traceId 必填由 schema 保证，不做服务端兜底，避免审计断链）
    const taskId = `search-${crypto.randomUUID()}`
    // SearchTask.workflowRunId 是可空外键：caller 传了真实 runId（来自父工作流）
    // 则用之；caller 未传（独立搜索任务）则留 null，不生成占位 runId（占位 runId
    // 不存在于 WorkflowRun 表，违反外键约束）
    const workflowRunId = input.workflowRunId ?? null
    const traceId = input.traceId!

    // 4. 写 SearchTask 与 AuditLog（预记录模式）
    const actor = await actorFromSession()
    const auditEntry = await createAuditEntry({
      actor,
      action: "search.dispatch",
      targetType: "search",
      targetId: taskId,
      detail: `派发搜索任务: ${intent.type}`,
      riskLevel: policyResult.riskLevel === "L3_high" || policyResult.riskLevel === "L4_critical" ? "high" : "medium",
      workspaceId: ctx.workspaceId,
      automationLevel: workspaceAutomation ?? "L2",
      triggeredBy: "user",
      contextSnapshot: {
        intentType: intent.type,
        engineType: policyResult.enginePreference[0],
        approvalRequired: policyResult.requiresApproval,
      },
    })

    try {
      const persisted = await prisma.searchTask.create({
        data: {
          taskId,
          workspaceId: ctx.workspaceId,
          workflowRunId,
          traceId,
          industryId: input.industryId,
          agentId: input.agentId,
          userId: ctx.userId!,
          intentType: intent.type,
          riskLevel: policyResult.riskLevel,
          engineType: policyResult.enginePreference[0] ?? "general",
          approvalStatus: policyResult.requiresApproval ? "pending" : "approved",
          query: intent.query,
          targetJson: {
            entities: intent.entities,
            allowedDomains: intent.allowedDomains,
            blockedDomains: intent.blockedDomains,
            maxResults: intent.maxResults,
            depth: intent.depth,
          } as unknown as Prisma.InputJsonValue,
          planJson: plan as unknown as Prisma.InputJsonValue,
          executionStatus: "dispatched",
        },
      })

      // 5. 高风险：同步触发审批 checkpoint
      let approvalCheckpointId: string | undefined
      if (policyResult.requiresApproval) {
        const checkpointId = `cp-${crypto.randomUUID()}`
        await prisma.approvalCheckpoint.create({
          data: {
            checkpointId,
            workspaceId: ctx.workspaceId,
            taskId,
            workflowRunId,
            decision: "pending",
            triggerReason: `搜索任务风险等级 ${policyResult.riskLevel}（意图: ${intent.type}）`,
            riskLevel: policyResult.riskLevel,
            automationLevel: workspaceAutomation ?? "L3",
            actionSummary: `search.dispatch：${intent.query.slice(0, 60)}`,
            inputSnapshot: {
              intent,
              policy: policyResult,
              plan,
            } as unknown as Prisma.InputJsonValue,
            policySnapshotVersion: "1.0.0",
            expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
          },
        })
        approvalCheckpointId = checkpointId
      }

      // 6. 构造派发给 OpenClaw 的 SearchTaskEnvelope（不回传，仅服务端保留映射）
      const envelope = buildSearchTaskEnvelope({
        intent,
        policy: policyResult,
        workflowRunId,
        traceId,
        workspaceId: ctx.workspaceId,
        industryId: input.industryId ?? "default",
        agentId: input.agentId ?? ctx.userId ?? "anonymous",
      })
      envelope.taskId = taskId

      await updateAuditEntry({
        auditId: auditEntry.auditId,
        status: "success",
        detail: `派发成功: taskId=${taskId}, approvalPending=${policyResult.requiresApproval}`,
      })

      void writeAuditLog({
        actor,
        action: "search.task.dispatched",
        targetType: "search_task",
        targetId: taskId,
        detail: `workflowRunId=${workflowRunId} traceId=${traceId}`,
        riskLevel: policyResult.riskLevel === "L3_high" || policyResult.riskLevel === "L4_critical" ? "high" : "medium",
        workspaceId: ctx.workspaceId,
        workflowRunId,
      }).catch(() => {})

      return successResponse({
        taskId: persisted.taskId,
        workflowRunId,
        traceId,
        intent,
        policy: policyResult,
        plan,
        approvalCheckpointId,
        envelope: {
          taskId: envelope.taskId,
          engineType: envelope.engineType,
          riskLevel: envelope.riskLevel,
          approvalStatus: envelope.approvalStatus,
        },
      })
    } catch (error) {
      await updateAuditEntry({
        auditId: auditEntry.auditId,
        status: "failed",
        detail: `派发失败: ${error instanceof Error ? error.message : "未知错误"}`,
      })
      logger.error("[search/dispatch] 派发失败", { taskId, error: error instanceof Error ? error.message : String(error) })
      // 静默调用 resolveFailureAction：表明派发失败属于系统错误，应失败而非重试
      void resolveFailureAction("network_error", 0, 1)
      return errorResponse("搜索任务派发失败", 500)
    }
  },
  "MEMBER",
)
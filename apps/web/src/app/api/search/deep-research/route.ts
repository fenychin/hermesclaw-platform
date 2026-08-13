/**
 * Deep Research API — 深度研究端点
 *
 * Phase 2.3: 当 frontendPrimary === "deep_research" 时，
 * 走多轮迭代搜索 + 综合报告生成路径，而非普通搜索任务。
 *
 * P2-2.5 修复(2026-07-17):接入审计闭环 (方案B, 复用 orchestrator 基础设施)。
 *   原实现裸调 executeDeepResearch, 无 SearchTask / AuditLog / SearchEvidenceRecord,
 *   导致深度研究在审计链路上是空白, 违反 AGENTS §6.2 "所有 task 操作必须写 AuditLog"。
 *   现改为:
 *   1. 创建 SearchTask (intentType=industry_research, engineType=general)
 *   2. 写 deep_research.dispatched AuditLog
 *   3. 调 executeDeepResearch (实际研究逻辑不变)
 *   4. 成功: upsert SearchEvidenceRecord (resultSnippets 从 synthesis/rounds 提取) +
 *          写 deep_research.executed AuditLog + 更新 SearchTask=succeeded
 *   5. 失败: 写 deep_research.failed AuditLog + 更新 SearchTask=failed
 *   6. degraded: 写 deep_research.degraded AuditLog + 更新 SearchTask=succeeded (带 degraded 标记)
 *
 * 三域边界：apps/web 路由薄壳。
 */

import { z } from "zod"
import crypto from "crypto"
import { logger } from "@/lib/logger"
import { successResponse, errorResponse } from "@/lib/api-utils"
import { withRBAC } from "@/lib/server/api-handler"
import type { WorkspaceContext } from "@/lib/workspace"
import { executeDeepResearch } from "@/lib/server/search/deep-research-engine"
import { prisma } from "@/lib/prisma"
import { writeAuditLog, actorFromSession } from "@/lib/server/audit"

const DeepResearchSchema = z.object({
  query: z.string().min(1, "query 不能为空"),
  maxIterations: z.number().int().min(1).max(10).optional(),
  days: z.number().int().min(1).max(30).optional(),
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

    // P2-2.5: 接入审计闭环 — 创建 SearchTask + 初始 AuditLog
    const taskId = `dr-${crypto.randomUUID()}`
    const traceId = `trace-${crypto.randomUUID()}`
    const actor = (await actorFromSession().catch(() => "system")) ?? "system"

    const searchTask = await prisma.searchTask.create({
      data: {
        taskId,
        workspaceId: ctx.workspaceId,
        workflowRunId: null, // 独立深度研究任务, 无父 WorkflowRun
        traceId,
        industryId: "generic",
        agentId: "deep-research-engine",
        userId: ctx.userId ?? actor,
        intentType: "industry_research",
        riskLevel: "L2_medium",
        engineType: "general",
        approvalStatus: "auto-approved",
        query: parsed.data.query,
        targetJson: { query: parsed.data.query, mode: "deep_research" },
        planJson: { maxIterations: parsed.data.maxIterations ?? 3, days: parsed.data.days },
        executionStatus: "dispatched",
        attempts: 1,
      },
    })

    void writeAuditLog({
      actor,
      action: "deep_research.dispatched",
      targetType: "search_task",
      targetId: taskId,
      detail: `query=${parsed.data.query.slice(0, 80)} maxIterations=${parsed.data.maxIterations ?? 3}`,
      riskLevel: "low",
      workspaceId: ctx.workspaceId,
      traceId,
      contextSnapshot: {
        taskId,
        query: parsed.data.query.slice(0, 200),
        maxIterations: parsed.data.maxIterations ?? 3,
        days: parsed.data.days,
      },
    }).catch((auditErr) => {
      logger.warn("[search/deep-research] deep_research.dispatched AuditLog 写入失败", {
        taskId, traceId,
        auditError: auditErr instanceof Error ? auditErr.message : String(auditErr),
      })
    })

    try {
      const result = await executeDeepResearch(parsed.data.query, {
        maxIterations: parsed.data.maxIterations,
        days: parsed.data.days,
      })

      const isDegraded = Boolean(result.degraded)
      const isFailure = result.sourceUrls.length === 0 && !isDegraded

      // P2-2.5: upsert SearchEvidenceRecord (从 synthesis + rounds 提取 resultSnippets)
      // DeepResearchRound.findings 是 string[] (非对象数组), 直接作为 snippet 文本
      const resultSnippets = [
        // synthesis 作为主摘要
        {
          url: "",
          title: "深度研究综合报告",
          snippet: result.synthesis.slice(0, 3000),
          sourceKind: "deep-research-synthesis",
          accessMode: "llm-synthesis",
        },
        // 每轮 findings (字符串数组) 作为补充证据
        ...result.rounds.flatMap((r) =>
          r.findings.map((f, idx) => ({
            url: "",
            title: `Round ${r.round} finding ${idx + 1}`,
            snippet: f.slice(0, 800),
            sourceKind: "deep-research-round",
            accessMode: "search-engine",
          })),
        ),
      ]

      await prisma.searchEvidenceRecord.upsert({
        where: { searchTaskId: searchTask.id },
        create: {
          evidencePackId: `evp-${crypto.randomUUID()}`,
          searchTaskId: searchTask.id,
          workspaceId: ctx.workspaceId,
          workflowRunId: "",
          traceId,
          sourceUrls: JSON.stringify(result.sourceUrls),
          resultSnippets: JSON.stringify(resultSnippets),
          generatedAt: new Date(),
          version: "1.0.0",
        },
        update: {
          sourceUrls: JSON.stringify(result.sourceUrls),
          resultSnippets: JSON.stringify(resultSnippets),
          generatedAt: new Date(),
          version: "1.0.0",
        },
      })

      // 更新 SearchTask 终态
      await prisma.searchTask.update({
        where: { id: searchTask.id },
        data: {
          executionStatus: isFailure ? "failed" : "succeeded",
          lastFailureReason: isFailure ? "no_evidence_returned" : (isDegraded ? "degraded_mode" : null),
          lastErrorMessage: isFailure ? "深度研究未返回任何来源 URL" : (isDegraded ? result.stopReason ?? "degraded" : null),
          completedAt: new Date(),
        },
      })

      // 写完成审计
      const auditAction = isFailure
        ? "deep_research.failed"
        : isDegraded
          ? "deep_research.degraded"
          : "deep_research.executed"
      const auditRisk = isFailure ? "high" as const : isDegraded ? "medium" as const : "low" as const

      void writeAuditLog({
        actor,
        action: auditAction,
        targetType: "search_task",
        targetId: taskId,
        detail: `status=${isFailure ? "failed" : isDegraded ? "degraded" : "success"} rounds=${result.totalRounds} sourceUrls=${result.sourceUrls.length} durationMs=${result.totalDurationMs} mode=${result.mode}`,
        riskLevel: auditRisk,
        workspaceId: ctx.workspaceId,
        traceId,
        contextSnapshot: {
          taskId,
          totalRounds: result.totalRounds,
          sourceUrlsCount: result.sourceUrls.length,
          totalDurationMs: result.totalDurationMs,
          mode: result.mode,
          degraded: isDegraded,
          stopReason: result.stopReason,
        },
      }).catch((auditErr) => {
        logger.warn(`[search/deep-research] ${auditAction} AuditLog 写入失败`, {
          taskId, traceId,
          auditError: auditErr instanceof Error ? auditErr.message : String(auditErr),
        })
      })

      return successResponse({
        taskId,
        traceId,
        topic: result.topic,
        totalRounds: result.totalRounds,
        synthesis: result.synthesis,
        sourceUrls: result.sourceUrls,
        totalDurationMs: result.totalDurationMs,
        mode: result.mode,
        degraded: result.degraded,
        rounds: result.rounds.map((r) => ({
          round: r.round,
          queries: r.queries,
          findings: r.findings,
          durationMs: r.durationMs,
        })),
      })
    } catch (err) {
      logger.error("[search/deep-research] 深度研究失败", {
        taskId, traceId,
        error: err instanceof Error ? err.message : String(err),
      })

      // P2-2.5: 失败路径补全 SearchTask 状态 + AuditLog
      const errorMessage = err instanceof Error ? err.message : String(err)
      await prisma.searchTask.update({
        where: { id: searchTask.id },
        data: {
          executionStatus: "failed",
          lastFailureReason: "deep_research_engine_error",
          lastErrorMessage: errorMessage.slice(0, 1000),
          completedAt: new Date(),
        },
      })

      void writeAuditLog({
        actor,
        action: "deep_research.failed",
        targetType: "search_task",
        targetId: taskId,
        detail: `failureReason=deep_research_engine_error error=${errorMessage.slice(0, 500)}`,
        riskLevel: "high",
        workspaceId: ctx.workspaceId,
        traceId,
        contextSnapshot: {
          taskId,
          failureReason: "deep_research_engine_error",
          error: errorMessage.slice(0, 1000),
          stage: "executeDeepResearch",
        },
      }).catch((auditErr) => {
        logger.warn("[search/deep-research] deep_research.failed AuditLog 写入失败", {
          taskId, traceId,
          auditError: auditErr instanceof Error ? auditErr.message : String(auditErr),
        })
      })

      return errorResponse("深度研究执行失败", 500)
    }
  },
  "MEMBER",
)

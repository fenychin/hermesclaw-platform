/**
 * GET /api/harness/cron — Harness Canary 自动 Promote / Rollback 调度
 *
 * Sprint 2 实现要点：
 *  1. 扫描所有 status='canary' 的提案
 *  2. 对每个提案调用 kernel 的 promoteCanaryToActive()
 *     — 未到点 → outcome='pending'
 *     — 到点且 successRate 达标 → outcome='promoted'，提案变 active
 *     — 到点但未达标（或样本不足）→ outcome='rolled-back'
 *  3. 返回汇总：{ checked, promoted, rolledBack, pending, results[] }
 *
 * 兼容性：保留 evaluateOnly 兜底 — 当传 ?evaluate=1 时同步触发新一轮评估。
 *
 * P0-7 修复：
 *  - CRON_SECRET 未配置时拒绝调用（不再跳过校验）
 *  - route 层补 AuditLog（每个 promote/rollback 决策留痕 + 整体运行留痕）
 */
import { NextRequest } from "next/server"
import { logger } from "@/lib/logger"
import { prisma } from "@/lib/prisma"
import { successResponse, errorResponse } from "@/lib/api-utils"
import { promoteCanaryToActive } from "@hermesclaw/hermes-kernel"
// P0-7 修复：补 route 层 AuditLog
import { writeAuditLog } from "@/lib/server/audit"

export const runtime = "nodejs"
export const maxDuration = 60

interface CanaryCheckResult {
  workspaceId: string
  proposalId: string
  outcome: "promoted" | "rolled-back" | "pending" | "skipped"
  message: string
  metrics?: unknown
}

export async function GET(request: NextRequest) {
  // P0-7 修复：CRON_SECRET 必须配置且必须匹配（不再允许未配置即放行）
  const secret = process.env.CRON_SECRET
  if (!secret) {
    logger.error("[harness/cron] CRON_SECRET 未配置，拒绝执行（P0-7 安全约束）")
    return errorResponse("CRON_SECRET 未配置，定时任务拒绝执行", 401)
  }
  if (request.headers.get("authorization") !== `Bearer ${secret}`) {
    return errorResponse("未授权的定时任务调用", 401)
  }

  const traceId = `trace-cron-${Date.now()}`
  const startedAt = new Date().toISOString()

  // P0-7 修复：route 层预执行审计
  await writeAuditLog({
    actor: "cron",
    action: "harness.cron.started",
    targetType: "harness",
    targetId: traceId,
    detail: `Harness Canary cron 调度启动`,
    riskLevel: "medium",
    workspaceId: "system",
    traceId,
    contextSnapshot: { startedAt, trigger: "vercel-cron" },
  }).catch((err) => {
    logger.error("[harness/cron] started 审计写入失败", { error: err instanceof Error ? err.message : String(err) })
  })

  try {
    // 一次拉取所有 canary 提案，比按 workspace 循环更高效（cron 调用频率低）
    const canaryProposals = await prisma.harnessProposal.findMany({
      where: { status: "canary" },
      select: {
        id: true,
        proposalId: true,
        workspaceId: true,
        canaryStartedAt: true,
        canaryWindowHours: true,
      },
      orderBy: { canaryStartedAt: "asc" },
    })

    let promoted = 0
    let rolledBack = 0
    let pending = 0
    const details: CanaryCheckResult[] = []

    for (const proposal of canaryProposals) {
      try {
        const result = await promoteCanaryToActive(
          { proposalId: proposal.id, workspaceId: proposal.workspaceId, actor: "cron" },
          { prisma },
        )
        if (result.outcome === "promoted") promoted += 1
        else if (result.outcome === "rolled-back") rolledBack += 1
        else if (result.outcome === "pending") pending += 1

        details.push({
          workspaceId: proposal.workspaceId,
          proposalId: proposal.proposalId,
          outcome: result.outcome,
          message: result.message,
          metrics: result.metrics,
        })

        // P0-7 修复：每个 promote/rollback 决策写 AuditLog（pending 不写，减少噪音）
        if (result.outcome === "promoted" || result.outcome === "rolled-back") {
          await writeAuditLog({
            actor: "cron",
            action: result.outcome === "promoted" ? "harness.canary.promoted" : "harness.canary.rolled-back",
            targetType: "harnessProposal",
            targetId: proposal.proposalId,
            detail: `Canary 提案 ${result.outcome}: ${result.message}`,
            riskLevel: result.outcome === "rolled-back" ? "high" : "medium",
            workspaceId: proposal.workspaceId,
            traceId,
            contextSnapshot: {
              proposalId: proposal.proposalId,
              outcome: result.outcome,
              metrics: result.metrics,
            },
          }).catch((err) => {
            logger.error("[harness/cron] canary 决策审计写入失败", {
              proposalId: proposal.proposalId,
              error: err instanceof Error ? err.message : String(err),
            })
          })
        }
      } catch (err) {
        logger.warn("Harness cron: canary 评估失败", {
          proposalId: proposal.proposalId,
          workspaceId: proposal.workspaceId,
          error: err instanceof Error ? err.message : "未知错误",
        })
        details.push({
          workspaceId: proposal.workspaceId,
          proposalId: proposal.proposalId,
          outcome: "skipped",
          message: err instanceof Error ? err.message : "评估异常",
        })

        // P0-7 修复：评估异常也写审计
        await writeAuditLog({
          actor: "cron",
          action: "harness.canary.eval.failed",
          targetType: "harnessProposal",
          targetId: proposal.proposalId,
          detail: `Canary 评估异常: ${err instanceof Error ? err.message : "未知错误"}`,
          riskLevel: "high",
          workspaceId: proposal.workspaceId,
          traceId,
          contextSnapshot: {
            proposalId: proposal.proposalId,
            error: err instanceof Error ? err.message : String(err),
          },
        }).catch(() => {})
      }
    }

    // P0-7 修复：route 层完成审计
    await writeAuditLog({
      actor: "cron",
      action: "harness.cron.completed",
      targetType: "harness",
      targetId: traceId,
      detail: `Harness Canary cron 调度完成: checked=${canaryProposals.length}, promoted=${promoted}, rolledBack=${rolledBack}, pending=${pending}`,
      riskLevel: "low",
      workspaceId: "system",
      traceId,
      contextSnapshot: {
        startedAt,
        completedAt: new Date().toISOString(),
        checked: canaryProposals.length,
        promoted,
        rolledBack,
        pending,
      },
    }).catch((err) => {
      logger.error("[harness/cron] completed 审计写入失败", { error: err instanceof Error ? err.message : String(err) })
    })

    return successResponse({
      checked: canaryProposals.length,
      promoted,
      rolledBack,
      pending,
      details,
      evaluatedAt: new Date().toISOString(),
      traceId,
    })
  } catch (error) {
    // P0-7 修复：整体失败审计
    await writeAuditLog({
      actor: "cron",
      action: "harness.cron.failed",
      targetType: "harness",
      targetId: traceId,
      detail: `Harness Canary cron 调度失败: ${error instanceof Error ? error.message : "未知错误"}`,
      riskLevel: "high",
      workspaceId: "system",
      traceId,
      contextSnapshot: {
        startedAt,
        failedAt: new Date().toISOString(),
        error: error instanceof Error ? error.message : String(error),
      },
    }).catch(() => {})

    logger.error("Harness cron: 失败", {
      error: error instanceof Error ? error.message : "未知错误",
    })
    return errorResponse(
      `定时评估失败: ${error instanceof Error ? error.message : "未知错误"}`,
    )
  }
}

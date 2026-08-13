/**
 * Search Handoff Resolve API —— 人工接管决策端点
 *
 * P2-2.1 修复(2026-07-17)：非阻塞改造后, 此端点承接完整完成逻辑
 * - 原 captcha-handoff-impl 的 captured content upsert + status→succeeded 逻辑迁移至此
 * - captured HTML 不再写入 SearchActionReceipt.errorMessage (hacky prefix),
 *   改为直接 upsert SearchEvidenceRecord.resultSnippets (正常字段)
 * - 决策落库 ApprovalCheckpoint 后, approved 时:
 *   1. upsert SearchEvidenceRecord (resultSnippets + sourceUrls)
 *   2. 更新 SearchTask.executionStatus = succeeded
 *   3. 写 search.handoff.completed AuditLog
 *
 * 由前端 captcha-handoff 弹窗调用：
 *   POST /api/search/handoff/[id]/resolve
 *   body: { decision: "approved" | "rejected", capturedHtml?, capturedScreenshot?, finalUrl?, note? }
 */
import { z } from "zod"
import { prisma } from "@/lib/prisma"
import { logger } from "@/lib/logger"
import { successResponse, errorResponse } from "@/lib/api-utils"
import { withRBAC } from "@/lib/server/api-handler"
import type { WorkspaceContext } from "@/lib/workspace"
import { writeAuditLog, actorFromSession } from "@/lib/server/audit"
import crypto from "crypto"

const ResolveSchema = z.object({
  decision: z.enum(["approved", "rejected", "continue", "cancel"]),
  capturedHtml: z.string().max(500_000).optional(),
  capturedScreenshot: z.string().max(2_000_000).optional(),
  note: z.string().max(500).optional(),
  // SEARCH-P2-#101：可选 finalUrl（CF 跳转后真实落地 URL）
  finalUrl: z.string().url().optional(),
})

export const POST = withRBAC<{ params: Promise<{ id: string }> }>(
  async (request: Request, ctx: WorkspaceContext, { params }) => {
    try {
      const { id } = await params
      if (!id) return errorResponse("缺少 task id", 400)

      const rawBody = await request.json().catch(() => null)
      if (!rawBody) return errorResponse("请求体无效", 400)
      const parsed = ResolveSchema.safeParse(rawBody)
      if (!parsed.success) {
        return errorResponse(`参数校验失败: ${parsed.error.issues.map((i) => i.message).join("; ")}`, 400)
      }
      const input = parsed.data

      // 找到该 task 的 handoff checkpoint
      const checkpoint = await prisma.approvalCheckpoint.findFirst({
        where: {
          taskId: id,
          actionSummary: { startsWith: "search.handoff:" },
          workspaceId: ctx.workspaceId,
        },
        orderBy: { createdAt: "desc" },
      })

      if (!checkpoint) return errorResponse("未找到对应的人工接管 checkpoint", 404)
      if (checkpoint.decision !== "pending") {
        return errorResponse(`checkpoint 已处于 ${checkpoint.decision} 状态，无需重复决策`, 409)
      }

      const decidedBy = (await actorFromSession().catch(() => "unknown")) as string
      await prisma.approvalCheckpoint.update({
        where: { id: checkpoint.id },
        data: {
          decision: input.decision,
          decidedAt: new Date(),
          decidedBy,
        },
      })

      // P2-2.1: approved 时承接完整完成逻辑 (原 captcha-handoff-impl 的 captured content 处理)
      // captured HTML 直接写入 SearchEvidenceRecord.resultSnippets (不再用 errorMessage hack)
      if (input.decision === "approved") {
        const task = await prisma.searchTask.findFirst({
          where: { taskId: id, workspaceId: ctx.workspaceId },
          select: {
            id: true,
            workspaceId: true,
            workflowRunId: true,
            traceId: true,
            engineType: true,
          },
        })

        if (task) {
          // 1. upsert SearchEvidenceRecord (captured content → resultSnippets 正常字段)
          if (input.capturedHtml) {
            const resolvedUrl = input.finalUrl ?? ""
            try {
              await prisma.searchEvidenceRecord.upsert({
                where: { searchTaskId: task.id },
                create: {
                  evidencePackId: `evp-${crypto.randomUUID()}`,
                  searchTaskId: task.id,
                  workspaceId: task.workspaceId,
                  workflowRunId: task.workflowRunId ?? "",
                  traceId: task.traceId,
                  sourceUrls: JSON.stringify(resolvedUrl ? [resolvedUrl] : []),
                  resultSnippets: JSON.stringify([
                    {
                      url: resolvedUrl,
                      title: "Captured by human handoff",
                      snippet: input.capturedHtml.slice(0, 3000),
                      sourceKind: "human-handoff",
                      accessMode: "human-handoff",
                    },
                  ]),
                  generatedAt: new Date(),
                  version: "1.0.0",
                },
                update: {
                  sourceUrls: JSON.stringify(resolvedUrl ? [resolvedUrl] : []),
                  resultSnippets: JSON.stringify([
                    {
                      url: resolvedUrl,
                      title: "Captured by human handoff",
                      snippet: input.capturedHtml.slice(0, 3000),
                      sourceKind: "human-handoff",
                      accessMode: "human-handoff",
                    },
                  ]),
                  generatedAt: new Date(),
                  version: "1.0.0",
                },
              })
            } catch (err) {
              logger.warn("[handoff/resolve] SearchEvidenceRecord upsert 失败", {
                taskId: id,
                error: err instanceof Error ? err.message : String(err),
              })
            }
          }

          // 2. 更新 SearchTask 为 succeeded (approved 且有 captured content 时)
          //    approved 但无 captured content: 保持 handoff_pending (用户仅批准但未提供内容)
          if (input.capturedHtml) {
            try {
              await prisma.searchTask.update({
                where: { id: task.id },
                data: {
                  executionStatus: "succeeded",
                  lastFailureReason: null,
                  lastErrorMessage: null,
                  completedAt: new Date(),
                },
              })
            } catch (err) {
              logger.warn("[handoff/resolve] SearchTask 状态更新为 succeeded 失败", {
                taskId: id,
                error: err instanceof Error ? err.message : String(err),
              })
            }
          } else {
            // approved 但无 captured content: 标记为 failed (接受失败优于接受谎言)
            // 用户批准接管但未提供 captured content, 无法产生真实证据
            try {
              await prisma.searchTask.update({
                where: { id: task.id },
                data: {
                  executionStatus: "failed",
                  lastFailureReason: "browser_session_lost",
                  lastErrorMessage: "用户已批准接管但未提供 captured content",
                  completedAt: new Date(),
                },
              })
            } catch (err) {
              logger.warn("[handoff/resolve] SearchTask 状态更新为 failed 失败", {
                taskId: id,
                error: err instanceof Error ? err.message : String(err),
              })
            }
          }
        }
      } else if (input.decision === "continue") {
        // P2-3.1: inline 接管 - 用户选择「继续尝试」
        // SearchTask 直接置 succeeded (AI 用现有数据继续, 不依赖浏览器 session)
        // 不标 checkpoint.expired — 用户主动决策, 与 24h 自然过期是两个语义
        // capturedHtml 可选: 有则继续 upsert evidence 供前端 evidence 抽屉展示;
        //   无则不写 evidence (避免「无内容显示」误报)
        const task = await prisma.searchTask.findFirst({
          where: { taskId: id, workspaceId: ctx.workspaceId },
          select: {
            id: true,
            workspaceId: true,
            workflowRunId: true,
            traceId: true,
          },
        })
        if (task) {
          if (input.capturedHtml) {
            const resolvedUrl = input.finalUrl ?? ""
            try {
              await prisma.searchEvidenceRecord.upsert({
                where: { searchTaskId: task.id },
                create: {
                  evidencePackId: `evp-${crypto.randomUUID()}`,
                  searchTaskId: task.id,
                  workspaceId: task.workspaceId,
                  workflowRunId: task.workflowRunId ?? "",
                  traceId: task.traceId,
                  sourceUrls: JSON.stringify(resolvedUrl ? [resolvedUrl] : []),
                  resultSnippets: JSON.stringify([
                    {
                      url: resolvedUrl,
                      title: "Captured by human handoff",
                      snippet: input.capturedHtml.slice(0, 3000),
                      sourceKind: "human-handoff",
                      accessMode: "human-handoff",
                    },
                  ]),
                  generatedAt: new Date(),
                  version: "1.0.0",
                },
                update: {
                  sourceUrls: JSON.stringify(resolvedUrl ? [resolvedUrl] : []),
                  resultSnippets: JSON.stringify([
                    {
                      url: resolvedUrl,
                      title: "Captured by human handoff",
                      snippet: input.capturedHtml.slice(0, 3000),
                      sourceKind: "human-handoff",
                      accessMode: "human-handoff",
                    },
                  ]),
                  generatedAt: new Date(),
                  version: "1.0.0",
                },
              })
            } catch (err) {
              logger.warn("[handoff/resolve] continue 分支 SearchEvidenceRecord upsert 失败", {
                taskId: id,
                error: err instanceof Error ? err.message : String(err),
              })
            }
          }
          try {
            await prisma.searchTask.update({
              where: { id: task.id },
              data: {
                executionStatus: "succeeded",
                lastFailureReason: null,
                lastErrorMessage: null,
                completedAt: new Date(),
              },
            })
          } catch (err) {
            logger.warn("[handoff/resolve] continue 分支 SearchTask 状态更新失败", {
              taskId: id,
              error: err instanceof Error ? err.message : String(err),
            })
          }
        }
      } else if (input.decision === "cancel") {
        // P2-3.1: inline 接管 - 用户选择「取消搜索」
        // 复用 rejected 的 updateMany 写法, lastFailureReason=cancelled_by_user
        try {
          await prisma.searchTask.updateMany({
            where: { taskId: id, workspaceId: ctx.workspaceId },
            data: {
              executionStatus: "failed",
              lastFailureReason: "cancelled_by_user",
              lastErrorMessage: input.note ?? "用户取消搜索",
              completedAt: new Date(),
            },
          })
        } catch (err) {
          logger.warn("[handoff/resolve] cancel 分支 SearchTask 状态更新失败", {
            taskId: id,
            error: err instanceof Error ? err.message : String(err),
          })
        }
      } else {
        // rejected: 更新 SearchTask 为 failed
        try {
          await prisma.searchTask.updateMany({
            where: { taskId: id, workspaceId: ctx.workspaceId },
            data: {
              executionStatus: "failed",
              lastFailureReason: "cancelled_by_user",
              lastErrorMessage: input.note ?? "用户拒绝接管",
              completedAt: new Date(),
            },
          })
        } catch (err) {
          logger.warn("[handoff/resolve] SearchTask 状态更新为 failed (rejected) 失败", {
            taskId: id,
            error: err instanceof Error ? err.message : String(err),
          })
        }
      }

      // 3. 写完成审计日志
      const auditAction =
        input.decision === "approved"
          ? "search.handoff.completed"
          : input.decision === "rejected"
            ? "search.handoff.rejected"
            : input.decision === "continue"
              ? "search.handoff.continue_accepted"
              : "search.handoff.cancelled"
      const auditDetail =
        input.note ??
        (input.decision === "approved"
          ? "用户已通过 captcha 并提交 captured content"
          : input.decision === "rejected"
            ? "用户拒绝接管"
            : input.decision === "continue"
              ? "用户选择继续尝试，AI 用现有数据继续生成报告"
              : "用户取消搜索")
      const auditRisk =
        input.decision === "approved" ? "high" : "medium"
      void writeAuditLog({
        actor: decidedBy,
        action: auditAction,
        targetType: "search_task",
        targetId: id,
        detail: auditDetail,
        riskLevel: auditRisk,
        workspaceId: ctx.workspaceId,
        workflowRunId: checkpoint.workflowRunId ?? undefined,
        contextSnapshot: {
          hasCapturedHtml: Boolean(input.capturedHtml),
          hasCapturedScreenshot: Boolean(input.capturedScreenshot),
          finalUrl: input.finalUrl,
          decision: input.decision,
        },
      }).catch((auditErr) => {
        logger.warn("[handoff/resolve] AuditLog 写入失败", {
          taskId: id,
          auditError: auditErr instanceof Error ? auditErr.message : String(auditErr),
        })
      })

      return successResponse({
        taskId: id,
        checkpointId: checkpoint.checkpointId,
        decision: input.decision,
        decidedAt: new Date().toISOString(),
      })
    } catch (err) {
      logger.error("[search/handoff/resolve] 失败", {
        error: err instanceof Error ? err.message : String(err),
      })
      return errorResponse("处理接管决策失败", 500)
    }
  },
  "MEMBER",
)

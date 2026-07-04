/**
 * Search Handoff Resolve API —— 人工接管决策端点
 *
 * 由前端 captcha-handoff 弹窗调用：
 *   POST /api/search/handoff/[id]/resolve
 *   body: { decision: "approved" | "rejected", capturedHtml?, capturedScreenshot? }
 *
 * 决策落库 ApprovalCheckpoint 后，captcha-handoff-impl 的 waitForHandoffDecision
 * 短轮询（≤10s）会检测到决策并返回 handled=true/false。
 */
import { z } from "zod"
import { prisma } from "@/lib/prisma"
import { logger } from "@/lib/logger"
import { successResponse, errorResponse } from "@/lib/api-utils"
import { withRBAC } from "@/lib/server/api-handler"
import type { WorkspaceContext } from "@/lib/workspace"
import { writeAuditLog, actorFromSession } from "@/lib/server/audit"
// SEARCH-P2-#101：把 captured content 写入 SearchActionReceipt.errorMessage（带协议前缀）
import { CAPTCHA_EVIDENCE_PREFIX } from "@/lib/server/search/captcha-handoff-impl"
import crypto from "crypto"

const ResolveSchema = z.object({
  decision: z.enum(["approved", "rejected"]),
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

      // SEARCH-P2-#101：approved + 有 capturedHtml → 写 SearchActionReceipt（让 captcha-handoff-impl.loadCapturedPageContent 读到）
      if (input.decision === "approved" && input.capturedHtml) {
        try {
          const task = await prisma.searchTask.findFirst({
            where: { taskId: id },
            select: { id: true, workspaceId: true, workflowRunId: true, traceId: true, engineType: true },
          })
          if (task) {
            const b64 = Buffer.from(input.capturedHtml, "utf-8").toString("base64")
            const errorMessage = `${CAPTCHA_EVIDENCE_PREFIX}${b64}`
            const receiptId = `rcpt-${crypto.randomUUID()}`
            await prisma.searchActionReceipt.create({
              data: {
                receiptId,
                searchTaskId: task.id,
                workspaceId: task.workspaceId,
                workflowRunId: task.workflowRunId ?? "",
                traceId: task.traceId,
                engineType: task.engineType,
                outcome: "success",
                executedAt: new Date(),
                sourceUrls: JSON.stringify(input.finalUrl ? [input.finalUrl] : []),
                errorMessage,
                durationMs: 0,
                version: "1.0.0",
              },
            })
          }
        } catch (err) {
          logger.warn("[handoff/resolve] 写 captured content 到 SearchActionReceipt 失败", {
            error: err instanceof Error ? err.message : String(err),
          })
        }
      }

      void writeAuditLog({
        actor: decidedBy,
        action: input.decision === "approved" ? "search.handoff.approved" : "search.handoff.rejected",
        targetType: "search_task",
        targetId: id,
        detail: input.note ?? (input.decision === "approved" ? "用户已通过 captcha" : "用户拒绝接管"),
        riskLevel: input.decision === "approved" ? "high" : "medium",
        workspaceId: ctx.workspaceId,
        workflowRunId: checkpoint.workflowRunId ?? undefined,
        contextSnapshot: {
          hasCapturedHtml: Boolean(input.capturedHtml),
          hasCapturedScreenshot: Boolean(input.capturedScreenshot),
          finalUrl: input.finalUrl,
        },
      }).catch(() => {})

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

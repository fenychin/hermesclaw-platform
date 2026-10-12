/**
 * /api/search/reports/[id] —— 单条报告 CRUD（SEARCH-P2-#102）
 */

import { z } from "zod"
import { prisma } from "@/lib/prisma"
import { logger } from "@/lib/logger"
import { successResponse, errorResponse } from "@/lib/api-utils"
import { withRBAC } from "@/lib/server/api-handler"
import type { WorkspaceContext } from "@/lib/workspace"

export const GET = withRBAC<{ params: Promise<{ id: string }> }>(
  async (_request: Request, ctx: WorkspaceContext, { params }) => {
    try {
      const { id } = await params
      if (!id) return errorResponse("缺少报告 id", 400)

      const report = await prisma.searchReport.findFirst({
        where: { id, workspaceId: ctx.workspaceId },
        select: {
          id: true,
          title: true,
          bodyJson: true,
          sourceUrls: true,
          taskId: true,
          messageId: true,
          // PR-1：补 V2 metadata select
          schemaVersion: true,
          workflowRunId: true,
          traceId: true,
          reportRevision: true,
          promptVersion: true,
          qualityJson: true,
          presentationStatus: true,
          previousRevisionId: true,
          createdAt: true,
          updatedAt: true,
        },
      })
      if (!report) return errorResponse("报告不存在或无权访问", 404)

      let body: unknown = null
      try {
        body = JSON.parse(report.bodyJson)
      } catch {
        // raw 格式无法解析时返回 null
      }

      // PR-1：V1 历史行 schemaVersion=null → 统一缺省 "1.0"
      const schemaVersion = report.schemaVersion ?? "1.0"

      return successResponse({
        id: report.id,
        title: report.title,
        body,
        sourceUrls: safeJsonArray(report.sourceUrls),
        taskId: report.taskId,
        messageId: report.messageId,
        // PR-1：新增 V2 metadata 字段（V1 历史行多为 null）
        schemaVersion,
        workflowRunId: report.workflowRunId ?? null,
        traceId: report.traceId ?? null,
        reportRevision: report.reportRevision ?? null,
        promptVersion: report.promptVersion ?? null,
        quality: report.qualityJson ?? null,
        presentationStatus: report.presentationStatus ?? (schemaVersion === "2.0" ? "published" : null),
        previousRevisionId: report.previousRevisionId ?? null,
        createdAt: report.createdAt,
        updatedAt: report.updatedAt,
      })
    } catch (err) {
      logger.error("[search/reports/[id]] 查询失败", {
        error: err instanceof Error ? err.message : String(err),
      })
      return errorResponse("查询报告失败", 500)
    }
  },
  "VIEWER",
)

const UpdateReportSchema = z.object({
  title: z.string().min(1).max(80).optional(),
})

export const PATCH = withRBAC<{ params: Promise<{ id: string }> }>(
  async (request: Request, ctx: WorkspaceContext, { params }) => {
    try {
      const { id } = await params
      if (!id) return errorResponse("缺少报告 id", 400)

      const rawBody = await request.json().catch(() => null)
      if (!rawBody) return errorResponse("请求体无效", 400)
      const parsed = UpdateReportSchema.safeParse(rawBody)
      if (!parsed.success) {
        return errorResponse(
          `参数校验失败: ${parsed.error.issues.map((i) => i.message).join("; ")}`,
          400,
        )
      }

      const existing = await prisma.searchReport.findFirst({
        where: { id, workspaceId: ctx.workspaceId },
      })
      if (!existing) return errorResponse("报告不存在或无权访问", 404)
      // 仅 owner 可修改（轻量权限）
      if (existing.ownerUserId !== ctx.userId) {
        return errorResponse("无权修改他人报告", 403)
      }

      const updated = await prisma.searchReport.update({
        where: { id },
        data: {
          ...(parsed.data.title ? { title: parsed.data.title } : {}),
          updatedAt: new Date(),
        },
      })

      return successResponse({
        id: updated.id,
        title: updated.title,
        updatedAt: updated.updatedAt,
      })
    } catch (err) {
      logger.error("[search/reports/[id]] 更新失败", {
        error: err instanceof Error ? err.message : String(err),
      })
      return errorResponse("更新报告失败", 500)
    }
  },
  "MEMBER",
)

export const DELETE = withRBAC<{ params: Promise<{ id: string }> }>(
  async (_request: Request, ctx: WorkspaceContext, { params }) => {
    try {
      const { id } = await params
      if (!id) return errorResponse("缺少报告 id", 400)

      const existing = await prisma.searchReport.findFirst({
        where: { id, workspaceId: ctx.workspaceId },
      })
      if (!existing) return errorResponse("报告不存在或无权访问", 404)
      if (existing.ownerUserId !== ctx.userId) {
        return errorResponse("无权删除他人报告", 403)
      }

      await prisma.searchReport.delete({ where: { id } })
      return successResponse({
        id,
        deleted: true,
      })
    } catch (err) {
      logger.error("[search/reports/[id]] 删除失败", {
        error: err instanceof Error ? err.message : String(err),
      })
      return errorResponse("删除报告失败", 500)
    }
  },
  "MEMBER",
)

function safeJsonArray(value: string | null | undefined): string[] {
  if (!value) return []
  try {
    const parsed = JSON.parse(value)
    return Array.isArray(parsed) ? (parsed as string[]) : []
  } catch {
    return []
  }
}
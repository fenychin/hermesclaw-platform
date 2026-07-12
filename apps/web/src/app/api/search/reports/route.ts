/**
 * /api/search/reports —— 深度研究报告收藏 API（SEARCH-P2-#102）
 *
 * GET  列出当前用户的报告（ownerOnly=true 仅自己的；false 全 workspace）
 * POST 落库 SearchReport（接受 bodyJson zod 校验）
 */

import { z } from "zod"
import { prisma } from "@/lib/prisma"
import { logger } from "@/lib/logger"
import { successResponse, errorResponse } from "@/lib/api-utils"
import { withRBAC } from "@/lib/server/api-handler"
import type { WorkspaceContext } from "@/lib/workspace"
import { SearchReportBodySchema } from "@hermesclaw/event-contracts"

const SaveReportSchema = z.object({
  bodyJson: z.string().min(1).max(200_000),
  title: z.string().min(1).max(80).optional(),
  taskId: z.string().optional(),
  messageId: z.string().optional(),
})

export const GET = withRBAC<{ params: Promise<Record<string, string>> }>(
  async (request: Request, ctx: WorkspaceContext) => {
    try {
      const url = new URL(request.url)
      const ownerOnly = url.searchParams.get("ownerOnly") !== "false"
      const q = url.searchParams.get("q") ?? ""
      const take = Math.min(parseInt(url.searchParams.get("take") ?? "20", 10), 100)
      const skip = parseInt(url.searchParams.get("skip") ?? "0", 10) || 0

      const where: Record<string, unknown> = {
        workspaceId: ctx.workspaceId,
      }
      if (ownerOnly) {
        where.ownerUserId = ctx.userId
      }
      if (q) {
        where.title = { contains: q }
      }

      const [reports, total] = await Promise.all([
        prisma.searchReport.findMany({
          where: where as never,
          orderBy: { createdAt: "desc" },
          take,
          skip,
          select: {
            id: true,
            title: true,
            sourceUrls: true,
            taskId: true,
            createdAt: true,
            updatedAt: true,
          },
        }),
        prisma.searchReport.count({ where: where as never }),
      ])

      return successResponse({
        reports: reports.map((r) => ({
          ...r,
          sourceUrls: safeJsonArray(r.sourceUrls),
        })),
        total,
        take,
        skip,
      })
    } catch (err) {
      logger.error("[search/reports] 列表查询失败", {
        error: err instanceof Error ? err.message : String(err),
      })
      return errorResponse("查询报告列表失败", 500)
    }
  },
  "VIEWER",
)

export const POST = withRBAC<{ params: Promise<Record<string, string>> }>(
  async (request: Request, ctx: WorkspaceContext) => {
    try {
      const rawBody = await request.json().catch(() => null)
      if (!rawBody) return errorResponse("请求体无效", 400)
      const parsed = SaveReportSchema.safeParse(rawBody)
      if (!parsed.success) {
        const detail = parsed.error.issues
          .map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`)
          .join("; ")
        return errorResponse(`参数校验失败: ${detail}`, 400)
      }
      const input = parsed.data

      // 校验 bodyJson 是否为合法 SearchReportBody
      let bodyObj: unknown
      try {
        bodyObj = JSON.parse(input.bodyJson)
      } catch {
        return errorResponse("bodyJson 不是合法 JSON", 400)
      }
      const reportBody = SearchReportBodySchema.safeParse(bodyObj)
      if (!reportBody.success) {
        const detail = reportBody.error.issues
          .map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`)
          .join("; ")
        return errorResponse(`报告内容校验失败: ${detail}`, 400)
      }

      const title = input.title || reportBody.data.title
      const sourceUrls = JSON.stringify(
        reportBody.data.sources.map((s) => s.url),
      )

      const report = await prisma.searchReport.create({
        data: {
          workspaceId: ctx.workspaceId,
          ownerUserId: ctx.userId || "anonymous",
          title,
          bodyJson: input.bodyJson,
          sourceUrls,
          taskId: input.taskId ?? null,
          messageId: input.messageId ?? null,
        },
      })

      return successResponse({
        id: report.id,
        title: report.title,
        sourceCount: reportBody.data.sources.length,
        insightCount: reportBody.data.insights.length,
        createdAt: report.createdAt,
      })
    } catch (err) {
      logger.error("[search/reports] 创建失败", {
        error: err instanceof Error ? err.message : String(err),
      })
      return errorResponse("保存报告失败", 500)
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
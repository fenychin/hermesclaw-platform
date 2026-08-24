/**
 * /api/search/reports —— 深度研究报告收藏 API（SEARCH-P2-#102 + PR-1 V2 兼容）
 *
 * GET  列出当前用户的报告（ownerOnly=true 仅自己的；false 全 workspace）
 * POST 落库 SearchReport —— PR-1 起改为**版本分发**：
 *       - bodyJson.schemaVersion === "2.0" → V2 校验 + 写 V2 metadata
 *       - 其它（V1 或缺省）→ V1 校验 + 原 V1 路径
 *
 * ⚠️ 所有落库必须走 auditedWrite（research.report.persisted）。
 * ⚠️ workspaceId / ownerUserId 不变；V2 不绕过；UI 不直接发 connector。
 */

import { z } from "zod"
import { prisma } from "@/lib/prisma"
import { logger } from "@/lib/logger"
import { successResponse, errorResponse } from "@/lib/api-utils"
import { withRBAC } from "@/lib/server/api-handler"
import type { WorkspaceContext } from "@/lib/workspace"
import {
  AuditAction,
  RESEARCH_REPORT_V2_VERSION,
  ResearchReportBodyV2Schema,
  ResearchReportV2MetadataSchema,
  SearchReportBodySchema,
} from "@orrix/agent-os/event-contracts"
import { auditedWrite } from "@/lib/server/audited-write"
import { actorFromSession } from "@/lib/server/audit"

// PR-1：SaveReportSchema 现在允许调用方显式声明 metadata（V2 路径使用；V1 字段全 optional 即可兼容）。
const QualitySchema = z.object({
  status: z.enum(["pending", "passed", "needs-rewrite", "needs-review", "degraded"]),
  score: z.number().min(0).max(1),
  issues: z.array(
    z.object({
      code: z.string().min(1).max(64),
      severity: z.enum(["low", "medium", "high"]),
      detail: z.string().min(1).max(500),
      targetId: z.string().max(64).optional(),
    }),
  ),
})

const SaveReportSchema = z.object({
  bodyJson: z.string().min(1).max(500_000),
  title: z.string().min(1).max(120).optional(),
  taskId: z.string().min(1).max(128).optional(),
  messageId: z.string().min(1).max(128).optional(),
  // PR-1：metadata 全部 optional；旧 caller 不传也能正常走 V1 路径
  metadata: z
    .object({
      schemaVersion: z.string().min(1).max(16).optional(),
      workflowRunId: z.string().min(1).max(128).optional(),
      traceId: z.string().min(1).max(128).optional(),
      reportRevision: z.string().min(1).max(64).optional(),
      promptVersion: z.string().min(1).max(64).optional(),
      quality: QualitySchema.optional(),
      presentationStatus: z
        .enum(["draft", "published", "degraded", "withdrawn"])
        .optional(),
      previousRevisionId: z.string().min(1).max(128).optional(),
    })
    .optional(),
})

const cryptoRandomUUID = (): string => {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID()
  }
  // fallback（极不可能命中；保留语义）
  return `trace-${Math.random().toString(36).slice(2)}-${Date.now().toString(36)}`
}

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
            messageId: true,
            // PR-1：列表加 schemaVersion（V1 历史行缺省 "1.0"）
            schemaVersion: true,
            workflowRunId: true,
            traceId: true,
            presentationStatus: true,
            createdAt: true,
            updatedAt: true,
          },
        }),
        prisma.searchReport.count({ where: where as never }),
      ])

      return successResponse({
        reports: reports.map((r) => ({
          ...r,
          schemaVersion: r.schemaVersion ?? "1.0",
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
    const reportId = cryptoRandomUUID()
    let written: unknown = null
    try {
      const actor = await actorFromSession()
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

      let bodyObj: unknown
      try {
        bodyObj = JSON.parse(input.bodyJson)
      } catch {
        return errorResponse("bodyJson 不是合法 JSON", 400)
      }

      // ========== PR-1：版本分发 ==========
      const isV2 =
        typeof bodyObj === "object" &&
        bodyObj !== null &&
        (bodyObj as Record<string, unknown>).schemaVersion === RESEARCH_REPORT_V2_VERSION

      if (isV2) {
        // ---- V2 路径 ----
        const v2Parse = ResearchReportBodyV2Schema.safeParse(bodyObj)
        if (!v2Parse.success) {
          const detail = v2Parse.error.issues
            .map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`)
            .join("; ")
          return errorResponse(`报告内容校验失败(V2): ${detail}`, 400)
        }
        const v2Report = v2Parse.data
        const metaParse = ResearchReportV2MetadataSchema.safeParse(input.metadata ?? {})
        if (!metaParse.success) {
          const detail = metaParse.error.issues
            .map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`)
            .join("; ")
          return errorResponse(`报告 metadata 校验失败: ${detail}`, 400)
        }
        const meta = metaParse.data

        const traceId = meta.traceId ?? v2Report.traceId ?? cryptoRandomUUID()
        const qualityJson = meta.quality ?? v2Report.quality
        const presentationStatus = meta.presentationStatus ?? "published"
        const title = input.title || v2Report.title
        const sourceUrls = JSON.stringify(v2Report.sources.map((s) => s.url))

        written = await auditedWrite(
          {
            actor,
            action: AuditAction.RESEARCH_REPORT_PERSISTED,
            targetType: "search_report",
            targetId: reportId,
            workspaceId: ctx.workspaceId,
            riskLevel: "low",
            automationLevel: "L2",
            triggeredBy: "user",
            workflowRunId: meta.workflowRunId ?? v2Report.workflowRunId,
            traceId,
            detail: `落库 V2 研究报告「${title}」`,
            contextSnapshot: {
              schemaVersion: RESEARCH_REPORT_V2_VERSION,
              schemaSource: "v2",
              reportRevision: meta.reportRevision ?? null,
              promptVersion: meta.promptVersion ?? null,
              qualityStatus: qualityJson?.status ?? null,
              sourceCount: v2Report.sources.length,
            },
          },
          () =>
            prisma.searchReport.create({
              data: {
                id: reportId,
                workspaceId: ctx.workspaceId,
                ownerUserId: ctx.userId || "anonymous",
                title,
                bodyJson: input.bodyJson,
                sourceUrls,
                taskId: input.taskId ?? v2Report.taskId,
                messageId: input.messageId ?? null,
                schemaVersion: RESEARCH_REPORT_V2_VERSION,
                workflowRunId: meta.workflowRunId ?? v2Report.workflowRunId ?? null,
                traceId,
                reportRevision: meta.reportRevision ?? null,
                promptVersion: meta.promptVersion ?? null,
                qualityJson: qualityJson ?? undefined,
                presentationStatus,
                previousRevisionId: meta.previousRevisionId ?? null,
              },
            }),
        )

        return successResponse({
          id: (written as { id: string }).id,
          title,
          schemaVersion: RESEARCH_REPORT_V2_VERSION,
          traceId,
          sourceCount: v2Report.sources.length,
          findingCount: v2Report.keyFindings.length,
          createdAt: (written as { createdAt: Date }).createdAt,
        })
      }

      // ---- V1 路径（兼容原行为） ----
      const v1Parse = SearchReportBodySchema.safeParse(bodyObj)
      if (!v1Parse.success) {
        const detail = v1Parse.error.issues
          .map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`)
          .join("; ")
        return errorResponse(`报告内容校验失败(V1): ${detail}`, 400)
      }
      const v1Body = v1Parse.data
      const title = input.title || v1Body.title
      const sourceUrls = JSON.stringify(v1Body.sources.map((s) => s.url))
      const traceId =
        (input.metadata && input.metadata.traceId) ?? cryptoRandomUUID()

      written = await auditedWrite(
        {
          actor,
          action: AuditAction.RESEARCH_REPORT_PERSISTED,
          targetType: "search_report",
          targetId: reportId,
          workspaceId: ctx.workspaceId,
          riskLevel: "low",
          automationLevel: "L2",
          triggeredBy: "user",
          traceId,
          detail: `落库 V1 研究报告「${title}」`,
          contextSnapshot: {
            schemaVersion: "1.0",
            schemaSource: "v1",
            sourceCount: v1Body.sources.length,
          },
        },
        () =>
          prisma.searchReport.create({
            data: {
              id: reportId,
              workspaceId: ctx.workspaceId,
              ownerUserId: ctx.userId || "anonymous",
              title,
              bodyJson: input.bodyJson,
              sourceUrls,
              taskId: input.taskId ?? null,
              messageId: input.messageId ?? null,
              // V1 不写 schemaVersion（任务缺省"1.0"，保持 null 表示 legacy）
              traceId,
              presentationStatus: "published",
            },
          }),
      )

      return successResponse({
        id: (written as { id: string }).id,
        title,
        schemaVersion: "1.0",
        traceId,
        sourceCount: v1Body.sources.length,
        insightCount: v1Body.insights.length,
        createdAt: (written as { createdAt: Date }).createdAt,
      })
    } catch (err) {
      logger.error("[search/reports] 创建失败", {
        error: err instanceof Error ? err.message : String(err),
        reportId,
        written: written != null,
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

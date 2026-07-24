/**
 * GET /api/search/runs/[id]/handoff —— 搜索 run 接管 URL 查询
 *
 * Phase 4：让 AI 能感知 LiveBrowserSession 的 viewer URL。
 * 当 search run 处于 handoff_required 阶段，AI 可通过本端点：
 * 1. 查询 SearchTask 是否关联了 LiveBrowserSession
 * 2. 拿到 liveViewerUrl（用于把上下文暴露给用户 / 触发 AI 工具）
 *
 * 三域边界：apps/web 路由薄壳。
 * - 仅查询 OpenClawDeliverySession.channelMetadata（Phase 1 已写入）
 * - 不启动新 session（start 由 /api/browser/profiles/[id]/session 负责）
 * - 不调用 browser-handler（AI 工具调用走其它路由）
 */

import { prisma } from "@/lib/prisma"
import { logger } from "@/lib/logger"
import { successResponse, errorResponse } from "@/lib/api-utils"
import { withRBAC } from "@/lib/server/api-handler"
import type { WorkspaceContext } from "@/lib/workspace"

export const GET = withRBAC<{ params: Promise<{ id: string }> }>(
  async (_request: Request, ctx: WorkspaceContext, { params }) => {
    try {
      const { id } = await params
      if (!id) return errorResponse("缺少 run id", 400)

      // 1. 查找 SearchTask（多字段反查：taskId / id / workflowRunId / traceId）
      const task = await prisma.searchTask.findFirst({
        where: {
          OR: [
            { taskId: id },
            { id },
            { workflowRunId: id },
            { traceId: id },
          ],
          workspaceId: ctx.workspaceId,
        },
        select: {
          id: true,
          taskId: true,
          workflowRunId: true,
          executionStatus: true,
        },
      })

      if (!task) {
        return errorResponse("搜索 run 不存在或无权访问", 404)
      }

      // 2. 查找关联的 LiveBrowserSession（按 taskId 反查）
      //    Phase 1 写入时通过 workflowRunId 关联，这里用 taskId 反查以确保覆盖
      //    live-browser-button 创建的 session（其 taskId 是 SearchTask.taskId）
      const liveSession = await prisma.liveBrowserSession.findFirst({
        where: {
          OR: [
            { taskId: task.taskId },
            { workflowRunId: task.workflowRunId ?? undefined },
          ],
          workspaceId: ctx.workspaceId,
          // 仅返回"还活着"的 session（避免暴露已 stop / expired 的过期 URL）
          status: { in: ["starting", "running", "idle"] },
        },
        orderBy: { createdAt: "desc" },
        select: {
          sessionId: true,
          profileId: true,
          taskId: true,
          workflowRunId: true,
          status: true,
          engineStack: true,
          proxyUrl: true,
          startedAt: true,
          expiresAt: true,
        },
      })

      if (!liveSession) {
        // 没有活跃的 LiveBrowserSession —— handoff 阶段可能尚未触发
        return successResponse({
          runId: task.taskId,
          executionStatus: task.executionStatus,
          liveBrowserSession: null,
          liveViewerUrl: null,
          // 显式标记无 session，让 AI 知道
          reason: "no_active_live_session",
        })
      }

      // 3. 查找 OpenClawDeliverySession.channelMetadata（含 viewerUrl / cdpEndpoint）
      //    Phase 1 的 M4 双写已经把 viewer URL 写入 channelMetadata
      const deliverySession = await prisma.openClawDeliverySession.findFirst({
        where: {
          deliverySessionId: liveSession.sessionId,
          workspaceId: ctx.workspaceId,
          channelType: "browser",
        },
        select: {
          channelMetadata: true,
        },
      })

      const meta = deliverySession?.channelMetadata as
        | {
            viewerUrl?: string
            wsEndpoint?: string
            cdpEndpoint?: string
            profileId?: string
          }
        | null

      return successResponse({
        runId: task.taskId,
        executionStatus: task.executionStatus,
        liveBrowserSession: {
          sessionId: liveSession.sessionId,
          profileId: liveSession.profileId,
          status: liveSession.status,
          engineStack: liveSession.engineStack,
          proxyUrl: liveSession.proxyUrl,
          startedAt: liveSession.startedAt,
          expiresAt: liveSession.expiresAt,
        },
        liveViewerUrl: meta?.viewerUrl ?? null,
        viewerWsUrl: meta?.wsEndpoint ?? null,
        cdpEndpoint: meta?.cdpEndpoint ?? null,
      })
    } catch (error) {
      logger.error("[search/runs/handoff] 查询失败", {
        error: error instanceof Error ? error.message : String(error),
      })
      return errorResponse("查询 handoff 信息失败", 500)
    }
  },
  "MEMBER",
)
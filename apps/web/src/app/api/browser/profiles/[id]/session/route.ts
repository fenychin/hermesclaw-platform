/**
 * Browser Session API — 创建 Live Browser Session
 *
 * 三域边界：apps/web 路由薄壳。
 * - 基于 BrowserProfile 创建活动会话
 * - 会话默认 30 分钟过期
 * - 创建时写 AuditLog，profile 必须属于当前 user+workspace
 */

import { z } from "zod"
import crypto from "crypto"
import { prisma } from "@/lib/prisma"
import { logger } from "@/lib/logger"
import { successResponse, errorResponse } from "@/lib/api-utils"
import { withRBAC } from "@/lib/server/api-handler"
import type { WorkspaceContext } from "@/lib/workspace"
import { writeAuditLog, actorFromSession, createAuditEntry, updateAuditEntry } from "@/lib/server/audit"

const CreateSessionSchema = z.object({
  workflowRunId: z.string().optional(),
  taskId: z.string().optional(),
  engineStack: z.string().max(200).optional(),
  proxyUrl: z.string().url().optional(),
  ttlMs: z.number().int().min(60_000).max(4 * 60 * 60 * 1000).optional(),
})

type CreateSessionInput = z.infer<typeof CreateSessionSchema>

const DEFAULT_TTL_MS = 30 * 60 * 1000

export const POST = withRBAC<{ params: Promise<{ id: string }> }>(
  async (request: Request, ctx: WorkspaceContext, { params }) => {
    try {
      const { id } = await params
      if (!id) return errorResponse("缺少 profile ID", 400)

      const rawBody = await request.json().catch(() => null)
      const input: CreateSessionInput = rawBody && typeof rawBody === "object"
        ? (() => {
            const r = CreateSessionSchema.safeParse(rawBody)
            if (!r.success) {
              throw new Error(`参数校验失败: ${r.error.issues.map((i) => i.message).join("; ")}`)
            }
            return r.data
          })()
        : {}

      // profile 必须属于当前 user + workspace
      const profile = await prisma.browserProfile.findFirst({
        where: {
          OR: [{ profileId: id }, { id }],
          workspaceId: ctx.workspaceId,
          ownerUserId: ctx.userId,
        },
      })
      if (!profile) return errorResponse("浏览器 profile 不存在或无权访问", 404)
      if (profile.status !== "active") {
        return errorResponse("当前 profile 状态不可创建会话", 409)
      }

      const sessionId = `sess-${crypto.randomUUID()}`
      const ttlMs = input.ttlMs ?? DEFAULT_TTL_MS
      const expiresAt = new Date(Date.now() + ttlMs)

      const actor = await actorFromSession()
      const entry = await createAuditEntry({
        actor,
        action: "browser.session.create",
        targetType: "browser_session",
        targetId: sessionId,
        detail: `基于 profile=${profile.profileId} 创建 live session`,
        riskLevel: profile.encryptedCookies ? "high" : "medium",
        workspaceId: ctx.workspaceId,
        triggeredBy: "user",
        contextSnapshot: {
          profileId: profile.profileId,
          ttlMs,
          workflowRunId: input.workflowRunId,
          taskId: input.taskId,
        },
      })

      try {
        const session = await prisma.liveBrowserSession.create({
          data: {
            sessionId,
            profileId: profile.id,
            workspaceId: ctx.workspaceId,
            userId: ctx.userId!,
            workflowRunId: input.workflowRunId,
            taskId: input.taskId,
            status: "starting",
            engineStack: input.engineStack ?? "playwright-stealth+patchright",
            proxyUrl: input.proxyUrl,
            expiresAt,
          },
        })

        // [M4 双写] 同步写入 OpenClawDeliverySession（新表优先，失败抛错）
        try {
          const { writeDeliverySessionDual } = await import(
            "@/lib/server/session-migration-adapter"
          )
          const channelMeta = {
            channelType: "browser" as const,
            profileId: profile.profileId,
            engineStack: input.engineStack ?? "playwright-stealth+patchright",
            proxyUrl: input.proxyUrl ?? undefined,
            browserSessionId: session.sessionId,
          }
          await writeDeliverySessionDual({
            deliverySessionId: sessionId,
            workspaceId: ctx.workspaceId,
            channelType: "browser",
            status: "opening",
            userId: ctx.userId!,
            channelMetadata: channelMeta,
          })
        } catch (err) {
          logger.error("[M4] OpenClawDeliverySession 双写失败，新表优先已抛异常阻塞", {
            deliverySessionId: sessionId,
            error: err instanceof Error ? err.message : String(err),
          })
          throw err // 新表是真相源，写入失败必须阻塞
        }

        await updateAuditEntry({
          auditId: entry.auditId,
          status: "success",
          detail: `session 创建成功: ${session.sessionId}`,
        })

        void writeAuditLog({
          actor,
          action: "browser.session.starting",
          targetType: "browser_session",
          targetId: session.sessionId,
          detail: `profileId=${profile.profileId}`,
          riskLevel: profile.encryptedCookies ? "high" : "medium",
          workspaceId: ctx.workspaceId,
          workflowRunId: input.workflowRunId ?? undefined,
        }).catch(() => {})

        return successResponse({
          sessionId: session.sessionId,
          profileId: profile.profileId,
          status: session.status,
          engineStack: session.engineStack,
          expiresAt: session.expiresAt,
          startedAt: session.startedAt,
        })
      } catch (error) {
        await updateAuditEntry({
          auditId: entry.auditId,
          status: "failed",
          detail: `session 创建失败: ${error instanceof Error ? error.message : "未知错误"}`,
        })
        logger.error("[browser/profiles/session] 创建失败", {
          error: error instanceof Error ? error.message : String(error),
        })
        return errorResponse("创建 live browser session 失败", 500)
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : "未知错误"
      if (message.startsWith("参数校验失败")) {
        return errorResponse(message, 400)
      }
      logger.error("[browser/profiles/session] 路由异常", { error: message })
      return errorResponse("创建 live browser session 失败", 500)
    }
  },
  "MEMBER",
)

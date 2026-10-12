/**
 * Browser Profile Detail API —— 单个 profile 的 PATCH / DELETE
 *
 * 三域边界：apps/web 路由薄壳。
 * - 严格按 userId + workspaceId 隔离（与 GET/POST 一致）
 * - DELETE 前校验：无活跃 LiveBrowserSession（避免误删正在使用的 profile）
 * - PATCH 支持字段：name / description / targetSites / cookieScopes / userAgent / javaScriptEnabled / status
 * - 二阶段审计（createAuditEntry + updateAuditEntry）+ 最终 writeAuditLog
 *
 * 配套前端：apps/web/src/app/(workspace)/settings/settings-page-client.tsx
 */

import { z } from "zod"
import { prisma } from "@/lib/prisma"
import { logger } from "@/lib/logger"
import { successResponse, errorResponse } from "@/lib/api-utils"
import { withRBAC } from "@/lib/server/api-handler"
import type { WorkspaceContext } from "@/lib/workspace"
import { writeAuditLog, actorFromSession, createAuditEntry, updateAuditEntry } from "@/lib/server/audit"

const ALLOWED_STATUS = ["active", "disabled", "rotated"] as const

const PatchProfileSchema = z
  .object({
    name: z.string().min(1).max(80).optional(),
    description: z.string().max(500).nullable().optional(),
    targetSites: z.array(z.string()).max(50).optional(),
    cookieScopes: z.array(z.string()).max(50).optional(),
    userAgent: z.string().max(500).nullable().optional(),
    javaScriptEnabled: z.boolean().optional(),
    status: z.enum(ALLOWED_STATUS).optional(),
    // P1 修复：rotationHint 字段当前无消费方，PATCH 暂不暴露更新入口（与 GET 一致）
  })
  .refine((data) => Object.keys(data).length > 0, {
    message: "PATCH 必须至少提供一个待更新字段",
  })

// 删除前需校验：无处于活跃状态的 LiveBrowserSession
const ACTIVE_SESSION_STATUSES = new Set(["starting", "running", "idle"])

export const PATCH = withRBAC<{ params: Promise<{ id: string }> }>(
  async (request: Request, ctx: WorkspaceContext, { params }) => {
    try {
      const { id } = await params
      if (!id) return errorResponse("缺少 profile ID", 400)

      const rawBody = await request.json().catch(() => null)
      if (!rawBody) return errorResponse("请求体无效", 400)
      const parsed = PatchProfileSchema.safeParse(rawBody)
      if (!parsed.success) {
        return errorResponse(
          `参数校验失败: ${parsed.error.issues.map((i) => i.message).join("; ")}`,
          400,
        )
      }
      const input = parsed.data

      // 1. 校验 profile 归属
      const profile = await prisma.browserProfile.findFirst({
        where: {
          OR: [{ profileId: id }, { id }],
          workspaceId: ctx.workspaceId,
          ownerUserId: ctx.userId,
        },
      })
      if (!profile) return errorResponse("BrowserProfile 不存在或无权访问", 404)

      // 2. 改 name 时校验同 workspace + user 下不重复
      if (input.name && input.name !== profile.name) {
        const dup = await prisma.browserProfile.findFirst({
          where: {
            workspaceId: ctx.workspaceId,
            ownerUserId: ctx.userId,
            name: input.name,
            NOT: { id: profile.id },
          },
        })
        if (dup) return errorResponse("同名校验失败：当前 Workspace 下已存在同名 profile", 409)
      }

      // 3. 组装更新数据（仅传入字段）
      const updateData: Record<string, unknown> = {}
      if (input.name !== undefined) updateData.name = input.name
      if (input.description !== undefined) updateData.description = input.description
      if (input.targetSites !== undefined) updateData.targetSites = JSON.stringify(input.targetSites)
      if (input.cookieScopes !== undefined) updateData.cookieScopes = JSON.stringify(input.cookieScopes)
      if (input.userAgent !== undefined) updateData.userAgent = input.userAgent
      if (input.javaScriptEnabled !== undefined) updateData.javaScriptEnabled = input.javaScriptEnabled
      if (input.status !== undefined) updateData.status = input.status

      const actor = await actorFromSession()
      const entry = await createAuditEntry({
        actor,
        action: "browser.profile.update",
        targetType: "browser_profile",
        targetId: profile.profileId,
        detail: `更新 browser profile: ${profile.name}`,
        riskLevel: input.status ? "medium" : "low",
        workspaceId: ctx.workspaceId,
        triggeredBy: "user",
        contextSnapshot: {
          previousName: profile.name,
          previousStatus: profile.status,
          updatedFields: Object.keys(updateData),
        },
      })

      try {
        const updated = await prisma.browserProfile.update({
          where: { id: profile.id },
          data: updateData,
        })
        await updateAuditEntry({
          auditId: entry.auditId,
          status: "success",
          detail: `profile 更新成功: ${updated.profileId}`,
        })
        void writeAuditLog({
          actor,
          action: "browser.profile.updated",
          targetType: "browser_profile",
          targetId: updated.profileId,
          detail: `fields=${Object.keys(updateData).join(",")}`,
          riskLevel: input.status ? "medium" : "low",
          workspaceId: ctx.workspaceId,
        }).catch(() => {})

        return successResponse({
          profileId: updated.profileId,
          name: updated.name,
          status: updated.status,
          updatedAt: updated.updatedAt,
        })
      } catch (error) {
        await updateAuditEntry({
          auditId: entry.auditId,
          status: "failed",
          detail: `更新失败: ${error instanceof Error ? error.message : "未知错误"}`,
        })
        logger.error("[browser/profiles/PATCH] 更新失败", {
          error: error instanceof Error ? error.message : String(error),
        })
        return errorResponse("更新 browser profile 失败", 500)
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : "未知错误"
      if (message.startsWith("参数校验失败")) {
        return errorResponse(message, 400)
      }
      logger.error("[browser/profiles/PATCH] 路由异常", { error: message })
      return errorResponse("更新 browser profile 失败", 500)
    }
  },
  "MEMBER",
)

export const DELETE = withRBAC<{ params: Promise<{ id: string }> }>(
  async (_request: Request, ctx: WorkspaceContext, { params }) => {
    try {
      const { id } = await params
      if (!id) return errorResponse("缺少 profile ID", 400)

      // 1. 校验 profile 归属
      const profile = await prisma.browserProfile.findFirst({
        where: {
          OR: [{ profileId: id }, { id }],
          workspaceId: ctx.workspaceId,
          ownerUserId: ctx.userId,
        },
      })
      if (!profile) return errorResponse("BrowserProfile 不存在或无权访问", 404)

      // 2. 校验：无活跃 LiveBrowserSession（避免误删正在使用的 profile）
      //    历史已停止 / expired / failed 的 session 不阻塞删除
      const activeSessions = await prisma.liveBrowserSession.findFirst({
        where: {
          profileId: profile.id,
          status: { in: Array.from(ACTIVE_SESSION_STATUSES) },
        },
        select: { sessionId: true },
      })
      if (activeSessions) {
        return errorResponse(
          `存在活跃的 LiveBrowserSession（${activeSessions.sessionId}），请先停止会话再删除 profile`,
          409,
        )
      }

      // 3. 校验：未被 SearchTask 引用（已被搜索任务绑定的 profile 不可删，避免破坏引用完整性）
      const boundSearchTask = await prisma.searchTask.findFirst({
        where: { browserProfileId: profile.id },
        select: { taskId: true },
      })
      if (boundSearchTask) {
        return errorResponse(
          `存在引用此 profile 的 SearchTask（${boundSearchTask.taskId}），请先解绑或删除任务`,
          409,
        )
      }

      const actor = await actorFromSession()
      const entry = await createAuditEntry({
        actor,
        action: "browser.profile.delete",
        targetType: "browser_profile",
        targetId: profile.profileId,
        detail: `删除 browser profile: ${profile.name}`,
        riskLevel: "high", // 删除含 cookie 的 profile 属高风险
        workspaceId: ctx.workspaceId,
        triggeredBy: "user",
        contextSnapshot: {
          previousName: profile.name,
          previousStatus: profile.status,
          hadCookies: Boolean(profile.encryptedCookies),
        },
      })

      try {
        // ── per-profile 容器清理（2026-09-13 动态浏览器改造）──
        // "删除已保存的登录信息，即可将其从服务器移除"（creao 原理）：
        // 删库前 best-effort 删除画像专属容器 + 数据卷（登录态物理销毁）。
        // 失败不阻断 DB 删除（孤儿卷可经 orchestrator /profiles + DELETE 手动清理），
        // 只记审计 contextSnapshot.containerRemoved=false 供运维排查。
        // 顺序：先删容器再删库 —— DELETE 前置校验已保证无活跃会话，
        // volume 数据随用户意图销毁；DB 删除失败时容器已删不会造成"容器在跑但库没了"的幽灵态。
        let containerRemoved = false
        try {
          const { deleteProfileContainer } = await import(
            "@/lib/server/browser/orchestrator-client"
          )
          await deleteProfileContainer(profile.id)
          containerRemoved = true
        } catch (err) {
          logger.warn("[browser/profiles/DELETE] orchestrator 删容器失败（继续删库，孤儿卷可手动清理）", {
            profileDbId: profile.id,
            error: err instanceof Error ? err.message : String(err),
          })
        }

        // schema 中 LiveBrowserSession.profile onDelete: Cascade，已停止的 session 行会一并删除
        await prisma.browserProfile.delete({
          where: { id: profile.id },
        })
        await updateAuditEntry({
          auditId: entry.auditId,
          status: "success",
          detail: `profile 已删除: ${profile.profileId}`,
        })
        void writeAuditLog({
          actor,
          action: "browser.profile.deleted",
          targetType: "browser_profile",
          targetId: profile.profileId,
          detail: `name=${profile.name} hadCookies=${Boolean(profile.encryptedCookies)} containerRemoved=${containerRemoved}`,
          riskLevel: "high",
          workspaceId: ctx.workspaceId,
        }).catch(() => {})

        return successResponse({
          profileId: profile.profileId,
          deleted: true,
          containerRemoved,
        })
      } catch (error) {
        await updateAuditEntry({
          auditId: entry.auditId,
          status: "failed",
          detail: `删除失败: ${error instanceof Error ? error.message : "未知错误"}`,
        })
        logger.error("[browser/profiles/DELETE] 删除失败", {
          error: error instanceof Error ? error.message : String(error),
        })
        return errorResponse("删除 browser profile 失败", 500)
      }
    } catch (error) {
      logger.error("[browser/profiles/DELETE] 路由异常", {
        error: error instanceof Error ? error.message : String(error),
      })
      return errorResponse("删除 browser profile 失败", 500)
    }
  },
  "MEMBER",
)

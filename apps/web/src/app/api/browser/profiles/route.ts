/**
 * Browser Profiles API — 浏览器会话画像 CRUD
 *
 * 三域边界：apps/web 路由薄壳。
 * - 严格按 userId + workspaceId 隔离
 * - cookie 字段加密存储（AES-256-GCM，密钥由 workspaceId 派生）
 * - 所有写操作写 AuditLog
 */

import { z } from "zod"
import { prisma } from "@/lib/prisma"
import { logger } from "@/lib/logger"
import { successResponse, errorResponse } from "@/lib/api-utils"
import { withRBAC } from "@/lib/server/api-handler"
import type { WorkspaceContext } from "@/lib/workspace"
import { writeAuditLog, actorFromSession, createAuditEntry, updateAuditEntry } from "@/lib/server/audit"
import { encryptCookies } from "@/lib/server/browser-cookie-crypto"

const CreateProfileSchema = z.object({
  name: z.string().min(1).max(80),
  description: z.string().max(500).optional(),
  targetSites: z.array(z.string()).max(50).optional(),
  cookieScopes: z.array(z.string()).max(50).optional(),
  userAgent: z.string().max(500).optional(),
  javaScriptEnabled: z.boolean().optional(),
  encryptedCookies: z.string().optional(),
})

// cookie 加解密走独立模块，便于单元测试与未来替换算法
// 详见 apps/web/src/lib/server/browser-cookie-crypto.ts
// （encryptCookies 从该模块 import；不在此重复实现 CLAUDE.md §9 防重复逻辑）

export const GET = withRBAC(
  async (_request: Request, ctx: WorkspaceContext) => {
    try {
      const profiles = await prisma.browserProfile.findMany({
        where: { workspaceId: ctx.workspaceId, ownerUserId: ctx.userId },
        orderBy: { updatedAt: "desc" },
      })
      return successResponse({
        profiles: profiles.map((p) => ({
          profileId: p.profileId,
          name: p.name,
          description: p.description,
          targetSites: safeJsonArray(p.targetSites),
          cookieScopes: safeJsonArray(p.cookieScopes),
          userAgent: p.userAgent,
          javaScriptEnabled: p.javaScriptEnabled,
          status: p.status,
          hasCookies: Boolean(p.encryptedCookies),
          // P1 修复：rotationHint 字段当前无任何前端/业务消费方，从 GET 响应剥离避免无用传输。
          // schema 中保留该字段作为未来 Cookie 轮换调度的扩展位。
          createdAt: p.createdAt,
          updatedAt: p.updatedAt,
        })),
        total: profiles.length,
      })
    } catch (error) {
      logger.error("[browser/profiles] 列表查询失败", {
        error: error instanceof Error ? error.message : String(error),
      })
      return errorResponse("查询浏览器 profile 列表失败", 500)
    }
  },
  "VIEWER",
)

export const POST = withRBAC(
  async (request: Request, ctx: WorkspaceContext) => {
    const rawBody = await request.json().catch(() => null)
    if (!rawBody) return errorResponse("请求体无效", 400)
    const parsed = CreateProfileSchema.safeParse(rawBody)
    if (!parsed.success) {
      return errorResponse(`参数校验失败: ${parsed.error.issues.map((i) => i.message).join("; ")}`, 400)
    }
    const input = parsed.data

    // 重复名校验
    const dup = await prisma.browserProfile.findFirst({
      where: { workspaceId: ctx.workspaceId, ownerUserId: ctx.userId, name: input.name },
    })
    if (dup) return errorResponse("同名校验失败：当前 Workspace 下已存在同名 profile", 409)

    const profileId = `bp-${crypto.randomUUID()}`
    const actor = await actorFromSession()
    const entry = await createAuditEntry({
      actor,
      action: "browser.profile.create",
      targetType: "browser_profile",
      targetId: profileId,
      detail: `创建 browser profile: ${input.name}`,
      riskLevel: input.encryptedCookies ? "high" : "low",
      workspaceId: ctx.workspaceId,
      triggeredBy: "user",
      contextSnapshot: { hasCookies: Boolean(input.encryptedCookies) },
    })

    try {
      const profile = await prisma.browserProfile.create({
        data: {
          profileId,
          workspaceId: ctx.workspaceId,
          ownerUserId: ctx.userId!,
          name: input.name,
          description: input.description,
          targetSites: JSON.stringify(input.targetSites ?? []),
          cookieScopes: JSON.stringify(input.cookieScopes ?? []),
          userAgent: input.userAgent,
          javaScriptEnabled: input.javaScriptEnabled ?? true,
          encryptedCookies: input.encryptedCookies
            ? encryptCookies(input.encryptedCookies, ctx.workspaceId, ctx.userId!)
            : null,
          status: "active",
        },
      })
      await updateAuditEntry({
        auditId: entry.auditId,
        status: "success",
        detail: `profile 创建成功: ${profile.profileId}`,
      })
      void writeAuditLog({
        actor,
        action: "browser.profile.created",
        targetType: "browser_profile",
        targetId: profile.profileId,
        detail: profile.name,
        riskLevel: input.encryptedCookies ? "high" : "low",
        workspaceId: ctx.workspaceId,
      }).catch(() => {})
      return successResponse({
        profileId: profile.profileId,
        name: profile.name,
        status: profile.status,
      })
    } catch (error) {
      await updateAuditEntry({
        auditId: entry.auditId,
        status: "failed",
        detail: `创建失败: ${error instanceof Error ? error.message : "未知错误"}`,
      })
      logger.error("[browser/profiles] 创建失败", {
        error: error instanceof Error ? error.message : String(error),
      })
      return errorResponse("创建 browser profile 失败", 500)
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
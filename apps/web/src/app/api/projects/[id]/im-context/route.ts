/**
 * 项目 → 飞书个人入口 的「项目沙盒开关」（2026-11-07，Workspace ADMIN 指令）
 *
 * 语义：
 * - 只在 Web 端项目页右上角开关（默认关）；同一用户同一 IM 渠道同时只能开一个项目
 *   （ImUserBinding.activeProjectId 单字段天然保证）；
 * - 开：该用户的飞书个人入口消息进入本项目会话（项目【聊天】历史可见）；
 * - 关：回到个人助手，消息不再进入任何项目；
 * - 必须已有生效的飞书绑定（未绑定返回 409，提示先扫码）。
 *
 * GET  /api/projects/[id]/im-context → { enabled, activeProjectId, hasBinding, channel }
 * POST /api/projects/[id]/im-context { enabled: boolean }
 */
import { successResponse, errorResponse } from "@/lib/api-utils"
import { logger } from "@/lib/logger"
import { prisma } from "@/lib/prisma"
import { withRBAC, type RouteContext } from "@/lib/server/api-handler"
import { resolveProjectAccess } from "@/lib/server/project-access"
import { writeAuditLog } from "@/lib/server/audit"
import { validateBody } from "@/lib/server/validators"
import { z } from "zod"

const ToggleSchema = z.object({ enabled: z.boolean() })

async function resolvePersonalBinding(workspaceId: string, userId: string | null) {
  if (!userId) return null
  // 个人入口优先飞书；其它渠道沿用同一字段（每个绑定各自独立）
  const binding = await prisma.imUserBinding.findFirst({
    where: { workspaceId, userId, status: "active" },
    orderBy: [{ channel: "asc" }, { boundAt: "desc" }],
    select: { id: true, channel: true, activeProjectId: true },
  })
  return binding
}

export const GET = withRBAC<RouteContext<{ id: string }>>(async (_req, ctx, routeCtx) => {
  try {
    const { id: projectId } = await routeCtx.params
    const access = await resolveProjectAccess(ctx, projectId)
    if (!access.ok) return errorResponse(access.message, access.status)
    const binding = await resolvePersonalBinding(ctx.workspaceId, ctx.userId ?? null)
    return successResponse({
      enabled: binding?.activeProjectId === projectId,
      activeProjectId: binding?.activeProjectId ?? null,
      hasBinding: Boolean(binding),
      channel: binding?.channel ?? null,
    })
  } catch (e) {
    logger.error("GET /api/projects/[id]/im-context: 失败", {
      error: e instanceof Error ? e.message : String(e),
    })
    return errorResponse("服务器内部错误")
  }
}, "VIEWER")

export const POST = withRBAC<RouteContext<{ id: string }>>(async (req, ctx, routeCtx) => {
  try {
    const { id: projectId } = await routeCtx.params
    const access = await resolveProjectAccess(ctx, projectId)
    if (!access.ok) return errorResponse(access.message, access.status)
    const parsed = validateBody(await req.json(), ToggleSchema)
    if (parsed instanceof Response) return parsed

    const binding = await resolvePersonalBinding(ctx.workspaceId, ctx.userId ?? null)
    if (!binding) {
      return errorResponse("尚未绑定 IM 渠道账号：请先到「设置 → IM 渠道」完成扫码绑定", 409)
    }

    if (parsed.enabled) {
      // 打开本项目 = 覆盖当前绑定上的唯一 activeProjectId（自动关闭其它项目）
      await prisma.imUserBinding.update({
        where: { id: binding.id },
        data: { activeProjectId: projectId },
      })
      void writeAuditLog({
        actor: ctx.userId ?? "unknown",
        action: "im.project.context.switched",
        targetType: "ImUserBinding",
        targetId: binding.id,
        detail: `Web 开关打开：IM 渠道个人入口进入项目 ${projectId}`,
        riskLevel: "low",
        workspaceId: ctx.workspaceId,
        contextSnapshot: {
          projectId,
          channel: binding.channel,
          previousProjectId: binding.activeProjectId ?? null,
          controlledFrom: "web.toggle",
        },
      }).catch(() => {})
    } else if (binding.activeProjectId === projectId) {
      await prisma.imUserBinding.update({
        where: { id: binding.id },
        data: { activeProjectId: null },
      })
      void writeAuditLog({
        actor: ctx.userId ?? "unknown",
        action: "im.project.context.cleared",
        targetType: "ImUserBinding",
        targetId: binding.id,
        detail: "Web 开关关闭：IM 渠道个人入口回到个人助手",
        riskLevel: "low",
        workspaceId: ctx.workspaceId,
        contextSnapshot: { projectId, channel: binding.channel, controlledFrom: "web.toggle" },
      }).catch(() => {})
    }

    const after = await prisma.imUserBinding.findUnique({
      where: { id: binding.id },
      select: { activeProjectId: true },
    })
    return successResponse({
      enabled: after?.activeProjectId === projectId,
      activeProjectId: after?.activeProjectId ?? null,
      hasBinding: true,
      channel: binding.channel,
    })
  } catch (e) {
    logger.error("POST /api/projects/[id]/im-context: 失败", {
      error: e instanceof Error ? e.message : String(e),
    })
    return errorResponse("服务器内部错误")
  }
}, "MEMBER")

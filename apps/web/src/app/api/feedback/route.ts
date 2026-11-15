/**
 * POST  /api/feedback       —— 用户提交反馈（任何登录用户）
 * GET   /api/feedback       —— 管理员查询反馈列表（仅 ADMIN/OWNER）
 * PATCH /api/feedback       —— 管理员更新反馈状态（仅 ADMIN/OWNER）
 *
 * RBAC：
 *   - POST：任何登录用户可提交自己的反馈
 *   - GET/PATCH：仅 ADMIN/OWNER 可查看/操作全部反馈（普通用户不可见）
 */
import { NextRequest, NextResponse } from "next/server"
import { auth } from "@/lib/auth"
import { buildWorkspaceContext, hasMinRole } from "@/lib/workspace"
import { writeAuditLog, actorFromSession } from "@/lib/server/audit"
import { submitFeedback, listFeedback, updateFeedbackStatus, type FeedbackAnalysis } from "@/lib/server/feedback-service"
import type { WorkspaceRole } from "@/lib/workspace-roles"

/** POST /api/feedback — 提交反馈 */
export async function POST(request: NextRequest) {
  try {
    const session = await auth()
    if (!session?.user?.id) {
      return NextResponse.json(
        { success: false, error: "未登录" },
        { status: 401 },
      )
    }

    const body = await request.json().catch(() => ({}))
    const {
      rawContent,
      clarifiedContent,
      intent,
      llmAnalysis,
    } = body as {
      rawContent?: string
      clarifiedContent?: string
      intent?: string
      llmAnalysis?: FeedbackAnalysis | null
    }

    if (!rawContent || typeof rawContent !== "string") {
      return NextResponse.json(
        { success: false, error: "rawContent 必填" },
        { status: 400 },
      )
    }

    // 解析 workspaceId（复用 workspace 上下文逻辑，但 POST 不强制 RBAC）
    const ctx = await buildWorkspaceContext(request)
    const workspaceId = ctx.workspaceId

    const result = await submitFeedback({
      rawContent,
      clarifiedContent: clarifiedContent || rawContent,
      intent: intent || "other",
      llmAnalysis: llmAnalysis ?? null,
      userId: session.user.id,
      workspaceId,
    })

    return NextResponse.json({ success: true, data: result })
  } catch (error) {
    return NextResponse.json(
      {
        success: false,
        error: error instanceof Error ? error.message : "提交失败",
      },
      { status: 500 },
    )
  }
}

/** GET /api/feedback — 管理员查询反馈列表 */
export async function GET(request: NextRequest) {
  try {
    const session = await auth()
    if (!session?.user?.id) {
      return NextResponse.json(
        { success: false, error: "未登录" },
        { status: 401 },
      )
    }

    const ctx = await buildWorkspaceContext(request)

    // 仅 ADMIN/OWNER 可查看反馈
    if (!hasMinRole(ctx.role, "ADMIN" as WorkspaceRole)) {
      // 拒绝也必须可溯源（§4.3 无日志禁止静默执行）
      try {
        await writeAuditLog({
          actor: await actorFromSession(),
          action: "RBAC_DENIED",
          targetType: "feedback",
          targetId: "/api/feedback",
          detail: `角色 ${ctx.role} 试图查看用户反馈列表（需要 ADMIN）`,
          riskLevel: "medium",
          workspaceId: ctx.workspaceId,
          contextSnapshot: {
            currentRole: ctx.role,
            requiredRole: "ADMIN",
            method: "GET",
          },
        })
      } catch {
        // 静默吞错
      }

      return NextResponse.json(
        {
          success: false,
          error: "RBAC_DENIED",
          message: "权限不足，仅管理员可查看用户反馈",
        },
        { status: 403 },
      )
    }

    const url = new URL(request.url)
    const status = url.searchParams.get("status") ?? undefined
    const intent = url.searchParams.get("intent") ?? undefined
    const limit = url.searchParams.get("limit")
    const offset = url.searchParams.get("offset")
    // PR-2：来源过滤（user / config_doctor / all）
    const source = url.searchParams.get("source") ?? undefined

    const result = await listFeedback(ctx.workspaceId, {
      status: status || undefined,
      intent: intent || undefined,
      source: source || undefined,
      limit: limit ? parseInt(limit, 10) : undefined,
      offset: offset ? parseInt(offset, 10) : undefined,
    })

    return NextResponse.json({ success: true, data: result })
  } catch (error) {
    return NextResponse.json(
      {
        success: false,
        error: error instanceof Error ? error.message : "查询失败",
      },
      { status: 500 },
    )
  }
}

/** PATCH /api/feedback — 管理员更新反馈状态 */
export async function PATCH(request: NextRequest) {
  try {
    const session = await auth()
    if (!session?.user?.id) {
      return NextResponse.json(
        { success: false, error: "未登录" },
        { status: 401 },
      )
    }

    const ctx = await buildWorkspaceContext(request)

    if (!hasMinRole(ctx.role, "ADMIN" as WorkspaceRole)) {
      try {
        await writeAuditLog({
          actor: await actorFromSession(),
          action: "RBAC_DENIED",
          targetType: "feedback",
          targetId: "/api/feedback",
          detail: `角色 ${ctx.role} 试图更新反馈状态（需要 ADMIN）`,
          riskLevel: "medium",
          workspaceId: ctx.workspaceId,
          contextSnapshot: {
            currentRole: ctx.role,
            requiredRole: "ADMIN",
            method: "PATCH",
          },
        })
      } catch {
        // 静默吞错
      }

      return NextResponse.json(
        {
          success: false,
          error: "RBAC_DENIED",
          message: "权限不足，仅管理员可更新反馈状态",
        },
        { status: 403 },
      )
    }

    const body = await request.json().catch(() => ({}))
    const { feedbackId, status } = body as { feedbackId?: string; status?: string }

    if (!feedbackId || typeof feedbackId !== "string") {
      return NextResponse.json(
        { success: false, error: "feedbackId 必填" },
        { status: 400 },
      )
    }

    const validStatuses = ["new", "reviewed", "resolved"]
    if (!status || !validStatuses.includes(status)) {
      return NextResponse.json(
        { success: false, error: "status 无效，可选值：new / reviewed / resolved" },
        { status: 400 },
      )
    }

    await updateFeedbackStatus(feedbackId, ctx.workspaceId, status)

    return NextResponse.json({ success: true })
  } catch (error) {
    return NextResponse.json(
      {
        success: false,
        error: error instanceof Error ? error.message : "更新失败",
      },
      { status: 500 },
    )
  }
}

/**
 * /api/openclaw/sessions/[sessionId]
 *
 * - GET    查询单条投递会话详情（默认 summary 视图，expand=true 含关联会话）
 * - PATCH  更新投递会话状态（status / leaseId / runtimeId / presenceStatus）
 * - DELETE 删除投递会话
 *
 * 业务语义：详见 /api/openclaw/sessions/route.ts 头注释。
 * 路径参数 sessionId 实际对应 OpenClawDeliverySession.deliverySessionId 主键。
 */

import { NextRequest, NextResponse } from "next/server"
import {
  buildWorkspaceContext,
  ForbiddenError,
} from "@/lib/workspace"
import {
  getDeliverySession,
  updateDeliverySession,
  deleteDeliverySession,
  UpdateDeliverySessionBodySchema,
} from "@/lib/server/sessions/sessions-service"

export const dynamic = "force-dynamic"

interface Params {
  sessionId: string
}

/**
 * 校验 sessionId 路径参数是否为非空字符串。
 */
function validateSessionId(
  sessionId: string,
):
  | { ok: true; value: string }
  | { ok: false; error: { message: string; reason: string; nextStep: string } } {
  if (!sessionId || sessionId.trim().length === 0) {
    return {
      ok: false,
      error: {
        message: "sessionId 路径参数无效",
        reason: "sessionId 不能为空",
        nextStep: "请在 URL 路径中提供有效的 sessionId",
      },
    }
  }
  return { ok: true, value: sessionId }
}

/**
 * GET /api/openclaw/sessions/[sessionId]?expand=true|false
 */
export async function GET(
  req: NextRequest,
  ctx: { params: Promise<Params> },
): Promise<Response> {
  const { sessionId } = await ctx.params
  const idCheck = validateSessionId(sessionId)
  if (!idCheck.ok) {
    return NextResponse.json({ ok: false, error: idCheck.error }, { status: 400 })
  }

  let workspaceCtx
  try {
    workspaceCtx = await buildWorkspaceContext(req)
  } catch (err) {
    if (err instanceof ForbiddenError) {
      return NextResponse.json(
        {
          ok: false,
          error: {
            message: "无权限访问会话",
            reason: err.message,
            nextStep: "请确认当前用户已加入目标工作空间",
          },
        },
        { status: 403 },
      )
    }
    throw err
  }

  const url = new URL(req.url)
  const expand = url.searchParams.get("expand") === "true"

  try {
    const session = await getDeliverySession({
      workspaceId: workspaceCtx.workspaceId,
      deliverySessionId: idCheck.value,
      expand,
    })

    if (!session) {
      return NextResponse.json(
        {
          ok: false,
          error: {
            message: "投递会话不存在",
            reason: `未在工作空间 ${workspaceCtx.workspaceId} 下找到 sessionId=${idCheck.value}`,
            nextStep: "请确认 sessionId 拼写，或用 GET /api/openclaw/sessions 列出全部",
          },
        },
        { status: 404 },
      )
    }

    return NextResponse.json({ ok: true, data: session })
  } catch (err) {
    return NextResponse.json(
      {
        ok: false,
        error: {
          message: "查询投递会话失败",
          reason: err instanceof Error ? err.message : String(err),
          nextStep: "请稍后重试",
        },
      },
      { status: 500 },
    )
  }
}

/**
 * PATCH /api/openclaw/sessions/[sessionId]
 *
 * 支持的字段：
 * - status: opening | active | closing | closed | expired | error
 * - leaseId / runtimeId / presenceStatus
 *
 * 不支持修改 channelType / channelId / channelMetadata（写入后只读）。
 */
export async function PATCH(
  req: NextRequest,
  ctx: { params: Promise<Params> },
): Promise<Response> {
  const { sessionId } = await ctx.params
  const idCheck = validateSessionId(sessionId)
  if (!idCheck.ok) {
    return NextResponse.json({ ok: false, error: idCheck.error }, { status: 400 })
  }

  let workspaceCtx
  try {
    workspaceCtx = await buildWorkspaceContext(req)
  } catch (err) {
    if (err instanceof ForbiddenError) {
      return NextResponse.json(
        {
          ok: false,
          error: {
            message: "无权限更新会话",
            reason: err.message,
            nextStep: "请确认当前用户已加入目标工作空间",
          },
        },
        { status: 403 },
      )
    }
    throw err
  }

  let raw: unknown
  try {
    raw = await req.json()
  } catch {
    return NextResponse.json(
      {
        ok: false,
        error: {
          message: "请求体格式错误",
          reason: "无法解析 JSON",
          nextStep: "请检查请求 Content-Type 是否为 application/json",
        },
      },
      { status: 400 },
    )
  }

  const parsed = UpdateDeliverySessionBodySchema.safeParse(raw)
  if (!parsed.success) {
    return NextResponse.json(
      {
        ok: false,
        error: {
          message: "更新会话请求参数不合法",
          reason: parsed.error.issues[0]?.message ?? "字段校验失败",
          nextStep:
            "请确认 status / leaseId / runtimeId / presenceStatus 字段填写正确",
        },
      },
      { status: 400 },
    )
  }

  try {
    const updated = await updateDeliverySession(
      workspaceCtx.workspaceId,
      idCheck.value,
      parsed.data,
    )

    if (!updated) {
      return NextResponse.json(
        {
          ok: false,
          error: {
            message: "投递会话不存在",
            reason: `未在工作空间 ${workspaceCtx.workspaceId} 下找到 sessionId=${idCheck.value}`,
            nextStep: "请确认 sessionId 拼写",
          },
        },
        { status: 404 },
      )
    }

    return NextResponse.json({ ok: true, data: updated })
  } catch (err) {
    return NextResponse.json(
      {
        ok: false,
        error: {
          message: "更新投递会话失败",
          reason: err instanceof Error ? err.message : String(err),
          nextStep: "请稍后重试",
        },
      },
      { status: 500 },
    )
  }
}

/**
 * DELETE /api/openclaw/sessions/[sessionId]
 *
 * ⚠️ 强删除会话。请先 PATCH status=closed 完成正常关闭流程后再删除。
 */
export async function DELETE(
  req: NextRequest,
  ctx: { params: Promise<Params> },
): Promise<Response> {
  const { sessionId } = await ctx.params
  const idCheck = validateSessionId(sessionId)
  if (!idCheck.ok) {
    return NextResponse.json({ ok: false, error: idCheck.error }, { status: 400 })
  }

  let workspaceCtx
  try {
    workspaceCtx = await buildWorkspaceContext(req)
  } catch (err) {
    if (err instanceof ForbiddenError) {
      return NextResponse.json(
        {
          ok: false,
          error: {
            message: "无权限删除会话",
            reason: err.message,
            nextStep: "请确认当前用户已加入目标工作空间",
          },
        },
        { status: 403 },
      )
    }
    throw err
  }

  try {
    const deleted = await deleteDeliverySession(
      workspaceCtx.workspaceId,
      idCheck.value,
    )

    if (!deleted) {
      return NextResponse.json(
        {
          ok: false,
          error: {
            message: "投递会话不存在",
            reason: `未在工作空间 ${workspaceCtx.workspaceId} 下找到 sessionId=${idCheck.value}`,
            nextStep: "请确认 sessionId 拼写",
          },
        },
        { status: 404 },
      )
    }

    return NextResponse.json({
      ok: true,
      data: {
        sessionId: idCheck.value,
        deleted: true,
        deletedAt: new Date().toISOString(),
      },
    })
  } catch (err) {
    return NextResponse.json(
      {
        ok: false,
        error: {
          message: "删除投递会话失败",
          reason: err instanceof Error ? err.message : String(err),
          nextStep: "请稍后重试",
        },
      },
      { status: 500 },
    )
  }
}
import { successResponse, errorResponse } from "@/lib/api-utils"
import { buildWorkspaceContext, requireWritable, ForbiddenError, UnauthorizedError } from "@/lib/workspace"
import { z } from "zod"
import { validateBody } from "@/lib/server/validators"
import { getConversation, deleteConversation, patchConversation, ConversationMutationError } from "@/lib/server/conversation-mutations"

const ConversationPatchSchema = z.object({ projectId: z.string().nullable().optional(), title: z.string().min(1).max(200).optional() })

function handleErr(e: unknown) {
  if (e instanceof ConversationMutationError) return errorResponse(e.message, e.httpStatus)
  if (e instanceof UnauthorizedError) return errorResponse("未登录或会话已过期", 401)
  if (e instanceof ForbiddenError) return errorResponse(e.message, 403)
  return errorResponse("服务器内部错误")
}

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params
    const ctx = await buildWorkspaceContext(_request)
    // 2026-10-15 项目多用户协作：项目共享会话对项目成员只读开放（个人会话仍创建者专属）
    return successResponse({ conversation: await getConversation(id, { workspaceId: ctx.workspaceId, userId: ctx.userId, role: ctx.role }) })
  }
  catch (e) { return handleErr(e) }
}

export async function DELETE(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params
    const ctx = await buildWorkspaceContext(_request)
    // 关键修复：传递 userId 实现用户级数据隔离
    await deleteConversation(id, ctx.userId)
    return successResponse({ message: "对话已删除" })
  }
  catch (e) { return handleErr(e) }
}

export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params; const ctx = await buildWorkspaceContext(request); requireWritable(ctx.role)
    const parsed = validateBody(await request.json(), ConversationPatchSchema); if (parsed instanceof Response) return parsed
    // 关键修复：传递 userId 实现用户级数据隔离
    return successResponse({ conversation: await patchConversation(id, ctx.workspaceId, ctx.userId, parsed) })
  } catch (e) { return handleErr(e) }
}

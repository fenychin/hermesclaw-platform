import { prisma } from "@/lib/prisma"
import { serializeMemory, successResponse, errorResponse } from "@/lib/api-utils"
import { actorFromSession } from "@/lib/server/audit"
import { MemoryUpdateSchema, validateBody } from "@/lib/server/validators"
import { buildWorkspaceContext, requireWritable, ForbiddenError, UnauthorizedError } from "@/lib/workspace"
import { patchMemory, putMemory, deleteMemory, MemoryMutationError } from "@/lib/server/memory-mutations"

function handleErr(e: unknown): Response {
  if (e instanceof MemoryMutationError) return e.response ?? errorResponse(e.message, e.httpStatus)
  if (e instanceof UnauthorizedError) return errorResponse("未登录或会话已过期", 401)
  if (e instanceof ForbiddenError) return errorResponse(e.message, 403)
  return errorResponse("服务器内部错误")
}

// P0 安全修复（2026-09-03）：GET 原先完全无认证、无租户过滤（findUnique({ where: { id } })），
// 任何匿名请求可读取任意租户的记忆内容与关联项目。现在强制会话 + workspaceId 归属校验。
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params
    const ctx = await buildWorkspaceContext(request)
    const memory = await prisma.memory.findFirst({ where: { id, workspaceId: ctx.workspaceId }, include: { project: true } })
    if (!memory) return errorResponse("记忆不存在", 404)
    return successResponse({ memory: serializeMemory(memory as any) })
  } catch (e) { return handleErr(e) }
}

export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params
    // P0 安全修复（2026-09-03）：PATCH 原先无 RBAC、无租户归属校验（patchMemory 直接按 id 改），
    // 任何租户可改写任意租户记忆。现在补齐会话 + 写权限 + workspaceId 归属校验。
    const ctx = await buildWorkspaceContext(request)
    requireWritable(ctx.role)
    const parsed = validateBody(await request.json(), MemoryUpdateSchema); if (parsed instanceof Response) return parsed
    return successResponse({ memory: serializeMemory(await patchMemory(id, ctx.workspaceId, parsed, await actorFromSession()) as any) })
  } catch (e) { return handleErr(e) }
}

export async function PUT(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params; const ctx = await buildWorkspaceContext(request); requireWritable(ctx.role)
    return successResponse({ memory: await putMemory(id, ctx.workspaceId, await request.json(), await actorFromSession()) })
  } catch (e) { return handleErr(e) }
}

export async function DELETE(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params; const ctx = await buildWorkspaceContext(request); requireWritable(ctx.role)
    return successResponse(await deleteMemory(id, ctx.workspaceId, request))
  } catch (e) { return handleErr(e) }
}

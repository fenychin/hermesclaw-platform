/**
 * 通用 Pack Runtime 路由（B3.1 / ADR-041）
 *
 *   POST|GET /api/pack-runtime/[packId]/[operation]
 *
 * 设计：
 *   - 行业包不自带 Next.js 路由；所有包能力经本通用路由调用；
 *   - packId / operation 均来自 URL 与 manifest 白名单，路由内零行业常量；
 *   - RBAC：POST=MEMBER、GET=VIEWER；workspace 隔离由 withRBAC + 服务层双重保证；
 *   - 错误统一为 ORRIX API 错误契约（三段式）。
 */
import { API_ERROR_HTTP_STATUS } from "@orrix/agent-os/event-contracts"
import { successResponse } from "@/lib/api-utils"
import { withRBAC } from "@/lib/server/api-handler"
import { actorFromSession } from "@/lib/server/audit"
import {
  PackRuntimeError,
  invokePackOperation,
  toPackRuntimeResponse,
} from "@/lib/server/pack-runtime-service"
import { logger } from "@/lib/logger"
import type { WorkspaceContext } from "@/lib/workspace"

interface RouteContext {
  params: Promise<{ packId: string; operation: string }>
}

const PACK_ID_PATTERN = /^[a-z0-9][a-z0-9-]*$/

async function handlePackRuntime(
  request: Request,
  ctx: WorkspaceContext,
  routeContext: RouteContext,
): Promise<Response> {
  const { packId, operation } = await routeContext.params

  if (!PACK_ID_PATTERN.test(packId)) {
    return Response.json(
      {
        code: "pack.not.installed",
        message: "能力包标识不合法",
        reason: "请求的能力包 ID 不符合命名规范",
        nextStep: "请从「能力包管理」页面进入对应功能",
      },
      { status: 400 },
    )
  }

  const method = request.method === "GET" ? ("GET" as const) : ("POST" as const)

  try {
    const input =
      method === "GET"
        ? Object.fromEntries(new URL(request.url).searchParams.entries())
        : await request.json().catch(() => ({}))

    const result = await invokePackOperation({
      packId,
      operation,
      method,
      input,
      ctx,
      actor: await actorFromSession(),
    })
    return successResponse(result)
  } catch (error) {
    if (error instanceof PackRuntimeError) {
      return toPackRuntimeResponse(error)
    }
    logger.error("[pack-runtime] 未预期错误", {
      packId,
      operation,
      method,
      error: error instanceof Error ? error.message : String(error),
    })
    return Response.json(
      {
        code: "internal.error",
        message: "系统遇到未预期的问题",
        reason: "服务端处理过程中发生内部错误",
        nextStep: "请稍后重试；如持续出现，请联系管理员",
      },
      { status: API_ERROR_HTTP_STATUS["internal.error"] },
    )
  }
}

export const GET = withRBAC<RouteContext>(handlePackRuntime, "VIEWER")
export const POST = withRBAC<RouteContext>(handlePackRuntime, "MEMBER")

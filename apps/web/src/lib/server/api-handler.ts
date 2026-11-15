/**
 * 统一 RBAC 守卫高阶函数（AGENTS.md §4.11 多租户 RBAC / §4.5 安全护栏）
 *
 * —— 为写操作路由（POST/PUT/DELETE）提供统一的角色门禁：
 *    1. P1-6 修复：CSRF Origin 校验（写操作前先验证请求来源同源）
 *    2. 构建 workspace 上下文（仅调用一次 auth()）
 *    3. 校验当前角色是否满足 requiredRole（VIEWER < MEMBER < ADMIN < OWNER）
 *    4. 不满足 → 写 AuditLog(action='RBAC_DENIED') 并返回 403
 *    5. 满足 → 将已解析的 ctx 注入业务 handler，避免重复构建上下文
 *
 * 角色比较复用 workspace.ts 的 hasMinRole，审计写入复用 audit.ts 的 writeAuditLog，
 * 不在此重复实现（CLAUDE.md §9 防重复逻辑）。
 */
import {
  buildWorkspaceContext,
  hasMinRole,
  ForbiddenError,
  UnauthorizedError,
  type WorkspaceContext,
  type WorkspaceRole,
} from "@/lib/workspace"
import { writeAuditLog, actorFromSession } from "@/lib/server/audit"
import { checkTesterBindingGuard } from "@/lib/server/tester-binding-guard"
import { logger } from "@/lib/logger"
import { AppException } from "@/lib/server/exceptions"
import { auth } from "@/lib/auth"
import { NextRequest, NextResponse } from 'next/server'

/**
 * C-04 修复：mustChangePassword 后端拦截
 *
 * 邀约用户首次登录后 mustChangePassword=true，前端会强制跳转 /settings/security 改密。
 * 但攻击者可直接调用 API 绕过前端跳转，因此必须在后端 withRBAC 中再次拦截。
 *
 * 拦截规则：
 * 1. 仅对 mustChangePassword=true 的已认证用户生效
 * 2. 放行白名单路径（改密码接口本身 + 登出接口），允许用户完成改密操作
 * 3. 其他写操作路径一律返回 403，引导前端跳转改密页
 *
 * 白名单路径（前缀匹配）：
 *   - /api/settings/security  改密码接口
 *   - /api/auth/              NextAuth 登出 / session 查询
 *
 * @returns null=通过；Response=拒绝响应
 */
function checkMustChangePassword(
  request: Request,
  ctx: WorkspaceContext,
): Response | null {
  if (!ctx.mustChangePassword) return null

  const url = new URL(request.url)
  const path = url.pathname

  // 白名单路径：改密码 + 登出相关
  const ALLOWED_PATH_PREFIXES = [
    "/api/settings/security",
    "/api/auth/",
  ]

  for (const prefix of ALLOWED_PATH_PREFIXES) {
    if (path.startsWith(prefix)) {
      return null
    }
  }

  // 非白名单写操作 → 拒绝
  logger.warn("[withRBAC] 拦截 mustChangePassword 用户的非白名单请求", {
    path,
    method: request.method,
    userId: ctx.userId,
  })

  try {
    writeAuditLog({
      actor: ctx.userId ?? "unknown",
      action: "MUST_CHANGE_PASSWORD_BLOCKED",
      targetType: "rbac",
      targetId: path,
      detail: `拦截未改密码用户的写操作（${request.method} ${path}）`,
      riskLevel: "high",
      workspaceId: ctx.workspaceId,
      contextSnapshot: {
        method: request.method,
        path,
        userId: ctx.userId,
      },
    }).catch(() => {
      // 审计写入失败不阻断拦截
    })
  } catch {
    // 静默吞错
  }

  return Response.json(
    {
      success: false,
      error: "MUST_CHANGE_PASSWORD",
      message: "请先修改初始密码后再执行此操作",
      // 告知前端跳转到改密页
      redirectTo: "/settings/security",
    },
    { status: 403 },
  )
}

/**
 * P1-6 修复：CSRF Origin 校验
 *
 * 检查写操作（POST/PUT/DELETE/PATCH）的 Origin 头是否与当前 Host 同源。
 * 现代浏览器在跨站请求中会发送 Origin 头，缺失或不匹配即视为 CSRF 攻击。
 *
 * 校验规则：
 * 1. 仅对写操作（POST/PUT/DELETE/PATCH）执行，GET/HEAD/OPTIONS 放行
 * 2. Origin 缺失 → 拒绝（浏览器对写操作默认会发送 Origin）
 * 3. Origin 必须与 Host 同源（协议 + 主机 + 端口）
 * 4. 开发环境（NODE_ENV=development）放行缺失 Origin 的本地 curl 调试
 *
 * H-04 修复：导出为独立函数，供非 withRBAC 路由（如 redeem）复用
 *
 * @returns null=通过；Response=拒绝响应
 */
export function checkOriginForCsrf(request: Request): Response | null {
  const method = request.method.toUpperCase()
  // GET/HEAD/OPTIONS 是幂等读操作，不需要 CSRF 校验
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") {
    return null
  }

  let origin: string | null = null
  try {
    origin = request.headers.get("origin")
  } catch {
    // header 读取异常，保守拒绝
    return Response.json(
      { success: false, error: "CSRF_CHECK_FAILED", message: "无法读取 Origin 头" },
      { status: 403 },
    )
  }

  // 开发/测试环境允许缺失 Origin（curl/Postman 调试 + vitest 单元测试直接调用 route handler）
  if (!origin) {
    if (process.env.NODE_ENV !== "production") {
      return null
    }
    return Response.json(
      { success: false, error: "CSRF_ORIGIN_MISSING", message: "缺少 Origin 头（写操作必须）" },
      { status: 403 },
    )
  }

  // 比对 Origin 与 Host
  // 注意：反向代理场景下 request.url 可能是相对路径（如 /api/tasks/dispatch），
  // new URL(request.url) 会抛 "Invalid URL"，因此不能依赖它作为首选解析源。
  let originHost: string
  let requestHost: string
  let requestPath: string
  try {
    // 1. 解析 Origin（必须有效，否则无法比对）
    const originUrl = new URL(origin)
    originHost = originUrl.host

    // 2. 获取 requestHost：优先 X-Forwarded-Host，其次 AUTH_URL，最后 request.url
    //    这两个来源都是绝对 URL，不会受 request.url 相对路径影响
    const xForwardedHost = request.headers.get("x-forwarded-host")
    if (xForwardedHost) {
      // X-Forwarded-Host 可能被多层代理重复设置（如 "os.acadai.cn, os.acadai.cn"），
      // 规范取第一个值；同时去除两端空白
      requestHost = xForwardedHost.split(",")[0].trim()
    } else if (process.env.AUTH_URL) {
      // 反代未传递 X-Forwarded-Host 时，回退到 AUTH_URL 的 host
      requestHost = new URL(process.env.AUTH_URL).host
    } else {
      // 最后回退：用 AUTH_URL 或 localhost 作为 base 解析 request.url（兼容相对路径）
      const baseUrl = `http://localhost:${process.env.PORT || "3000"}`
      const requestUrl = new URL(request.url, baseUrl)
      requestHost = requestUrl.host
    }

    // 3. 获取 path 用于日志（同样用 base 兼容相对路径）
    try {
      requestPath = new URL(request.url, `http://localhost`).pathname
    } catch {
      requestPath = request.url
    }
  } catch (e) {
    logger.warn("[withRBAC] CSRF Origin URL 解析失败", {
      origin,
      authUrl: process.env.AUTH_URL,
      error: e instanceof Error ? e.message : String(e),
    })
    return Response.json(
      { success: false, error: "CSRF_ORIGIN_INVALID", message: `Origin 头格式无效: ${origin}` },
      { status: 403 },
    )
  }

  if (originHost !== requestHost) {
    logger.warn("[withRBAC] CSRF Origin 校验失败", {
      method,
      path: requestPath,
      origin,
      requestHost,
      originHost,
    })
    return Response.json(
      {
        success: false,
        error: "CSRF_ORIGIN_MISMATCH",
        message: `Origin ${originHost} 与 Host ${requestHost} 不匹配`,
      },
      { status: 403 },
    )
  }

  return null
}

/**
 * Next.js 动态路由参数上下文（App Router 第二参形态）。
 * —— 统一各路由 `{ params: Promise<{...}> }` 的声明，避免在每个路由重复定义。
 */
export type RouteContext<P = Record<string, string>> = {
  params: Promise<P>
}

/**
 * 受 RBAC 保护的业务 handler 签名。
 * —— 第二参为已解析的 workspace 上下文（含 workspaceId / role / userId）。
 * —— 第三参透传 Next.js 动态路由参数（如 `{ params }`），保证 `[id]` 可用。
 */
export type RbacHandler<C> = (
  request: Request,
  ctx: WorkspaceContext,
  routeContext: C,
) => Promise<Response> | Response

// ==============================
// 2026-10-23 修复：TESTER workspace 请求级绑定守卫（最后防线）
// 实现独立于 ./tester-binding-guard（可单测），此处仅接线。
// ==============================

/**
 * 包裹一个写操作 Route Handler，强制 RBAC 角色门禁。
 *
 * @param handler 业务处理函数，仅在角色校验通过后执行
 * @param requiredRole 该路由要求的最低角色
 * @param options 可选配置：
 *   - requireGlobalAdmin: 是否额外要求全局管理员（User.role === "admin"）。
 *     用于治理类路由（如邀约管理），普通用户在个人 workspace 中的 OWNER
 *     角色不应视为全局管理员（安全漏洞修复 2026-08-10）。
 * @returns 标准 Next.js Route Handler
 *
 * @example
 *   export const POST = withRBAC(async (req, ctx) => { ... }, "MEMBER")
 *   export const POST = withRBAC(async (req, ctx) => { ... }, "ADMIN", { requireGlobalAdmin: true })
 */
export function withRBAC<C = unknown>(
  handler: RbacHandler<C>,
  requiredRole: WorkspaceRole,
  options: { requireGlobalAdmin?: boolean } = {},
): (request: Request, routeContext: C) => Promise<Response> {
  return async (request: Request, routeContext: C): Promise<Response> => {
    // P1-6 修复：写操作 CSRF Origin 校验（在任何业务逻辑前执行）
    // —— 现代浏览器在跨站请求中会发送 Origin 头，缺失或不匹配即视为 CSRF 攻击
    const csrfError = checkOriginForCsrf(request)
    if (csrfError) return csrfError

    // 上下文构建本身亦纳入错误处理：buildWorkspaceContext 内部已降级返回 VIEWER，
    // 但仍兜底捕获意外异常，避免 Policy Engine 链路首环静默抛出。
    let ctx: WorkspaceContext
    try {
      ctx = await buildWorkspaceContext(request)
    } catch (error) {
      // P0 安全修复：无会话（且非 dev bypass）→ 401，而非 500
      if (error instanceof UnauthorizedError) {
        return Response.json(
          { success: false, error: "UNAUTHORIZED", message: "未登录或会话已过期" },
          { status: 401 },
        )
      }
      // P0 沙箱隔离修复（2026-09-03）：无 workspace 成员关系 fail-closed → 403（而非 500）
      if (error instanceof ForbiddenError) {
        return Response.json(
          { success: false, error: "FORBIDDEN", message: error.message },
          { status: 403 },
        )
      }
      logger.error("[withRBAC] 构建 workspace 上下文失败", {
        path: new URL(request.url).pathname,
        method: request.method,
        error: error instanceof Error ? error.message : "未知错误",
      })
      return Response.json(
        { success: false, error: "服务器内部错误" },
        { status: 500 },
      )
    }

    // 全局管理员判定（可选）：治理类路由要求 User.role === "admin"
    // —— 防止普通邀约用户用个人 workspace 的 OWNER 角色绕过 per-workspace 检查
    if (options.requireGlobalAdmin) {
      const session = await auth()
      const globalRole = (session?.user as { role?: string } | undefined)?.role
      if (globalRole !== "admin") {
        try {
          await writeAuditLog({
            actor: await actorFromSession(),
            action: "RBAC_DENIED",
            targetType: "rbac",
            targetId: new URL(request.url).pathname,
            detail: `非全局管理员访问治理接口（${request.method}）`,
            riskLevel: "medium",
            workspaceId: ctx.workspaceId,
            contextSnapshot: {
              requiredRole: "GLOBAL_ADMIN",
              method: request.method,
              path: new URL(request.url).pathname,
            },
          })
        } catch {
          // 静默吞错，不阻断 RBAC 拒绝响应
        }

        return Response.json(
          {
            success: false,
            error: "RBAC_DENIED",
            message: `权限不足，需要全局管理员权限`,
          },
          { status: 403 },
        )
      }
    }

    if (!hasMinRole(ctx.role, requiredRole)) {
      // 拒绝也必须可溯源（§4.3 无日志禁止静默执行）
      // —— 附带 contextSnapshot 记录拒绝上下文

      try {
        await writeAuditLog({
          actor: await actorFromSession(),
          action: "RBAC_DENIED",
          targetType: "rbac",
          targetId: new URL(request.url).pathname,
          detail: `角色 ${ctx.role} 不满足最低要求 ${requiredRole}（${request.method}）`,
          riskLevel: "medium",
          workspaceId: ctx.workspaceId,
          contextSnapshot: {
            currentRole: ctx.role,
            requiredRole,
            method: request.method,
            path: new URL(request.url).pathname,
          },
        })
      } catch {
        // 静默吞错，不阻断 RBAC 拒绝响应
      }

      return Response.json(
        {
          success: false,
          error: "RBAC_DENIED",
          message: `权限不足，需要 ${requiredRole} 或更高角色`,
        },
        { status: 403 },
      )
    }

    // C-04 修复：mustChangePassword 后端拦截
    // —— 角色校验通过后，检查是否需要强制改密码
    // —— 防止攻击者绕过前端跳转直接调用 API
    const mcpError = checkMustChangePassword(request, ctx)
    if (mcpError) return mcpError

    // 2026-10-23 修复：TESTER workspace 请求级绑定守卫（最后防线）
    const bindingError = await checkTesterBindingGuard(request, ctx)
    if (bindingError) return bindingError

    try {
      return await handler(request, ctx, routeContext)
    } catch (error) {
      if (error instanceof AppException) {
        return Response.json(
          {
            success: false,
            error: error.message,
            code: error.errorCode,
            details: error.details,
          },
          { status: error.httpStatus }
        )
      }

      logger.error("[withRBAC] 业务 handler 执行失败", {
        path: new URL(request.url).pathname,
        method: request.method,
        error: error instanceof Error ? error.message : "未知错误",
      })
      return Response.json(
        { success: false, error: "服务器内部错误" },
        { status: 500 },
      )
    }
  }
}

/**
 * API Route Handler 类型
 * 支持标准 Next.js App Router handler 签名
 */
type Handler = (
  req: NextRequest,
  context?: { params: Record<string, string> },
) => Promise<Response>;

/**
 * withErrorHandler — 统一 API 错误处理高阶函数
 *
 * 包裹所有 API route handler，提供：
 * - 请求日志（开始 / 完成 / 失败，含耗时）
 * - 一致的错误响应格式
 * - Prisma / 数据库错误友好提示
 * - 生产环境脱敏（不暴露内部错误详情）
 * - 结构化的错误日志输出
 */
export function withErrorHandler(handler: Handler): Handler {
  return async (req, context) => {
    const start = Date.now();
    const method = req.method;
    const url = new URL(req.url).pathname;

    logger.info('API 请求开始', { method, url });

    try {
      const response = await handler(req, context);
      const duration = Date.now() - start;
      logger.info('API 请求完成', { method, url, status: response.status, duration });
      return response;
    } catch (error) {
      const duration = Date.now() - start;
      const message = error instanceof Error ? error.message : '未知错误';
      const isProd = process.env['NODE_ENV'] === 'production';

      logger.error('API 请求失败', { method, url, duration, error: message });

      // 区分常见数据库 / 运行时错误，返回对应 HTTP 状态码
      if (message.includes('Record to delete does not exist')) {
        return NextResponse.json({ error: '记录不存在' }, { status: 404 });
      }
      if (message.includes('Record to update not found')) {
        return NextResponse.json({ error: '记录不存在' }, { status: 404 });
      }
      if (message.includes('Unique constraint failed')) {
        return NextResponse.json(
          { error: '数据已存在，请勿重复创建' },
          { status: 409 },
        );
      }
      if (message.includes('Foreign key constraint failed')) {
        return NextResponse.json(
          { error: '关联数据不存在，请检查引用' },
          { status: 400 },
        );
      }
      if (message.includes('缺少必需的环境变量')) {
        return NextResponse.json(
          { error: '服务器配置错误，请联系管理员' },
          { status: 503 },
        );
      }

      // Zod / 校验错误
      if (message.includes('校验失败') || message.includes('ZodError')) {
        return NextResponse.json(
          { error: isProd ? '请求参数不合法' : message },
          { status: 400 },
        );
      }

      return NextResponse.json(
        { error: isProd ? '服务器内部错误' : message },
        { status: 500 },
      );
    }
  };
}

/**
 * formatApiError — 便捷函数，在 handler 内手动抛出结构化错误
 *
 * 用法：
 *   if (!user) throw formatApiError('用户不存在', 404)
 */
export function formatApiError(message: string, status: number) {
  const err = new Error(message) as Error & { status: number };
  err.status = status;
  return err;
}


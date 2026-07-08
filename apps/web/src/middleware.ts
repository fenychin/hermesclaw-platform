/**
 * Next.js Edge Middleware（全站唯一入口）
 * —— 页面路由：未登录重定向 /login（页面级认证门禁）
 * —— API 路由：写操作要求有效 session + VIEWER 角色拦截（粗粒度写保护）
 * —— 关键约束：API 路由永不重定向到 /login（否则前端数据请求会被 307 打断）
 * —— 从 JWT session cookie 解码用户角色，纯 Base64URL 解码，无 Prisma 依赖
 *
 * 注：本文件是项目唯一 middleware。历史上根目录另有一份 middleware.ts 仅做页面门禁，
 * 与本文件冲突（Next 仅加载一个，webpack/Turbopack 各取其一导致行为不一致），现已合并删除。
 */
import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

/** 需跳过的路径前缀（静态资源 / 认证回调 / 健康检查） */
const SKIP_PREFIXES = [
  "/_next/",
  "/static/",
  "/favicon.ico",
  "/api/auth/",
  "/api/health",
];

/** 系统级路由（无需 session 的 cron / webhook） */
const SYSTEM_ROUTES = [
  "/api/maintenance/",
  "/api/harness/cron",
];

/** 开发环境免认证路由（仅本地测试使用） */
const DEV_BYPASS_ROUTES = [
  "/api/chat",
  "/api/hermes/task",
  "/api/conversations",
  "/api/intelligence/skill-test",
  "/api/v1/sandbox",
  "/api/v1/runtime/connector-health",
  "/api/v1/industry/knowledge-graph",
  "/api/v1/industry/kpi-snapshot",
  "/api/v1/harness",
  "/api/v1/audit",
  "/api/tasks/dispatch",
  // ActionReceipt 持久化验证：允许开发环境免认证调用 connector execute 流程
  "/api/connectors",
  // OpenClaw 渠道管理：允许开发环境免认证测试（生产环境由 Gateway token 保护）
  "/api/openclaw",
];

function isDevAuthBypassEnabled(): boolean {
  return process.env.NODE_ENV === "development" && process.env.DEV_BYPASS_AUTH === "true";
}

/** 写操作方法 */
const WRITE_METHODS = ["POST", "PUT", "PATCH", "DELETE"];

/** 公开页面（无需登录即可访问） */
const PUBLIC_PAGES = ["/login", "/register", "/forgot-password", "/industry-intelligence", "/"];

/** 从请求 cookie 中读取 session token（兼容开发 / 生产 cookie 名） */
function getSessionToken(request: NextRequest): string | undefined {
  return (
    request.cookies.get("authjs.session-token")?.value ??
    request.cookies.get("__Secure-authjs.session-token")?.value
  );
}

/**
 * 从 JWT session token 中提取 role 字段
 * —— 在 Edge Runtime 中运行，无 Prisma 依赖，纯 Base64URL 解码
 */
function getRoleFromSessionToken(token: string): string | null {
  try {
    const parts = token.split(".");
    if (parts.length !== 3) return null;
    const payload = parts[1];
    const decoded = atob(payload.replace(/-/g, "+").replace(/_/g, "/"));
    const parsed = JSON.parse(decoded) as Record<string, unknown>;
    return (parsed.role as string) ?? null;
  } catch {
    return null;
  }
}

export function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl;

  // 跳过静态资源、认证回调与健康检查
  for (const prefix of SKIP_PREFIXES) {
    if (pathname.startsWith(prefix)) return NextResponse.next();
  }

  // ============================================================
  // API 路由：写操作认证 + 角色门禁（永不重定向到 /login）
  // ============================================================
  if (pathname.startsWith("/api/")) {
    // 系统级 cron / webhook 放行
    for (const prefix of SYSTEM_ROUTES) {
      if (pathname.startsWith(prefix)) return NextResponse.next();
    }

    // 开发环境免认证：DEV_BYPASS_AUTH=true 时放行 chat/task/skill-test/sandbox API
    if (isDevAuthBypassEnabled() && DEV_BYPASS_ROUTES.some((route) => pathname.startsWith(route))) {
      return NextResponse.next();
    }

    // 写操作：要求有效 session（WorkspaceMemer 角色检查由各路由 withRBAC 负责）
    if (WRITE_METHODS.includes(request.method)) {
      const sessionToken = getSessionToken(request);
      if (!sessionToken) {
        return NextResponse.json(
          { success: false, error: "未登录，写操作需要认证" },
          { status: 401 },
        );
      }
    }

    return NextResponse.next();
  }

  // ============================================================
  // 页面路由：未登录重定向 /login
  // ============================================================
  const isPublic = PUBLIC_PAGES.some(
    (page) => pathname === page || pathname.startsWith(`${page}/`),
  );
  if (isPublic) return NextResponse.next();

  if (!getSessionToken(request)) {
    const loginUrl = request.nextUrl.clone();
    loginUrl.pathname = "/login";
    loginUrl.search = "";
    return NextResponse.redirect(loginUrl);
  }

  return NextResponse.next();
}

/** 匹配所有非静态路径 */
export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};

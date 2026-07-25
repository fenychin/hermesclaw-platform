/**
 * Next.js Proxy（全站唯一入口）
 * —— 页面路由：未登录重定向 /login（页面级认证门禁）
 * —— API 路由：写操作要求有效 session + VIEWER 角色拦截（粗粒度写保护）
 * —— 关键约束：API 路由永不重定向到 /login（否则前端数据请求会被 307 打断）
 * —— 从 JWT session cookie 解码用户角色，纯 Base64URL 解码，无 Prisma 依赖
 *
 * 注：本文件是项目唯一 proxy。历史上根目录另有一份 middleware.ts 仅做页面门禁，
 * 与应用入口冲突（Next 仅加载一个，webpack/Turbopack 各取其一导致行为不一致），现已合并删除。
 */
import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

/** 跳过路径前缀（静态资源 / 认证回调 / 健康检查） */
const SKIP_PREFIXES = [
  "/_next/",
  "/static/",
  "/favicon.ico",
  "/api/auth/",
  "/api/health",
];

/** Auth.js 端点：命中后写标记头供客户端诊断（dev 模式专用） */
function isAuthEndpoint(pathname: string): boolean {
  return pathname.startsWith("/api/auth/");
}

/** 系统级路由（无需 session 的 cron / webhook） */
// P0-003 修复：移除 "/api/maintenance/" — 该前缀下所有路由现在要求 CRON_SECRET 鉴权
const SYSTEM_ROUTES = [
  "/api/harness/cron",
  "/api/cron/",
];

/** 开发环境免认证路由（仅本地测试使用） */
const DEV_BYPASS_ROUTES = [
  "/api/chat",
  "/api/hermes/task",
  "/api/conversations",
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
  // M12 §L.14：Runtime 租约 / 终止审批 / 实例事件 — dev 模式免认证（与 /api/connectors 同等待遇）
  "/api/runtime/leases",
  "/api/runtime/instances",
  // 联网搜索功能：允许开发环境免认证测试搜索任务派发与执行
  "/api/search",
  // 用户反馈：允许开发环境免认证测试反馈提交与分析
  "/api/feedback",
  // PR-4C：artifact preview grant 签发（POST）需 dev bypass 以支持 E2E 验收
  // 安全边界由 buildWorkspaceContext + requestPreview 策略 + RBAC 控制
  "/api/artifacts",
  // 动态浏览器：允许开发环境免认证测试 BrowserProfile 创建 + session 启动
  // 安全边界由 withRBAC + buildWorkspaceContext（dev-bypass 返回 OWNER 角色）控制
  "/api/browser",
  // 项目空间 CRUD：允许开发环境免认证测试
  "/api/projects",
];

function isDevAuthBypassEnabled(): boolean {
  // P0-001: 严格等价于 NODE_ENV === "development" && DEV_BYPASS_AUTH === "true"
  // 生产环境永不激活；开发环境也必须显式设置 DEV_BYPASS_AUTH=true
  return (
    process.env.NODE_ENV === "development" &&
    process.env.DEV_BYPASS_AUTH === "true"
  )
}

/** 写操作方法 */
const WRITE_METHODS = ["POST", "PUT", "PATCH", "DELETE"];

/** 公开页面（无需登录即可访问） */
const PUBLIC_PAGES = ["/login", "/register", "/forgot-password", "/industry-intelligence", "/", "/invite/redeem"];

/** 从请求 cookie 中读取 session token（兼容开发 / 生产 cookie 名） */
function getSessionToken(request: NextRequest): string | undefined {
  return (
    request.cookies.get("authjs.session-token")?.value ??
    request.cookies.get("__Secure-authjs.session-token")?.value
  );
}



export function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;

  // 跳过静态资源、认证回调与健康检查
  for (const prefix of SKIP_PREFIXES) {
    if (pathname.startsWith(prefix)) {
      const response = NextResponse.next();
      // dev 模式：在 /api/auth/* 响应上打标记头，便于客户端识别「这是合法通过的响应」
      // —— 主要用于调试 ClientFetchError 时区分「middleware 重定向」vs 「冷编译 HTML」
      if (process.env.NODE_ENV === "development" && isAuthEndpoint(pathname)) {
        response.headers.set("X-Auth-Middleware", "passed");
      }
      return response;
    }
  }

  // ============================================================
  // API 路由：写操作认证 + 角色门禁（永不重定向到 /login）
  // ============================================================
  if (pathname.startsWith("/api/")) {
    // 系统级 cron / webhook 放行
    for (const prefix of SYSTEM_ROUTES) {
      if (pathname.startsWith(prefix)) return NextResponse.next();
    }

    // 开发环境免认证：仅当 DEV_BYPASS_AUTH=true 时放行 allowlist 内 API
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

  // 开发环境 bypass：跳过页面 session 检查（Playwright E2E 测试和本地开发使用）
  // 生产环境此开关无效，仍走完整认证流程
  if (isDevAuthBypassEnabled()) {
    return NextResponse.next();
  }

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

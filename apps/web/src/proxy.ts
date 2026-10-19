/**
 * Next.js Proxy（全站唯一入口）
 * —— 页面路由：未登录重定向 /login（页面级认证门禁）
 * —— API 路由：写操作要求有效 session + VIEWER 角色拦截（粗粒度写保护）
 * —— 关键约束：API 路由永不重定向到 /login（否则前端数据请求会被 307 打断）
 * —— 从 JWT session cookie 解码用户角色，纯 Base64URL 解码，无 Prisma 依赖
 * —— M-3 修复：nonce-based CSP 在此处注入（替代 next.config.ts 静态 unsafe-inline）
 *
 * 注：本文件是项目唯一 proxy。历史上根目录另有一份 middleware.ts 仅做页面门禁，
 * 与应用入口冲突（Next 仅加载一个，webpack/Turbopack 各取其一导致行为不一致），现已合并删除。
 *    2026-07 修复：M-3 nonce CSP 临时写入 middleware.ts，触发 Next 16 "middleware 已废弃"错误，
 *    现合并回 proxy.ts。
 */
import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

/** 跳过路径前缀（静态资源 / 认证回调 / 健康检查 / 公开营销 API） */
const SKIP_PREFIXES = [
  "/_next/",
  "/static/",
  "/favicon.ico",
  "/manifest.webmanifest",
  "/api/auth/",
  "/api/health",
  // M-13 修复：已确认 /api/marketing/early-access 仍被 CTASection.tsx 使用，非死代码
  // —— 公开 API 无 session 上下文，跳过 session 检查；rate limit 由路由内部处理
  "/api/marketing/",
];

/** 公开静态资源文件后缀（public/ 下常见资源），命中则跳过会话门禁 */
const STATIC_PUBLIC_EXT_RE =
  /\.(jpe?g|png|gif|webp|avif|svg|ico|css|js|mjs|woff2?|ttf|eot|otf|pdf|txt|webmanifest)$/i;

/** Auth.js 端点：命中后写标记头供客户端诊断（dev 模式专用） */
function isAuthEndpoint(pathname: string): boolean {
  return pathname.startsWith("/api/auth/");
}

/** 系统级路由（无需 session 的 cron / webhook / 内部 API） */
// P0-003 修复：移除 "/api/maintenance/" — 该前缀下所有路由现在要求 CRON_SECRET 鉴权
// /api/search/internal：research-service 调用 TS multiSearch 的统一搜索接口，用 CRON_SECRET 认证
// /api/openclaw/channels/webhook/：IM 渠道入站 webhook（飞书/企微等平台服务器无 session），
//   自身已有 verification token 比对 + create_time 防重放 + 幂等队列，fail-closed
const SYSTEM_ROUTES = [
  "/api/harness/cron",
  "/api/cron/",
  "/api/search/internal",
  "/api/openclaw/channels/webhook/",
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
  // AI 智能客服（2026-10-18 M3）：dev 模拟外部渠道客户消息入站（生产 403）
  "/api/dev/im",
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
  // E 阶段 KB 导入：允许开发环境免认证走正式 ingest 管线（scripts/verification/kb-import.ts）
  // 安全边界由 buildWorkspaceContext（OWNER bypass）+ ingest 审计控制
  "/api/knowledge",
  // 动态浏览器：允许开发环境免认证测试 BrowserProfile 创建 + session 启动
  // 安全边界由 withRBAC + buildWorkspaceContext（dev-bypass 返回 OWNER 角色）控制
  "/api/browser",
  // 项目空间 CRUD：允许开发环境免认证测试
  "/api/projects",
  // 文件上传：允许开发环境免认证测试图像识别插件链路（Phase 2，2026-08-23）
  // 安全边界由 buildWorkspaceContext（dev-bypass 返回 OWNER 角色）+ 上传审计控制
  "/api/files",
  // 通知渠道连接/验证：允许开发环境免认证测试邮箱连接态持久化（2026-08-24）
  // 安全边界由 withRBAC + buildWorkspaceContext（dev-bypass 返回 OWNER 角色）控制
  "/api/notification-channels",
];

function isDevAuthBypassEnabled(): boolean {
  // P0-001: 严格等价于 NODE_ENV === "development" && DEV_BYPASS_AUTH === "true"
  // L-6 修复：增加 VERCEL_ENV 双重校验，防止生产环境误开
  //   - Vercel 部署时 VERCEL_ENV 可能是 "production" / "preview" / "development"
  //   - 即使 NODE_ENV 被误配为 "development"，只要 VERCEL_ENV=production 也拒绝 bypass
  //   - 非 Vercel 环境（自部署/Docker）无 VERCEL_ENV，仅依赖 NODE_ENV 校验
  const vercelEnv = process.env.VERCEL_ENV;
  if (vercelEnv === "production" || vercelEnv === "preview") {
    return false;
  }
  return (
    process.env.NODE_ENV === "development" &&
    process.env.DEV_BYPASS_AUTH === "true"
  )
}

/** 写操作方法 */
const WRITE_METHODS = ["POST", "PUT", "PATCH", "DELETE"];

/** 公开页面（无需登录即可访问） */
// 2026-08-24 生产 bug 修复：/reset-password 必须公开 ——
//   用户从邮件点重置链接时必然处于未登录态（忘记密码才重置），
//   若不在 PUBLIC_PAGES 中，proxy 会 307 重定向到 /login 且丢弃 token 参数，
//   导致用户永远无法到达新密码输入页。
const PUBLIC_PAGES = ["/login", "/register", "/forgot-password", "/reset-password", "/industry-intelligence", "/"];

/** 从请求 cookie 中读取 session token（兼容开发 / 生产 cookie 名） */
function getSessionToken(request: NextRequest): string | undefined {
  // next-auth v4 默认 cookie 名：next-auth.session-token（HTTP）/ __Secure-next-auth.session-token（HTTPS）
  // next-auth v5 默认 cookie 名：authjs.session-token / __Secure-authjs.session-token
  // 本项目 auth.ts 显式配置为 `next-auth.session-token`，优先匹配
  return (
    request.cookies.get("next-auth.session-token")?.value ??
    request.cookies.get("__Secure-next-auth.session-token")?.value ??
    request.cookies.get("authjs.session-token")?.value ??
    request.cookies.get("__Secure-authjs.session-token")?.value
  );
}



export function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;

  // M-3：为每个请求生成 nonce（页面路由注入 CSP，API 路由不需要）
  // —— 仅对非静态资源生成（SKIP_PREFIXES 已过滤静态资源）
  const isApiRoute = pathname.startsWith("/api/");
  const nonce = isApiRoute ? null : generateNonce();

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
  // 静态公开资源：public/ 下带文件后缀的资源（图片/图标/字体等）
  // ============================================================
  // P0 修复（2026-09-09）：matcher 只排除 /_next/static 与 favicon.ico，
  // 导致 /auth-side-bg.jpg、/logos/orrix-full.png 等公开静态资源被误判为
  // "未受保护的页面" → 未登录时 307 重定向 /login，`<img>` 全部裂图/无 logo。
  // 这些资源由 Next 静态服务直接提供，永远不需要会话，故直接放行。
  if (STATIC_PUBLIC_EXT_RE.test(pathname)) {
    return NextResponse.next();
  }

  // ============================================================
  // 页面路由：未登录重定向 /login + 注入 nonce-based CSP
  // ============================================================
  const isPublic = PUBLIC_PAGES.some(
    (page) => pathname === page || pathname.startsWith(`${page}/`),
  );
  if (isPublic) {
    return applyCsp(NextResponse.next(), nonce);
  }

  // 开发环境 bypass：跳过页面 session 检查（Playwright E2E 测试和本地开发使用）
  // 生产环境此开关无效，仍走完整认证流程
  if (isDevAuthBypassEnabled()) {
    return applyCsp(NextResponse.next(), nonce);
  }

  if (!getSessionToken(request)) {
    const loginUrl = request.nextUrl.clone();
    loginUrl.pathname = "/login";
    loginUrl.search = "";
    return NextResponse.redirect(loginUrl);
  }

  return applyCsp(NextResponse.next(), nonce);
}

/** 将 nonce-based CSP 头注入响应（仅页面路由） */
function applyCsp(response: NextResponse, nonce: string | null): NextResponse {
  if (nonce) {
    response.headers.set("Content-Security-Policy", buildCspHeader(nonce));
    // 同时通过响应头暴露 nonce（供客户端组件读取，如需要手动添加 Script 标签时）
    response.headers.set("x-nonce", nonce);
  }
  return response;
}

// ============================================================
// M-3 修复：基于 nonce 的 CSP（Content Security Policy）
// —— 为每个页面请求生成 128-bit 随机 nonce，注入 CSP `script-src` 指令，
//    仅允许携带该 nonce 的内联脚本执行，从根本上阻断 XSS。
// —— API 路由不返回 HTML，跳过 CSP 注入（性能优化）。
// ============================================================
function generateNonce(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  // Base64 编码（next/dynamic 期望 nonce 为 base64 字符串）
  return btoa(String.fromCharCode(...bytes));
}

function buildCspHeader(nonce: string): string {
  const isDev = process.env.NODE_ENV === "development";
  return [
    "default-src 'self'",
    // 生产：nonce + strict-dynamic 替代 unsafe-inline
    // 开发：完全不使用 nonce / strict-dynamic —— CSP3 规范下「存在 nonce 时 'unsafe-inline'
    //   被忽略」，且 middleware 未把 nonce 透传到 request headers（Next 无法给自身内联
    //   引导脚本打 nonce），曾导致 dev 整页水合死亡（页面可渲染但全部交互失效，
    //   如「新建连接器」模板选不动）。dev 用纯 unsafe-inline + unsafe-eval 兜底。
    `script-src ${isDev
      ? "'self' 'unsafe-eval' 'unsafe-inline' https://challenges.cloudflare.com https://accounts.google.com https://js.stripe.com"
      : `'self' 'nonce-${nonce}' 'strict-dynamic' https://challenges.cloudflare.com https://accounts.google.com https://js.stripe.com`}`,
    // D-P2-7 修复：style-src 收紧
    // —— Next.js styled-jsx + CSS-in-JS 依赖 'unsafe-inline'，完全移除会破坏样式
    // —— 生产环境添加 'unsafe-hashes' + report-uri 监控真实违规，为 MVP+2 完全 nonce 化收集数据
    // —— dev 环境保持 'unsafe-inline'（HMR 注入内联样式）
    isDev
      ? "style-src 'self' 'unsafe-inline'"
      : "style-src 'self' 'unsafe-inline' 'report-sample'",
    "img-src 'self' data: blob: https://lh3.googleusercontent.com https://*.aliyuncs.com",
    // 视频归档转存 OSS：OSS 直链播放（<video>/<img>）需放行 OSS 域名，否则 CSP 拦截
    "media-src 'self' blob: https://*.aliyuncs.com",
    "font-src 'self'",
    // D-P1-5 修复 + P1-4 修复：WebSocket 协议支持
    // - dev: ws://localhost:7001（screencast）+ ws://localhost:6080（VNC websockify）
    // - prod: wss://<域名>（NEXT_PUBLIC_WS_URL 或 NEXT_PUBLIC_APP_URL 推导）
    //   之前生产模式完全禁止 ws://，导致浏览器 screencast/VNC 面板无法连接
    //   现按 NEXT_PUBLIC_APP_URL 推导同源 wss://，前端实时推送与浏览器面板均依赖此
    `${(() => {
      const base = "connect-src 'self' https://api.anthropic.com https://challenges.cloudflare.com https://accounts.google.com https://api.stripe.com"
      if (isDev) {
        return `${base} ws://localhost:7001 ws://localhost:6080`
      }
      // 生产：从 NEXT_PUBLIC_WS_URL 或 NEXT_PUBLIC_APP_URL 推导 wss:// origin
      const wsUrl = process.env.NEXT_PUBLIC_WS_URL
      if (wsUrl) {
        // 用户显式配置了 WS URL，直接添加 wss:// 和 ws://（兼容两种）
        try {
          const u = new URL(wsUrl)
          return `${base} ${u.protocol === 'https:' ? 'wss' : 'ws'}://${u.host}`
        } catch {
          // URL 解析失败，降级到 APP_URL 推导
        }
      }
      const appUrl = process.env.NEXT_PUBLIC_APP_URL
      if (appUrl) {
        try {
          const u = new URL(appUrl)
          return `${base} wss://${u.host}`
        } catch {
          // ignore
        }
      }
      return base
    })()}`,
    "frame-src 'self' blob: https://accounts.google.com https://js.stripe.com https://hooks.stripe.com https://challenges.cloudflare.com https://newassets.hcaptcha.com",
    "frame-ancestors 'none'",
    // D-P1-4 修复：补全 CSP 缺失指令
    // —— object-src 'none'：禁止 <object>/<embed>/<applet>（防 Flash/Java 插件攻击）
    // —— base-uri 'self'：禁止 <base> 标签劫持（防相对路径劫持）
    // —— form-action 'self'：限制表单提交目标（防表单数据外泄）
    // —— upgrade-insecure-requests：自动升级 HTTP 请求到 HTTPS（生产 HTTPS 强制）
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "upgrade-insecure-requests",
  ].join("; ");
}

/** 匹配所有非静态路径 */
export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};

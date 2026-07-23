import { verifyRequiredEnv } from "@/lib/env";

/**
 * dev 模式需要预热的 Auth.js 端点（v3.44.05-dev 修复补全）
 *
 * 根因（v3.44.05-dev 复盘）：
 *   Turbopack 首次请求 /api/auth/* 路由会触发冷编译，期间返回 HTML。
 *   Auth.js v5 客户端的 fetchData() 拿到 HTML 后 await res.json() 抛
 *   SyntaxError，catch 块以 console.error 抛出 ClientFetchError。
 *
 * 触发面（必须全部预热，否则仍会复现）：
 *   - /api/auth/session    —— SessionProvider._getSession() 初始 fetch
 *   - /api/auth/providers  —— signIn() 内部 getProviders()
 *   - /api/auth/csrf       —— signIn() 内部 getCsrfToken()
 *
 * 早期修复（b547c324）只预热了 /api/auth/session，导致用户点击登录按钮
 * 后 signIn() 仍然命中 providers/csrf 的冷编译，复现 ClientFetchError。
 */
export const DEV_AUTH_PREWARM_ENDPOINTS = [
  "/api/auth/session",
  "/api/auth/providers",
  "/api/auth/csrf",
] as const;

/**
 * 服务端预热 auth 端点（testable helper）
 *
 * 行为：
 *   - 并行发起所有端点的 GET 请求（不阻塞 server start）
 *   - 任意端点返回非 2xx 或响应非 JSON，自动重试一次
 *   - 单端点失败不影响其他端点的预热
 *   - 全部静默失败也不影响 server 启动（客户端 Providers 已具备兜底轮询）
 */
export async function prewarmAuthEndpoints(
  port: number,
  endpoints: readonly string[] = DEV_AUTH_PREWARM_ENDPOINTS,
  options: { signal?: AbortSignal } = {},
): Promise<{ ok: string[]; failed: string[] }> {
  const baseUrl = `http://localhost:${port}`;
  const ok: string[] = [];
  const failed: string[] = [];

  await Promise.all(
    endpoints.map(async (path) => {
      // 每个端点最多重试 1 次（Turbopack 冷编译通常 5-10s，单次 fetch
      // 自身可能就触发编译完成后的第二次请求直接命中编译产物）
      for (let attempt = 0; attempt < 2; attempt++) {
        if (options.signal?.aborted) {
          // 被 abort 视为未完成预热，归入 failed 让调用方感知
          failed.push(path);
          return;
        }
        try {
          const r = await fetch(`${baseUrl}${path}`, {
            signal: options.signal,
          });
          const text = await r.text();
          const trimmed = text.trimStart();
          if (r.ok && (trimmed.startsWith("{") || trimmed === "null")) {
            ok.push(path);
            return;
          }
        } catch {
          // 单次失败：可能是冷编译、临时网络抖动，或 signal abort
          // 区分 abort vs 其他失败：
          if (options.signal?.aborted) {
            failed.push(path);
            return;
          }
        }
        // 重试前短暂等待（避免对刚启动的 dev server 造成瞬时压力）
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
      failed.push(path);
    }),
  );

  if (ok.length > 0) {
    console.log(
      `[instrumentation] auth endpoints pre-warmed: ${ok.length}/${endpoints.length} (${ok.join(", ")})`,
    );
  }
  if (failed.length > 0) {
    console.warn(
      `[instrumentation] auth endpoints pre-warm partial: failed=${failed.length} (${failed.join(", ")}); client DevAuthGate will fallback-poll`,
    );
  }
  return { ok, failed };
}

export async function register() {
  // 生产环境启动期强制校验关键环境变量与安全开关
  if (process.env.NODE_ENV === "production") {
    const errors = verifyRequiredEnv();
    if (errors.length > 0) {
      const message = `Startup env validation failed:\n${errors.map((e) => `  - ${e}`).join("\n")}`;
      console.error(message);
      throw new Error(message);
    }
  }

  // 上线前动作 1：注入熔断器 DB 后端（多实例一致性）
  // 生产环境通过 DB 共享熔断状态，多实例一致
  // 开发环境也注入，以便开发时验证多实例行为
  try {
    const { PrismaClient } = await import("@/generated/prisma-v3/client");
    const { createPrismaCircuitBreakerBackend } = await import(
      "@/lib/server/context-security/circuit-breaker-backend"
    );
    const { registerCircuitBreakerBackend } = await import(
      "@/lib/server/context-security/emergency-circuit-breaker"
    );
    const prisma = new PrismaClient();
    const backend = createPrismaCircuitBreakerBackend(prisma);
    registerCircuitBreakerBackend(backend);
  } catch (err) {
    console.error("[instrumentation] 熔断器 DB 后端注入失败，退化为纯内存模式", err);
    // 退化不阻断启动 — 纯内存模式下当前实例仍能熔断，只是多实例不一致
  }

  // dev 模式：服务端预热 auth 端点，提前触发 Turbopack 冷编译
  // —— 客户端 DevAuthGate 会轮询确认就绪，这里提前 2s 发起可减少客户端等待
  if (process.env.NODE_ENV === "development") {
    const port = Number(process.env.PORT || 3000);
    setTimeout(() => {
      prewarmAuthEndpoints(port, DEV_AUTH_PREWARM_ENDPOINTS).catch(() => {
        /* 整体失败也无所谓，客户端 DevAuthGate 会兜底轮询 */
      });
    }, 2000);
  }

  // Phase 5.8.1：启动 Screencast WebSocket 服务器（CDP screencast 双向转发）
  // 在独立端口（默认 7001）启动，前端 ScreencastBrowserPanel 连接此端口
  // 用 globalThis 单例避免 dev hot reload 重复启动
  try {
    const { startScreencastServer } = await import("@/lib/server/browser-screencast-server");
    await startScreencastServer();
  } catch (err) {
    console.error("[instrumentation] Screencast WS 服务器启动失败（不阻塞主流程）", err);
  }
}

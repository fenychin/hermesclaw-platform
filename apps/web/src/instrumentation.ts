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

  // dev 模式：服务端预热 auth 端点，提前触发 Turbopack 冷编译
  // —— 客户端 DevAuthGate 会轮询确认就绪，这里提前 2s 发起可减少客户端等待
  if (process.env.NODE_ENV === "development") {
    const port = Number(process.env.PORT || 3000);
    const controller = new AbortController();
    setTimeout(() => {
      prewarmAuthEndpoints(port, DEV_AUTH_PREWARM_ENDPOINTS, {
        signal: controller.signal,
      }).catch(() => {
        /* 整体失败也无所谓，客户端 DevAuthGate 会兜底轮询 */
      });
    }, 2000);
    // dev server shutdown 时清理 in-flight pre-warm（Vite/HMR 友好）
    // —— instrumentation.register() 在 Edge Runtime 下 process.once 不可用，
    //   必须先判断运行时类型再注册；Node 进程才有 SIGTERM/SIGINT
    if (
      typeof process !== "undefined" &&
      typeof (process as { once?: unknown }).once === "function" &&
      // Edge Runtime 不暴露 process.on/once；Node 才会暴露
      typeof process.on === "function" &&
      // 进一步区分：只有 Node 进程才接受 SIGTERM/SIGINT
      typeof process.versions?.node === "string"
    ) {
      process.once("SIGTERM", () => controller.abort());
      process.once("SIGINT", () => controller.abort());
    }
  }
}

/**
 * Instrumentation —— Node.js runtime 专用副作用
 *
 * 2026-07-27 拆分：
 *   Next.js 16 webpack 模式默认在 edge + nodejs 两个 runtime 都编译 instrumentation.ts。
 *   Prisma / pg / screencast-server 都依赖 Node 内置模块（含 node: 协议），
 *   edge runtime 不支持 → 必须把所有 Node 专用代码隔离到本文件，
 *   instrumentation.ts 仅在 NEXT_RUNTIME === 'nodejs' 时动态 import 本文件。
 */

export async function registerNode(): Promise<void> {
  // 生产环境启动期强制校验关键环境变量与安全开关
  if (process.env.NODE_ENV === "production") {
    const { verifyRequiredEnv } = await import("@/lib/env");
    const errors = verifyRequiredEnv();
    if (errors.length > 0) {
      const message = `Startup env validation failed:\n${errors.map((e) => `  - ${e}`).join("\n")}`;
      console.error(message);
      throw new Error(message);
    }
  }

  // 上线前动作 1：注入熔断器 DB 后端（多实例一致性）
  try {
    const { prisma } = await import("@/lib/prisma");
    const { createPrismaCircuitBreakerBackend } = await import(
      "@/lib/server/context-security/circuit-breaker-backend"
    );
    const { registerCircuitBreakerBackend } = await import(
      "@/lib/server/context-security/emergency-circuit-breaker"
    );
    const backend = createPrismaCircuitBreakerBackend(prisma);
    registerCircuitBreakerBackend(backend);
  } catch (err) {
    console.error("[instrumentation] 熔断器 DB 后端注入失败，退化为纯内存模式", err);
  }

  // dev 模式：服务端预热 auth 端点
  if (process.env.NODE_ENV === "development") {
    const { prewarmAuthEndpoints, DEV_AUTH_PREWARM_ENDPOINTS } = await import(
      "@/instrumentation"
    );
    const port = Number(process.env.PORT || 3000);
    setTimeout(() => {
      prewarmAuthEndpoints(port, DEV_AUTH_PREWARM_ENDPOINTS).catch(() => {
        /* 整体失败也无所谓，客户端 DevAuthGate 会兜底轮询 */
      });
    }, 2000);
  }

  // Phase 5.8.1：启动 Screencast WebSocket 服务器
  try {
    const { startScreencastServer } = await import("@/lib/server/browser-screencast-server");
    await startScreencastServer();
  } catch (err) {
    console.error("[instrumentation] Screencast WS 服务器启动失败（不阻塞主流程）", err);
  }
}

/**
 * Instrumentation 入口（edge + nodejs runtime 共用）
 *
 * 2026-07-27 修复：
 *   Next.js 16 webpack 模式默认在 edge + nodejs 两个 runtime 都编译 instrumentation.ts。
 *   Prisma / pg / screencast-server 都依赖 Node 内置模块（含 node: 协议），
 *   edge runtime 不支持 → 必须把所有 Node 专用代码隔离到 instrumentation-node.ts，
 *   本文件仅在 NEXT_RUNTIME === 'nodejs' 时动态 import 它。
 *
 *   关键：本文件不能有任何顶层 import 语句引用 Node 专用模块，
 *   否则 edge runtime 编译时会跟随模块图报 UnhandledSchemeError。
 *   包括 `import type` 也不行 —— webpack 5 仍会跟踪模块图。
 */

/**
 * dev 模式需要预热的 Auth.js 端点（v3.44.05-dev 修复补全）
 */
export const DEV_AUTH_PREWARM_ENDPOINTS = [
  "/api/auth/session",
  "/api/auth/providers",
  "/api/auth/csrf",
] as const;

/**
 * 服务端预热 auth 端点（testable helper）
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
      for (let attempt = 0; attempt < 2; attempt++) {
        if (options.signal?.aborted) {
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
          if (options.signal?.aborted) {
            failed.push(path);
            return;
          }
        }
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
  // Next.js 16 默认在 edge + nodejs 两个 runtime 都调 register()。
  // Prisma / pg / screencast-server 都依赖 Node 内置模块（fs/net/crypto/...），
  // 不能在 edge runtime 加载。按 NEXT_RUNTIME 分发，仅 nodejs 执行副作用。
  if (process.env.NEXT_RUNTIME !== "nodejs") {
    return;
  }

  // Node 专用副作用全部隔离在 instrumentation-node.ts，
  // 避免本文件被 edge runtime / 客户端 bundle 编译时跟随模块图引入 node: 协议模块。
  //
  // 2026-07-27 修复（最终方案）：静态 import + 客户端 bundle NormalModuleReplacementPlugin。
  //   - 静态 `import("./instrumentation-node")` 让 webpack 在服务端 bundle 正常编译 instrumentation-node.ts
  //     及其依赖（prisma 等），运行时 Node.js 能加载编译后的 .js 文件。
  //   - 客户端 bundle 用 NormalModuleReplacementPlugin 把 instrumentation-node 替换为
  //     instrumentation-node-browser-stub.ts（空实现），避免编译 prisma 等 Node 专用模块。
  //   - 客户端永远不会执行到 registerNode()（NEXT_RUNTIME !== "nodejs" 已 return）。
  const mod = await import("./instrumentation-node");
  await mod.registerNode();
}

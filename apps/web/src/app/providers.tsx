"use client";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState, useEffect, type ReactNode } from "react";
import { SessionProvider } from "next-auth/react";
import { TooltipProvider } from "@/components/ui/tooltip";

/**
 * 全局客户端 Providers：
 * - SessionProvider：Auth.js 会话上下文
 *   - dev 模式：禁用 refetchOnWindowFocus（避免切回浏览器触发新一轮 session fetch
 *              命中 Turbopack 冷编译窗口返回 HTML → ClientFetchError）
 *              + 禁用 refetchInterval（dev 模式不需要周期性刷新 session）
 *   - prod 模式：refetchOnWindowFocus=true（保持默认 UX）+ refetchInterval=5min
 * - TanStack Query：统一管理服务端状态（缓存、失效、重试）
 * - TooltipProvider：shadcn Tooltip 全局上下文
 */
export function Providers({ children }: { children: ReactNode }) {
  const isDev = process.env.NODE_ENV === "development";

  // 惰性初始化，确保每个客户端实例仅创建一个 QueryClient（避免 SSR 间共享）
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            staleTime: 60_000,
            gcTime: 5 * 60_000, // 缓存保留 5 分钟（跨页面导航复用，减少重复请求）
            refetchOnWindowFocus: false,
            refetchOnMount: (query) => {
              // 已有数据的查询不自动重新拉取（staleTime 控制刷新时机）
              return query.state.data === undefined;
            },
          },
        },
      }),
  );

  return (
    <SessionProvider
      refetchOnWindowFocus={!isDev}
      refetchInterval={isDev ? 0 : 5 * 60}
      refetchWhenOffline={false}
    >
      <AuthEndpointWarmer />
      <QueryClientProvider client={queryClient}>
        <TooltipProvider delay={200}>{children}</TooltipProvider>
      </QueryClientProvider>
    </SessionProvider>
  );
}

/**
 * Auth.js 端点预热器（dev 模式专用）
 *
 * —— 背景：dev 模式下首次访问 `/api/auth/session` 触发 Turbopack 5-15s 冷编译，
 *          此期间 fetch 拿到 Next.js 占位 HTML，触发 `ClientFetchError`。
 * —— 方案：在 SessionProvider 挂载后 100ms 主动 fetch 一次 session 端点，
 *          把冷编译提前触发完，让后续 6 个 useSession() 组件挂载时端点已就绪。
 * —— 失败静默：预热本身失败不阻断应用，Auth.js 后续会重试。
 */
function AuthEndpointWarmer() {
  useEffect(() => {
    if (process.env.NODE_ENV !== "development") return;

    // 100ms 延迟：让 SessionProvider 自身的初始化 useSession() 先发起，
    // 避免两个 fetch 撞车。预热器 fetch 会复用 Auth.js v5 的内部 promise 缓存。
    const timer = setTimeout(() => {
      fetch("/api/auth/session", { credentials: "include" })
        .then(async (r) => {
          // 即便拿到 HTML 占位也无所谓，目的是让 Turbopack 编译完端点
          if (!r.ok) return;
          // 尝试 parse（成功则预热完成）
          try {
            await r.json();
          } catch {
            /* 静默 — 这次冷编译没赶上，下一次自然就好了 */
          }
        })
        .catch(() => {
          /* 静默 — 网络异常不应该冒到控制台 */
        });
    }, 100);

    return () => clearTimeout(timer);
  }, []);

  return null;
}
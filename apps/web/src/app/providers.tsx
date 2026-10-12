"use client";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState, useEffect, type ReactNode } from "react";
import { SessionProvider } from "next-auth/react";
import type { Session } from "next-auth";
import { TooltipProvider } from "@/components/ui/tooltip";

/** 轮询间隔（ms） */
const WARM_POLL_INTERVAL = 500;
/** 最大轮询次数（60 * 500ms = 30s 超时兜底） */
const WARM_MAX_RETRIES = 60;

/**
 * 全局客户端 Providers。
 *
 * 架构（v3.44.04-dev 修复）：
 *   —— 预热逻辑始终执行（不依赖 process.env.NODE_ENV，防止 Turbopack 替换失败）
 *   —— 预热期间 dev 模式显示 DevAuthLoading 加载态
 *   —— 预热完成后将 session 数据直接传入 SessionProvider.session prop
 *   —— SessionProvider 收到 session prop 后跳过初始 fetch，根除 ClientFetchError
 *
 * 为什么始终预热：
 *   Turbopack 可能未正确替换客户端 process.env.NODE_ENV，
 *   导致 isDev 误判为 false → 跳过预热 → SessionProvider 以 session={undefined}
 *   挂载 → _getSession() 触发 fetch → 拿到编译中的 HTML → ClientFetchError。
 *   始终预热即可消除此依赖，在 prod 环境下预热也会在首次请求后立即完成。
 */
export function Providers({ children }: { children: ReactNode }) {
  const isDev = process.env.NODE_ENV === "development";

  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            staleTime: 60_000,
            gcTime: 5 * 60_000,
            refetchOnWindowFocus: false,
            refetchOnMount: (query) => {
              return query.state.data === undefined;
            },
          },
        },
      }),
  );

  // ---- warm-up state（始终启用，不依赖 isDev） ----
  const [devReady, setDevReady] = useState(false);
  const [devSession, setDevSession] = useState<Session | null | undefined>(
    undefined,
  );

  useEffect(() => {
    let cancelled = false;

    const warm = async () => {
      for (let i = 0; i < WARM_MAX_RETRIES; i++) {
        if (cancelled) return;
        try {
          const r = await fetch("/api/auth/session", {
            credentials: "include",
          });
          if (r.ok) {
            const text = await r.text();
            const trimmed = text.trimStart();
            // 接受 JSON object（{}）和 JSON null
            if (trimmed.startsWith("{") || trimmed === "null") {
              if (!cancelled) {
                let sessionData: Session | null = null;
                try {
                  sessionData = JSON.parse(text);
                } catch {
                  // JSON parse failed (edge case), fallback to null
                }
                setDevSession(sessionData);
                setDevReady(true);
              }
              return;
            }
          }
        } catch {
          // network error, retry
        }
        await new Promise((r) => setTimeout(r, WARM_POLL_INTERVAL));
      }
      // timeout fallback: force proceed with null session to prevent infinite loading
      if (!cancelled) {
        console.warn(
          "[Providers] auth endpoint not ready after 30s, proceeding with null session",
        );
        setDevSession(null);
        setDevReady(true);
      }
    };

    warm();
    return () => {
      cancelled = true;
    };
  }, []);

  // ---- loading screen during warm-up（仅 dev 模式显示 spinner） ----
  if (isDev && !devReady) {
    return <DevAuthLoading />;
  }

  // prod 模式：预热未完成时返回 null（通常瞬间完成，不会可见）
  if (!devReady) {
    return null;
  }

  return (
    <SessionProvider
      // 关键：next-auth/react 的 SessionProvider 只在 session === undefined 时才发起初始
      // /api/auth/session fetch。即使预热因时序/渲染竞态尚未完成，也强制归一为 null，
      // 让 SessionProvider 把 null 视为“已同步的初始值”，从而不再触发 _getSession 的
      // ClientFetchError（冷编译期间端点尚未就绪时尤为关键）。
      session={devSession ?? null}
      refetchOnWindowFocus={!isDev}
      refetchInterval={isDev ? 0 : 5 * 60}
      refetchWhenOffline={false}
    >
      <QueryClientProvider client={queryClient}>
        <TooltipProvider delay={200}>{children}</TooltipProvider>
      </QueryClientProvider>
    </SessionProvider>
  );
}

/**
 * 预热期间的最小加载态（全站深色主题）
 * —— 仅在 dev 模式冷编译期间短暂显示（通常 3-10s），热重载时不会出现
 */
function DevAuthLoading() {
  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        minHeight: "100vh",
        background: "var(--background)",
        color: "var(--muted-foreground)",
        fontFamily: "system-ui, -apple-system, sans-serif",
        fontSize: "14px",
        gap: "12px",
      }}
    >
      <span
        style={{
          width: "20px",
          height: "20px",
          border: "2px solid var(--border)",
          borderTopColor: "var(--muted-foreground)",
          borderRadius: "50%",
          animation: "dev-auth-spin 0.8s linear infinite",
        }}
      />
      <span>正在预热认证服务...</span>
      <style>{`
        @keyframes dev-auth-spin {
          to { transform: rotate(360deg); }
        }
      `}</style>
    </div>
  );
}

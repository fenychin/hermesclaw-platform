"use client";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState, useEffect, useCallback, type ReactNode } from "react";
import { SessionProvider } from "next-auth/react";
import type { Session } from "next-auth";
import { TooltipProvider } from "@/components/ui/tooltip";

/**
 * 全局客户端 Providers：
 * - DevAuthGate：dev 模式下先轮询 /api/auth/session 直到 Turbopack 编译完成，
 *                解析 session JSON 并透传给 SessionProvider.session prop，
 *                彻底消除 SessionProvider 挂载后的二次 fetch 导致的 ClientFetchError
 * - SessionProvider：Auth.js 会话上下文
 *   - dev 模式：通过预热得到的 session 初始化，禁用 refetch 避免二次请求
 *   - prod 模式：refetchOnWindowFocus=true + refetchInterval=5min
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

  // dev 模式：DevAuthGate 预热得到的 session 数据，传入 SessionProvider 避免二次 fetch
  const [warmSession, setWarmSession] = useState<Session | null | undefined>(
    isDev ? undefined : undefined,
  );

  const handleSessionReady = useCallback((s: Session | null) => {
    setWarmSession(s);
  }, []);

  return (
    <DevAuthGate enabled={isDev} onSessionReady={handleSessionReady}>
      <SessionProvider
        session={isDev ? warmSession : undefined}
        refetchOnWindowFocus={!isDev}
        refetchInterval={isDev ? 0 : 5 * 60}
        refetchWhenOffline={false}
      >
        <QueryClientProvider client={queryClient}>
          <TooltipProvider delay={200}>{children}</TooltipProvider>
        </QueryClientProvider>
      </SessionProvider>
    </DevAuthGate>
  );
}

// ============================================================
// DevAuthGate —— Turbopack 冷编译防护门
// ============================================================

/** 轮询间隔（ms） */
const WARM_POLL_INTERVAL = 500;
/** 最大轮询次数（60 * 500ms = 30s 超时兜底） */
const WARM_MAX_RETRIES = 60;

/**
 * dev 模式专用：在 SessionProvider 挂载前预热 /api/auth/session 端点。
 *
 * —— 背景：Turbopack dev 模式首次请求 /api/auth/session 触发 5-15s 冷编译，
 *          此期间 Next.js 返回 HTML 占位页（<!DOCTYPE html>...），Auth.js
 *          SessionProvider 尝试 JSON.parse() → ClientFetchError。
 * —— 方案：在 SessionProvider 之前轮询端点，解析 session JSON 并通过
 *          onSessionReady 回调透传给父组件，父组件将其作为 SessionProvider
 *          的 session prop 传入，从而完全跳过 SessionProvider 的初始 fetch。
 * —— 超时：30s 后强制放行（避免端点真崩时永久卡白屏）。
 * —— prod 模式：enabled=false，直接渲染 children，零开销。
 */
function DevAuthGate({
  enabled,
  children,
  onSessionReady,
}: {
  enabled: boolean;
  children: ReactNode;
  onSessionReady?: (session: Session | null) => void;
}) {
  // prod 模式：永远 ready；dev 模式：等待预热确认
  const [ready, setReady] = useState(!enabled);

  useEffect(() => {
    if (!enabled) return;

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
            // 确认是 JSON（以 { 开头），而非 Turbopack 的 HTML 编译占位页
            if (text.trimStart().startsWith("{")) {
              if (!cancelled) {
                // 解析 session JSON 并回传，使 SessionProvider 无需二次 fetch
                let sessionData: Session | null = null;
                try {
                  sessionData = JSON.parse(text);
                  // 空对象 {} 表示未登录，也应视为有效 session
                } catch {
                  // JSON 解析失败（极端情况），回退到 null
                }
                onSessionReady?.(sessionData);
                setReady(true);
              }
              return;
            }
            // 拿到 HTML → 冷编译进行中，继续轮询
          }
        } catch {
          // 网络异常（端点尚未就绪），继续轮询
        }
        await new Promise((resolve) => setTimeout(resolve, WARM_POLL_INTERVAL));
      }
      // 超时兜底：30s 仍未就绪，强制放行避免永久白屏
      // 同时传递 null session，使 SessionProvider 跳过初始 fetch（避免 ClientFetchError）
      if (!cancelled) {
        console.warn(
          "[DevAuthGate] auth endpoint not ready after 30s, proceeding anyway",
        );
        onSessionReady?.(null);
        setReady(true);
      }
    };

    warm();
    return () => {
      cancelled = true;
    };
  }, [enabled, onSessionReady]);

  if (!ready) {
    return <DevAuthLoading />;
  }

  return <>{children}</>;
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
        background: "#0B0B0C",
        color: "#a1a1aa",
        fontFamily: "system-ui, -apple-system, sans-serif",
        fontSize: "14px",
        gap: "12px",
      }}
    >
      <span
        style={{
          width: "20px",
          height: "20px",
          border: "2px solid #3f3f46",
          borderTopColor: "#71717a",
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

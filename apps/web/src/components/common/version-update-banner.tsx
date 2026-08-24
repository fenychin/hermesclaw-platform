"use client";

import { useCallback, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { Sparkles } from "lucide-react";
import { useVersionCheck } from "@/hooks/use-version-check";
import { useSessionStore } from "@/stores/session-store";
import { useMounted } from "@/hooks/use-mounted";
import { cn } from "@/lib/utils";

/**
 * 「新版本已就绪」非阻断横幅（部署文档 §9，G3 用户自主切版）
 *
 * 触发条件：
 *   - useVersionCheck 检测到运行时 /api/version 的 sha ≠ 构建期 NEXT_PUBLIC_GIT_SHA
 *   - 非流式对话中（正在流式的用户不被打扰，流式结束后自然浮现）
 *   - 同一会话内「稍后」提醒次数 < 3，且已过 30 分钟冷却
 *
 * 交互：
 *   - 立即体验 → location.reload()（新流量由 Nginx 打到新版本，对话从 DB 恢复）
 *   - 稍后 → 写入 sessionStorage，30 分钟后再次提醒
 */

/** sessionStorage key：同一会话内「稍后」状态（提醒次数 + 下次提醒时间戳） */
const SESSION_STATE_KEY = "hc_version_banner_session";
/** 同一会话最多提醒次数 */
const MAX_REMIND = 3;
/** 「稍后」冷却时长：30 分钟 */
const REMIND_DELAY_MS = 30 * 60 * 1000;

/** 流式进行中（含重连/轮询降级）不打扰用户（§9.2 静默挂起规则） */
const STREAMING_STATUSES: ReadonlySet<string> = new Set([
  "connecting",
  "connected",
  "reconnecting",
  "fallback-polling",
]);

interface SessionState {
  count: number;
  until: number;
}

function loadSessionState(): SessionState {
  if (typeof window === "undefined") return { count: 0, until: 0 };
  try {
    const raw = sessionStorage.getItem(SESSION_STATE_KEY);
    if (!raw) return { count: 0, until: 0 };
    const parsed = JSON.parse(raw) as Partial<SessionState>;
    return {
      count: Math.max(0, Number(parsed.count) || 0),
      until: Number(parsed.until) || 0,
    };
  } catch {
    return { count: 0, until: 0 };
  }
}

function saveSessionState(state: SessionState) {
  try {
    sessionStorage.setItem(SESSION_STATE_KEY, JSON.stringify(state));
  } catch {
    // sessionStorage 不可用时静默忽略（横幅降级为常驻，不阻塞）
  }
}

function isStreaming(status: string | undefined): boolean {
  return !!status && STREAMING_STATUSES.has(status);
}

export function VersionUpdateBanner() {
  const mounted = useMounted();
  const { hasNewVersion } = useVersionCheck();
  const eventStreamStatus = useSessionStore((s) => s.eventStreamStatus);
  const [sessionState, setSessionState] = useState<SessionState>(loadSessionState);

  const visible =
    mounted &&
    hasNewVersion &&
    !isStreaming(eventStreamStatus) &&
    sessionState.count < MAX_REMIND &&
    Date.now() >= sessionState.until;

  const handleLater = useCallback(() => {
    const next: SessionState = {
      count: sessionState.count + 1,
      until: Date.now() + REMIND_DELAY_MS,
    };
    setSessionState(next);
    saveSessionState(next);
  }, [sessionState.count]);

  const handleReload = useCallback(() => {
    // 刷新后由 Nginx 将新流量打到活跃色（新版本），对话历史从 DB 恢复
    window.location.reload();
  }, []);

  return (
    <AnimatePresence>
      {visible ? (
        <motion.div
          initial={{ opacity: 0, y: -16 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -16 }}
          transition={{ duration: 0.3, ease: "easeOut" }}
          className="fixed inset-x-0 top-3 z-50 flex justify-center px-4"
        >
          <div
            className={cn(
              "flex items-center gap-3 rounded-card border border-brand-primary/30 bg-card px-4 py-2.5",
              "shadow-lg",
            )}
          >
            <Sparkles className="text-brand-primary size-4 shrink-0" />
            <span className="text-foreground text-sm font-medium">
              新版本已就绪，体验新功能
            </span>
            <button
              type="button"
              onClick={handleReload}
              className={cn(
                "bg-brand-primary text-primary-foreground rounded-md px-2.5 py-1",
                "text-xs font-medium transition-colors hover:bg-brand-primary/80",
              )}
            >
              立即体验
            </button>
            <button
              type="button"
              onClick={handleLater}
              className="text-muted-foreground hover:bg-accent rounded-md px-2 py-1 text-xs transition-colors"
            >
              稍后
            </button>
          </div>
        </motion.div>
      ) : null}
    </AnimatePresence>
  );
}

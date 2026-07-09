"use client";

import { useCallback, useMemo, useSyncExternalStore } from "react";
import Link from "next/link";
import { X, Globe, AlertTriangle, TrendingUp, Activity } from "lucide-react";
import { useIndustryIntelStore } from "@/stores/industry-intel-store";
import { cn } from "@/lib/utils";

const STORAGE_KEY = "hermesclaw-intel-banner-dismissed-at";
const CHANGE_EVENT = "hermesclaw:intelBannerDismissedChanged";
const ONE_DAY_MS = 24 * 60 * 60 * 1000;

const THREAT_CONFIG = {
  LOW: {
    label: "低",
    color: "bg-emerald-500/15 text-emerald-600 border-emerald-500/20",
    icon: Activity,
  },
  MEDIUM: {
    label: "中",
    color: "bg-amber-500/15 text-amber-600 border-amber-500/20",
    icon: TrendingUp,
  },
  HIGH: {
    label: "高",
    color: "bg-orange-500/15 text-orange-600 border-orange-500/20",
    icon: AlertTriangle,
  },
  CRITICAL: {
    label: "紧急",
    color: "bg-red-500/15 text-red-600 border-red-500/20 animate-pulse",
    icon: AlertTriangle,
  },
};

// ============================================================
// useSyncExternalStore 三件套：避免在 effect 中 setState，
// 同时确保服务端 / 首次客户端渲染快照一致（SSR 安全）
// —— 与 todo-panel.tsx 中 useTodoPanelExpanded 模式一致
// ============================================================
function getDismissedSnapshot(): boolean {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return false;
    return Date.now() - Number(raw) < ONE_DAY_MS;
  } catch {
    return false;
  }
}

function getDismissedServerSnapshot(): boolean {
  return false;
}

function subscribeToDismissed(callback: () => void): () => void {
  const handler = () => callback();
  window.addEventListener("storage", handler);
  window.addEventListener(CHANGE_EVENT, handler);
  return () => {
    window.removeEventListener("storage", handler);
    window.removeEventListener(CHANGE_EVENT, handler);
  };
}

function useIsDismissedToday(): readonly [boolean, () => void] {
  const isDismissed = useSyncExternalStore(
    subscribeToDismissed,
    getDismissedSnapshot,
    getDismissedServerSnapshot,
  );

  const dismiss = useCallback(() => {
    try {
      window.localStorage.setItem(STORAGE_KEY, String(Date.now()));
      window.dispatchEvent(new Event(CHANGE_EVENT));
    } catch {
      // 隐私模式 / localStorage 不可用时静默忽略
    }
  }, []);

  return [isDismissed, dismiss] as const;
}

/**
 * 行业舆情轻量 Banner
 * —— 在工作台各页面顶部展示当前威胁等级与最新告警摘要
 * —— 点击跳转 /industry-intelligence 全屏情报中心
 * —— 关闭后当日不再出现（localStorage，使用 useSyncExternalStore 避免水合不匹配）
 */
export function IntelBanner() {
  const globalThreatLevel = useIndustryIntelStore((s) => s.globalThreatLevel);
  const alerts = useIndustryIntelStore((s) => s.alerts);
  const [isDismissed, dismiss] = useIsDismissedToday();

  const latestAlert = useMemo(() => {
    return alerts.find((a) => !a.acknowledged) ?? alerts[0] ?? null;
  }, [alerts]);

  if (isDismissed) return null;

  const config = THREAT_CONFIG[globalThreatLevel] ?? THREAT_CONFIG.LOW;
  const Icon = config.icon;

  return (
    <div
      className={cn(
        "relative flex items-center justify-between gap-3",
        "border-b border-border/60 bg-card/40 px-4 py-2 backdrop-blur-sm",
        "text-xs",
      )}
      role="banner"
      aria-label="行业舆情摘要"
    >
      <Link
        href="/industry-intelligence"
        className="flex flex-1 items-center gap-3 min-w-0 transition-colors hover:text-foreground"
      >
        <div
          className={cn(
            "flex items-center gap-1.5 rounded-full border px-2 py-0.5 font-medium shrink-0",
            config.color,
          )}
        >
          <Icon className="size-3.5" />
          <span>威胁 {config.label}</span>
        </div>

        <div className="flex items-center gap-1.5 text-muted-foreground min-w-0">
          <Globe className="size-3.5 shrink-0" />
          <span className="truncate">
            {latestAlert
              ? latestAlert.payload?.title || "行业情报中心监测到新信号"
              : "行业情报中心实时监测中"}
          </span>
        </div>

        <span className="hidden sm:inline-flex shrink-0 items-center gap-1 text-[10px] text-primary font-medium">
          查看详情
        </span>
      </Link>

      <button
        type="button"
        onClick={dismiss}
        className="shrink-0 text-muted-foreground hover:text-foreground transition-colors p-1 rounded-md hover:bg-accent"
        aria-label="今日不再显示"
        title="今日不再显示"
      >
        <X className="size-3.5" />
      </button>
    </div>
  );
}

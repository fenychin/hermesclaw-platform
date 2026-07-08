"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { X, Globe, AlertTriangle, TrendingUp, Activity } from "lucide-react";
import { useIndustryIntelStore } from "@/stores/industry-intel-store";
import { cn } from "@/lib/utils";

const STORAGE_KEY = "hermesclaw-intel-banner-dismissed-at";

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

/**
 * 行业舆情轻量 Banner
 * —— 在工作台各页面顶部展示当前威胁等级与最新告警摘要
 * —— 点击跳转 /industry-intelligence 全屏情报中心
 * —— 关闭后当日不再出现（localStorage）
 */
export function IntelBanner() {
  const globalThreatLevel = useIndustryIntelStore((s) => s.globalThreatLevel);
  const alerts = useIndustryIntelStore((s) => s.alerts);

  const [isHiddenToday, setIsHiddenToday] = useState(() => {
    if (typeof window === "undefined") return false;
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return false;
    return Date.now() - Number(raw) < 24 * 60 * 60 * 1000;
  });

  const latestAlert = useMemo(() => {
    return alerts.find((a) => !a.acknowledged) ?? alerts[0] ?? null;
  }, [alerts]);

  const handleDismiss = () => {
    window.localStorage.setItem(STORAGE_KEY, String(Date.now()));
    setIsHiddenToday(true);
  };

  if (isHiddenToday) return null;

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
        onClick={handleDismiss}
        className="shrink-0 text-muted-foreground hover:text-foreground transition-colors p-1 rounded-md hover:bg-accent"
        aria-label="今日不再显示"
        title="今日不再显示"
      >
        <X className="size-3.5" />
      </button>
    </div>
  );
}

"use client";

import { useState, useEffect } from "react";
import { useRouter } from "next/navigation";
import { ChevronRight } from "lucide-react";
import { cn } from "@/lib/utils";
import { fetchWithWorkspace } from "@/lib/api-client";

interface PackItem {
  packId: string;
  packName?: string;
  packVersion: string;
  status: string;
  manifest?: {
    name?: string;
    targetIndustry?: string;
    industry?: string;
  };
}

interface ActivePack {
  packId: string;
  packName: string;
  packVersion: string;
  targetIndustry: string;
}

/**
 * 当前激活的行业包徽章
 * —— 在「新对话」输入框右上角展示，提醒用户当前正在使用行业专属上下文。
 */
export function IndustryPackBadge() {
  const router = useRouter();
  const [activePack, setActivePack] = useState<ActivePack | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetchWithWorkspace("/api/industry-packs?status=installed&pageSize=10")
      .then((r) => r.json())
      .then((data) => {
        if (cancelled) return;
        const packs = (data?.data?.packs || []) as PackItem[];
        const installed = packs.filter((p) => p.status === "installed");

        if (installed.length === 0) {
          setActivePack(null);
          return;
        }

        // 取第一个已安装的行业包（通常只有一个）
        const pack = installed[0];
        const manifest = pack.manifest || {};
        setActivePack({
          packId: pack.packId,
          packName: pack.packName || manifest.name || pack.packId,
          packVersion: pack.packVersion,
          targetIndustry:
            manifest.targetIndustry || manifest.industry || "general",
        });
      })
      .catch(() => {
        // 静默失败
      });

    return () => {
      cancelled = true;
    };
  }, []);

  if (!activePack) return null;

  // P6-3：显示名由 manifest packName 驱动（"通用业务行业包" → "通用业务行业"），不再按 packId 特判
  const displayName = activePack.packName.replace(/包$/, "");

  return (
    <button
      type="button"
      onClick={() => router.push("/industry-packs")}
      className={cn(
        "inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[10px] transition-all",
        "bg-card/80 border-border/80 text-foreground font-medium",
        "hover:bg-muted hover:border-border transition-colors cursor-pointer",
        "select-none"
      )}
      title={`当前行业上下文：${activePack.packName} v${activePack.packVersion}`}
    >
      <span className="size-2 rounded-full shrink-0 animate-pulse bg-brand" />
      <span className="max-w-[120px] truncate">
        {displayName}
      </span>
      <ChevronRight className="size-3 text-muted-foreground" />
    </button>
  );
}


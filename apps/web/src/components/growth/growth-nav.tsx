"use client";

/**
 * 内容工厂三入口导航（v2 架构）
 * 工作台（创作总入口）· 项目管理（运行列表）· 素材库（素材/成片）
 * 三个页面共用，active 标识当前页。
 */
import Link from "next/link";
import { cn } from "@/lib/utils";
import { Clapperboard, FolderKanban, Library } from "lucide-react";

export type GrowthNavKey = "workbench" | "projects" | "assets";

const NAV_ITEMS: Array<{ key: GrowthNavKey; href: string; label: string; icon: typeof Clapperboard }> = [
  { key: "workbench", href: "/growth", label: "工作台", icon: Clapperboard },
  { key: "projects", href: "/growth/projects", label: "项目管理", icon: FolderKanban },
  { key: "assets", href: "/growth/assets", label: "素材库", icon: Library },
];

export function GrowthNavTabs({ active }: { active: GrowthNavKey }) {
  return (
    <div className="flex items-center gap-1 rounded-full border border-border bg-card p-1 text-xs">
      {NAV_ITEMS.map(({ key, href, label, icon: Icon }) => (
        <Link
          key={key}
          href={href}
          className={cn(
            "flex items-center gap-1.5 rounded-full px-3 py-1.5 transition-colors",
            active === key
              ? "bg-secondary font-medium text-secondary-foreground"
              : "text-muted-foreground hover:text-foreground",
          )}
        >
          <Icon className="size-3.5" />
          {label}
        </Link>
      ))}
    </div>
  );
}

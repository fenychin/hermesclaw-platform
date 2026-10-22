"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  BarChart3,
  Megaphone,
  Monitor,
  PackageCheck,
  Sparkles,
  TrendingUp,
} from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * 营销工作室 · 五阶段闭环导航（底座核心）
 *
 * 内容生产 → 分发 → 引流 → 复盘 → 监测
 * 每个阶段复用底座已恢复的营销能力页；模板/品牌资产由行业包/官方插件提供。
 */

const STAGES = [
  {
    key: "production",
    label: "内容生产",
    desc: "模板 · 品牌 · 产品 · 战役 · 脚本 · 生成",
    href: "/growth",
    icon: Sparkles,
    match: /^\/growth(\/(brand|products|assets|templates|campaigns|scripts|generation-jobs))?(\/|$)/,
  },
  {
    key: "distribution",
    label: "分发",
    desc: "发布审批 · 渠道导出 · 投放素材",
    href: "/growth/publishing",
    icon: PackageCheck,
    match: /^\/growth\/publishing(\/|$)/,
  },
  {
    key: "acquisition",
    label: "引流",
    desc: "爆款复刻 · 钩子素材 · 线索承接",
    href: "/growth/library",
    icon: TrendingUp,
    match: /^\/growth\/library(\/|$)/,
  },
  {
    key: "retrospective",
    label: "复盘",
    desc: "数据回流 · 归因 · 实验结论",
    href: "/growth/insights",
    icon: BarChart3,
    match: /^\/growth\/insights(\/|$)/,
  },
  {
    key: "monitoring",
    label: "监测",
    desc: "发布监控 · 异常预警 · 效果看板",
    href: "/growth/monitor",
    icon: Monitor,
    match: /^\/growth\/monitor(\/|$)/,
  },
] as const;

export function GrowthStudioNav() {
  const pathname = usePathname();

  return (
    <div className="border-b border-border bg-card/60 px-6 pt-5 pb-3">
      <div className="mx-auto flex max-w-7xl flex-col gap-3">
        <div className="flex items-center gap-2">
          <div className="flex size-8 items-center justify-center rounded-lg bg-brand/10 text-brand">
            <Megaphone className="size-4" />
          </div>
          <div>
            <h1 className="text-sm font-semibold text-foreground">营销工作室</h1>
            <p className="text-[11px] text-muted-foreground">
              AI 数据员工的主动获客核心：内容生产 → 分发 → 引流 → 复盘 → 监测
            </p>
          </div>
        </div>

        <nav aria-label="营销工作室阶段" className="flex flex-wrap gap-1.5">
          {STAGES.map((stage) => {
            const active = stage.match.test(pathname);
            const Icon = stage.icon;
            return (
              <Link
                key={stage.key}
                href={stage.href}
                title={stage.desc}
                className={cn(
                  "flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs transition-colors",
                  active
                    ? "border-brand/40 bg-brand/10 font-semibold text-brand"
                    : "border-border bg-card text-muted-foreground hover:bg-accent/50 hover:text-foreground",
                )}
              >
                <Icon className="size-3.5" />
                {stage.label}
              </Link>
            );
          })}
          <Link
            href="/plugins"
            className="ml-auto flex items-center gap-1.5 rounded-lg border border-dashed border-border px-3 py-1.5 text-[11px] text-muted-foreground transition-colors hover:bg-accent/50 hover:text-foreground"
            title="模板/品牌/渠道资源由官方插件与行业包提供"
          >
            <Megaphone className="size-3.5" />
            插件资源
          </Link>
        </nav>
      </div>
    </div>
  );
}

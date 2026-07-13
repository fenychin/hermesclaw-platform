"use client";

/**
 * P0-2 修复（2026-07-13）：/knowledge 页技能桥接入口
 *
 * 目的：
 *   - 消除"智慧大脑 → 技能"的路径歧义：/knowledge 是用户的认知入口
 *   - 在记忆体页面新增「技能」Tab，复用 useSkillStore 显示技能摘要
 *   - 不复制 /brain/skills 的完整双栏编辑能力，避免与已有 SkillsCatalog 重复
 *   - 提供「前往完整技能库」快捷入口跳到 /brain/skills
 *
 * 设计依据：
 *   - CLAUDE.md §14.2：业务语言翻译（避免直接暴露 taskId 等技术字段）
 *   - AGENTS.md §2.1：技能管理归属 Hermes Control Kernel
 */

import { useEffect, useMemo } from "react";
import Link from "next/link";
import {
  Puzzle,
  ExternalLink,
  Circle,
  Loader2,
  AlertCircle,
  RefreshCw,
} from "lucide-react";
import { useSkillStore } from "@/stores/skill-store";
import { EmptyState } from "@/components/common/empty-state";
import { SkeletonCard } from "@/components/common/skeleton-card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import type { Skill, SkillSource } from "@/types";

const SOURCE_LABEL: Record<SkillSource, string> = {
  BUILTIN: "内置",
  CUSTOM: "自定义",
  EXTERNAL: "外部安装",
};

function SkillSummaryRow({ skill }: { skill: Skill }) {
  const callCount = skill.stats?.callCount ?? 0;
  const successRate = skill.stats?.successRate ?? 0;
  const isActive = skill.status === "active";

  return (
    <div className="flex items-center justify-between gap-3 rounded-xl border border-border/60 bg-card/60 px-3.5 py-2.5 transition-all hover:border-border hover:bg-card/80">
      <div className="flex min-w-0 flex-1 items-center gap-2.5">
        <Puzzle
          className={cn(
            "size-4 shrink-0",
            isActive ? "text-brand" : "text-muted-foreground",
          )}
        />
        <div className="flex min-w-0 flex-col">
          <span className="truncate text-sm font-medium text-foreground">
            {skill.name}
          </span>
          <span className="truncate text-[11px] text-muted-foreground">
            {skill.description || "暂无描述"}
          </span>
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-2.5">
        <Badge
          variant="outline"
          className="border-border/60 bg-accent/30 px-1.5 py-0 text-[10px] font-normal text-muted-foreground"
        >
          {SOURCE_LABEL[skill.source]}
        </Badge>
        <span className="text-[11px] text-muted-foreground">
          {callCount > 0
            ? `${callCount} 次 · ${Math.round(successRate * 100)}% 成功`
            : "尚未调用"}
        </span>
        <Circle
          className={cn(
            "size-1.5 fill-current",
            isActive ? "animate-pulse text-success" : "text-muted-foreground",
          )}
        />
      </div>
    </div>
  );
}

export function KnowledgeSkillPanel() {
  const skills = useSkillStore((s) => s.skills);
  const loading = useSkillStore((s) => s.loading);
  const error = useSkillStore((s) => s.error);
  const loadSkills = useSkillStore((s) => s.loadSkills);

  useEffect(() => {
    if (skills.length === 0 && !loading && !error) {
      loadSkills();
    }
  }, [skills.length, loading, error, loadSkills]);

  // 摘要统计：按来源分组
  const summary = useMemo(() => {
    const bySource = skills.reduce(
      (acc, s) => {
        acc[s.source] = (acc[s.source] || 0) + 1;
        return acc;
      },
      {} as Record<string, number>,
    );
    const activeCount = skills.filter((s) => s.status === "active").length;
    const totalCalls = skills.reduce(
      (sum, s) => sum + (s.stats?.callCount ?? 0),
      0,
    );
    return {
      total: skills.length,
      active: activeCount,
      totalCalls,
      bySource,
    };
  }, [skills]);

  // 仅展示 Top 6（按 callCount 倒序，无统计则按创建时间倒序）
  const top = useMemo(() => {
    const sorted = [...skills].sort((a, b) => {
      const ac = a.stats?.callCount ?? 0;
      const bc = b.stats?.callCount ?? 0;
      if (ac !== bc) return bc - ac;
      return a.name.localeCompare(b.name);
    });
    return sorted.slice(0, 6);
  }, [skills]);

  if (loading && skills.length === 0) {
    return (
      <div className="space-y-3">
        {Array.from({ length: 4 }).map((_, i) => (
          <SkeletonCard key={i} variant="card" />
        ))}
      </div>
    );
  }

  if (error && skills.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-border/50 bg-accent/10 py-12">
        <div className="mb-3 flex size-12 items-center justify-center rounded-2xl bg-danger/10">
          <AlertCircle className="text-danger size-6" />
        </div>
        <p className="text-foreground text-sm font-semibold">技能加载失败</p>
        <p className="text-muted-foreground mt-1 text-xs">{error}</p>
        <Button
          variant="outline"
          size="sm"
          onClick={() => loadSkills()}
          className="mt-3"
        >
          <RefreshCw className="size-3.5 mr-1" />
          重新加载
        </Button>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* 摘要行 */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <div className="rounded-xl border border-border/50 bg-accent/20 p-3">
          <div className="text-muted-foreground text-[10px] font-bold uppercase tracking-wider">
            技能总数
          </div>
          <div className="mt-1 text-xl font-bold text-foreground">
            {summary.total}
          </div>
        </div>
        <div className="rounded-xl border border-border/50 bg-accent/20 p-3">
          <div className="text-muted-foreground text-[10px] font-bold uppercase tracking-wider">
            已启用
          </div>
          <div className="mt-1 text-xl font-bold text-success">
            {summary.active}
          </div>
        </div>
        <div className="rounded-xl border border-border/50 bg-accent/20 p-3">
          <div className="text-muted-foreground text-[10px] font-bold uppercase tracking-wider">
            累计调用
          </div>
          <div className="mt-1 text-xl font-bold text-foreground">
            {summary.totalCalls}
          </div>
        </div>
        <div className="rounded-xl border border-border/50 bg-accent/20 p-3">
          <div className="text-muted-foreground text-[10px] font-bold uppercase tracking-wider">
            来源分布
          </div>
          <div className="mt-1 flex flex-wrap gap-1.5 text-[10px] text-muted-foreground">
            {Object.entries(summary.bySource).length === 0 ? (
              <span>—</span>
            ) : (
              Object.entries(summary.bySource).map(([src, count]) => (
                <span
                  key={src}
                  className="rounded-md bg-accent/60 px-1.5 py-0.5"
                >
                  {SOURCE_LABEL[src as SkillSource] || src} {count}
                </span>
              ))
            )}
          </div>
        </div>
      </div>

      {/* 提示行：跳到完整技能库 */}
      <div className="flex items-center justify-between rounded-xl border border-brand/20 bg-brand/5 px-4 py-2.5 text-xs text-muted-foreground">
        <span>
          记忆体与技能是 AI 大脑的左膀右臂，技能决定 AI
          能做哪些动作，记忆决定它知道哪些事。
        </span>
        <Link
          href="/brain/skills"
          className="inline-flex shrink-0 items-center gap-1 text-brand hover:text-brand/80 font-medium transition-colors"
        >
          前往完整技能库
          <ExternalLink className="size-3" />
        </Link>
      </div>

      {/* Top 6 技能 */}
      {top.length === 0 ? (
        <EmptyState
          icon={Puzzle}
          title="暂未挂载任何技能"
          description="前往完整技能库创建或安装技能，AI 就能调用它们完成实际任务"
          action={{
            label: "前往技能库",
            onClick: () => {
              window.location.href = "/brain/skills";
            },
          }}
        />
      ) : (
        <div className="space-y-2">
          <div className="text-muted-foreground flex items-center justify-between px-1 text-[10px] font-bold uppercase tracking-wider">
            <span>最常用技能（Top {top.length}）</span>
            {loading && (
              <Loader2 className="size-3 animate-spin text-brand" />
            )}
          </div>
          {top.map((skill) => (
            <SkillSummaryRow key={skill.id} skill={skill} />
          ))}
        </div>
      )}
    </div>
  );
}

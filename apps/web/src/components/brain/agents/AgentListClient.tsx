"use client";

import { useQuery } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import {
  Bot,
  AlertTriangle,
  Activity,
  Plus,
  RefreshCw,
  Play,
} from "lucide-react";
import { PageHeader } from "@/components/common/page-header";
import { PageTransition } from "@/components/common/PageTransition";
import { EmptyState } from "@/components/common/empty-state";
import { Button } from "@/components/ui/button";
import { AutomationLevelBadge } from "./AutomationLevelBadge";
import { HarnessStatusBadge } from "./HarnessStatusBadge";
// B12 修复（2026-07-19）：NewAgentDialog 已迁移到 brain 域，避免跨域引用
import { NewAgentDialog } from "@/components/brain/agents/NewAgentDialog";
import { cn } from "@/lib/utils";
import type { Agent, AgentRiskLevel } from "@/types";

function RiskLevelIndicator({ level }: { level?: AgentRiskLevel }) {
  if (!level) return null;
  const meta: Record<string, { color: string; label: string }> = {
    high: { color: "bg-danger", label: "高风险" },
    medium: { color: "bg-warning", label: "中风险" },
    low: { color: "bg-success", label: "低风险" },
  };
  const m = meta[level] ?? meta.low;
  return (
    <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
      <span className={cn("size-1.5 rounded-full", m.color)} />
      {m.label}
    </span>
  );
}

function AgentCard({ agent }: { agent: Agent }) {
  const router = useRouter();
  const initial = agent.name.charAt(0).toUpperCase();
  const hasHarnessStatus =
    agent.harnessStatus && agent.harnessStatus !== "none";
  const hasCanary = !!agent.activeCanaryId;
  // 核心功能介绍：优先使用 description，缺失时回退到 canDo 首条，均空则显示占位文案
  const coreSummary =
    agent.description?.trim() ||
    agent.canDo?.[0]?.trim() ||
    "暂无核心功能介绍";

  return (
    <div
      onClick={() => router.push(`/brain/agents/${agent.id}`)}
      className="border border-border rounded-xl bg-card p-4 hover:border-primary/40 hover:bg-primary/[0.02] transition-all group cursor-pointer flex flex-col"
    >
      <div className="flex items-start gap-3">
        <div
          className={cn(
            "flex size-10 shrink-0 items-center justify-center rounded-xl text-sm font-bold",
            "bg-accent text-accent-foreground",
          )}
        >
          {initial}
        </div>
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="text-foreground truncate text-sm font-medium group-hover:text-primary transition-colors">
              {agent.name}
            </span>
            {(agent.source === "builtin" || agent.source === "pack") && (
              <span className="text-[10px] bg-primary/10 text-primary px-1.5 py-0.5 rounded-md shrink-0">
                官方
              </span>
            )}
            <AutomationLevelBadge level={agent.automationLevel} />
          </div>
          <p className="text-muted-foreground truncate text-xs mt-1">
            {agent.role}
          </p>
          {/* 核心功能介绍：line-clamp-2 限制两行，保持卡片高度一致 */}
          <p
            className="text-muted-foreground/80 text-[11px] leading-snug mt-1.5 line-clamp-2"
            title={coreSummary}
          >
            {coreSummary}
          </p>
          <div className="flex items-center gap-2 mt-3 text-[10px] text-muted-foreground">
            <span>技能 {agent.bindSkills.length}</span>
            <span>·</span>
            <span>
              状态{" "}
              {agent.status === "running"
                ? "运行中"
                : agent.status === "error"
                  ? "异常"
                  : "空闲"}
            </span>
            {agent.riskLevel && (
              <>
                <span>·</span>
                <RiskLevelIndicator level={agent.riskLevel} />
              </>
            )}
          </div>
          <div className="flex items-center gap-2 mt-2">
            {hasHarnessStatus && (
              <HarnessStatusBadge
                status={agent.harnessStatus!}
                size="sm"
              />
            )}
            {hasCanary && (
              <span className="inline-flex items-center gap-1 text-[10px] text-brand">
                <Activity className="size-3" />
                <span>灰度中</span>
              </span>
            )}
          </div>
        </div>
      </div>

      {/* 底部：运行智能体按钮 */}
      <div className="flex justify-end mt-auto pt-3">
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            // P2 修复（2026-07-26）：改用 router.push 客户端路由，避免整页刷新导致的跳转卡顿
            router.push(`/workspace/chat?agent=${agent.id}`);
          }}
          className="rounded-full h-7 px-3 text-xs font-medium inline-flex items-center gap-1 shadow-sm border border-border bg-primary text-primary-foreground"
        >
          <Play className="size-3 fill-current" />
          运行智能体
        </button>
      </div>
    </div>
  );
}

/** 骨架屏 */
function AgentGridSkeleton() {
  return (
    <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
      {Array.from({ length: 6 }).map((_, i) => (
        <div
          key={i}
          className="border border-border rounded-xl bg-card/30 p-4 h-[176px] animate-pulse"
        >
          <div className="flex items-start gap-3">
            <div className="w-10 h-10 rounded-xl bg-accent shrink-0" />
            <div className="flex-1 space-y-2">
              <div className="w-24 h-4 rounded bg-accent" />
              <div className="w-16 h-3 rounded bg-accent" />
              <div className="w-full h-3 rounded bg-accent mt-3" />
              <div className="w-2/3 h-3 rounded bg-accent" />
              <div className="w-32 h-3 rounded bg-accent mt-3" />
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}

export function AgentListClient() {
  const {
    data: agents = [],
    isLoading,
    isError,
    refetch,
    isRefetching,
  } = useQuery({
    queryKey: ["agents"],
    // B11 修复（2026-07-19）：/brain/agents 子页面通过 /api/brain/agents 管道获取数据
    // 设计依据：§8.2 三域 Store 隔离原则 —— /brain 子页面禁止直接 fetch /api/agents
    queryFn: async (): Promise<Agent[]> => {
      const res = await fetch("/api/brain/agents");
      if (!res.ok) throw new Error("获取智能体列表失败");
      const json = await res.json();
      if (!json.success) throw new Error(json.error ?? "未知错误");
      return (json.data?.agents || []) as Agent[];
    },
    staleTime: 30_000,
  });

  return (
    <PageTransition>
      <div className="w-full max-w-7xl mx-auto py-6 px-6 space-y-6">
        <PageHeader
          title="智能体"
          description="管理 HermeClaw 数字员工 —— 查看、配置与监控智能体运行状态"
          actions={
            <div className="flex items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                onClick={() => refetch()}
                disabled={isLoading || isRefetching}
                className="bg-card border-border h-9 text-xs flex items-center gap-1.5"
              >
                <RefreshCw className={cn("size-3.5", isRefetching && "animate-spin")} />
                刷新列表
              </Button>
              <NewAgentDialog
                trigger={
                  <Button className="bg-primary text-primary-foreground hover:bg-primary/90 h-9 text-xs flex items-center gap-1.5">
                    <Plus className="size-3.5" />
                    新建智能体
                  </Button>
                }
              />
            </div>
          }
        />

        {isError && (
          <div className="border-danger/30 bg-danger/5 flex items-center gap-2 rounded-xl border px-4 py-3">
            <AlertTriangle className="text-danger size-4 shrink-0" />
            <p className="text-danger text-sm">无法加载智能体列表，请检查网络或刷新重试。</p>
          </div>
        )}

        {isLoading ? (
          <AgentGridSkeleton />
        ) : agents.length === 0 && !isError ? (
          <EmptyState
            icon={Bot}
            title="暂无智能体"
            description="尚未创建任何智能体，点击右上角「新建智能体」创建第一个。"
          />
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
            {agents.map((agent) => (
              <AgentCard key={agent.id} agent={agent} />
            ))}
          </div>
        )}
      </div>
    </PageTransition>
  );
}

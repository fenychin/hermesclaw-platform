"use client";

import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import type { LucideIcon } from "lucide-react";
import {
  Bot,
  AlertTriangle,
  Activity,
  Plus,
  RefreshCw,
  Play,
  Target,
  Handshake,
  HeartHandshake,
  LayoutGrid,
  FlaskConical,
} from "lucide-react";
import { PageHeader } from "@/components/common/page-header";
import { PageTransition } from "@/components/common/PageTransition";
import { EmptyState } from "@/components/common/empty-state";
import { Button } from "@/components/ui/button";
import { AutomationLevelBadge } from "./AutomationLevelBadge";
import { HarnessStatusBadge } from "./HarnessStatusBadge";
// B12 修复（2026-07-19）：NewAgentDialog 已迁移到 brain 域，避免跨域引用
import { NewAgentDialog } from "@/components/brain/agents/NewAgentDialog";
// 标准编队 · 套餐对齐区块（2026-10-17）：对齐诊断罗盘三套餐（4+X / 6+X / AI知识库）
import { FleetSection } from "@/components/brain/agents/FleetSection";
import { cn } from "@/lib/utils";
import type { Agent, AgentRiskLevel } from "@/types";

// ============================================================
// 任务2（2026-08-26）：数字员工按 售前 / 售中 / 售后 三大销售阶段分组展示
// —— 分组依据两级策略：
//    1) 显式标签优先：行业包 agent JSON 的 category 数组中已注入「售前/售中/售后」
//    2) 关键词计分兜底：存量 DB 数据 / 自建智能体未打标时，按岗位语义归组，
//       保证任何来源的数字员工都能落到用户看得懂的业务阶段里
// ============================================================

type SalesStageKey = "presale" | "insale" | "postsale";

interface StageMeta {
  key: string;
  title: string;
  description: string;
  icon: LucideIcon;
  iconClass: string;
}

const SALES_STAGES: StageMeta[] = [
  {
    key: "presale",
    title: "售前 · 获客与商机",
    description: "找客户、筛需求、做情报 —— 帮你在通用业务赢单前抢得先机",
    icon: Target,
    iconClass: "bg-primary/10 text-primary",
  },
  {
    key: "insale",
    title: "售中 · 成交与履约",
    description: "方案、合同、跟单、出运 —— 订单执行全程护航",
    icon: Handshake,
    iconClass: "bg-brand/10 text-brand",
  },
  {
    key: "postsale",
    title: "售后 · 服务与留存",
    description: "客诉处理、客户维护与复购 —— 让生意越做越久",
    icon: HeartHandshake,
    iconClass: "bg-success/10 text-success",
  },
];

/** 未归入三大阶段的智能体（自建 / 其他岗位）兜底分组 */
const GENERAL_STAGE_META: StageMeta = {
  key: "general",
  title: "通用 · 其他岗位",
  description: "未归入售前 / 售中 / 售后的数字员工",
  icon: LayoutGrid,
  iconClass: "bg-accent text-accent-foreground",
};

/**
 * seed 演示假数据分组（统一口径 2026-09-07）
 * —— source='demo' 的智能体由 prisma/seed.ts 写入，非行业包安装产物，
 *    与个人账户的真实资产不同源。单列展示并明确标注，避免与官方包资产混计。
 */
const DEMO_STAGE_META: StageMeta = {
  key: "demo",
  title: "演示数据 · 内置预览",
  description: "系统预置的示例智能体，仅供功能预览，非你的正式数字员工",
  icon: FlaskConical,
  iconClass: "bg-warning/10 text-warning",
};

/** 关键词兜底映射：按 name/role/description/category 命中数计分，最高分胜出 */
const STAGE_KEYWORDS: Record<SalesStageKey, string[]> = {
  presale: [
    "获客",
    "客开",
    "开发信",
    "需求",
    "商机",
    "增长黑客",
    "市场研究",
    "商业情报",
    "竞争情报",
    "买家画像",
    "线索",
    "路由",
  ],
  insale: [
    "方案",
    "定价",
    "合同",
    "法务",
    "合规",
    "履单",
    "跟单",
    "订单",
    "物流",
    "供应链",
    "出运",
    "单证",
    "交期",
    "货款",
  ],
  postsale: [
    "客户成功",
    "客诉",
    "生命周期",
    "复购",
    "留存",
    "挽回",
    "索赔",
    "售后",
    "维护",
  ],
};

function deriveSalesStage(agent: Agent): SalesStageKey | null {
  // 1) 显式标签优先：category 数组包含 售前/售中/售后
  const categories = Array.isArray(agent.category) ? agent.category : [];
  if (categories.includes("售前")) return "presale";
  if (categories.includes("售中")) return "insale";
  if (categories.includes("售后")) return "postsale";

  // 2) 关键词计分兜底：命中关键词最多的阶段胜出（平分时按 presale→insale→postsale 顺序取先者）
  const text = [agent.name, agent.role, agent.description, ...categories]
    .filter(Boolean)
    .join(" ");
  let best: SalesStageKey | null = null;
  let bestScore = 0;
  for (const stage of Object.keys(STAGE_KEYWORDS) as SalesStageKey[]) {
    const score = STAGE_KEYWORDS[stage].reduce(
      (acc, kw) => acc + (text.includes(kw) ? 1 : 0),
      0,
    );
    if (score > bestScore) {
      bestScore = score;
      best = stage;
    }
  }
  return best;
}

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
      className="border border-border rounded-lg bg-card p-4 hover:border-primary/40 hover:bg-primary/[0.02] transition-all group cursor-pointer flex flex-col"
    >
      <div className="flex items-start gap-3">
        <div
          className={cn(
            "flex size-10 shrink-0 items-center justify-center rounded-lg text-sm font-bold",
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
          className="rounded-full h-7 px-3 text-xs font-medium inline-flex items-center gap-1 border border-border bg-primary text-primary-foreground"
        >
          <Play className="size-3 fill-current" />
          运行智能体
        </button>
      </div>
    </div>
  );
}

/** 阶段分组区块：图标 + 标题 + 员工数 + 说明，下接卡片网格 */
function StageSection({ meta, agents }: { meta: StageMeta; agents: Agent[] }) {
  return (
    <section className="space-y-3">
      <div className="flex items-center gap-3">
        <div
          className={cn(
            "flex size-9 shrink-0 items-center justify-center rounded-lg",
            meta.iconClass,
          )}
        >
          <meta.icon className="size-4" />
        </div>
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2">
            <h2 className="text-sm font-semibold text-foreground truncate">
              {meta.title}
            </h2>
            <span className="text-[10px] text-muted-foreground bg-accent px-1.5 py-0.5 rounded-md shrink-0">
              {agents.length} 名员工
            </span>
          </div>
          <p className="text-xs text-muted-foreground mt-0.5 truncate">
            {meta.description}
          </p>
        </div>
      </div>
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
        {agents.map((agent) => (
          <AgentCard key={agent.id} agent={agent} />
        ))}
      </div>
    </section>
  );
}

/** 骨架屏 */
function AgentGridSkeleton() {
  return (
    <div className="space-y-8">
      {Array.from({ length: 2 }).map((_, s) => (
        <div key={s} className="space-y-3">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-lg bg-accent shrink-0" />
            <div className="space-y-1.5">
              <div className="w-40 h-4 rounded bg-accent" />
              <div className="w-56 h-3 rounded bg-accent" />
            </div>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
            {Array.from({ length: 3 }).map((_, i) => (
              <div
                key={i}
                className="border border-border rounded-lg bg-card/30 p-4 h-[176px] animate-pulse"
              >
                <div className="flex items-start gap-3">
                  <div className="w-10 h-10 rounded-lg bg-accent shrink-0" />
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

  // 任务2：按销售阶段分组（售前/售中/售后 + 通用兜底）
  // 统一口径（2026-09-07）：source='demo' 的 seed 演示数据在进入阶段派生**之前**先行剥离，
  //   否则 deriveSalesStage 的关键词兜底会按 name/role 语义把它们混进售前/售中/售后，
  //   与个人账户的真实包资产无法区分。
  const grouped = useMemo(() => {
    const groups: Record<SalesStageKey, Agent[]> = {
      presale: [],
      insale: [],
      postsale: [],
    };
    const general: Agent[] = [];
    const demo: Agent[] = [];
    for (const agent of agents) {
      if (agent.source === "demo") {
        demo.push(agent);
        continue;
      }
      const stage = deriveSalesStage(agent);
      if (stage) groups[stage].push(agent);
      else general.push(agent);
    }
    return { groups, general, demo };
  }, [agents]);

  return (
    <PageTransition>
      <div className="w-full max-w-7xl mx-auto py-6 px-6 space-y-6">
        <PageHeader
          title="智能体"
          description="管理 Orrix 数字员工 —— 查看、配置与监控智能体运行状态"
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
          <div className="border-danger/30 bg-danger/5 flex items-center gap-2 rounded-lg border px-4 py-3">
            <AlertTriangle className="text-danger size-4 shrink-0" />
            <p className="text-danger text-sm">无法加载智能体列表，请检查网络或刷新重试。</p>
          </div>
        )}

        {/* 标准编队区块：独立于下方阶段分组（编队 = 套餐资产，阶段分组 = 全量运营视图） */}
        <FleetSection />

        {isLoading ? (
          <AgentGridSkeleton />
        ) : agents.length === 0 && !isError ? (
          <EmptyState
            icon={Bot}
            title="暂无智能体"
            description="尚未创建任何智能体，点击右上角「新建智能体」创建第一个。"
          />
        ) : (
          <div className="space-y-8">
            {SALES_STAGES.map((meta) =>
              grouped.groups[meta.key as SalesStageKey].length > 0 ? (
                <StageSection
                  key={meta.key}
                  meta={meta}
                  agents={grouped.groups[meta.key as SalesStageKey]}
                />
              ) : null,
            )}
            {grouped.general.length > 0 && (
              <StageSection meta={GENERAL_STAGE_META} agents={grouped.general} />
            )}
            {grouped.demo.length > 0 && (
              <StageSection meta={DEMO_STAGE_META} agents={grouped.demo} />
            )}
          </div>
        )}
      </div>
    </PageTransition>
  );
}

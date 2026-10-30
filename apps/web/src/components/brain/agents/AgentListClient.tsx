"use client";

/**
 * 数字员工编排列表（/brain/agents）
 *
 * 核心准则（智能体配置与调用，2026-10-29）：
 *   1. 不能无中生有：智能体分配以行业包安装属性为基准 —— 包内数字员工仅来源于
 *      行业包安装（服务端 installedPackIds 校验），开通仅创建标准编队蓝图资产。
 *   2. 未安装行业包之前：呈现标配 4+X {营销、销售、客服、运营} 标准编队分类排列
 *      （蓝图定义 + 部署态叠加 + 待开通槽位），不带任何行业属性
 *      （行业增强位槽位仅在装包后显示）。
 *   3. 一旦安装行业包：以诊断报告为指引，必须配置相应智能体 —— 页面强制展示
 *      「按诊断报告一键配置」CTA 与诊断校准 banner，为包内数字员工配备主 Agent 统筹。
 *
 * 数据流：DB(Agent / IndustryPackInstallation)
 *   → /api/brain/agents（serializeAgent + lib/agent-taxonomy 单一事实源：可见性过滤 + 四域归组）
 *   → 本页（标配蓝图排列 + 已部署叠加 + 包员工合并）
 *   → 卡片「对话」/workspace/chat?agent= → /api/chat（agentId 结构化路由）。
 *
 * 分类口径、demo / 未安装包智能体过滤均在服务端完成，前端不做启发式归组。
 */

import { useMemo } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import type { LucideIcon } from "lucide-react";
import {
  AlertTriangle,
  Activity,
  Plus,
  RefreshCw,
  Play,
  Megaphone,
  TrendingUp,
  Headphones,
  Settings2,
  Sparkles,
  Wrench,
  Store,
  Rocket,
  Stethoscope,
  ArrowRight,
  CircleDashed,
} from "lucide-react";
import { PageHeader } from "@/components/common/page-header";
import { PageTransition } from "@/components/common/PageTransition";
import { Button } from "@/components/ui/button";
import { AutomationLevelBadge } from "./AutomationLevelBadge";
import { HarnessStatusBadge } from "./HarnessStatusBadge";
// B12 修复（2026-07-19）：NewAgentDialog 已迁移到 brain 域，避免跨域引用
import { NewAgentDialog } from "@/components/brain/agents/NewAgentDialog";
import { cn } from "@/lib/utils";
import {
  AGENT_DOMAIN_KEYS,
  AGENT_DOMAIN_META,
  type AgentDomainKey,
} from "@/lib/agent-taxonomy";
import {
  FLEET_PACKAGE_LABELS,
  getFleetPackage,
  isFleetPackageMode,
  type FleetOverview,
  type FleetSubDef,
} from "@/lib/fleet/fleet-blueprint";
import type { Agent, AgentRiskLevel } from "@/types";

// ============================================================
// 四域元数据：标题/口号与 COMPASS_FLEET_MAINS 同源，图标本地映射
// ============================================================

const DOMAIN_ICONS: Record<AgentDomainKey, { icon: LucideIcon; iconClass: string }> = {
  marketing: { icon: Megaphone, iconClass: "bg-primary/10 text-primary" },
  sales: { icon: TrendingUp, iconClass: "bg-brand/10 text-brand" },
  support: { icon: Headphones, iconClass: "bg-success/10 text-success" },
  ops: { icon: Settings2, iconClass: "bg-warning/10 text-warning" },
};

// 四域文案（标题/口号）上收至 agent-taxonomy 单一事实源（技能库分区头共用）
const DOMAIN_META = AGENT_DOMAIN_META;

const ENHANCED_SECTION_META = {
  title: "行业增强 · 提效辅助",
  description: "通用岗位（HR / 财务 / 知识库）与包内增强员工 —— 提高生产力效率的辅助编成",
};

/** 标配 4+X 蓝图（未装包时的标准分类排列依据，纯定义、非 DB 资产） */
const STANDARD_FLEET = getFleetPackage("growth_4x");

// /api/brain/agents 编排分组响应（服务端 groupAgents 产出）
interface OrchestrationResponse {
  agents: Agent[];
  domains: Record<AgentDomainKey, { main: Agent | null; subs: Agent[] }>;
  enhanced: Agent[];
  custom: Agent[];
  installedPacks: { packId: string; packName: string }[];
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

function AgentCard({
  agent,
  isMain,
  packName,
}: {
  agent: Agent;
  isMain?: boolean;
  packName?: string;
}) {
  const router = useRouter();
  const initial = agent.name.charAt(0).toUpperCase();
  const hasHarnessStatus = agent.harnessStatus && agent.harnessStatus !== "none";
  const hasCanary = !!agent.activeCanaryId;
  // 核心功能介绍：优先使用 description，缺失时回退到 canDo 首条，均空则显示占位文案
  const coreSummary =
    agent.description?.trim() || agent.canDo?.[0]?.trim() || "暂无核心功能介绍";

  return (
    <div
      onClick={() => router.push(`/brain/agents/${agent.id}`)}
      className={cn(
        "border rounded-lg bg-card p-4 hover:border-primary/40 hover:bg-primary/[0.02] transition-all group cursor-pointer flex flex-col",
        isMain ? "border-primary/30 bg-primary/[0.03]" : "border-border",
      )}
    >
      <div className="flex items-start gap-3">
        <div
          className={cn(
            "flex size-10 shrink-0 items-center justify-center rounded-lg text-sm font-bold",
            isMain ? "bg-primary/10 text-primary" : "bg-accent text-accent-foreground",
          )}
        >
          {initial}
        </div>
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="text-foreground truncate text-sm font-medium group-hover:text-primary transition-colors">
              {agent.name}
            </span>
            {isMain && (
              <span className="text-[10px] bg-brand/10 text-brand px-1.5 py-0.5 rounded-md shrink-0 font-medium">
                主 Agent · 统筹
              </span>
            )}
            {agent.enhanced && !isMain && (
              <span className="text-[10px] bg-brand/10 text-brand px-1.5 py-0.5 rounded-md shrink-0">
                行业增强
              </span>
            )}
            {(agent.source === "builtin" || agent.source === "pack") && (
              <span className="text-[10px] bg-primary/10 text-primary px-1.5 py-0.5 rounded-md shrink-0">
                官方
              </span>
            )}
            <AutomationLevelBadge level={agent.automationLevel} />
          </div>
          <p className="text-muted-foreground truncate text-xs mt-1">
            {/* 简短中英文岗位：拉丁主名 + 中文岗位（如 Leon · 外贸增长黑客） */}
            {agent.shortName?.en ? `${agent.shortName.en} · ${agent.shortName.zh || agent.role}` : agent.role}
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
          <div className="flex items-center gap-2 mt-2 flex-wrap">
            {packName && (
              <span
                onClick={(e) => {
                  e.stopPropagation();
                  router.push("/industry-packs");
                }}
                title={`来自行业包「${packName}」，点击查看能力明细`}
                className="inline-flex items-center gap-1 text-[10px] text-info bg-info/5 border border-info/10 px-1.5 py-0.5 rounded-md hover:border-info/40 transition-colors"
              >
                <Store className="size-2.5" />
                {packName}
              </span>
            )}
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

      {/* 底部：一键调用到对话框 */}
      <div className="flex justify-end mt-auto pt-3">
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            // 结构化路由：agentId 随 URL 传入对话页，激活边界预检与 AGENT_BOUNDARY 注入
            router.push(`/workspace/chat?agent=${agent.id}`);
          }}
          className="rounded-full h-7 px-3 text-xs font-medium inline-flex items-center gap-1 border border-border bg-primary text-primary-foreground"
        >
          <Play className="size-3 fill-current" />
          对话
        </button>
      </div>
    </div>
  );
}

/**
 * 待开通槽位：标配蓝图定义的占位渲染（非 DB 资产，「不能无中生有」——
 * 仅显示标准编队既有定义，点击引导一键开通，绝不凭空创建）
 */
function PendingSlotTile({ def }: { def: FleetSubDef }) {
  return (
    <button
      type="button"
      title={def.description}
      onClick={() =>
        toast.info(`「${def.name}」待开通`, {
          description: "点击区块右上「一键开通」后自动就位。",
        })
      }
      className="border border-dashed border-border/60 rounded-lg p-4 text-left flex flex-col gap-2 hover:border-primary/40 transition-all"
    >
      <div className="flex items-center gap-2.5">
        <div className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-accent/60 text-lg opacity-70">
          {def.avatar}
        </div>
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-1.5 flex-wrap">
            <span className="text-sm font-medium text-muted-foreground truncate">
              {def.name}
            </span>
            <span className="inline-flex items-center gap-0.5 text-[10px] text-muted-foreground/70 border border-dashed border-border/60 px-1.5 py-0.5 rounded-md shrink-0">
              <CircleDashed className="size-2.5" />
              待开通
            </span>
          </div>
          <p className="text-[11px] text-muted-foreground/60 truncate mt-0.5">
            标准编队配置位
          </p>
        </div>
      </div>
    </button>
  );
}

/** 分组区块：图标 + 标题 + 员工数 + 说明 + 可选开通动作，下接卡片网格 */
function AgentSection({
  icon,
  iconClass,
  title,
  description,
  count,
  action,
  children,
}: {
  icon: LucideIcon;
  iconClass: string;
  title: string;
  description: string;
  count: number;
  action?: React.ReactNode;
  children: React.ReactNode;
}) {
  const Icon = icon;
  return (
    <section className="space-y-3">
      <div className="flex items-center gap-3">
        <div
          className={cn(
            "flex size-9 shrink-0 items-center justify-center rounded-lg",
            iconClass,
          )}
        >
          <Icon className="size-4" />
        </div>
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2">
            <h2 className="text-sm font-semibold text-foreground truncate">
              {title}
            </h2>
            <span className="text-[10px] text-muted-foreground bg-accent px-1.5 py-0.5 rounded-md shrink-0 shrink-0">
              {count > 0 ? `${count} 名员工` : "待开通"}
            </span>
          </div>
          <p className="text-xs text-muted-foreground mt-0.5 truncate">
            {description}
          </p>
        </div>
        {action}
      </div>
      {children}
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

const EMPTY_DOMAINS: OrchestrationResponse["domains"] = {
  marketing: { main: null, subs: [] },
  sales: { main: null, subs: [] },
  support: { main: null, subs: [] },
  ops: { main: null, subs: [] },
};

export function AgentListClient() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const {
    data,
    isLoading,
    isError,
    refetch,
    isRefetching,
  } = useQuery({
    queryKey: ["agents"],
    // B11 修复（2026-07-19）：/brain/agents 子页面通过 /api/brain/agents 管道获取数据
    // 设计依据：§8.2 三域 Store 隔离原则 —— /brain 子页面禁止直接 fetch /api/agents
    queryFn: async (): Promise<OrchestrationResponse> => {
      const res = await fetch("/api/brain/agents?limit=500");
      if (!res.ok) throw new Error("获取智能体列表失败");
      const json = await res.json();
      if (!json.success) throw new Error(json.error ?? "未知错误");
      const payload = json.data as Partial<OrchestrationResponse>;
      return {
        agents: payload.agents ?? [],
        domains: payload.domains ?? EMPTY_DOMAINS,
        enhanced: payload.enhanced ?? [],
        custom: payload.custom ?? [],
        installedPacks: payload.installedPacks ?? [],
      };
    },
    staleTime: 30_000,
  });

  // 诊断报告与编队部署态（§8.2 /brain 管道）：诊断指引配置 CTA 与校准 banner 的数据源
  const { data: fleetOverview } = useQuery({
    queryKey: ["fleet"],
    queryFn: async (): Promise<FleetOverview> => {
      const res = await fetch("/api/brain/fleet");
      if (!res.ok) throw new Error("获取编队总览失败");
      const json = await res.json();
      if (!json.success) throw new Error(json.error ?? "未知错误");
      return json.data as FleetOverview;
    },
    staleTime: 30_000,
    retry: 1,
  });

  // 编队开通（幂等缺啥补啥）：部署动作仅创建标准编队蓝图资产，不无中生有
  const deployMutation = useMutation({
    mutationFn: async (packageMode: "growth_4x" | "enterprise_6x" | "knowledge_infra") => {
      const res = await fetch("/api/brain/fleet/deploy", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ packageMode }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.error?.message ?? json.error ?? "部署失败");
      }
      return json.data as { createdMainCount: number; createdSubCount: number };
    },
    onSuccess: (result, packageMode) => {
      toast.success(`${FLEET_PACKAGE_LABELS[packageMode]}编队已就位`, {
        description: `新增主 Agent ${result.createdMainCount} 名、子 Agent ${result.createdSubCount} 名。`,
      });
      void queryClient.invalidateQueries({ queryKey: ["agents"] });
      void queryClient.invalidateQueries({ queryKey: ["fleet"] });
    },
    onError: (err: Error) => {
      toast.error("编队部署失败", { description: err.message });
    },
  });

  const domains = data?.domains ?? EMPTY_DOMAINS;
  const enhanced = data?.enhanced ?? [];
  const custom = data?.custom ?? [];
  const installedPacks = data?.installedPacks ?? [];
  const packNameMap = new Map(installedPacks.map((p) => [p.packId, p.packName]));
  const hasCoreMains = AGENT_DOMAIN_KEYS.every((key) => !!domains[key].main);
  // 通用岗位主 Agent（HR/财务/知识总监）是否已就位
  const hasEnhancedMains = enhanced.some(
    (a) =>
      a.templateId === "fleet-main-hr" ||
      a.templateId === "fleet-main-finance" ||
      a.templateId === "fleet-main-kb-chief",
  );
  const hasKbMain = enhanced.some((a) => a.templateId === "fleet-main-kb-chief");
  const diagnosis = fleetOverview?.diagnosis ?? null;
  // 诊断报告指引的套餐（无诊断时默认标配 4+X）
  const guidedPackageMode =
    diagnosis && isFleetPackageMode(diagnosis.packageMode)
      ? diagnosis.packageMode
      : "growth_4x";
  // 四域主 Agent 编成只存在于 4+X / 6+X：诊断指引为知识库套餐时，四域开通回落标配 4+X
  // （知识库流水线经「行业增强」区的独立入口开通）
  const coreDeployMode =
    guidedPackageMode === "knowledge_infra" ? "growth_4x" : guidedPackageMode;

  /**
   * 四域标准排列 + 已部署叠加（核心准则 2/3）：
   *   - 标配蓝图定义常驻渲染（未装包 = 标配 4+X 分类排列，无行业属性）；
   *   - 已部署主/子 Agent 以卡片呈现，未部署蓝图位以待开通槽位呈现；
   *   - 已安装行业包后，包内数字员工（来源：安装属性）合并进对应岗位域；
   *   - 行业增强位槽位（ftEnhanced）仅在装包后显示，未装包不出现行业属性。
   */
  const domainSections = useMemo(() => {
    return AGENT_DOMAIN_KEYS.map((key) => {
      const def = STANDARD_FLEET.find((m) => m.key === key);
      const bucket = domains[key];
      const deployedTemplates = new Set(bucket.subs.map((a) => a.templateId));
      // 蓝图待开通槽位：已部署的不重复显示；行业增强位未装包不显示（无行业属性）
      const pendingDefs = (def?.subs ?? []).filter(
        (sub) =>
          !deployedTemplates.has(sub.templateId) &&
          (installedPacks.length > 0 || !sub.ftEnhanced),
      );
      const deployed = bucket.subs.length + (bucket.main ? 1 : 0);
      return { key, def, bucket, pendingDefs, deployed };
    });
  }, [domains, installedPacks.length]);

  return (
    <PageTransition>
      <div className="w-full max-w-7xl mx-auto py-6 px-6 space-y-6">
        <PageHeader
          title="智能体"
          description="{营销、销售、客服、运营} + X —— 主 Agent 统筹，子 Agent 各司其职；安装行业包后，行业数字员工自动就位"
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

        {isLoading ? (
          <AgentGridSkeleton />
        ) : (
          <div className="space-y-8">
            {/* 核心准则 3：已安装行业包 → 以诊断报告为指引，必须配置相应智能体 */}
            {installedPacks.length > 0 && !hasCoreMains && (
              <div className="flex items-center gap-3 rounded-lg border border-brand/30 bg-brand/5 px-4 py-3 flex-wrap">
                <Rocket className="size-4 text-brand shrink-0" />
                <p className="text-xs text-brand flex-1 min-w-[240px]">
                  已安装行业包（{installedPacks.map((p) => p.packName).join("、")}
                  ）—— 包内数字员工已就位，但标准编队尚未开通。须以诊断报告为指引配置主
                  Agent 统筹编成，方可统筹调用。
                </p>
                <Button
                  size="sm"
                  disabled={deployMutation.isPending}
                  onClick={() => deployMutation.mutate(coreDeployMode)}
                  className="h-8 text-xs shrink-0"
                >
                  <Rocket className="size-3" />
                  {deployMutation.isPending
                    ? "配置中…"
                    : diagnosis
                      ? "按诊断报告一键配置"
                      : "一键配置标准编队"}
                </Button>
              </div>
            )}

            {/* 诊断校准 banner：诊断报告为配置指引的入口 */}
            {diagnosis && (
              <button
                type="button"
                onClick={() => router.push("/diagnosis")}
                className="w-full flex items-center gap-2 rounded-lg border border-brand/20 bg-brand/5 px-3 py-2 text-left hover:border-brand/40 transition-colors"
              >
                <Stethoscope className="size-3.5 text-brand shrink-0" />
                <span className="text-[11px] text-brand truncate">
                  已根据最新诊断校准：
                  {[
                    diagnosis.country.toUpperCase(),
                    diagnosis.industryName,
                    FLEET_PACKAGE_LABELS[guidedPackageMode],
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                  （问卷确认 {diagnosis.activeSkillTotal} 项 / 行业推荐 {diagnosis.recommendedTotal} 项）
                </span>
                <ArrowRight className="size-3 text-brand shrink-0 ml-auto" />
              </button>
            )}

            {/* 未安装行业包提示条：标配 4+X 可用，包员工待就位（不打断标准排列） */}
            {installedPacks.length === 0 && (
              <button
                type="button"
                onClick={() => router.push("/industry-packs")}
                className="w-full flex items-center gap-2 rounded-lg border border-dashed border-info/30 bg-info/5 px-3 py-2 text-left hover:border-info/50 transition-colors"
              >
                <Store className="size-3.5 text-info shrink-0" />
                <span className="text-[11px] text-info truncate">
                  当前为标配 4+X 标准编队（无行业属性）—— 安装行业包后，包内数字员工将按岗位自动编入下方四域
                </span>
                <span className="text-[11px] text-info shrink-0">去安装 →</span>
              </button>
            )}

            {/* 四大岗位域：标配蓝图常驻排列，主 Agent 统筹，子 Agent 各司其职 */}
            {domainSections.map(({ key, bucket, pendingDefs, deployed }) => {
              const meta = DOMAIN_META[key];
              const { icon: Icon, iconClass } = DOMAIN_ICONS[key];
              return (
                <AgentSection
                  key={key}
                  icon={Icon}
                  iconClass={iconClass}
                  title={`${meta.title} Agent`}
                  description={meta.slogan}
                  count={deployed}
                  action={
                    !bucket.main && (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={deployMutation.isPending}
                        onClick={() => deployMutation.mutate(coreDeployMode)}
                        className="h-8 text-xs shrink-0"
                      >
                        <Rocket className="size-3" />
                        {deployMutation.isPending ? "开通中…" : "一键开通"}
                      </Button>
                    )
                  }
                >
                  <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
                    {bucket.main && <AgentCard agent={bucket.main} isMain />}
                    {bucket.subs.map((agent) => (
                      <AgentCard
                        key={agent.id}
                        agent={agent}
                        packName={
                          agent.packId ? packNameMap.get(agent.packId) : undefined
                        }
                      />
                    ))}
                    {pendingDefs.map((sub) => (
                      <PendingSlotTile key={sub.key} def={sub} />
                    ))}
                  </div>
                </AgentSection>
              );
            })}

            {/* 行业增强 · 提效辅助：通用岗位与包内增强员工（部署态） */}
            {(enhanced.length > 0 || !hasEnhancedMains) && (
              <AgentSection
                icon={Sparkles}
                iconClass="bg-brand/10 text-brand"
                title={ENHANCED_SECTION_META.title}
                description={ENHANCED_SECTION_META.description}
                count={enhanced.length}
                action={
                  <div className="flex items-center gap-1.5 shrink-0">
                    {!enhanced.some(
                      (a) =>
                        a.templateId === "fleet-main-hr" ||
                        a.templateId === "fleet-main-finance",
                    ) && (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={deployMutation.isPending}
                        onClick={() => deployMutation.mutate("enterprise_6x")}
                        className="h-8 text-xs"
                      >
                        <Rocket className="size-3" />
                        开通 HR·财务
                      </Button>
                    )}
                    {!hasKbMain && (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={deployMutation.isPending}
                        onClick={() => deployMutation.mutate("knowledge_infra")}
                        className="h-8 text-xs"
                      >
                        <Rocket className="size-3" />
                        开通知识库
                      </Button>
                    )}
                  </div>
                }
              >
                {enhanced.length > 0 ? (
                  <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
                    {enhanced.map((agent) => (
                      <AgentCard
                        key={agent.id}
                        agent={agent}
                        isMain={agent.tier === "main"}
                        packName={
                          agent.packId ? packNameMap.get(agent.packId) : undefined
                        }
                      />
                    ))}
                  </div>
                ) : (
                  <p className="text-[11px] text-muted-foreground/70 px-1">
                    暂无已开通的通用岗位 —— HR / 财务 / 知识库为可选增强位，按需开通。
                  </p>
                )}
              </AgentSection>
            )}

            {/* 我的自建：用户资产折叠区（不属于行业编排，不与包资产混计） */}
            {custom.length > 0 && (
              <AgentSection
                icon={Wrench}
                iconClass="bg-accent text-accent-foreground"
                title="我的自建"
                description="自行创建的智能体，独立于行业岗位编成"
                count={custom.length}
              >
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
                  {custom.map((agent) => (
                    <AgentCard key={agent.id} agent={agent} />
                  ))}
                </div>
              </AgentSection>
            )}

            {/* 四域编成完整提示 */}
            {hasCoreMains && (
              <p className="text-[11px] text-muted-foreground text-center">
                四域主 Agent 编成完整 —— 主 Agent 统筹，子 Agent 各司其职；
                新的行业能力可随时到
                <button
                  type="button"
                  onClick={() => router.push("/industry-packs")}
                  className="text-primary hover:underline mx-1"
                >
                  行业包中心
                </button>
                安装扩展。
              </p>
            )}
          </div>
        )}
      </div>
    </PageTransition>
  );
}

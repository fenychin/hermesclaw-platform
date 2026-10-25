"use client";

/**
 * 标准编队 · 套餐对齐区块（/brain/agents 页面顶部）
 *
 * 对齐诊断罗盘三套餐（4+X / 6+X / AI知识库）：
 *   - 套餐切换 + 主 Agent 编队卡片（每个主 Agent 名下 ≥4 子 Agent）
 *   - 子 Agent 徽章三态：问卷确认（绿）/ 行业推荐（蓝）/ 待访谈（灰）/ 行业增强（品牌色）
 *   - 一键开通编队（POST /api/brain/fleet/deploy，幂等缺啥补啥）
 *   - 最新诊断存在时显示校准 banner，与 /diagnosis 互跳
 *
 * 编队定义文案直接 import lib/fleet/fleet-blueprint（纯函数库）；
 * 部署态与诊断三态来自 GET /api/brain/fleet（§8.2 /brain 管道）。
 */

import { useMemo, useState, Suspense } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRouter, useSearchParams } from "next/navigation";
import { toast } from "sonner";
import {
  Rocket,
  RefreshCw,
  Stethoscope,
  CheckCircle2,
  Lightbulb,
  CircleDashed,
  Lock,
  ArrowRight,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import {
  FLEET_PACKAGE_DESCRIPTIONS,
  FLEET_PACKAGE_LABELS,
  FLEET_PACKAGE_MODES,
  FLEET_PACKAGE_TAGLINES,
  getFleetPackage,
  isFleetPackageMode,
  type FleetDeployResult,
  type FleetMainStatus,
  type FleetOverview,
  type FleetPackageMode,
  type FleetSubStatus,
} from "@/lib/fleet/fleet-blueprint";

// ── 子 Agent 三态徽章 ────────────────────────────────────────────

function SubStatusBadge({ sub, ftEnhanced }: { sub: FleetSubStatus; ftEnhanced?: boolean }) {
  if (!sub.deployedAgentId) {
    return (
      <Badge variant="outline" className="text-[10px] h-5 px-1.5 opacity-60">
        未开通
      </Badge>
    );
  }
  if (ftEnhanced) {
    return (
      <Badge variant="brand" className="text-[10px] h-5 px-1.5">
        行业增强
      </Badge>
    );
  }
  switch (sub.blueprintStatus) {
    case "active":
      return (
        <Badge variant="success" className="text-[10px] h-5 px-1.5 gap-0.5">
          <CheckCircle2 className="size-2.5" />
          问卷确认
        </Badge>
      );
    case "recommended":
      return (
        <Badge variant="default" className="text-[10px] h-5 px-1.5 gap-0.5">
          <Lightbulb className="size-2.5" />
          行业推荐
        </Badge>
      );
    case "pending":
      return (
        <Badge variant="secondary" className="text-[10px] h-5 px-1.5 gap-0.5">
          <CircleDashed className="size-2.5" />
          待访谈
        </Badge>
      );
    default:
      return (
        <Badge variant="secondary" className="text-[10px] h-5 px-1.5">
          标准配置
        </Badge>
      );
  }
}

// ── 主 Agent 编队卡片 ────────────────────────────────────────────

function FleetMainCard({
  packageMode,
  mainKey,
  status,
}: {
  packageMode: FleetPackageMode;
  mainKey: string;
  status?: FleetMainStatus;
}) {
  const router = useRouter();
  const def = useMemo(
    () => getFleetPackage(packageMode).find((m) => m.key === mainKey),
    [packageMode, mainKey],
  );
  if (!def) return null;

  const deployed = !!status?.deployedAgentId;
  const subStatusMap = new Map((status?.subs ?? []).map((s) => [s.key, s]));

  return (
    <div
      className={cn(
        "border rounded-lg bg-card p-4 flex flex-col gap-3 transition-all",
        deployed ? "border-primary/30" : "border-border border-dashed",
      )}
    >
      <div className="flex items-start gap-3">
        <div
          className={cn(
            "flex size-10 shrink-0 items-center justify-center rounded-lg text-lg",
            deployed ? "bg-primary/10" : "bg-accent",
          )}
        >
          {def.avatar}
        </div>
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="text-sm font-medium text-foreground truncate">{def.name}</span>
            {deployed ? (
              <Badge variant="success" className="text-[10px] h-5 px-1.5">
                已开通
              </Badge>
            ) : (
              <Badge variant="outline" className="text-[10px] h-5 px-1.5 opacity-60">
                待开通
              </Badge>
            )}
          </div>
          <p className="text-muted-foreground text-xs mt-0.5 truncate">{def.role}</p>
        </div>
        {deployed && status?.deployedAgentId && (
          <button
            type="button"
            onClick={() => router.push(`/brain/agents/${status.deployedAgentId}`)}
            className="text-[10px] text-brand hover:underline shrink-0 inline-flex items-center gap-0.5"
          >
            详情
            <ArrowRight className="size-2.5" />
          </button>
        )}
      </div>

      {/* 子 Agent 列表 */}
      <div className="flex flex-wrap gap-1.5">
        {def.subs.map((sub) => {
          const subStatus = subStatusMap.get(sub.key);
          return (
            <button
              key={sub.key}
              type="button"
              title={
                subStatus?.recommendationReason ??
                sub.description
              }
              onClick={() => {
                if (subStatus?.deployedAgentId) {
                  router.push(`/brain/agents/${subStatus.deployedAgentId}`);
                } else {
                  toast.info(`「${sub.name}」尚未开通`, {
                    description: "点击右上一键开通编队后自动就位。",
                  });
                }
              }}
              className={cn(
                "inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-[11px] transition-colors",
                subStatus?.deployedAgentId
                  ? "border-border bg-accent/60 hover:border-primary/40 hover:text-primary"
                  : "border-dashed border-border/60 text-muted-foreground/70",
              )}
            >
              <span>{sub.name}</span>
              <SubStatusBadge sub={subStatus ?? { key: sub.key, deployedAgentId: null, deployedStatus: null, blueprintStatus: null }} ftEnhanced={sub.ftEnhanced} />
            </button>
          );
        })}
      </div>
    </div>
  );
}

// ── 套餐区块主体 ─────────────────────────────────────────────────

function FleetSectionInner() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const searchParams = useSearchParams();

  // 激活套餐 = 用户手动选择 > URL 锚点（诊断页 ?fleet= 跳转）> 默认 4+X。
  // 派生式状态（无 effect），避免 setState-in-effect 级联渲染。
  const [userSelected, setUserSelected] = useState<FleetPackageMode | null>(null);
  const urlFleet = searchParams.get("fleet");
  const activePackage =
    userSelected ?? (urlFleet && isFleetPackageMode(urlFleet) ? urlFleet : "growth_4x");

  const {
    data: overview,
    isLoading,
    refetch,
    isRefetching,
  } = useQuery({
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

  const deployMutation = useMutation({
    mutationFn: async (packageMode: FleetPackageMode): Promise<FleetDeployResult> => {
      const res = await fetch("/api/brain/fleet/deploy", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ packageMode }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.error?.message ?? json.error ?? "部署失败");
      }
      return json.data as FleetDeployResult;
    },
    onSuccess: (result) => {
      toast.success(`${FLEET_PACKAGE_LABELS[result.packageMode]}编队已就位`, {
        description: `新增主 Agent ${result.createdMainCount} 名、子 Agent ${result.createdSubCount} 名${
          result.reusedCount > 0 ? `（复用已有 ${result.reusedCount} 名）` : ""
        }。`,
      });
      void queryClient.invalidateQueries({ queryKey: ["fleet"] });
      void queryClient.invalidateQueries({ queryKey: ["agents"] });
    },
    onError: (err: Error) => {
      toast.error("编队部署失败", { description: err.message });
    },
  });

  const packageStatus = overview?.packages.find((p) => p.packageMode === activePackage);
  const mains = getFleetPackage(activePackage);
  const deployable =
    !packageStatus?.isDeployed ||
    (packageStatus.deployedMainCount < mains.length) ||
    (packageStatus.deployedSubCount <
      mains.reduce((sum, m) => sum + m.subs.length, 0));
  const diagnosis = overview?.diagnosis;

  return (
    <section className="border border-border rounded-xl bg-gradient-to-b from-primary/[0.04] to-transparent p-4 md:p-5 space-y-4">
      {/* 区块头 */}
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div className="flex items-center gap-3 min-w-0">
          <div className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
            <Rocket className="size-4" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h2 className="text-sm font-semibold text-foreground">标准编队 · 套餐对齐</h2>
              <span className="text-[10px] text-muted-foreground bg-accent px-1.5 py-0.5 rounded-md">
                与诊断罗盘同源
              </span>
            </div>
            <p className="text-xs text-muted-foreground mt-0.5">
              {FLEET_PACKAGE_TAGLINES[activePackage]} —— 主 Agent 统筹，子 Agent 各司其职
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={() => refetch()}
            disabled={isLoading || isRefetching}
            className="bg-card border-border h-8 text-xs"
          >
            <RefreshCw className={cn("size-3", isRefetching && "animate-spin")} />
            刷新
          </Button>
          <Button
            size="sm"
            onClick={() => deployMutation.mutate(activePackage)}
            disabled={deployMutation.isPending}
            className="h-8 text-xs"
          >
            <Rocket className="size-3" />
            {deployMutation.isPending
              ? "部署中…"
              : packageStatus?.isDeployed
                ? deployable
                  ? "补齐编队"
                  : "编队完整"
                : `一键开通${FLEET_PACKAGE_LABELS[activePackage]}`}
          </Button>
        </div>
      </div>

      {/* 诊断校准 banner */}
      {diagnosis && (
        <button
          type="button"
          onClick={() => router.push("/diagnosis")}
          className="w-full flex items-center gap-2 rounded-lg border border-brand/20 bg-brand/5 px-3 py-2 text-left hover:border-brand/40 transition-colors"
        >
          <Stethoscope className="size-3.5 text-brand shrink-0" />
          <span className="text-[11px] text-brand truncate">
            已根据最新诊断校准：{diagnosis.country.toUpperCase()} · {diagnosis.industryName} ·{" "}
            {diagnosis.packageMode === "growth_4x"
              ? "4+X"
              : diagnosis.packageMode === "enterprise_6x"
                ? "6+X"
                : "AI知识库"}
            （问卷确认 {diagnosis.activeSkillTotal} 项 / 行业推荐 {diagnosis.recommendedTotal} 项）
          </span>
          <ArrowRight className="size-3 text-brand shrink-0 ml-auto" />
        </button>
      )}

      {/* 套餐切换 */}
      <div className="flex items-center gap-1.5 flex-wrap">
        {FLEET_PACKAGE_MODES.map((mode) => (
          <button
            key={mode}
            type="button"
            onClick={() => setUserSelected(mode)}
            className={cn(
              "rounded-full px-3 py-1.5 text-xs font-medium border transition-colors",
              activePackage === mode
                ? "bg-primary text-primary-foreground border-primary"
                : "bg-card text-muted-foreground border-border hover:border-primary/40",
            )}
          >
            {FLEET_PACKAGE_LABELS[mode]}
            {overview?.packages.find((p) => p.packageMode === mode)?.isDeployed && (
              <span className="ml-1.5 inline-block size-1.5 rounded-full bg-success align-middle" />
            )}
          </button>
        ))}
      </div>

      {/* 套餐说明 */}
      <p className="text-[11px] text-muted-foreground">
        {FLEET_PACKAGE_DESCRIPTIONS[activePackage]}
      </p>

      {/* 主 Agent 编队卡片 */}
      {isLoading ? (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {Array.from({ length: 4 }).map((_, i) => (
            <div
              key={i}
              className="border border-border rounded-lg bg-card/30 p-4 h-[150px] animate-pulse"
            />
          ))}
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {mains.map((main) => (
            <FleetMainCard
              key={main.key}
              packageMode={activePackage}
              mainKey={main.key}
              status={packageStatus?.mains.find((m) => m.key === main.key)}
            />
          ))}
        </div>
      )}

      {/* 4+X → 6+X 升级提示 */}
      {activePackage === "growth_4x" && (
        <button
          type="button"
          onClick={() => setUserSelected("enterprise_6x")}
          className="w-full flex items-center gap-2 rounded-lg border border-dashed border-border/70 px-3 py-2 text-left hover:border-brand/40 transition-colors"
        >
          <Lock className="size-3.5 text-muted-foreground shrink-0" />
          <span className="text-[11px] text-muted-foreground">
            6+X 旗舰包解锁：<strong>HR Agent</strong>（CV 秒筛 / 面试陪练 / 排班合规 / 员工政委）与{" "}
            <strong>财务 Agent</strong>(多渠对账 / 佣金精算 / 发票审计 / 现金流预警）
          </span>
          <ArrowRight className="size-3 text-muted-foreground shrink-0 ml-auto" />
        </button>
      )}
    </section>
  );
}

/**
 * Suspense 边界：useSearchParams 在静态预渲染下需要上层 Suspense 兜底
 * （Next.js 官方要求），fallback 为空避免区块闪烁。
 */
export function FleetSection() {
  return (
    <Suspense fallback={null}>
      <FleetSectionInner />
    </Suspense>
  );
}

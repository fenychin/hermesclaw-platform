"use client";

/**
 * 测试中心索引页（Stage 1 P1）
 *
 * 显示当前用户所有进行中的测试绑定：
 *   - 工作区名称
 *   - 邀约名称 + 状态
 *   - 关联的场景包列表
 *   - 启动按钮
 */

import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { PageHeader } from "@/components/common/page-header";
import { PageTransition } from "@/components/common/PageTransition";
import { EmptyState } from "@/components/common/empty-state";
import {
  Loader2,
  Sparkles,
  AlertTriangle,
  Lock,
  CheckCircle2,
  XCircle,
  Briefcase,
  Building,
  ChevronRight,
  ExternalLink,
} from "lucide-react";
import { fetchWithWorkspace } from "@/lib/api-client";

interface Binding {
  bindingId: string;
  workspaceId: string;
  workspaceName: string;
  campaignId: string;
  campaignName: string;
  campaignStatus: string;
  campaignExpiresAt: string;
  boundAt: string;
  scenarios: Array<{
    ref: string;
    resolved: boolean;
    displayName: string | null;
    riskLevel: string | null;
    automationLevel: string | null;
    requiresApproval: boolean;
  }>;
}

const RISK_LABEL: Record<string, string> = {
  low: "低风险",
  medium: "中风险",
  high: "高风险",
  critical: "严重风险",
};

const RISK_CLS: Record<string, string> = {
  low: "text-success",
  medium: "text-warning",
  high: "text-destructive",
  critical: "text-destructive",
};

export default function OnboardingIndexClient() {
  const { data, isLoading, error, refetch } = useQuery<{ bindings: Binding[] }>({
    queryKey: ["my-onboarding-bindings"],
    queryFn: async () => {
      const res = await fetchWithWorkspace("/api/hermes/onboarding/my-bindings");
      if (!res.ok) throw new Error("加载测试绑定列表失败");
      return res.json();
    },
  });

  const bindings = data?.bindings ?? [];

  return (
    <PageTransition>
      <div className="w-full max-w-7xl mx-auto py-6 px-6 space-y-6">
        <PageHeader
          title="测试中心"
          description="受控邀约测试场景统一入口 — 选择邀约场景开始体验"
        />

        {error && (
          <div className="border-danger/30 bg-danger/5 flex items-center gap-2 rounded-lg border px-4 py-3">
            <AlertTriangle className="text-danger size-4 shrink-0" />
            <p className="text-danger text-sm">加载失败：{(error as Error).message}</p>
          </div>
        )}

        {isLoading && (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
            {Array.from({ length: 3 }).map((_, i) => (
              <div
                key={i}
                className="border border-border rounded-lg bg-card/30 p-4 h-[160px] animate-pulse"
              >
                <div className="flex items-start gap-3">
                  <div className="w-10 h-10 rounded-lg bg-accent shrink-0" />
                  <div className="flex-1 space-y-2">
                    <div className="w-32 h-4 rounded bg-accent" />
                    <div className="w-24 h-3 rounded bg-accent" />
                    <div className="w-40 h-3 rounded bg-accent mt-4" />
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}

        {!isLoading && !error && bindings.length === 0 && (
          <EmptyState
            icon={Briefcase}
            title="暂无测试绑定"
            description="当前没有进行中的测试工作区。请联系工作区管理员获取邀请链接。"
          />
        )}

        {!isLoading && !error && bindings.length > 0 && (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
            {bindings.map((binding) => (
              <BindingCard key={binding.bindingId} binding={binding} />
            ))}
          </div>
        )}
      </div>
    </PageTransition>
  );
}

function BindingCard({ binding }: { binding: Binding }) {
  const isExpired = new Date(binding.campaignExpiresAt) < new Date();

  return (
    <Card className="border border-border rounded-lg bg-card p-4 hover:border-primary/40 hover:bg-primary/[0.02] transition-all group cursor-pointer h-full">
      <div className="flex flex-col h-full">
        <div className="flex items-start gap-3">
          <div className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-accent text-accent-foreground">
            <Building className="size-5" />
          </div>
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="text-foreground truncate text-sm font-medium group-hover:text-primary transition-colors">
                {binding.workspaceName}
              </span>
              {isExpired ? (
                <Badge variant="destructive">已过期</Badge>
              ) : (
                <Badge variant="outline">{binding.campaignStatus === "ACTIVE" ? "进行中" : binding.campaignStatus}</Badge>
              )}
            </div>
            <p className="text-muted-foreground text-xs mt-1">
              邀约：{binding.campaignName}
            </p>
            <div className="flex items-center gap-2 mt-3 text-[10px] text-muted-foreground">
              <span>场景 {binding.scenarios.length} 个</span>
              <span>·</span>
              <span>绑定于 {new Date(binding.boundAt).toLocaleDateString("zh-CN")}</span>
            </div>
          </div>
        </div>

        {/* 场景列表 */}
        {binding.scenarios.length > 0 && (
          <div className="mt-3 pt-3 border-t border-border/40 space-y-2">
            {binding.scenarios.slice(0, 3).map((s) => (
              <ScenarioOption
                key={s.ref}
                bindingId={binding.bindingId}
                campaignId={binding.campaignId}
                scenarioRef={s.ref}
                scenario={s}
              />
            ))}
            {binding.scenarios.length > 3 && (
              <p className="text-[10px] text-muted-foreground text-center">
                还有 {binding.scenarios.length - 3} 个场景…
              </p>
            )}
          </div>
        )}

        {/* 底部信息 */}
        <div className="flex justify-between items-center mt-auto pt-3">
          <span className="text-[10px] text-muted-foreground">
            到期：{new Date(binding.campaignExpiresAt).toLocaleDateString("zh-CN")}
          </span>
          {isExpired && (
            <span className="inline-flex items-center gap-1 text-[10px] text-destructive">
              <AlertTriangle className="size-3" />
              已过期
            </span>
          )}
        </div>
      </div>
    </Card>
  );
}

function ScenarioOption({
  bindingId,
  campaignId,
  scenarioRef,
  scenario,
}: {
  bindingId: string;
  campaignId: string;
  scenarioRef: string;
  scenario: Binding["scenarios"][number];
}) {
  if (!scenario.resolved) {
    return (
      <div className="rounded border border-destructive/20 bg-destructive/5 p-2 text-xs text-destructive">
        <XCircle className="mr-1 inline size-3" />
        {scenarioRef}：场景不可解析
      </div>
    );
  }

  const riskCls = RISK_CLS[scenario.riskLevel ?? ""] ?? "text-muted-foreground";

  return (
    <Link
      href={`/invite-onboarding/${bindingId}/scenarios/${encodeURIComponent(scenarioRef)}`}
      className="flex items-center justify-between rounded border border-border/40 bg-muted/30 px-3 py-2 transition hover:border-primary/40 hover:bg-primary/[0.02]"
    >
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-2">
          <Sparkles className="size-3.5 text-primary shrink-0" />
          <span className="text-xs font-medium truncate">
            {scenario.displayName ?? scenarioRef}
          </span>
          <Badge variant="outline" className="text-[10px] shrink-0">
            自动化 {scenario.automationLevel ?? "L1"}
          </Badge>
        </div>
        <div className="flex items-center gap-2 mt-1 text-[10px]">
          <span className={riskCls}>
            <AlertTriangle className="mr-0.5 inline size-2.5" />
            {RISK_LABEL[scenario.riskLevel ?? ""] ?? scenario.riskLevel}
          </span>
          {scenario.requiresApproval && (
            <span className="inline-flex items-center gap-0.5 text-warning">
              <Lock className="size-2.5" />
              需审批
            </span>
          )}
        </div>
      </div>
      <ChevronRight className="size-3.5 text-muted-foreground shrink-0 ml-2" />
    </Link>
  );
}

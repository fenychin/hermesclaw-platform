"use client";

/**
 * Tester Onboarding 索引页客户端（Stage 1 P1）
 *
 * 显示当前 user 的 ACTIVE binding 列表：
 *   - Workspace 名称
 *   - Campaign 名称 + 状态
 *   - 该 Campaign 关联的 ScenarioPack 列表（动态解析）
 *   - 启动按钮 → POST /api/hermes/onboarding/start
 *
 * 必须展示（按 plan §10 要求）：
 *   1. 当前输入：binding、workspace、campaign
 *   2. AI 决策：scenario 风险/自动化等级、是否需要审批
 *   3. 执行证据：启动后跳转到场景页面
 *   4. 人工控制点：approval 状态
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
import {
  Loader2,
  Sparkles,
  ArrowRight,
  AlertTriangle,
  Lock,
  CheckCircle2,
  XCircle,
  Briefcase,
  Building,
  ChevronRight,
} from "lucide-react";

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

export default function OnboardingIndexClient() {
  const { data, isLoading, error } = useQuery<{ bindings: Binding[] }>({
    queryKey: ["my-onboarding-bindings"],
    queryFn: async () => {
      const res = await fetch("/api/hermes/onboarding/my-bindings")
      if (!res.ok) throw new Error("加载 Binding 列表失败")
      return res.json()
    },
  })

  return (
    <div className="flex h-full flex-col gap-6 overflow-y-auto p-6">
      <div>
        <h1 className="text-2xl font-semibold">Tester Onboarding</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          受控邀约测试场景入口；选择 Campaign 与 Scenario 开始体验
        </p>
      </div>

      {isLoading && (
        <div className="flex items-center justify-center py-12">
          <Loader2 className="size-6 animate-spin text-muted-foreground" />
        </div>
      )}

      {error && (
        <div className="rounded-lg border border-rose-200 bg-rose-50 p-4 text-sm text-rose-700">
          <AlertTriangle className="mr-2 inline size-4" />
          加载失败：{(error as Error).message}
        </div>
      )}

      {data && data.bindings.length === 0 && (
        <Card>
          <CardContent className="py-12 text-center text-sm text-muted-foreground">
            <Briefcase className="mx-auto mb-3 size-8 opacity-30" />
            当前没有 ACTIVE 测试 Workspace Binding
            <p className="mt-2 text-xs">
              请联系工作区管理员获取邀请链接
            </p>
          </CardContent>
        </Card>
      )}

      {data && data.bindings.length > 0 && (
        <div className="grid gap-4">
          {data.bindings.map((binding) => (
            <BindingCard key={binding.bindingId} binding={binding} />
          ))}
        </div>
      )}
    </div>
  )
}

function BindingCard({ binding }: { binding: Binding }) {
  return (
    <Card>
      <CardHeader>
        <div className="flex items-start justify-between">
          <div>
            <div className="flex items-center gap-2">
              <Building className="size-4 text-muted-foreground" />
              <CardTitle className="text-base">
                {binding.workspaceName}
              </CardTitle>
              <Badge variant="outline">{binding.campaignStatus}</Badge>
            </div>
            <CardDescription className="mt-1">
              Campaign: {binding.campaignName}
            </CardDescription>
          </div>
          <span className="text-xs text-muted-foreground">
            绑定于 {new Date(binding.boundAt).toLocaleString("zh-CN")}
          </span>
        </div>
      </CardHeader>
      <CardContent>
        <div className="mb-3 text-xs font-medium text-muted-foreground">
          可用 Scenario：
        </div>
        {binding.scenarios.length === 0 ? (
          <div className="rounded border border-dashed py-6 text-center text-xs text-muted-foreground">
            该 Campaign 未配置可用 Scenario
          </div>
        ) : (
          <div className="grid gap-3 md:grid-cols-2">
            {binding.scenarios.map((s) => (
              <ScenarioOption
                key={s.ref}
                bindingId={binding.bindingId}
                campaignId={binding.campaignId}
                scenarioRef={s.ref}
                scenario={s}
              />
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  )
}

function ScenarioOption({
  bindingId,
  campaignId,
  scenarioRef,
  scenario,
}: {
  bindingId: string
  campaignId: string
  scenarioRef: string
  scenario: Binding["scenarios"][number]
}) {
  if (!scenario.resolved) {
    return (
      <div className="rounded border border-rose-200 bg-rose-50 p-3 text-xs text-rose-700">
        <XCircle className="mr-1 inline size-3" />
        {scenarioRef}：场景不可解析
      </div>
    )
  }

  const riskColor =
    scenario.riskLevel === "critical" || scenario.riskLevel === "high"
      ? "text-rose-600"
      : scenario.riskLevel === "medium"
      ? "text-amber-600"
      : "text-emerald-600"

  return (
    <Link
      href={`/workspace/invite-onboarding/${bindingId}/scenarios/${encodeURIComponent(scenarioRef)}`}
      className="block rounded border border-border bg-card p-4 transition hover:border-primary hover:shadow-sm"
    >
      <div className="flex items-start justify-between">
        <div className="flex-1">
          <div className="flex items-center gap-2">
            <Sparkles className="size-4 text-primary" />
            <span className="font-medium">
              {scenario.displayName ?? scenarioRef}
            </span>
          </div>
          <div className="mt-1 font-mono text-xs text-muted-foreground">
            {scenarioRef}
          </div>
        </div>
        <ChevronRight className="size-4 text-muted-foreground" />
      </div>
      <div className="mt-3 flex items-center gap-2 text-xs">
        <Badge variant="outline">L{scenario.automationLevel?.slice(1)}</Badge>
        <span className={riskColor}>
          <AlertTriangle className="mr-1 inline size-3" />
          Risk: {scenario.riskLevel}
        </span>
        {scenario.requiresApproval && (
          <Badge variant="secondary" className="gap-1">
            <Lock className="size-3" />
            需要审批
          </Badge>
        )}
      </div>
    </Link>
  )
}
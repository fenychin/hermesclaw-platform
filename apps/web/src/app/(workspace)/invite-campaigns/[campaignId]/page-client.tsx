"use client";

/**
 * Campaign Detail 客户端（Stage 1 P1）
 *
 * 必须展示（按 plan §10 要求）：
 *   1. 当前输入（targetScenarioIds, emailRecipients）
 *   2. AI 决策（ScenarioPack 解析、风险/自动化等级）
 *   3. 执行证据（邮件投递状态、Receipt、AuditLog）
 *   4. 人工控制点（Approval 状态、审批链）
 *
 * 关键状态字段：
 *   - automationLevel / riskLevel
 *   - approvalStatus
 *   - event stream status
 *   - receipt completeness
 *   - audit trace id
 *   - budget status
 *   - scenario / pack version
 */

import { useState } from "react";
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
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import {
  Loader2,
  Mail,
  Activity,
  AlertTriangle,
  CheckCircle2,
  XCircle,
  Clock,
  Send,
  Package,
  AlertCircle,
  FileText,
  RefreshCw,
  ChevronRight,
  Eye,
  Lock,
  Database,
  Zap,
  Cpu,
} from "lucide-react";

interface ScenarioStatus {
  scenarioRef: string;
  resolved: boolean;
  displayName: string | null;
  scenarioId: string | null;
  packId: string | null;
  version: string | null;
  riskLevel: string | null;
  automationLevel: string | null;
  entrypoint: string | null;
  entrypointId: string | null;
  resolvedWorkflowId: string | null;
  errors: string[];
}

interface EmailOutboxRecord {
  outboxId: string;
  tokenId: string;
  recipientFingerprint: string;
  status: string;
  attemptCount: number;
  dispatchedAt: string | null;
  completedAt: string | null;
  nextRetryAt: string | null;
  failureReason: string | null;
  emailSendId: string | null;
  receiptId: string | null;
  createdAt: string;
}

interface CampaignDetail {
  campaign: {
    campaignId: string;
    workspaceId: string;
    name: string;
    status: string;
    targetScenarioIds: string[];
    budgetPolicyId: string;
    expiresAt: string;
    createdAt: string;
    approvedAt: string | null;
    closedAt: string | null;
    closedReason: string | null;
  };
  tokens: Array<{
    tokenId: string;
    emailFingerprint: string;
    status: string;
    expiresAt: string;
    redeemedAt: string | null;
  }>;
}

const riskLevelColors: Record<string, string> = {
  low: "bg-emerald-100 text-emerald-700",
  medium: "bg-amber-100 text-amber-700",
  high: "bg-orange-100 text-orange-700",
  critical: "bg-rose-100 text-rose-700",
};

const statusColors: Record<string, string> = {
  PENDING: "bg-zinc-100 text-zinc-700",
  DISPATCHING: "bg-blue-100 text-blue-700",
  DISPATCHED: "bg-blue-200 text-blue-800",
  COMPLETED: "bg-emerald-100 text-emerald-700",
  FAILED: "bg-rose-100 text-rose-700",
  CANCELLED: "bg-zinc-300 text-zinc-800",
};

export default function CampaignDetailClient({
  campaignId,
}: {
  campaignId: string;
}) {
  const [activeTab, setActiveTab] = useState("overview");

  const {
    data: detail,
    isLoading: loadingDetail,
    refetch: refetchDetail,
  } = useQuery<CampaignDetail>({
    queryKey: ["invite-campaign", campaignId, "detail"],
    queryFn: async () => {
      const res = await fetch("/api/governance/invite-campaigns");
      if (!res.ok) throw new Error("加载 Campaign 失败");
      const json = await res.json();
      const found = json.campaigns?.find(
        (c: CampaignDetail["campaign"]) => c.campaignId === campaignId,
      );
      if (!found) throw new Error("Campaign 不存在");
      return {
        campaign: found,
        tokens: found.tokens ?? [],
      };
    },
    enabled: !!campaignId,
  });

  const { data: scenarioData } = useQuery<{
    scenarioStatuses: ScenarioStatus[];
  }>({
    queryKey: ["invite-campaign", campaignId, "scenarios"],
    queryFn: async () => {
      const res = await fetch(
        `/api/governance/invite-campaigns/${campaignId}/scenarios`,
      );
      if (!res.ok) throw new Error("加载 Scenario 状态失败");
      return res.json();
    },
    enabled: !!campaignId,
  });

  const { data: emailData } = useQuery<{
    summary: {
      total: number;
      pending: number;
      dispatching: number;
      dispatched: number;
      completed: number;
      failed: number;
      lastDispatchedAt: string | null;
    };
    deliveries: EmailOutboxRecord[];
  }>({
    queryKey: ["invite-campaign", campaignId, "emails"],
    queryFn: async () => {
      const res = await fetch(
        `/api/governance/invite-campaigns/${campaignId}/email-deliveries?limit=50`,
      );
      if (!res.ok) throw new Error("加载邮件投递状态失败");
      return res.json();
    },
    enabled: !!campaignId,
    refetchInterval: 5000, // 5s 自动刷新
  });

  if (loadingDetail || !detail) {
    return (
      <div className="flex h-full items-center justify-center">
        <Loader2 className="size-6 animate-spin text-muted-foreground" />
      </div>
    );
  }

  const { campaign } = detail;
  const scenarioStatuses = scenarioData?.scenarioStatuses ?? [];
  const emailSummary = emailData?.summary;
  const emailDeliveries = emailData?.deliveries ?? [];

  return (
    <div className="flex h-full flex-col gap-4 overflow-y-auto p-6">
      {/* Header */}
      <div className="flex items-start justify-between">
        <div>
          <div className="text-sm text-muted-foreground">Campaign Detail</div>
          <h1 className="mt-1 flex items-center gap-2 text-2xl font-semibold">
            {campaign.name}
            <Badge>{campaign.status}</Badge>
          </h1>
          <p className="mt-1 font-mono text-xs text-muted-foreground">
            campaignId: {campaign.campaignId}
          </p>
        </div>
        <div className="flex items-center gap-2">
          {campaign.status === "ACTIVE" && (
            <Button
              variant="outline"
              size="sm"
              onClick={async () => {
                await fetch(
                  `/api/governance/invite-campaigns/${campaignId}/email-dispatch`,
                  { method: "POST" },
                );
                await refetchDetail();
              }}
            >
              <Send className="size-4" />
              触发邮件投递
            </Button>
          )}
          <Button variant="outline" size="sm" onClick={() => refetchDetail()}>
            <RefreshCw className="size-4" />
            刷新
          </Button>
        </div>
      </div>

      {/* 概览卡片 */}
      <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
        <OverviewCard
          icon={Package}
          label="目标 Scenario"
          value={`${campaign.targetScenarioIds.length}`}
          subtext={`${scenarioStatuses.filter((s) => s.resolved).length} 个已解析`}
        />
        <OverviewCard
          icon={Mail}
          label="邮件投递"
          value={`${emailSummary?.completed ?? 0}/${emailSummary?.total ?? 0}`}
          subtext={`${emailSummary?.pending ?? 0} 待发 · ${emailSummary?.failed ?? 0} 失败`}
        />
        <OverviewCard
          icon={Activity}
          label="Token 状态"
          value={`${detail.tokens.filter((t) => t.status === "REDEEMED").length}/${detail.tokens.length}`}
          subtext="已兑换 / 总数"
        />
        <OverviewCard
          icon={Clock}
          label="过期时间"
          value={new Date(campaign.expiresAt).toLocaleString("zh-CN")}
          subtext={
            campaign.approvedAt
              ? `审批通过: ${new Date(campaign.approvedAt).toLocaleString("zh-CN")}`
              : "未审批"
          }
        />
      </div>

      {/* Tabs */}
      <Tabs value={activeTab} onValueChange={setActiveTab}>
        <TabsList>
          <TabsTrigger value="overview">概览</TabsTrigger>
          <TabsTrigger value="scenarios">Scenario</TabsTrigger>
          <TabsTrigger value="emails">邮件投递</TabsTrigger>
          <TabsTrigger value="onboarding">Onboarding</TabsTrigger>
          <TabsTrigger value="budget">预算</TabsTrigger>
          <TabsTrigger value="audit">审计</TabsTrigger>
        </TabsList>

        <TabsContent value="overview" className="space-y-4">
          <OverviewTab campaign={campaign} detail={detail} />
        </TabsContent>

        <TabsContent value="scenarios" className="space-y-4">
          <ScenariosTab statuses={scenarioStatuses} />
        </TabsContent>

        <TabsContent value="emails" className="space-y-4">
          <EmailsTab
            summary={emailSummary}
            deliveries={emailDeliveries}
          />
        </TabsContent>

        <TabsContent value="onboarding" className="space-y-4">
          <OnboardingTab tokens={detail.tokens} />
        </TabsContent>

        <TabsContent value="budget" className="space-y-4">
          <BudgetTab budgetPolicyId={campaign.budgetPolicyId} />
        </TabsContent>

        <TabsContent value="audit" className="space-y-4">
          <AuditTab campaignId={campaignId} />
        </TabsContent>
      </Tabs>
    </div>
  );
}

function OverviewCard({
  icon: Icon,
  label,
  value,
  subtext,
}: {
  icon: React.ElementType;
  label: string;
  value: string;
  subtext?: string;
}) {
  return (
    <Card>
      <CardContent className="pt-4">
        <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <Icon className="size-3.5" />
          <span>{label}</span>
        </div>
        <div className="mt-2 text-xl font-semibold">{value}</div>
        {subtext && (
          <div className="mt-1 text-xs text-muted-foreground">{subtext}</div>
        )}
      </CardContent>
    </Card>
  );
}

function OverviewTab({
  campaign,
  detail,
}: {
  campaign: CampaignDetail["campaign"];
  detail: CampaignDetail;
}) {
  return (
    <div className="grid grid-cols-2 gap-4">
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Campaign 状态</CardTitle>
        </CardHeader>
        <CardContent className="space-y-2">
          <Row k="状态" v={<Badge>{campaign.status}</Badge>} />
          <Row k="BudgetPolicy ID" v={campaign.budgetPolicyId} mono />
          <Row k="创建时间" v={new Date(campaign.createdAt).toLocaleString("zh-CN")} />
          <Row k="过期时间" v={new Date(campaign.expiresAt).toLocaleString("zh-CN")} />
          {campaign.approvedAt && (
            <Row
              k="审批时间"
              v={new Date(campaign.approvedAt).toLocaleString("zh-CN")}
            />
          )}
          {campaign.closedAt && (
            <Row
              k="关闭时间"
              v={new Date(campaign.closedAt).toLocaleString("zh-CN")}
            />
          )}
          {campaign.closedReason && (
            <Row k="关闭原因" v={campaign.closedReason} />
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">受控 Token 列表</CardTitle>
          <CardDescription>
            {detail.tokens.length} 个 token，原始 raw token 仅在创建时一次性回显
          </CardDescription>
        </CardHeader>
        <CardContent className="max-h-72 overflow-y-auto">
          {detail.tokens.length === 0 ? (
            <div className="text-sm text-muted-foreground">暂无 token</div>
          ) : (
            <div className="space-y-2">
              {detail.tokens.slice(0, 10).map((t) => (
                <div
                  key={t.tokenId}
                  className="flex items-center justify-between rounded border border-border/40 bg-muted/30 px-3 py-1.5 text-xs"
                >
                  <div className="flex-1 truncate font-mono">
                    {t.emailFingerprint.slice(0, 16)}…
                  </div>
                  <Badge variant={t.status === "REDEEMED" ? "default" : "outline"}>
                    {t.status}
                  </Badge>
                </div>
              ))}
              {detail.tokens.length > 10 && (
                <div className="text-center text-xs text-muted-foreground">
                  还有 {detail.tokens.length - 10} 个…
                </div>
              )}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

function ScenariosTab({ statuses }: { statuses: ScenarioStatus[] }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">ScenarioPack 解析状态</CardTitle>
        <CardDescription>
          Campaign 关联的 ScenarioPack 必须在解析成功后才可激活
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {statuses.length === 0 ? (
          <div className="text-sm text-muted-foreground">
            该 Campaign 未配置 Scenario
          </div>
        ) : (
          statuses.map((s) => (
            <Card key={s.scenarioRef}>
              <CardContent className="pt-4">
                <div className="flex items-start justify-between">
                  <div>
                    <div className="flex items-center gap-2">
                      {s.resolved ? (
                        <CheckCircle2 className="size-4 text-emerald-600" />
                      ) : (
                        <XCircle className="size-4 text-rose-600" />
                      )}
                      <span className="font-medium">
                        {s.displayName ?? s.scenarioRef}
                      </span>
                      <span className="font-mono text-xs text-muted-foreground">
                        ({s.scenarioRef})
                      </span>
                    </div>
                    {s.packId && (
                      <div className="mt-1 text-xs text-muted-foreground">
                        Pack: {s.packId} · Version: {s.version}
                      </div>
                    )}
                  </div>
                  <div className="flex flex-col items-end gap-1 text-xs">
                    {s.riskLevel && (
                      <span
                        className={`rounded px-2 py-0.5 ${riskLevelColors[s.riskLevel] ?? "bg-zinc-100"}`}
                      >
                        Risk: {s.riskLevel}
                      </span>
                    )}
                    {s.automationLevel && (
                      <Badge variant="outline">
                        Automation: {s.automationLevel}
                      </Badge>
                    )}
                  </div>
                </div>
                {s.entrypoint && (
                  <div className="mt-2 text-xs text-muted-foreground">
                    入口: {s.entrypoint} · {s.entrypointId}
                  </div>
                )}
                {s.errors.length > 0 && (
                  <div className="mt-2 rounded border border-rose-200 bg-rose-50 p-2 text-xs text-rose-700">
                    <div className="font-medium">解析错误：</div>
                    <ul className="ml-4 mt-1 list-disc">
                      {s.errors.map((e, i) => (
                        <li key={i}>{e}</li>
                      ))}
                    </ul>
                  </div>
                )}
              </CardContent>
            </Card>
          ))
        )}
      </CardContent>
    </Card>
  );
}

function EmailsTab({
  summary,
  deliveries,
}: {
  summary: {
    total: number;
    pending: number;
    dispatching: number;
    dispatched: number;
    completed: number;
    failed: number;
    lastDispatchedAt: string | null;
  } | undefined;
  deliveries: EmailOutboxRecord[];
}) {
  if (!summary) {
    return (
      <div className="flex items-center justify-center py-12">
        <Loader2 className="size-6 animate-spin text-muted-foreground" />
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* 汇总指标 */}
      <div className="grid grid-cols-3 gap-3 md:grid-cols-6">
        <StatBox label="总数" value={summary.total} />
        <StatBox label="待发" value={summary.pending} tone="zinc" />
        <StatBox label="发送中" value={summary.dispatching} tone="blue" />
        <StatBox label="已派发" value={summary.dispatched} tone="blue" />
        <StatBox label="已完成" value={summary.completed} tone="emerald" />
        <StatBox label="失败" value={summary.failed} tone="rose" />
      </div>

      {/* 投递记录 */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base">邮件投递记录</CardTitle>
          <CardDescription>
            实时刷新（5s）。每行仅展示 recipientFingerprint（不暴露原始 email）
          </CardDescription>
        </CardHeader>
        <CardContent className="max-h-96 overflow-y-auto">
          {deliveries.length === 0 ? (
            <div className="text-sm text-muted-foreground">暂无投递记录</div>
          ) : (
            <div className="space-y-2">
              {deliveries.map((d) => (
                <div
                  key={d.outboxId}
                  className="rounded border border-border/40 bg-muted/30 px-3 py-2"
                >
                  <div className="flex items-center justify-between">
                    <div className="flex-1">
                      <div className="flex items-center gap-2">
                        <span
                          className={`rounded px-2 py-0.5 text-xs ${statusColors[d.status] ?? "bg-zinc-100"}`}
                        >
                          {d.status}
                        </span>
                        <span className="font-mono text-xs text-muted-foreground">
                          fp: {d.recipientFingerprint.slice(0, 20)}…
                        </span>
                      </div>
                      <div className="mt-1 text-xs text-muted-foreground">
                        attempt {d.attemptCount} · taskId:{" "}
                        <span className="font-mono">
                          {d.outboxId.slice(0, 12)}…
                        </span>
                      </div>
                    </div>
                    {d.receiptId && (
                      <Badge variant="outline" className="gap-1">
                        <CheckCircle2 className="size-3" />
                        Receipt OK
                      </Badge>
                    )}
                  </div>
                  {d.failureReason && (
                    <div className="mt-1 rounded border border-rose-200 bg-rose-50 p-2 text-xs text-rose-700">
                      <AlertTriangle className="mr-1 inline size-3" />
                      {d.failureReason}
                    </div>
                  )}
                  {d.dispatchedAt && (
                    <div className="mt-1 text-xs text-muted-foreground">
                      派发: {new Date(d.dispatchedAt).toLocaleString("zh-CN")}
                      {d.completedAt && (
                        <span className="ml-2">
                          完成:{" "}
                          {new Date(d.completedAt).toLocaleString("zh-CN")}
                        </span>
                      )}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

function OnboardingTab({
  tokens,
}: {
  tokens: CampaignDetail["tokens"];
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Onboarding 进度</CardTitle>
        <CardDescription>
          用户兑换 token → Workspace 创建 → Scenario Workflow 启动
        </CardDescription>
      </CardHeader>
      <CardContent>
        {tokens.length === 0 ? (
          <div className="text-sm text-muted-foreground">暂无 token</div>
        ) : (
          <div className="space-y-2">
            {tokens.map((t) => (
              <div
                key={t.tokenId}
                className="flex items-center justify-between rounded border border-border/40 bg-muted/30 px-3 py-2"
              >
                <div className="flex-1">
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-xs">
                      {t.emailFingerprint.slice(0, 20)}…
                    </span>
                    <Badge variant={t.status === "REDEEMED" ? "default" : "outline"}>
                      {t.status}
                    </Badge>
                  </div>
                  {t.redeemedAt && (
                    <div className="mt-1 text-xs text-muted-foreground">
                      兑换时间:{" "}
                      {new Date(t.redeemedAt).toLocaleString("zh-CN")}
                    </div>
                  )}
                </div>
                {t.status === "REDEEMED" && (
                  <Button variant="ghost" size="sm" asChild>
                    <a
                      href={`/invite-onboarding/${t.tokenId}`}
                      target="_blank"
                    >
                      <Eye className="size-3" />
                      查看证据
                    </a>
                  </Button>
                )}
              </div>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function AuditTab({ campaignId }: { campaignId: string }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">审计 Trace</CardTitle>
        <CardDescription>
          该 Campaign 的所有治理动作；完整记录见 AuditLog API
        </CardDescription>
      </CardHeader>
      <CardContent>
        <div className="text-sm text-muted-foreground">
          <Lock className="mr-1 inline size-3" />
          审计面板由独立审计页提供：
          <a
            href={`/workspace/settings/audit/receipts`}
            className="ml-1 text-blue-600 hover:underline"
          >
            打开审计中心 →
          </a>
          <div className="mt-2 font-mono text-xs">
            filter: action ⊃ invite.campaign.{campaignId.slice(0, 8)}*
          </div>
        </div>
      </CardContent>
    </Card>
  );
}

function BudgetTab({ budgetPolicyId }: { budgetPolicyId: string }) {
  const { data, isLoading } = useQuery<{
    policy: {
      policyId: string;
      dailyTaskQuota: number;
      dailyRealLlmCallQuota: number;
      connectorCallQuota: number;
      llmNodeWhitelist: string[];
      isDefault: boolean;
    };
    usage: {
      taskCount: number;
      realLlmCallCount: number;
      connectorCallCount: number;
    };
    remaining: {
      task: number;
      realLlmCall: number;
      connectorCall: number;
    };
    degraded: boolean;
  }>({
    queryKey: ["budget-usage", budgetPolicyId],
    queryFn: async () => {
      const res = await fetch(
        `/api/governance/budget-policies/${budgetPolicyId}/usage`,
      );
      if (!res.ok) throw new Error("加载预算用量失败");
      return res.json();
    },
    enabled: !!budgetPolicyId,
    refetchInterval: 10000,
  });

  if (isLoading) {
    return (
      <div className="flex items-center justify-center py-12">
        <Loader2 className="size-6 animate-spin text-muted-foreground" />
      </div>
    );
  }

  if (!data) {
    return (
      <Card>
        <CardContent className="pt-6 text-center text-sm text-muted-foreground">
          <AlertTriangle className="mx-auto mb-3 size-8 text-amber-500" />
          BudgetPolicy 用量数据不可用
        </CardContent>
      </Card>
    );
  }

  const { policy, usage, remaining, degraded } = data;

  return (
    <div className="space-y-4">
      {degraded && (
        <div className="rounded border border-rose-200 bg-rose-50 p-3 text-sm text-rose-700">
          <AlertTriangle className="mr-2 inline size-4" />
          预算降级中：至少一项配额已耗尽，新请求将被拦截。
        </div>
      )}

      <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
        {/* 任务配额 */}
        <BudgetQuotaCard
          icon={Package}
          label="任务配额 (dailyTaskQuota)"
          quota={policy.dailyTaskQuota}
          used={usage.taskCount}
          remaining={remaining.task}
        />
        {/* LLM 调用配额 */}
        <BudgetQuotaCard
          icon={Zap}
          label="真实 LLM 调用 (dailyRealLlmCallQuota)"
          quota={policy.dailyRealLlmCallQuota}
          used={usage.realLlmCallCount}
          remaining={remaining.realLlmCall}
        />
        {/* 连接器调用配额 */}
        <BudgetQuotaCard
          icon={Cpu}
          label="连接器调用 (connectorCallQuota)"
          quota={policy.connectorCallQuota}
          used={usage.connectorCallCount}
          remaining={remaining.connectorCall}
        />
      </div>

      {/* LLM 节点白名单 */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base">LLM 节点白名单</CardTitle>
          <CardDescription>
            llmNodeWhitelist — 仅这些节点类型允许调用真实 LLM
          </CardDescription>
        </CardHeader>
        <CardContent>
          {policy.llmNodeWhitelist.length === 0 ? (
            <div className="text-sm text-muted-foreground">未配置白名单</div>
          ) : (
            <div className="flex flex-wrap gap-2">
              {policy.llmNodeWhitelist.map((node) => (
                <Badge key={node} variant="outline" className="gap-1">
                  <Zap className="size-3" />
                  {node}
                </Badge>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      {/* 策略元信息 */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base">策略信息</CardTitle>
        </CardHeader>
        <CardContent className="space-y-2">
          <Row k="policyId" v={policy.policyId} mono />
          <Row
            k="isDefault"
            v={
              <Badge variant={policy.isDefault ? "default" : "outline"}>
                {policy.isDefault ? "默认" : "非默认"}
              </Badge>
            }
          />
        </CardContent>
      </Card>
    </div>
  );
}

function BudgetQuotaCard({
  icon: Icon,
  label,
  quota,
  used,
  remaining,
}: {
  icon: React.ElementType;
  label: string;
  quota: number;
  used: number;
  remaining: number;
}) {
  const percent = quota > 0 ? Math.min(100, Math.round((used / quota) * 100)) : 0;
  const exhausted = remaining === 0;

  return (
    <Card>
      <CardContent className="pt-4">
        <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <Icon className="size-3.5" />
          <span>{label}</span>
        </div>
        <div className="mt-2 flex items-baseline gap-1">
          <span className="text-2xl font-semibold">{used}</span>
          <span className="text-sm text-muted-foreground">/ {quota}</span>
        </div>
        <div className="mt-2 h-2 overflow-hidden rounded bg-muted">
          <div
            className={`h-full ${exhausted ? "bg-rose-500" : percent > 80 ? "bg-amber-500" : "bg-emerald-500"}`}
            style={{ width: `${percent}%` }}
          />
        </div>
        <div className="mt-1 text-xs text-muted-foreground">
          剩余 {remaining}
          {exhausted && (
            <span className="ml-1 text-rose-600">（已耗尽）</span>
          )}
        </div>
      </CardContent>
    </Card>
  );
}

function StatBox({
  label,
  value,
  tone,
}: {
  label: string;
  value: number;
  tone?: "zinc" | "blue" | "emerald" | "rose";
}) {
  const toneClasses = {
    zinc: "text-zinc-600",
    blue: "text-blue-600",
    emerald: "text-emerald-600",
    rose: "text-rose-600",
  };
  return (
    <div className="rounded border border-border/40 bg-muted/30 px-3 py-2">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className={`text-lg font-semibold ${tone ? toneClasses[tone] : ""}`}>
        {value}
      </div>
    </div>
  );
}

function Row({
  k,
  v,
  mono,
}: {
  k: string;
  v: React.ReactNode;
  mono?: boolean;
}) {
  return (
    <div className="flex items-center justify-between text-sm">
      <span className="text-muted-foreground">{k}</span>
      <span className={mono ? "font-mono text-xs" : ""}>{v}</span>
    </div>
  );
}
"use client";

/**
 * 邀约详情页（Stage 1 P1）
 *
 * 展示内容：
 *   1. 当前配置（目标场景、收件人列表）
 *   2. 场景解析结果（解析状态、风险等级、自动化等级）
 *   3. 执行证据（邮件投递状态、回执、审计日志）
 *   4. 人工控制点（审批状态、审批链）
 */

import { useState } from "react";
import Link from "next/link";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { PageHeader } from "@/components/common/page-header";
import { PageTransition } from "@/components/common/PageTransition";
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
  RefreshCw,
  Eye,
  Zap,
  Cpu,
  Trash2,
  CalendarPlus,
  Gauge,
  KeyRound,
  PauseCircle,
  PlayCircle,
} from "lucide-react";
import { fetchWithWorkspace } from "@/lib/api-client";
import { toast } from "sonner";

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
    email: string;
    emailFingerprint: string;
    status: string;
    expiresAt: string;
    redeemedAt: string | null;
    // P2 修复断点 E：bindingId 用于跳转 /invite-onboarding/[bindingId]
    bindingId: string | null;
  }>;
}

// ─── A1 账户用量（P1 治理闭环，对应 GET /accounts 返回契约）───

interface AccountUsageByModel {
  model: string;
  provider: string;
  calls: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  creditsUsed: number;
}

interface AccountBudgetSnapshot {
  policyId: string | null;
  quota: { task: number; realLlmCall: number; connectorCall: number } | null;
  used: { task: number; realLlmCall: number; connectorCall: number } | null;
  remaining: { task: number; realLlmCall: number; connectorCall: number } | null;
  degraded: boolean;
}

interface CampaignAccountUsage {
  bindingId: string;
  userId: string;
  workspaceId: string;
  tokenId: string | null;
  role: string;
  bindingStatus: string;
  userStatus: string;
  emailFingerprint: string | null;
  boundAt: string;
  usage: {
    todayByModel: AccountUsageByModel[];
    totalByModel: AccountUsageByModel[];
    todayTotals: { calls: number; totalTokens: number; creditsUsed: number };
    totalTotals: { calls: number; totalTokens: number; creditsUsed: number };
    lastUsedAt: string | null;
  };
  budget: AccountBudgetSnapshot;
  alerts: {
    exhaustedToday: number;
    degradedToday: number;
    lastEventAt: string | null;
  };
}

// ─── 审计记录（对应 GET /audit-logs 返回契约）───

interface GovernanceAuditLog {
  id: string;
  actor: string;
  action: string;
  targetType: string;
  targetId: string;
  detail: string | null;
  riskLevel: string | null;
  status: string;
  workflowRunId: string | null;
  traceId: string | null;
  createdAt: string;
  campaignId: string | null;
}

// ─── 常量 ──────────────────────────────────────────────────────

/** B2 降级提醒阈值（docs/invite-governance-closure-hardening.md §B2，默认 N=5） */
const DEGRADED_ALERT_THRESHOLD = 5;

const STATUS_LABEL: Record<string, string> = {
  DRAFT: "草稿",
  PENDING_APPROVAL: "待审批",
  ACTIVE: "进行中",
  REJECTED: "已驳回",
  EXPIRED: "已过期",
  CLOSED: "已关闭",
  // Token 状态（新流程语义）
  ISSUED: "待激活",
  REDEEMED: "已激活",
  REVOKED: "已撤销",
};

const RISK_LABEL: Record<string, { label: string; cls: string }> = {
  low: { label: "低风险", cls: "bg-success/10 text-success" },
  medium: { label: "中风险", cls: "bg-warning/10 text-warning" },
  high: { label: "高风险", cls: "bg-warning/10 text-warning" },
  critical: { label: "严重风险", cls: "bg-destructive/10 text-destructive" },
};

const EMAIL_STATUS_LABEL: Record<string, string> = {
  PENDING: "待发",
  DISPATCHING: "发送中",
  DISPATCHED: "已派发",
  COMPLETED: "已完成",
  FAILED: "失败",
  CANCELLED: "已取消",
};

const EMAIL_STATUS_CLS: Record<string, string> = {
  PENDING: "bg-muted/60 text-muted-foreground",
  DISPATCHING: "bg-info/10 text-info",
  DISPATCHED: "bg-info/20 text-info",
  COMPLETED: "bg-success/10 text-success",
  FAILED: "bg-destructive/10 text-destructive",
  CANCELLED: "bg-muted text-muted-foreground",
};

export default function CampaignDetailClient({
  campaignId,
}: {
  campaignId: string;
}) {
  const queryClient = useQueryClient();
  const [activeTab, setActiveTab] = useState("overview");
  const [revoking, setRevoking] = useState(false);
  const [extendOpen, setExtendOpen] = useState(false);
  const [quotaOpen, setQuotaOpen] = useState(false);

  const {
    data: detail,
    isLoading: loadingDetail,
    refetch: refetchDetail,
  } = useQuery<CampaignDetail>({
    queryKey: ["invite-campaign", campaignId, "detail"],
    queryFn: async () => {
      // P3-S1：详情页单 campaign 查询显式 revealEmail=true（后端对该批量明文读落访问审计）。
      // TokenRow 的「重置密码」急救通道需要明文 email 作为请求参数。
      // includeArchived=true：详情页按 campaignId 精确取数，已归档邀约也必须可达，
      // 否则列表默认过滤 archivedAt 后 find 落空 → 详情页永久转圈（2026-10-25 修复）。
      const res = await fetchWithWorkspace(
        "/api/governance/invite-campaigns?revealEmail=true&includeArchived=true",
      );
      if (!res.ok) throw new Error("加载邀约详情失败");
      const json = await res.json();
      const found = json.campaigns?.find(
        (c: CampaignDetail["campaign"]) => c.campaignId === campaignId,
      );
      if (!found) throw new Error("邀约不存在");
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
      if (!res.ok) throw new Error("加载场景状态失败");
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
    refetchInterval: 5000,
  });

  async function handleRevoke() {
    // 2026-10-23 修复：EXPIRED 邀约允许「补刀关闭」—— sweep 仅标记过期不封账户，
    // 管理员需通过关闭动作联动暂停仍活跃的测试账户（后端已解锁 EXPIRED 409 死锁）
    const isExpired = detail?.campaign?.status === "EXPIRED";
    const message = isExpired
      ? "该邀约已过期。将联动暂停其下仍活跃的测试账户（撤销绑定、禁用账户、停止调度并取消进行中任务），此操作不可恢复。确定继续吗？"
      : "确定要关闭此邀约吗？所有未兑换的凭证将被撤销，未发送的邮件将被取消。此操作不可恢复。";
    if (!confirm(message)) return;
    setRevoking(true);
    try {
      const res = await fetchWithWorkspace(`/api/governance/invite-campaigns/${campaignId}/revoke`, { method: "POST" });
      if (!res.ok) throw new Error("关闭失败");
      queryClient.invalidateQueries({ queryKey: ["invite-campaigns", "list"] });
      refetchDetail();
    } catch (e) {
      alert((e as Error).message);
    } finally {
      setRevoking(false);
    }
  }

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
    <PageTransition>
      <div className="w-full max-w-7xl mx-auto py-6 px-6 space-y-6">
        <PageHeader
          title={campaign.name}
          description={`创建时间：${new Date(campaign.createdAt).toLocaleString("zh-CN")} · 有效期至：${new Date(campaign.expiresAt).toLocaleDateString("zh-CN")}`}
          breadcrumb={[{ label: "邀约管理", href: "/invite-campaigns" }]}
          actions={
            <div className="flex items-center gap-2">
              {(campaign.status === "ACTIVE" ||
                campaign.status === "EXPIRED" ||
                campaign.status === "CLOSED") && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setExtendOpen(true)}
                  className="bg-card border-border h-9 text-xs flex items-center gap-1.5"
                  title={
                    campaign.status === "ACTIVE"
                      ? "延长有效期（单次最多 7 天，到期后自动关闭）"
                      : "重新开启邀约并延期一周，到期后自动关闭；将联动恢复受邀用户的使用权（批量 resume + 历史用户补建绑定）"
                  }
                >
                  <CalendarPlus className="size-3.5" />
                  {campaign.status === "ACTIVE" ? "延长有效期" : "延期一周并重新开启"}
                </Button>
              )}
              {campaign.status === "ACTIVE" && (
                <>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => setQuotaOpen(true)}
                    className="bg-card border-border h-9 text-xs flex items-center gap-1.5"
                  >
                    <Gauge className="size-3.5" />
                    调整配额
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={async () => {
                      try {
                        const res = await fetch(
                          `/api/governance/invite-campaigns/${campaignId}/email-dispatch`,
                          { method: "POST" },
                        );
                        const json = await res.json().catch(() => null);
                        if (!res.ok) {
                          throw new Error(json?.message || `投递失败 (${res.status})`);
                        }
                        const stats = json?.stats;
                        if (stats) {
                          toast.success(
                            `邮件投递已触发：新建 ${stats.newOutboxesCreated ?? 0} 条，完成 ${stats.tick?.completed ?? 0}，失败 ${stats.tick?.failed ?? 0}`,
                          );
                        } else {
                          toast.success("邮件投递已触发");
                        }
                        await refetchDetail();
                      } catch (e) {
                        toast.error("邮件投递触发失败", {
                          description: (e as Error).message,
                        });
                      }
                    }}
                    className="bg-card border-border h-9 text-xs flex items-center gap-1.5"
                  >
                    <Send className="size-3.5" />
                    触发邮件投递
                  </Button>
                </>
              )}
              {(campaign.status === "ACTIVE" ||
                campaign.status === "PENDING_APPROVAL" ||
                campaign.status === "EXPIRED") && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={handleRevoke}
                  disabled={revoking}
                  title={campaign.status === "EXPIRED" ? "已过期邀约：联动暂停仍活跃的测试账户" : undefined}
                  className="bg-card border-border h-9 text-xs flex items-center gap-1.5 text-destructive hover:text-destructive"
                >
                  <Trash2 className="size-3.5" />
                  {revoking ? "关闭中…" : campaign.status === "EXPIRED" ? "关闭并暂停账户" : "关闭邀约"}
                </Button>
              )}
              <Button
                variant="outline"
                size="sm"
                onClick={() => refetchDetail()}
                className="bg-card border-border h-9 text-xs flex items-center gap-1.5"
              >
                <RefreshCw className="size-3.5" />
                刷新
              </Button>
            </div>
          }
        >
          <Badge variant={campaign.status === "ACTIVE" ? "default" : campaign.status === "REJECTED" ? "destructive" : "outline"}>
            {STATUS_LABEL[campaign.status] ?? campaign.status}
          </Badge>
        </PageHeader>

        {/* 概览卡片 */}
        <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
          <OverviewCard
            icon={Package}
            label="目标场景"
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
            label="用户激活"
            value={`${detail.tokens.filter((t) => t.status === "REDEEMED").length}/${detail.tokens.length}`}
            subtext="已激活 / 总数"
          />
          <OverviewCard
            icon={Clock}
            label="过期时间"
            value={new Date(campaign.expiresAt).toLocaleDateString("zh-CN")}
            subtext={
              campaign.approvedAt
                ? `已审批：${new Date(campaign.approvedAt).toLocaleDateString("zh-CN")}`
                : "未审批"
            }
          />
        </div>

        {/* Tabs */}
        <Tabs value={activeTab} onValueChange={setActiveTab}>
          <TabsList>
            <TabsTrigger value="overview">概览</TabsTrigger>
            <TabsTrigger value="scenarios">场景解析</TabsTrigger>
            <TabsTrigger value="emails">邮件投递</TabsTrigger>
            <TabsTrigger value="onboarding">引导进度</TabsTrigger>
            <TabsTrigger value="budget">预算用量</TabsTrigger>
            <TabsTrigger value="accounts">账户用量</TabsTrigger>
            <TabsTrigger value="usage-trail">使用轨迹</TabsTrigger>
            <TabsTrigger value="audit">审计记录</TabsTrigger>
          </TabsList>

          <TabsContent value="overview" className="space-y-4 mt-4">
            <OverviewTab campaign={campaign} detail={detail} />
          </TabsContent>

          <TabsContent value="scenarios" className="space-y-4 mt-4">
            <ScenariosTab statuses={scenarioStatuses} />
          </TabsContent>

          <TabsContent value="emails" className="space-y-4 mt-4">
            <EmailsTab summary={emailSummary} deliveries={emailDeliveries} />
          </TabsContent>

          <TabsContent value="onboarding" className="space-y-4 mt-4">
            <OnboardingTab tokens={detail.tokens} />
          </TabsContent>

          <TabsContent value="budget" className="space-y-4 mt-4">
            <BudgetTab budgetPolicyId={campaign.budgetPolicyId} />
          </TabsContent>

          <TabsContent value="accounts" className="space-y-4 mt-4">
            <AccountsTab
              campaignId={campaignId}
              budgetPolicyId={campaign.budgetPolicyId}
              onOpenQuota={() => setQuotaOpen(true)}
            />
          </TabsContent>

          <TabsContent value="usage-trail" className="space-y-4 mt-4">
            <UsageTrailTab campaignId={campaignId} />
          </TabsContent>

          <TabsContent value="audit" className="space-y-4 mt-4">
            <AuditTab campaignId={campaignId} />
          </TabsContent>
        </Tabs>

        {/* 延长有效期 / 重开弹窗 */}
        <ExtendDialog
          open={extendOpen}
          onOpenChange={setExtendOpen}
          campaignId={campaignId}
          currentExpiresAt={campaign.expiresAt}
          mode={campaign.status === "ACTIVE" ? "extend" : "reopen"}
          onDone={() => refetchDetail()}
        />

        {/* 调整预算配额弹窗 */}
        <QuotaDialog
          open={quotaOpen}
          onOpenChange={setQuotaOpen}
          campaignId={campaignId}
          budgetPolicyId={campaign.budgetPolicyId}
          onDone={() => {
            refetchDetail();
            queryClient.invalidateQueries({ queryKey: ["budget-usage"] });
          }}
        />
      </div>
    </PageTransition>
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
    <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
      <Card>
        <CardHeader>
          <CardTitle className="text-base">邀约信息</CardTitle>
          <CardDescription>基本配置与状态</CardDescription>
        </CardHeader>
        <CardContent className="space-y-2">
          <Row k="状态" v={<Badge>{STATUS_LABEL[campaign.status] ?? campaign.status}</Badge>} />
          <Row k="预算策略编号" v={campaign.budgetPolicyId} mono />
          <Row k="创建时间" v={new Date(campaign.createdAt).toLocaleString("zh-CN")} />
          <Row k="过期时间" v={new Date(campaign.expiresAt).toLocaleString("zh-CN")} />
          {campaign.approvedAt && (
            <Row k="审批时间" v={new Date(campaign.approvedAt).toLocaleString("zh-CN")} />
          )}
          {campaign.closedAt && (
            <Row k="关闭时间" v={new Date(campaign.closedAt).toLocaleString("zh-CN")} />
          )}
          {campaign.closedReason && (
            <Row k="关闭原因" v={campaign.closedReason} />
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">邀请凭证</CardTitle>
          <CardDescription>
            共 {detail.tokens.length} 个凭证；显示申请邮箱、过期时间，可点「复制」或「眼睛」取回完整链接
          </CardDescription>
        </CardHeader>
        <CardContent className="max-h-[28rem] overflow-y-auto">
          {detail.tokens.length === 0 ? (
            <div className="text-sm text-muted-foreground">暂无凭证</div>
          ) : (
            <div className="space-y-2">
              {detail.tokens.slice(0, 20).map((t) => (
                <TokenRow key={t.tokenId} token={t} />
              ))}
              {detail.tokens.length > 20 && (
                <div className="text-center text-xs text-muted-foreground">
                  还有 {detail.tokens.length - 20} 个…
                </div>
              )}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

/**
 * 单条凭证行（简化邀约闭环）
 *
 * 展示用户账号 + 激活状态 + 时间信息
 *   - ISSUED → 待激活（用户尚未登录改密码）
 *   - REDEEMED → 已激活（用户已登录并完成改密码）
 *   - EXPIRED / REVOKED → 已失效
 *
 * 2026-08-24 急救能力：每个账号提供「一键重置密码」入口 ——
 *   管理员确认后向该账号邮箱补发密码重置邮件（需二次确认防误操作）
 */
function TokenRow({
  token,
}: {
  token: {
    tokenId: string;
    email: string;
    emailFingerprint: string;
    status: string;
    expiresAt: string;
    redeemedAt: string | null;
  };
}) {
  const [resetOpen, setResetOpen] = useState(false);
  const [resetting, setResetting] = useState(false);
  // 渲染期禁止直接调 Date.now（react-hooks/purity）：挂载时快照一次即可，
  // 过期状态随下次数据 refetch 重渲染时自然更新
  const [now] = useState(() => Date.now());

  const isExpired = new Date(token.expiresAt).getTime() <= now;
  const isRedeemed = token.status === "REDEEMED";
  const isIssued = token.status === "ISSUED" && !isExpired;
  const expiredLabel = isExpired
    ? "已过期"
    : `过期：${new Date(token.expiresAt).toLocaleDateString("zh-CN")}`;

  async function handleAdminResetPassword() {
    setResetting(true);
    try {
      const res = await fetchWithWorkspace("/api/governance/users/reset-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: token.email, confirm: true }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        throw new Error(json?.message || `请求失败 (${res.status})`);
      }
      toast.success("重置邮件已发送", {
        description: `已向 ${token.email} 补发密码重置邮件，链接 1 小时内有效`,
      });
      setResetOpen(false);
    } catch (e) {
      toast.error("重置密码邮件发送失败", {
        description: (e as Error).message,
      });
    } finally {
      setResetting(false);
    }
  }

  return (
    <div className="rounded border border-border/40 bg-muted/30 px-3 py-2 text-xs space-y-1.5">
      <div className="flex items-center gap-2 min-w-0">
        <span
          className="flex-1 truncate font-medium text-foreground"
          title={token.email}
        >
          {token.email}
        </span>
        <Badge variant={isRedeemed ? "default" : "outline"}>
          {STATUS_LABEL[token.status] ?? token.status}
        </Badge>
        {/* 急救入口：一键补发密码重置邮件 */}
        <Button
          variant="outline"
          size="sm"
          className="h-6 px-2 text-[10px] gap-1 shrink-0"
          onClick={() => setResetOpen(true)}
          title="向该账号邮箱补发密码重置邮件（用户忘记密码时的急救通道）"
        >
          <KeyRound className="size-3" />
          重置密码
        </Button>
      </div>
      <div className="flex items-center gap-3 text-[10px] text-muted-foreground">
        <span className={isExpired ? "text-destructive" : ""}>{expiredLabel}</span>
        {isRedeemed && token.redeemedAt && (
          <span className="text-success">
            已激活：{new Date(token.redeemedAt).toLocaleString("zh-CN")}
          </span>
        )}
        {isIssued && (
          <span className="text-warning">
            等待用户登录并改密码
          </span>
        )}
        <span className="font-mono">fp:{token.emailFingerprint.slice(0, 8)}…</span>
      </div>

      {/* 二次确认弹窗（防误操作） */}
      <Dialog open={resetOpen} onOpenChange={(open) => !resetting && setResetOpen(open)}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <AlertTriangle className="size-4 text-warning" />
              确认发送密码重置邮件？
            </DialogTitle>
            <DialogDescription>
              即将向账号 <span className="font-medium text-foreground">{token.email}</span> 的邮箱发送一封密码重置邮件。
            </DialogDescription>
          </DialogHeader>
          <div className="rounded border border-warning/20 bg-warning/10 p-3 text-xs text-warning space-y-1.5">
            <div className="flex items-start gap-1.5">
              <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
              <span>该账号此前申请的未使用重置链接将全部失效，用户需使用本次新邮件中的链接（1 小时内有效）。</span>
            </div>
            <div className="flex items-start gap-1.5">
              <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
              <span>请先与用户确认是本人申请，避免为冒名请求重置他人密码。此操作将记入审计日志。</span>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setResetOpen(false)} disabled={resetting}>
              取消
            </Button>
            <Button
              onClick={handleAdminResetPassword}
              disabled={resetting}
              className="bg-warning hover:bg-warning text-warning-foreground"
            >
              {resetting ? <Loader2 className="mr-1 size-4 animate-spin" /> : <KeyRound className="mr-1 size-4" />}
              确认发送
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function ScenariosTab({ statuses }: { statuses: ScenarioStatus[] }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">场景包解析状态</CardTitle>
        <CardDescription>
          邀约关联的场景包必须解析成功后方可激活
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {statuses.length === 0 ? (
          <div className="text-sm text-muted-foreground">
            该邀约未配置场景
          </div>
        ) : (
          statuses.map((s) => (
            <Card key={s.scenarioRef}>
              <CardContent className="pt-4">
                <div className="flex items-start justify-between">
                  <div>
                    <div className="flex items-center gap-2">
                      {s.resolved ? (
                        <CheckCircle2 className="size-4 text-success" />
                      ) : (
                        <XCircle className="size-4 text-destructive" />
                      )}
                      <span className="font-medium">
                        {s.displayName ?? s.scenarioRef}
                      </span>
                    </div>
                    {s.packId && (
                      <div className="mt-1 text-xs text-muted-foreground">
                        行业包: {s.packId} · 版本: {s.version}
                      </div>
                    )}
                  </div>
                  <div className="flex flex-col items-end gap-1 text-xs">
                    {s.riskLevel && (
                      <span className={`rounded px-2 py-0.5 ${RISK_LABEL[s.riskLevel]?.cls ?? "bg-muted/60"}`}>
                        {RISK_LABEL[s.riskLevel]?.label ?? s.riskLevel}
                      </span>
                    )}
                    {s.automationLevel && (
                      <Badge variant="outline">
                        自动化 {s.automationLevel}
                      </Badge>
                    )}
                  </div>
                </div>
                {s.entrypoint && (
                  <div className="mt-2 text-xs text-muted-foreground">
                    入口: {s.entrypoint} · 编号: {s.entrypointId}
                  </div>
                )}
                {s.errors.length > 0 && (
                  <div className="mt-2 rounded border border-destructive/20 bg-destructive/5 p-2 text-xs text-destructive">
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
            实时刷新（5 秒）。仅展示指纹标识，不暴露原始邮箱。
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
                        <span className={`rounded px-2 py-0.5 text-xs ${EMAIL_STATUS_CLS[d.status] ?? "bg-muted/60"}`}>
                          {EMAIL_STATUS_LABEL[d.status] ?? d.status}
                        </span>
                        <span className="font-mono text-xs text-muted-foreground">
                          指纹: {d.recipientFingerprint.slice(0, 20)}…
                        </span>
                      </div>
                      <div className="mt-1 text-xs text-muted-foreground">
                        尝试 {d.attemptCount} 次 · 任务编号:{" "}
                        <span className="font-mono">
                          {d.outboxId.slice(0, 12)}…
                        </span>
                      </div>
                    </div>
                    {d.receiptId && (
                      <Badge variant="outline" className="gap-1">
                        <CheckCircle2 className="size-3" />
                        已回执
                      </Badge>
                    )}
                  </div>
                  {d.failureReason && (
                    <div className="mt-1 rounded border border-destructive/20 bg-destructive/5 p-2 text-xs text-destructive">
                      <AlertTriangle className="mr-1 inline size-3" />
                      {d.failureReason}
                    </div>
                  )}
                  {d.dispatchedAt && (
                    <div className="mt-1 text-xs text-muted-foreground">
                      派发: {new Date(d.dispatchedAt).toLocaleString("zh-CN")}
                      {d.completedAt && (
                        <span className="ml-2">
                          完成: {new Date(d.completedAt).toLocaleString("zh-CN")}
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
        <CardTitle className="text-base">引导进度</CardTitle>
        <CardDescription>
          用户兑换凭证 → 工作空间创建 → 场景工作流启动
        </CardDescription>
      </CardHeader>
      <CardContent>
        {tokens.length === 0 ? (
          <div className="text-sm text-muted-foreground">暂无凭证</div>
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
                      {STATUS_LABEL[t.status] ?? t.status}
                    </Badge>
                  </div>
                  {t.redeemedAt && (
                    <div className="mt-1 text-xs text-muted-foreground">
                      激活时间: {new Date(t.redeemedAt).toLocaleString("zh-CN")}
                    </div>
                  )}
                </div>
                {t.status === "REDEEMED" && (
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-7 text-xs"
                    disabled={!t.bindingId}
                    title={!t.bindingId ? "兑换记录尚未生成 binding（数据可能正在异步写入）" : undefined}
                  >
                    {t.bindingId ? (
                      <Link href={`/invite-onboarding/${t.bindingId}`} target="_blank" className="flex items-center gap-1">
                        <Eye className="size-3" />
                        查看证据
                      </Link>
                    ) : (
                      <span className="flex items-center gap-1 opacity-50">
                        <Eye className="size-3" />
                        查看证据
                      </span>
                    )}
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
  const { data, isLoading, refetch, isFetching } = useQuery<{
    success: boolean;
    logs: GovernanceAuditLog[];
    nextCursor: string | null;
  }>({
    queryKey: ["invite-campaign", campaignId, "audit-logs"],
    queryFn: async () => {
      const res = await fetch(
        `/api/governance/invite-campaigns/${campaignId}/audit-logs?limit=50`,
      );
      if (!res.ok) throw new Error("加载审计记录失败");
      return res.json();
    },
    enabled: !!campaignId,
    refetchInterval: 10000,
  });

  if (isLoading) {
    return (
      <div className="flex items-center justify-center py-12">
        <Loader2 className="size-6 animate-spin text-muted-foreground" />
      </div>
    );
  }

  const logs = data?.logs ?? [];

  return (
    <Card>
      <CardHeader>
        <div className="flex items-center justify-between">
          <div>
            <CardTitle className="text-base">审计追溯</CardTitle>
            <CardDescription>
              该邀约治理链路上的事件：调度 / 模型路由 / 连接器 / 预算判定 / 治理动作
            </CardDescription>
          </div>
          <Button
            variant="ghost"
            size="sm"
            className="h-8 gap-1 text-xs"
            onClick={() => refetch()}
            disabled={isFetching}
          >
            <RefreshCw className={`size-3 ${isFetching ? "animate-spin" : ""}`} />
            刷新
          </Button>
        </div>
      </CardHeader>
      <CardContent>
        {logs.length === 0 ? (
          <div className="text-sm text-muted-foreground">暂无治理审计记录</div>
        ) : (
          <div className="space-y-2">
            {logs.map((log) => {
              const blocked =
                log.action.includes("blocked") ||
                log.action.includes("exhausted") ||
                log.status === "failed";
              const degraded = log.action.includes("degraded");
              return (
                <div
                  key={log.id}
                  className="rounded border border-border/40 bg-muted/30 px-3 py-2 text-xs"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge
                      variant="outline"
                      className={
                        blocked
                          ? "bg-destructive/10 text-destructive"
                          : degraded
                            ? "bg-warning/10 text-warning"
                            : "bg-success/10 text-success"
                      }
                    >
                      {blocked ? "拦截/失败" : degraded ? "降级" : "放行"}
                    </Badge>
                    <span className="font-mono">{log.action}</span>
                    <span className="text-muted-foreground">
                      {new Date(log.createdAt).toLocaleString("zh-CN")}
                    </span>
                    <span className="text-muted-foreground">by {log.actor}</span>
                    {log.status && log.status !== "success" && (
                      <Badge variant="outline">{log.status}</Badge>
                    )}
                  </div>
                  {log.detail && (
                    <div className="mt-1 break-all text-muted-foreground">{log.detail}</div>
                  )}
                  <div className="mt-1 flex flex-wrap gap-3 font-mono text-[11px] text-muted-foreground">
                    <span>{log.targetType}:{log.targetId.slice(0, 12)}</span>
                    {log.workflowRunId && <span>runId={log.workflowRunId.slice(0, 12)}</span>}
                    {log.traceId && <span>traceId={log.traceId.slice(0, 12)}</span>}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function AccountsTab({
  campaignId,
  budgetPolicyId,
  onOpenQuota,
}: {
  campaignId: string;
  budgetPolicyId: string | null;
  onOpenQuota: () => void;
}) {
  const queryClient = useQueryClient();
  const { data, isLoading, refetch, isFetching } = useQuery<{
    success: boolean;
    accounts: CampaignAccountUsage[];
  }>({
    queryKey: ["invite-campaign", campaignId, "accounts"],
    queryFn: async () => {
      const res = await fetch(
        `/api/governance/invite-campaigns/${campaignId}/accounts`,
      );
      if (!res.ok) throw new Error("加载账户用量失败");
      return res.json();
    },
    enabled: !!campaignId,
    refetchInterval: 10000,
  });

  /** 暂停/恢复后刷新：账户用量 + 预算快照（调度置停/恢复影响预算口径） */
  function handleMutated() {
    refetch();
    queryClient.invalidateQueries({ queryKey: ["invite-campaign", campaignId, "accounts"] });
    queryClient.invalidateQueries({ queryKey: ["budget-usage", budgetPolicyId] });
  }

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
          <AlertTriangle className="mx-auto mb-3 size-8 text-warning" />
          账户用量数据不可用
        </CardContent>
      </Card>
    );
  }

  const accounts = data.accounts;

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div className="text-sm text-muted-foreground">
          每账户按模型的 token 去向与预算/告警快照（10s 自动刷新）
        </div>
        <Button
          variant="ghost"
          size="sm"
          className="h-8 gap-1 text-xs"
          onClick={() => refetch()}
          disabled={isFetching}
        >
          <RefreshCw className={`size-3 ${isFetching ? "animate-spin" : ""}`} />
          刷新
        </Button>
      </div>

      {accounts.length === 0 ? (
        <Card>
          <CardContent className="pt-6 text-center text-sm text-muted-foreground">
            暂无已绑定账户
          </CardContent>
        </Card>
      ) : (
        accounts.map((account) => (
          <AccountUsageCard
            key={account.bindingId}
            account={account}
            campaignId={campaignId}
            onMutated={handleMutated}
            onOpenQuota={onOpenQuota}
          />
        ))
      )}
    </div>
  );
}

function AccountUsageCard({
  account,
  campaignId,
  onMutated,
  onOpenQuota,
}: {
  account: CampaignAccountUsage;
  campaignId: string;
  onMutated: () => void;
  onOpenQuota: () => void;
}) {
  const { usage, budget, alerts } = account;
  // B2 降级提醒：连续拦截/降级达到阈值时出动作条（默认 N=5，可配置常量）
  const hasBudgetAlert =
    alerts.exhaustedToday > 0 || alerts.degradedToday >= DEGRADED_ALERT_THRESHOLD;
  const hasAlert = hasBudgetAlert || budget.degraded;
  const accountLabel = account.emailFingerprint
    ? `${account.emailFingerprint.slice(0, 20)}…`
    : account.userId.slice(0, 16);

  const isActive = account.bindingStatus === "ACTIVE" && account.userStatus === "ACTIVE";
  // binding REVOKED + User DISABLED = 治理性暂停（可恢复）；仅 REVOKED = 普通撤销
  const isSuspended = account.bindingStatus !== "ACTIVE" && account.userStatus === "DISABLED";

  const [suspendOpen, setSuspendOpen] = useState(false);
  const [resumeOpen, setResumeOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [acting, setActing] = useState(false);

  async function handleSuspend() {
    setActing(true);
    try {
      const res = await fetchWithWorkspace(
        `/api/governance/invite-campaigns/${campaignId}/accounts/${account.bindingId}/suspend`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ reason: reason.trim() || undefined, confirm: true }),
        },
      );
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        throw new Error(json?.message || `请求失败 (${res.status})`);
      }
      toast.success("账户已暂停", {
        description: `绑定已撤销、账户已禁用，进行中的任务已取消（run ${json.cancelledRunCount ?? 0} 个）`,
      });
      setSuspendOpen(false);
      setReason("");
      onMutated();
    } catch (e) {
      toast.error("账户暂停失败", { description: (e as Error).message });
    } finally {
      setActing(false);
    }
  }

  async function handleResume() {
    setActing(true);
    try {
      const res = await fetchWithWorkspace(
        `/api/governance/invite-campaigns/${campaignId}/accounts/${account.bindingId}/resume`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ reason: reason.trim() || undefined }),
        },
      );
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        throw new Error(json?.message || `请求失败 (${res.status})`);
      }
      toast.success("账户已恢复", {
        description: `绑定与账户已重新激活，调度已恢复（${json.restoredScheduleCount ?? 0} 个）`,
      });
      setResumeOpen(false);
      setReason("");
      onMutated();
    } catch (e) {
      toast.error("账户恢复失败", { description: (e as Error).message });
    } finally {
      setActing(false);
    }
  }

  return (
    <Card className={hasAlert ? "border-destructive/30" : undefined}>
      <CardHeader className="pb-3">
        <div className="flex flex-wrap items-center gap-2">
          <CardTitle className="text-sm font-medium font-mono">{accountLabel}</CardTitle>
          <Badge
            variant="outline"
            className={
              isActive
                ? "bg-success/10 text-success"
                : isSuspended
                  ? "bg-destructive/10 text-destructive"
                  : "bg-muted text-muted-foreground"
            }
          >
            {isActive ? "使用中" : isSuspended ? "已暂停" : "已撤销"}
          </Badge>
          {budget.degraded && (
            <Badge variant="outline" className="bg-destructive/10 text-destructive gap-1">
              <AlertTriangle className="size-3" />
              预算降级中
            </Badge>
          )}
          {alerts.exhaustedToday > 0 && (
            <Badge variant="outline" className="bg-destructive/10 text-destructive">
              今日拦截 {alerts.exhaustedToday} 次
            </Badge>
          )}
          {alerts.degradedToday > 0 && (
            <Badge variant="outline" className="bg-warning/10 text-warning">
              今日降级 {alerts.degradedToday} 次
            </Badge>
          )}
        </div>
        <CardDescription>
          绑定于 {new Date(account.boundAt).toLocaleDateString("zh-CN")}
          {usage.lastUsedAt
            ? ` · 最近调用 ${new Date(usage.lastUsedAt).toLocaleString("zh-CN")}`
            : " · 从未调用"}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {/* B2 降级提醒动作条：预算耗尽 / 连续 N 次被拦截 → 暂停 / 加额度 / 忽略 */}
        {hasBudgetAlert && (
          <div className="flex flex-wrap items-center gap-2 rounded border border-warning/20 bg-warning/10 p-3 text-xs">
            <AlertTriangle className="size-3.5 shrink-0 text-warning" />
            <span className="flex-1 text-warning">
              {alerts.exhaustedToday > 0
                ? `该账户今日已被预算拦截 ${alerts.exhaustedToday} 次，任务持续失败`
                : `该账户今日连续 ${alerts.degradedToday} 次被降级拦截，可能持续触发`}
            </span>
            <Button
              variant="outline"
              size="sm"
              className="h-7 px-2 text-xs gap-1"
              onClick={() => setSuspendOpen(true)}
              disabled={!isActive}
              title={isActive ? "暂停该账户（高风险，需二次确认）" : "账户非活跃状态，无法暂停"}
            >
              <PauseCircle className="size-3" />
              暂停
            </Button>
            <Button
              variant="outline"
              size="sm"
              className="h-7 px-2 text-xs gap-1"
              onClick={onOpenQuota}
              title="调整该邀约的预算配额"
            >
              <Gauge className="size-3" />
              加额度
            </Button>
            <Button
              variant="ghost"
              size="sm"
              className="h-7 px-2 text-xs"
              onClick={() => onMutated()}
              title="忽略本次提醒（刷新后如指标恢复将不再显示）"
            >
              忽略
            </Button>
          </div>
        )}

        {/* token 去向：按模型 */}
        {usage.totalByModel.length === 0 ? (
          <div className="text-sm text-muted-foreground">暂无模型调用记录</div>
        ) : (
          <div className="space-y-1">
            {usage.totalByModel.slice(0, 8).map((m) => (
              <div
                key={`${m.provider}:${m.model}`}
                className="flex items-center justify-between rounded bg-muted/40 px-3 py-1.5 text-xs"
              >
                <div className="flex items-center gap-2">
                  <Zap className="size-3 text-muted-foreground" />
                  <span className="font-mono">{m.model}</span>
                </div>
                <div className="flex items-center gap-3 text-muted-foreground">
                  <span>{m.calls} 次</span>
                  <span className="font-mono">
                    {m.totalTokens.toLocaleString()} tok
                  </span>
                  <span>{m.creditsUsed} 积分</span>
                </div>
              </div>
            ))}
            <div className="flex items-center justify-between px-3 pt-1 text-xs text-muted-foreground">
              <span>今日 {usage.todayTotals.calls} 次 / {usage.todayTotals.totalTokens.toLocaleString()} tok</span>
              <span>累计 {usage.totalTotals.totalTokens.toLocaleString()} tok / {usage.totalTotals.creditsUsed} 积分</span>
            </div>
          </div>
        )}

        {/* 预算快照（ws 级口径，与预算用量 Tab 一致） */}
        {budget.quota && budget.used && budget.remaining && (
          <div className="grid grid-cols-3 gap-2 text-xs">
            <div className="rounded bg-muted/40 px-2 py-1.5">
              <div className="text-muted-foreground">任务</div>
              <div className="font-mono">{budget.used.task} / {budget.quota.task}</div>
            </div>
            <div className="rounded bg-muted/40 px-2 py-1.5">
              <div className="text-muted-foreground">模型调用</div>
              <div className="font-mono">{budget.used.realLlmCall} / {budget.quota.realLlmCall}</div>
            </div>
            <div className="rounded bg-muted/40 px-2 py-1.5">
              <div className="text-muted-foreground">连接器</div>
              <div className="font-mono">{budget.used.connectorCall} / {budget.quota.connectorCall}</div>
            </div>
          </div>
        )}
      </CardContent>
      <CardFooter className="gap-2 justify-end border-t border-border/40">
        {isActive && (
          <Button
            variant="outline"
            size="sm"
            className="h-7 gap-1 text-xs text-destructive hover:text-destructive"
            onClick={() => setSuspendOpen(true)}
          >
            <PauseCircle className="size-3" />
            暂停使用
          </Button>
        )}
        {isSuspended && (
          <Button
            variant="outline"
            size="sm"
            className="h-7 gap-1 text-xs"
            onClick={() => setResumeOpen(true)}
          >
            <PlayCircle className="size-3" />
            恢复使用
          </Button>
        )}
        {!isActive && !isSuspended && (
          <span className="text-xs text-muted-foreground">已撤销的绑定仅存档，可通过恢复通道处理</span>
        )}
      </CardFooter>

      {/* 暂停二次确认弹窗（高风险：禁用账户 + 停调度 + 取消进行中 run） */}
      <Dialog open={suspendOpen} onOpenChange={(open) => !acting && setSuspendOpen(open)}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <AlertTriangle className="size-4 text-destructive" />
              确认暂停该账户？
            </DialogTitle>
            <DialogDescription>
              即将暂停账户 <span className="font-mono">{accountLabel}</span> 在本邀约下的全部能力。
            </DialogDescription>
          </DialogHeader>
          <div className="rounded border border-destructive/20 bg-destructive/10 p-3 text-xs text-destructive space-y-1.5">
            <div className="flex items-start gap-1.5">
              <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
              <span>账户将被禁用并强制登出，绑定立即失效。</span>
            </div>
            <div className="flex items-start gap-1.5">
              <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
              <span>该账户工作区内的定时调度将全部置停，进行中的任务会被取消。</span>
            </div>
            <div className="flex items-start gap-1.5">
              <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
              <span>此为全局管理员高风险操作，将记入审计日志。</span>
            </div>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor={`suspend-reason-${account.bindingId}`} className="text-xs">
              暂停原因（可选，计入审计）
            </Label>
            <Textarea
              id={`suspend-reason-${account.bindingId}`}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="例如：预算连续耗尽，疑似异常调用"
              rows={2}
              maxLength={500}
              disabled={acting}
            />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setSuspendOpen(false)} disabled={acting}>
              取消
            </Button>
            <Button variant="destructive" onClick={handleSuspend} disabled={acting}>
              {acting ? <Loader2 className="mr-1 size-4 animate-spin" /> : <PauseCircle className="mr-1 size-4" />}
              确认暂停
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 恢复确认弹窗（低风险；需邮箱指纹一致，令牌被改绑时将拒绝） */}
      <Dialog open={resumeOpen} onOpenChange={(open) => !acting && setResumeOpen(open)}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <PlayCircle className="size-4 text-success" />
              恢复该账户？
            </DialogTitle>
            <DialogDescription>
              账户 <span className="font-mono">{accountLabel}</span> 将重新激活并回到本邀约。
            </DialogDescription>
          </DialogHeader>
          <div className="rounded border border-border/40 bg-muted/30 p-3 text-xs text-muted-foreground space-y-1.5">
            <div>绑定将恢复为「使用中」，账户重新启用，置停的调度将一并恢复。</div>
            <div>若绑定令牌已被改绑至其他邮箱，恢复将被拒绝并提示不一致。</div>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor={`resume-reason-${account.bindingId}`} className="text-xs">
              恢复原因（可选，计入审计）
            </Label>
            <Textarea
              id={`resume-reason-${account.bindingId}`}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="例如：预算已调增，恢复测试"
              rows={2}
              maxLength={500}
              disabled={acting}
            />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setResumeOpen(false)} disabled={acting}>
              取消
            </Button>
            <Button onClick={handleResume} disabled={acting}>
              {acting ? <Loader2 className="mr-1 size-4 animate-spin" /> : <PlayCircle className="mr-1 size-4" />}
              确认恢复
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}

// ─── 使用轨迹 Tab（2026-10-25）：使用时间 + 调用工具 + token 耗量 ─────────
// 数据源全部真实落库：ModelUsageRecord（每次真实 LLM 调用）+ AuditLog
// 执行类动作（connector.execute / model.route / task.dispatch）。
// 仅管理员可见：页面级全局管理员重定向 + API requireGlobalAdmin。

interface UsageTrailItem {
  id: string;
  time: string;
  userId: string | null;
  maskedEmail: string | null;
  kind: "llm" | "tool";
  model?: string;
  toolAction?: string;
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
  credits?: number;
  latencyMs?: number | null;
  description?: string | null;
}

interface UsageTrailResponse {
  success: boolean;
  windowDays: number;
  bindings: Array<{
    bindingId: string;
    userId: string | null;
    maskedEmail: string | null;
    bindingStatus: string;
    workspaceId: string;
    boundAt: string;
  }>;
  timeline: UsageTrailItem[];
  summary: {
    totalTokens: number;
    llmCalls: number;
    toolCalls: number;
    creditsUsed: number;
    lastActiveAt: string | null;
    byModel: Array<{ model: string; calls: number; totalTokens: number }>;
    byUser: Array<{
      userId: string;
      maskedEmail: string;
      bindingStatus: string;
      llmCalls: number;
      toolCalls: number;
      totalTokens: number;
      creditsUsed: number;
      lastActiveAt: string | null;
    }>;
  };
}

const TRAIL_WINDOW_OPTIONS = [
  { days: 7, label: "近 7 天" },
  { days: 30, label: "近 30 天" },
  { days: 90, label: "近 90 天" },
];

function UsageTrailTab({ campaignId }: { campaignId: string }) {
  const [days, setDays] = useState(30);
  const { data, isLoading, isError, refetch, isFetching } = useQuery<UsageTrailResponse>({
    queryKey: ["invite-campaign", campaignId, "usage-trail", days],
    queryFn: async () => {
      const res = await fetch(
        `/api/governance/invite-campaigns/${campaignId}/usage-trail?days=${days}&limit=300`,
      );
      if (!res.ok) throw new Error("加载使用轨迹失败");
      return res.json();
    },
    enabled: !!campaignId,
  });

  if (isLoading) {
    return (
      <div className="flex items-center justify-center py-12">
        <Loader2 className="size-6 animate-spin text-muted-foreground" />
      </div>
    );
  }

  const summary = data?.summary;
  const timeline = data?.timeline ?? [];
  const bindings = data?.bindings ?? [];

  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <CardTitle className="text-base">用户使用轨迹</CardTitle>
            <CardDescription>
              受邀用户的真实使用时间、工具调用与 token 耗量（ModelUsageRecord + 执行类审计，仅管理员可见）
            </CardDescription>
          </div>
          <div className="flex items-center gap-2">
            {TRAIL_WINDOW_OPTIONS.map((opt) => (
              <Button
                key={opt.days}
                variant={days === opt.days ? "default" : "outline"}
                size="sm"
                className="h-8 text-xs"
                onClick={() => setDays(opt.days)}
              >
                {opt.label}
              </Button>
            ))}
            <Button
              variant="ghost"
              size="sm"
              className="h-8 gap-1 text-xs"
              onClick={() => refetch()}
              disabled={isFetching}
            >
              <RefreshCw className={`size-3 ${isFetching ? "animate-spin" : ""}`} />
              刷新
            </Button>
          </div>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        {isError && (
          <div className="rounded border border-destructive/20 bg-destructive/5 px-3 py-2 text-xs text-destructive">
            使用轨迹加载失败，请刷新重试。
          </div>
        )}

        {/* 汇总卡片 */}
        {summary && (
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            <TrailSummaryCard label="token 总耗量" value={summary.totalTokens.toLocaleString()} />
            <TrailSummaryCard label="LLM 调用" value={`${summary.llmCalls} 次`} />
            <TrailSummaryCard label="工具调用" value={`${summary.toolCalls} 次`} />
            <TrailSummaryCard
              label="最近活跃"
              value={
                summary.lastActiveAt
                  ? new Date(summary.lastActiveAt).toLocaleString("zh-CN", { hour12: false })
                  : "—"
              }
            />
          </div>
        )}

        {/* 按模型分布 */}
        {summary && summary.byModel.length > 0 && (
          <div className="flex flex-wrap gap-2">
            {summary.byModel.slice(0, 8).map((m) => (
              <Badge key={m.model} variant="outline" className="font-mono text-[11px]">
                {m.model} · {m.totalTokens.toLocaleString()} tok / {m.calls} 次
              </Badge>
            ))}
          </div>
        )}

        {/* 按用户汇总 */}
        {summary && summary.byUser.length > 0 && (
          <div className="border border-border rounded-lg overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-border text-muted-foreground">
                  <th className="px-3 py-2 text-left font-medium">用户</th>
                  <th className="px-3 py-2 text-left font-medium">绑定状态</th>
                  <th className="px-3 py-2 text-right font-medium">LLM 调用</th>
                  <th className="px-3 py-2 text-right font-medium">工具调用</th>
                  <th className="px-3 py-2 text-right font-medium">token</th>
                  <th className="px-3 py-2 text-right font-medium">积分</th>
                  <th className="px-3 py-2 text-left font-medium">最近活跃</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/60">
                {summary.byUser.map((u) => (
                  <tr key={u.userId} className="hover:bg-accent/30">
                    <td className="px-3 py-2 font-mono">{u.maskedEmail}</td>
                    <td className="px-3 py-2">
                      <Badge variant={u.bindingStatus === "ACTIVE" ? "default" : "destructive"}>
                        {u.bindingStatus === "ACTIVE" ? "活跃" : "已暂停"}
                      </Badge>
                    </td>
                    <td className="px-3 py-2 text-right">{u.llmCalls}</td>
                    <td className="px-3 py-2 text-right">{u.toolCalls}</td>
                    <td className="px-3 py-2 text-right font-mono">{u.totalTokens.toLocaleString()}</td>
                    <td className="px-3 py-2 text-right font-mono">{u.creditsUsed}</td>
                    <td className="px-3 py-2 text-muted-foreground">
                      {u.lastActiveAt ? new Date(u.lastActiveAt).toLocaleString("zh-CN", { hour12: false }) : "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {/* 明细时间线 */}
        {bindings.length === 0 ? (
          <div className="text-sm text-muted-foreground">
            暂无可归因的受邀用户 —— 该活动下没有账户绑定（历史活动需先「延期一周并重新开启」以补建绑定，之后的用量才会纳入轨迹）。
          </div>
        ) : timeline.length === 0 ? (
          <div className="text-sm text-muted-foreground">
            该时间窗口内暂无使用记录（受邀用户在此活动下尚未产生模型调用或工具执行）。
          </div>
        ) : (
          <div className="border border-border rounded-lg overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-border text-muted-foreground">
                  <th className="px-3 py-2 text-left font-medium">使用时间</th>
                  <th className="px-3 py-2 text-left font-medium">用户</th>
                  <th className="px-3 py-2 text-left font-medium">类型</th>
                  <th className="px-3 py-2 text-left font-medium">模型 / 工具</th>
                  <th className="px-3 py-2 text-right font-medium">输入 tok</th>
                  <th className="px-3 py-2 text-right font-medium">输出 tok</th>
                  <th className="px-3 py-2 text-right font-medium">积分</th>
                  <th className="px-3 py-2 text-right font-medium">耗时</th>
                  <th className="px-3 py-2 text-left font-medium">说明</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/60">
                {timeline.map((item) => (
                  <tr key={`${item.kind}-${item.id}`} className="hover:bg-accent/30">
                    <td className="px-3 py-2 font-mono whitespace-nowrap">
                      {new Date(item.time).toLocaleString("zh-CN", { hour12: false })}
                    </td>
                    <td className="px-3 py-2 font-mono">{item.maskedEmail ?? item.userId?.slice(0, 12) ?? "—"}</td>
                    <td className="px-3 py-2">
                      <Badge
                        variant="outline"
                        className={item.kind === "llm" ? "bg-info/10 text-info" : "bg-warning/10 text-warning"}
                      >
                        {item.kind === "llm" ? "模型调用" : "工具调用"}
                      </Badge>
                    </td>
                    <td className="px-3 py-2 font-mono">{item.kind === "llm" ? item.model : item.toolAction}</td>
                    <td className="px-3 py-2 text-right font-mono">
                      {item.kind === "llm" ? (item.inputTokens ?? 0).toLocaleString() : "—"}
                    </td>
                    <td className="px-3 py-2 text-right font-mono">
                      {item.kind === "llm" ? (item.outputTokens ?? 0).toLocaleString() : "—"}
                    </td>
                    <td className="px-3 py-2 text-right font-mono">
                      {item.kind === "llm" ? (item.credits ?? 0) : "—"}
                    </td>
                    <td className="px-3 py-2 text-right font-mono">
                      {item.kind === "llm" && item.latencyMs != null ? `${(item.latencyMs / 1000).toFixed(1)}s` : "—"}
                    </td>
                    <td className="px-3 py-2 text-muted-foreground max-w-[240px] truncate" title={item.description ?? undefined}>
                      {item.description ?? "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function TrailSummaryCard({ label, value }: { label: string; value: string }) {
  return (
    <div className="border border-border rounded-lg bg-card p-3">
      <p className="text-muted-foreground text-[11px]">{label}</p>
      <p className="text-foreground text-lg font-semibold mt-0.5 truncate">{value}</p>
    </div>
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
          <AlertTriangle className="mx-auto mb-3 size-8 text-warning" />
          预算策略用量数据不可用
        </CardContent>
      </Card>
    );
  }

  const { policy, usage, remaining, degraded } = data;

  return (
    <div className="space-y-4">
      {degraded && (
        <div className="rounded border border-destructive/20 bg-destructive/5 p-3 text-sm text-destructive">
          <AlertTriangle className="mr-2 inline size-4" />
          预算降级中：至少一项配额已耗尽，新请求将被拦截。
        </div>
      )}

      <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
        <BudgetQuotaCard
          icon={Package}
          label="任务配额"
          quota={policy.dailyTaskQuota}
          used={usage.taskCount}
          remaining={remaining.task}
        />
        <BudgetQuotaCard
          icon={Zap}
          label="大模型调用配额"
          quota={policy.dailyRealLlmCallQuota}
          used={usage.realLlmCallCount}
          remaining={remaining.realLlmCall}
        />
        <BudgetQuotaCard
          icon={Cpu}
          label="连接器调用配额"
          quota={policy.connectorCallQuota}
          used={usage.connectorCallCount}
          remaining={remaining.connectorCall}
        />
      </div>

      {/* 大模型节点白名单 */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base">大模型节点白名单</CardTitle>
          <CardDescription>
            仅白名单内的节点类型允许调用真实大模型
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

      {/* 策略信息 */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base">策略信息</CardTitle>
        </CardHeader>
        <CardContent className="space-y-2">
          <Row k="策略编号" v={policy.policyId} mono />
          <Row
            k="默认策略"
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
            className={`h-full ${exhausted ? "bg-destructive" : percent > 80 ? "bg-warning" : "bg-success"}`}
            style={{ width: `${percent}%` }}
          />
        </div>
        <div className="mt-1 text-xs text-muted-foreground">
          剩余 {remaining}
          {exhausted && (
            <span className="ml-1 text-destructive">（已耗尽）</span>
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
  const toneClasses: Record<string, string> = {
    zinc: "text-muted-foreground",
    blue: "text-info",
    emerald: "text-success",
    rose: "text-destructive",
  };
  return (
    <div className="rounded border border-border/40 bg-muted/30 px-3 py-2">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className={`text-lg font-semibold ${tone ? (toneClasses[tone] ?? "") : ""}`}>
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

// ─── 操作弹窗 ─────────────────────────────────────────────

function ExtendDialog({
  open,
  onOpenChange,
  campaignId,
  currentExpiresAt,
  mode,
  onDone,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  campaignId: string;
  currentExpiresAt: string;
  /** extend = ACTIVE 纯延期；reopen = EXPIRED/CLOSED 重开（联动恢复使用权） */
  mode: "extend" | "reopen";
  onDone: () => void;
}) {
  const isReopen = mode === "reopen";
  const [extendDays, setExtendDays] = useState("7");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // 预览基准：ACTIVE 以现过期时间为基准；重开（原过期时间已过去）以当前时间为基准
  const previewBase = new Date(currentExpiresAt) > new Date() ? new Date(currentExpiresAt) : new Date();
  const newExpiry = previewBase;
  newExpiry.setDate(newExpiry.getDate() + parseInt(extendDays || "0", 10));

  async function handleSubmit() {
    setSubmitting(true);
    setError(null);
    try {
      const res = await fetchWithWorkspace(`/api/governance/invite-campaigns/${campaignId}/extend`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          extendDays: parseInt(extendDays || "0", 10),
          // 重开为高风险动作（恢复受邀用户使用权）必须显式确认；
          // 纯延期在 L3 工作区同样需要
          confirm: true,
        }),
      });
      if (!res.ok) {
        const j = await res.json();
        throw new Error(j.message || "延长有效期失败");
      }
      const json = await res.json();
      if (isReopen) {
        toast.success(
          `邀约已重新开启，延期至 ${new Date(json.newExpiresAt).toLocaleDateString("zh-CN")}`,
          {
            description: `已恢复绑定 ${json.resumedBindings ?? 0} 个，为历史兑换用户补建绑定 ${json.provisionedBindings ?? 0} 个`,
          },
        );
      } else {
        toast.success(`有效期已延长至 ${new Date(json.newExpiresAt).toLocaleDateString("zh-CN")}`);
      }
      onDone();
      onOpenChange(false);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle>{isReopen ? "延期一周并重新开启" : "延长有效期"}</DialogTitle>
          <DialogDescription>
            {isReopen
              ? `该邀约已${currentExpiresAt < new Date().toISOString() ? "过期" : "关闭"}。重新开启将恢复受邀用户的使用权（联动批量 resume + 历史用户补建绑定），单次最多延期 7 天，到期后由系统自动关闭以节约 token 成本。`
              : "当前过期：" + new Date(currentExpiresAt).toLocaleDateString("zh-CN")}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4 py-2">
          <div>
            <Label className="mb-1 block">延长天数（最多 7 天）</Label>
            <Input
              type="number"
              value={extendDays}
              onChange={(e) => setExtendDays(e.target.value)}
              min="1"
              max="7"
            />
          </div>
          <p className="text-xs text-muted-foreground">
            新过期时间：{newExpiry.toLocaleDateString("zh-CN")}（到期后系统自动关闭）
          </p>
          {error && (
            <div className="rounded border border-destructive/20 bg-destructive/5 p-3 text-sm text-destructive">
              <AlertTriangle className="mr-2 inline size-4" />
              {error}
            </div>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={submitting}>
            取消
          </Button>
          <Button onClick={handleSubmit} disabled={submitting}>
            {submitting ? <Loader2 className="mr-2 size-4 animate-spin" /> : null}
            确认延长
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function QuotaDialog({
  open,
  onOpenChange,
  campaignId,
  budgetPolicyId,
  onDone,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  campaignId: string;
  budgetPolicyId: string;
  onDone: () => void;
}) {
  const [dailyTaskQuota, setDailyTaskQuota] = useState("100");
  const [dailyLlmQuota, setDailyLlmQuota] = useState("50");
  const [connectorQuota, setConnectorQuota] = useState("200");
  const [quotaInitialized, setQuotaInitialized] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // 加载当前策略数据初始化
  const { data: policyData } = useQuery<{
    policy: { dailyTaskQuota: number; dailyRealLlmCallQuota: number; connectorCallQuota: number };
  }>({
    queryKey: ["budget-usage", budgetPolicyId],
    queryFn: async () => {
      const res = await fetchWithWorkspace(`/api/governance/budget-policies/${budgetPolicyId}/usage`);
      if (!res.ok) throw new Error("加载策略失败");
      return res.json();
    },
    enabled: open,
  });

  // 弹窗打开 + 数据加载后初始化默认值（仅一次）；关闭后重置标记
  if (open && policyData && !quotaInitialized) {
    setDailyTaskQuota(String(policyData.policy.dailyTaskQuota));
    setDailyLlmQuota(String(policyData.policy.dailyRealLlmCallQuota));
    setConnectorQuota(String(policyData.policy.connectorCallQuota));
    setQuotaInitialized(true);
  }
  if (!open && quotaInitialized) {
    setQuotaInitialized(false);
  }

  async function handleSubmit() {
    setSubmitting(true);
    setError(null);
    try {
      const res = await fetchWithWorkspace("/api/governance/budget-policies", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          dailyTaskQuota: parseInt(dailyTaskQuota, 10),
          dailyRealLlmCallQuota: parseInt(dailyLlmQuota, 10),
          connectorCallQuota: parseInt(connectorQuota, 10),
          llmNodeWhitelist: ["llm_summarize", "llm_classify", "llm_generate"],
          isDefault: true,
          // P0 修复：携带 campaignId → 服务端在该邀约所在 workspace 建新策略并原子重绑
          campaignId,
        }),
      });
      if (!res.ok) {
        const j = await res.json();
        throw new Error(j.message || "调整配额失败");
      }
      onDone();
      onOpenChange(false);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle>调整预算配额</DialogTitle>
          <DialogDescription>
            修改后将为该邀约所在工作空间创建新的预算策略并重新绑定本邀约（旧策略保留供审计追溯），
            生效对象为该邀约下的全部账户。
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4 py-2">
          <div>
            <Label className="mb-1 block">每日任务配额</Label>
            <Input
              type="number"
              value={dailyTaskQuota}
              onChange={(e) => setDailyTaskQuota(e.target.value)}
              min="0"
            />
          </div>
          <div>
            <Label className="mb-1 block">每日大模型调用配额</Label>
            <Input
              type="number"
              value={dailyLlmQuota}
              onChange={(e) => setDailyLlmQuota(e.target.value)}
              min="0"
            />
          </div>
          <div>
            <Label className="mb-1 block">每日连接器调用配额</Label>
            <Input
              type="number"
              value={connectorQuota}
              onChange={(e) => setConnectorQuota(e.target.value)}
              min="0"
            />
          </div>
          {error && (
            <div className="rounded border border-destructive/20 bg-destructive/5 p-3 text-sm text-destructive">
              <AlertTriangle className="mr-2 inline size-4" />
              {error}
            </div>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={submitting}>
            取消
          </Button>
          <Button onClick={handleSubmit} disabled={submitting}>
            {submitting ? <Loader2 className="mr-2 size-4 animate-spin" /> : null}
            确认调整
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

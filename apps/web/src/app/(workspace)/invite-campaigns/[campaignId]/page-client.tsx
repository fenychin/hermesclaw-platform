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

import { useState, useEffect } from "react";
import Link from "next/link";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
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
  FileText,
  RefreshCw,
  Eye,
  Lock,
  Database,
  Zap,
  Cpu,
  ExternalLink,
  ArrowLeft,
  Trash2,
  CalendarPlus,
  Gauge,
  KeyRound,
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

// ─── 常量 ──────────────────────────────────────────────────────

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
  low: { label: "低风险", cls: "bg-emerald-100 text-emerald-700" },
  medium: { label: "中风险", cls: "bg-amber-100 text-amber-700" },
  high: { label: "高风险", cls: "bg-orange-100 text-orange-700" },
  critical: { label: "严重风险", cls: "bg-rose-100 text-rose-700" },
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
      const res = await fetchWithWorkspace("/api/governance/invite-campaigns");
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
    if (!confirm("确定要关闭此邀约吗？所有未兑换的凭证将被撤销，未发送的邮件将被取消。此操作不可恢复。")) return;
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
              {campaign.status === "ACTIVE" && (
                <>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => setExtendOpen(true)}
                    className="bg-card border-border h-9 text-xs flex items-center gap-1.5"
                  >
                    <CalendarPlus className="size-3.5" />
                    延长有效期
                  </Button>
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
              {(campaign.status === "ACTIVE" || campaign.status === "PENDING_APPROVAL") && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={handleRevoke}
                  disabled={revoking}
                  className="bg-card border-border h-9 text-xs flex items-center gap-1.5 text-rose-500 hover:text-rose-600"
                >
                  <Trash2 className="size-3.5" />
                  {revoking ? "关闭中…" : "关闭邀约"}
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

          <TabsContent value="audit" className="space-y-4 mt-4">
            <AuditTab campaignId={campaignId} />
          </TabsContent>
        </Tabs>

        {/* 延长有效期弹窗 */}
        <ExtendDialog
          open={extendOpen}
          onOpenChange={setExtendOpen}
          campaignId={campaignId}
          currentExpiresAt={campaign.expiresAt}
          onDone={() => refetchDetail()}
        />

        {/* 调整预算配额弹窗 */}
        <QuotaDialog
          open={quotaOpen}
          onOpenChange={setQuotaOpen}
          budgetPolicyId={campaign.budgetPolicyId}
          onDone={() => refetchDetail()}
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

  const isExpired = new Date(token.expiresAt).getTime() <= Date.now();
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
        <span className={isExpired ? "text-rose-500" : ""}>{expiredLabel}</span>
        {isRedeemed && token.redeemedAt && (
          <span className="text-emerald-600 dark:text-emerald-400">
            已激活：{new Date(token.redeemedAt).toLocaleString("zh-CN")}
          </span>
        )}
        {isIssued && (
          <span className="text-amber-600 dark:text-amber-400">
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
              <AlertTriangle className="size-4 text-amber-500" />
              确认发送密码重置邮件？
            </DialogTitle>
            <DialogDescription>
              即将向账号 <span className="font-medium text-foreground">{token.email}</span> 的邮箱发送一封密码重置邮件。
            </DialogDescription>
          </DialogHeader>
          <div className="rounded border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800 space-y-1.5">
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
              className="bg-amber-600 hover:bg-amber-700 text-white"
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
                        <CheckCircle2 className="size-4 text-emerald-600" />
                      ) : (
                        <XCircle className="size-4 text-rose-600" />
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
                      <span className={`rounded px-2 py-0.5 ${RISK_LABEL[s.riskLevel]?.cls ?? "bg-zinc-100"}`}>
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
                        <span className={`rounded px-2 py-0.5 text-xs ${EMAIL_STATUS_CLS[d.status] ?? "bg-zinc-100"}`}>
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
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">审计追溯</CardTitle>
        <CardDescription>
          该邀约的所有治理动作记录
        </CardDescription>
      </CardHeader>
      <CardContent>
        <div className="text-sm text-muted-foreground">
          <Lock className="mr-1 inline size-3" />
          完整审计面板由独立审计中心提供：
          <Link
            href="/settings"
            className="ml-1 text-blue-600 hover:underline inline-flex items-center gap-1"
          >
            打开审计中心
            <ExternalLink className="size-3" />
          </Link>
          <div className="mt-2 font-mono text-xs">
            筛选条件: 动作 ⊃ 邀约·{campaignId.slice(0, 8)}*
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
          预算策略用量数据不可用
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
  const toneClasses: Record<string, string> = {
    zinc: "text-zinc-600",
    blue: "text-blue-600",
    emerald: "text-emerald-600",
    rose: "text-rose-600",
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
  onDone,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  campaignId: string;
  currentExpiresAt: string;
  onDone: () => void;
}) {
  const [extendDays, setExtendDays] = useState("30");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const newExpiry = new Date(currentExpiresAt);
  newExpiry.setDate(newExpiry.getDate() + parseInt(extendDays || "0", 10));

  async function handleSubmit() {
    setSubmitting(true);
    setError(null);
    try {
      const res = await fetchWithWorkspace(`/api/governance/invite-campaigns/${campaignId}/extend`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ extendDays: parseInt(extendDays || "0", 10) }),
      });
      if (!res.ok) {
        const j = await res.json();
        throw new Error(j.message || "延长有效期失败");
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
          <DialogTitle>延长有效期</DialogTitle>
          <DialogDescription>
            当前过期：{new Date(currentExpiresAt).toLocaleDateString("zh-CN")}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4 py-2">
          <div>
            <Label className="mb-1 block">延长天数</Label>
            <Input
              type="number"
              value={extendDays}
              onChange={(e) => setExtendDays(e.target.value)}
              min="1"
              max="365"
            />
          </div>
          <p className="text-xs text-muted-foreground">
            新过期时间：{newExpiry.toLocaleDateString("zh-CN")}
          </p>
          {error && (
            <div className="rounded border border-rose-200 bg-rose-50 p-3 text-sm text-rose-700">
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
  budgetPolicyId,
  onDone,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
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

  // 弹窗打开 + 数据加载后初始化默认值（仅一次）
  useEffect(() => {
    if (open && policyData && !quotaInitialized) {
      setDailyTaskQuota(String(policyData.policy.dailyTaskQuota));
      setDailyLlmQuota(String(policyData.policy.dailyRealLlmCallQuota));
      setConnectorQuota(String(policyData.policy.connectorCallQuota));
      setQuotaInitialized(true);
    }
    if (!open) {
      setQuotaInitialized(false);
    }
  }, [open, policyData, quotaInitialized]);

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
            修改后将创建新的预算策略并设为默认，旧策略保留供审计追溯。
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
            <div className="rounded border border-rose-200 bg-rose-50 p-3 text-sm text-rose-700">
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

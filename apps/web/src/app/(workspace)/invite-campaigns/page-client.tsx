"use client";

/**
 * Invite Campaigns 列表客户端（Stage 1 P1）
 *
 * 显示所有 InviteCampaign 列表，含 scenario 解析状态、邮件投递指标、
 * Onboarding 进度。
 *
 * 数据源：
 *   - GET /api/governance/invite-campaigns（列表）
 *   - GET /api/governance/invite-campaigns/[campaignId]/scenarios
 *   - GET /api/governance/invite-campaigns/[campaignId]/email-deliveries
 */

import { useState } from "react";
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
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Mail,
  Users,
  Activity,
  Filter,
  RefreshCw,
  ChevronRight,
  CheckCircle2,
  AlertCircle,
  XCircle,
  Loader2,
  Eye,
  Send,
  Plus,
  Copy,
  Check,
  ExternalLink,
} from "lucide-react";

interface CampaignSummary {
  campaignId: string;
  workspaceId: string;
  name: string;
  status: "DRAFT" | "PENDING_APPROVAL" | "ACTIVE" | "REJECTED" | "EXPIRED" | "CLOSED";
  targetScenarioIds: string[];
  budgetPolicyId: string;
  expiresAt: string;
  createdAt: string;
  approvedAt: string | null;
  closedAt: string | null;
  closedReason: string | null;
  tokens: Array<{
    tokenId: string;
    emailFingerprint: string;
    status: string;
    expiresAt: string;
    redeemedAt: string | null;
  }>;
}

interface CampaignListResponse {
  success: boolean;
  campaigns: CampaignSummary[];
}

interface EmailDeliverySummary {
  total: number;
  pending: number;
  dispatching: number;
  dispatched: number;
  completed: number;
  failed: number;
  lastDispatchedAt: string | null;
}

interface ScenarioStatus {
  scenarioRef: string;
  resolved: boolean;
  displayName: string | null;
  errors: string[];
}

const statusVariants: Record<string, "default" | "secondary" | "destructive" | "outline"> = {
  DRAFT: "outline",
  PENDING_APPROVAL: "secondary",
  ACTIVE: "default",
  REJECTED: "destructive",
  EXPIRED: "outline",
  CLOSED: "outline",
};

const statusIcons: Record<string, React.ElementType> = {
  ACTIVE: CheckCircle2,
  PENDING_APPROVAL: Loader2,
  REJECTED: XCircle,
  EXPIRED: AlertCircle,
  CLOSED: AlertCircle,
  DRAFT: AlertCircle,
};

export default function InviteCampaignsClient() {
  const [filter, setFilter] = useState<string>("ALL");
  const [refreshing, setRefreshing] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const queryClient = useQueryClient();

  const {
    data: listData,
    isLoading,
    refetch,
  } = useQuery<CampaignListResponse>({
    queryKey: ["invite-campaigns", "list"],
    queryFn: async () => {
      const res = await fetch("/api/governance/invite-campaigns");
      if (!res.ok) throw new Error("加载 Campaign 列表失败");
      return res.json();
    },
  });

  const campaigns = listData?.campaigns ?? [];
  const filtered =
    filter === "ALL" ? campaigns : campaigns.filter((c) => c.status === filter);

  async function handleRefresh() {
    setRefreshing(true);
    await refetch();
    setRefreshing(false);
  }

  function handleCreated() {
    setCreateOpen(false);
    queryClient.invalidateQueries({ queryKey: ["invite-campaigns", "list"] });
  }

  return (
    <div className="flex h-full flex-col gap-6 p-6">
      {/* 顶部 Header */}
      <div className="flex items-start justify-between">
        <div>
          <h1 className="text-2xl font-semibold">邀约 Campaign 管理</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            管理受控邀约测试活动：Scenario 校验、邮件投递、Onboarding 进度
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={handleRefresh} disabled={refreshing}>
            <RefreshCw
              className={`size-4 ${refreshing ? "animate-spin" : ""}`}
            />
            刷新
          </Button>
          <Button size="sm" onClick={() => setCreateOpen(true)}>
            <Plus className="size-4" />
            创建 Campaign
          </Button>
        </div>
      </div>

      {/* 状态过滤器 */}
      <div className="flex items-center gap-2">
        <Filter className="size-4 text-muted-foreground" />
        {["ALL", "ACTIVE", "PENDING_APPROVAL", "CLOSED", "EXPIRED"].map(
          (s) => (
            <Button
              key={s}
              variant={filter === s ? "default" : "outline"}
              size="sm"
              onClick={() => setFilter(s)}
            >
              {s === "ALL" ? "全部" : s}
            </Button>
          ),
        )}
        <span className="ml-2 text-xs text-muted-foreground">
          共 {filtered.length} 个 Campaign
        </span>
      </div>

      {/* 加载状态 */}
      {isLoading && (
        <div className="flex items-center justify-center py-12">
          <Loader2 className="size-6 animate-spin text-muted-foreground" />
        </div>
      )}

      {/* Campaign 列表 */}
      {!isLoading && (
        <div className="grid gap-4">
          {filtered.map((campaign) => (
            <CampaignRow key={campaign.campaignId} campaign={campaign} />
          ))}
          {filtered.length === 0 && (
            <div className="rounded-lg border border-dashed py-12 text-center text-sm text-muted-foreground">
              没有匹配的 Campaign
            </div>
          )}
        </div>
      )}

      {/* 创建 Campaign 弹窗 */}
      <CreateCampaignDialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        onCreated={handleCreated}
      />
    </div>
  );
}

function CampaignRow({ campaign }: { campaign: CampaignSummary }) {
  const Icon = statusIcons[campaign.status] ?? AlertCircle;
  const tokenStats = {
    issued: campaign.tokens.length,
    redeemed: campaign.tokens.filter((t) => t.status === "REDEEMED").length,
    expired: campaign.tokens.filter((t) => t.status === "EXPIRED").length,
    revoked: campaign.tokens.filter((t) => t.status === "REVOKED").length,
  };

  return (
    <Link
      href={`/invite-campaigns/${campaign.campaignId}`}
      className="block transition hover:opacity-90"
    >
      <Card className="cursor-pointer">
        <CardHeader className="pb-3">
          <div className="flex items-start justify-between gap-4">
            <div className="flex-1">
              <div className="flex items-center gap-2">
                <Icon
                  className={`size-4 ${
                    campaign.status === "PENDING_APPROVAL"
                      ? "animate-spin"
                      : ""
                  }`}
                />
                <CardTitle className="text-base">{campaign.name}</CardTitle>
                <Badge variant={statusVariants[campaign.status] ?? "outline"}>
                  {campaign.status}
                </Badge>
              </div>
              <CardDescription className="mt-1.5">
                Campaign ID: {campaign.campaignId}
              </CardDescription>
            </div>
            <ChevronRight className="size-5 text-muted-foreground" />
          </div>
        </CardHeader>
        <CardContent>
          <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
            <Stat
              icon={Eye}
              label="目标 Scenario"
              value={`${campaign.targetScenarioIds.length} 个`}
            />
            <Stat
              icon={Mail}
              label="Token 签发"
              value={`${tokenStats.issued}`}
              subtext={`${tokenStats.redeemed} 已兑换`}
            />
            <Stat
              icon={Users}
              label="Onboarding"
              value={`${tokenStats.redeemed} 启动`}
              subtext={`${tokenStats.expired} 过期 / ${tokenStats.revoked} 撤销`}
            />
            <Stat
              icon={Activity}
              label="过期时间"
              value={new Date(campaign.expiresAt).toLocaleString("zh-CN")}
            />
          </div>
        </CardContent>
      </Card>
    </Link>
  );
}

function Stat({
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
    <div className="flex flex-col gap-1">
      <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <Icon className="size-3.5" />
        <span>{label}</span>
      </div>
      <div className="text-sm font-medium">{value}</div>
      {subtext && (
        <div className="text-xs text-muted-foreground">{subtext}</div>
      )}
    </div>
  );
}

// ─── 创建 Campaign 弹窗 ─────────────────────────────────────────────

interface BudgetPolicyOption {
  policyId: string;
  dailyTaskQuota: number;
  dailyRealLlmCallQuota: number;
  connectorCallQuota: number;
  isDefault: boolean;
}

function CreateCampaignDialog({
  open,
  onOpenChange,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated: () => void;
}) {
  const [name, setName] = useState("");
  const [budgetPolicyId, setBudgetPolicyId] = useState("");
  const [targetScenarioIds, setTargetScenarioIds] = useState("foreign-trade:inquiry-triage-v1:1.0.0");
  const [emailRecipients, setEmailRecipients] = useState("");
  const [expiresInDays, setExpiresInDays] = useState("30");
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [createdResult, setCreatedResult] = useState<{
    campaignId: string;
    status: string;
    inviteTokens: Array<{ tokenId: string; emailFingerprint: string; redeemUrl: string }>;
  } | null>(null);
  const [copiedUrl, setCopiedUrl] = useState<string | null>(null);

  // 加载 BudgetPolicy 列表
  const { data: budgetPolicies } = useQuery<{ policies: BudgetPolicyOption[] }>({
    queryKey: ["budget-policies"],
    queryFn: async () => {
      const res = await fetch("/api/governance/budget-policies");
      if (!res.ok) throw new Error("加载预算策略失败");
      return res.json();
    },
    enabled: open,
  });

  // 默认选中 isDefault 的策略
  const defaultPolicy = budgetPolicies?.policies.find((p) => p.isDefault);
  if (defaultPolicy && !budgetPolicyId) {
    setBudgetPolicyId(defaultPolicy.policyId);
  }

  async function handleSubmit() {
    setSubmitting(true);
    setSubmitError(null);
    try {
      const emails = emailRecipients
        .split(/[\n,;]/)
        .map((e) => e.trim())
        .filter((e) => e.length > 0);

      if (!name.trim()) {
        setSubmitError("请输入 Campaign 名称");
        setSubmitting(false);
        return;
      }
      if (!budgetPolicyId) {
        setSubmitError("请选择预算策略");
        setSubmitting(false);
        return;
      }
      if (emails.length === 0) {
        setSubmitError("请输入至少一个收件人邮箱");
        setSubmitting(false);
        return;
      }

      const expiresAt = new Date();
      expiresAt.setDate(expiresAt.getDate() + parseInt(expiresInDays || "30", 10));

      const res = await fetch("/api/governance/invite-campaigns", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: name.trim(),
          budgetPolicyId,
          targetScenarioIds: targetScenarioIds
            .split(/[\n,;]/)
            .map((s) => s.trim())
            .filter((s) => s.length > 0),
          emailRecipients: emails,
          expiresAt: expiresAt.toISOString(),
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        throw new Error(json.message || `创建失败 (${res.status})`);
      }

      // 成功 — 保存结果展示邀请链接（不直接关闭弹窗）
      setCreatedResult({
        campaignId: json.campaignId,
        status: json.status,
        inviteTokens: json.inviteTokens ?? [],
      });
      setSubmitError(null);
    } catch (e) {
      setSubmitError((e as Error).message);
    } finally {
      setSubmitting(false);
    }
  }

  function handleDialogClose(nextOpen: boolean) {
    if (!nextOpen) {
      // 关闭时重置全部状态
      if (createdResult) {
        onCreated();
      }
      setName("");
      setEmailRecipients("");
      setSubmitError(null);
      setCreatedResult(null);
      setCopiedUrl(null);
    }
    onOpenChange(nextOpen);
  }

  async function copyToClipboard(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedUrl(text);
      setTimeout(() => setCopiedUrl(null), 2000);
    } catch {
      // fallback
    }
  }

  return (
    <Dialog open={open} onOpenChange={handleDialogClose}>
      <DialogContent className="max-w-lg">
        {/* 创建成功 — 展示邀请链接 */}
        {createdResult && (
          <div className="space-y-4">
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2">
                <CheckCircle2 className="size-5 text-emerald-500" />
                Campaign 创建成功
              </DialogTitle>
              <DialogDescription>
                {createdResult.status === "ACTIVE"
                  ? "以下为邀请链接，发送给受邀人即可开始测试。链接仅此一次展示，请妥善保存。"
                  : "Campaign 已提交审批，审批通过后将签发邀请链接。请在审批页面查看进度。"}
              </DialogDescription>
            </DialogHeader>

            {createdResult.status === "ACTIVE" && createdResult.inviteTokens.length > 0 ? (
              <div className="max-h-[300px] space-y-2 overflow-y-auto">
                {createdResult.inviteTokens.map((token, idx) => (
                  <div
                    key={token.tokenId}
                    className="rounded-lg border border-border bg-muted/30 p-3"
                  >
                    <div className="mb-1.5 flex items-center justify-between">
                      <span className="text-xs font-medium text-muted-foreground">
                        Token #{idx + 1} · {token.emailFingerprint}
                      </span>
                      <div className="flex items-center gap-1">
                        <Button
                          variant="ghost"
                          size="sm"
                          className="h-7 px-2 text-xs"
                          onClick={() => copyToClipboard(token.redeemUrl)}
                        >
                          {copiedUrl === token.redeemUrl ? (
                            <>
                              <Check className="mr-1 size-3 text-emerald-500" />
                              已复制
                            </>
                          ) : (
                            <>
                              <Copy className="mr-1 size-3" />
                              复制链接
                            </>
                          )}
                        </Button>
                        <Button variant="ghost" size="sm" className="h-7 px-2 text-xs" asChild>
                          <a href={token.redeemUrl} target="_blank" rel="noopener noreferrer">
                            <ExternalLink className="mr-1 size-3" />
                            打开
                          </a>
                        </Button>
                      </div>
                    </div>
                    <code className="block break-all rounded bg-background px-2 py-1.5 text-xs text-foreground">
                      {token.redeemUrl}
                    </code>
                  </div>
                ))}
              </div>
            ) : createdResult.status === "PENDING_APPROVAL" ? (
              <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-700">
                <AlertCircle className="mr-2 inline size-4" />
                该 Campaign 需要 OWNER 审批（收件人 ≥ 10 或非默认预算策略）。
                审批通过后邀请链接将通过邮件发送。
              </div>
            ) : null}

            <DialogFooter>
              <Button onClick={() => handleDialogClose(false)} className="w-full">
                完成
              </Button>
            </DialogFooter>
          </div>
        )}

        {/* 创建表单 */}
        {!createdResult && (
          <>
        <DialogHeader>
          <DialogTitle>创建邀约 Campaign</DialogTitle>
          <DialogDescription>
            创建后将根据收件人数量和预算策略自动判定是否需要 OWNER 审批。
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 py-2">
          {/* 名称 */}
          <div>
            <Label className="mb-1 block">Campaign 名称 *</Label>
            <Input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="例如：7 月外贸询盘场景内测"
            />
          </div>

          {/* 预算策略 */}
          <div>
            <Label className="mb-1 block">预算策略 *</Label>
            <select
              className="w-full rounded border border-input bg-background px-3 py-2 text-sm"
              value={budgetPolicyId}
              onChange={(e) => setBudgetPolicyId(e.target.value)}
            >
              <option value="">请选择…</option>
              {budgetPolicies?.policies.map((p) => (
                <option key={p.policyId} value={p.policyId}>
                  {p.isDefault ? "⭐ " : ""}

                  {p.dailyTaskQuota} 任务 / {p.dailyRealLlmCallQuota} LLM / {p.connectorCallQuota} 连接器
                </option>
              ))}
            </select>
            {budgetPolicies?.policies.length === 0 && (
              <p className="mt-1 text-xs text-amber-600">
                当前 workspace 无预算策略，请先在设置中创建。
              </p>
            )}
          </div>

          {/* 场景 */}
          <div>
            <Label className="mb-1 block">目标场景（ScenarioPack 引用）*</Label>
            <Input
              value={targetScenarioIds}
              onChange={(e) => setTargetScenarioIds(e.target.value)}
              placeholder="packId:scenarioId:version（多个用逗号分隔）"
            />
            <p className="mt-1 text-xs text-muted-foreground">
              格式：foreign-trade:inquiry-triage-v1:1.0.0
            </p>
          </div>

          {/* 收件人 */}
          <div>
            <Label className="mb-1 block">收件人邮箱 *（每行一个或逗号分隔）</Label>
            <Textarea
              value={emailRecipients}
              onChange={(e: React.ChangeEvent<HTMLTextAreaElement>) => setEmailRecipients(e.target.value)}
              placeholder={"user1@example.com\nuser2@example.com"}
              rows={4}
            />
            <p className="mt-1 text-xs text-muted-foreground">
              收件人 &ge; 10 人时自动触发 OWNER 审批。
            </p>
          </div>

          {/* 有效期 */}
          <div>
            <Label className="mb-1 block">有效期（天）</Label>
            <Input
              type="number"
              value={expiresInDays}
              onChange={(e) => setExpiresInDays(e.target.value)}
              min="1"
              max="90"
            />
          </div>

          {/* 错误提示 */}
          {submitError && (
            <div className="rounded border border-rose-200 bg-rose-50 p-3 text-sm text-rose-700">
              <AlertCircle className="mr-2 inline size-4" />
              {submitError}
            </div>
          )}
        </div>

        <DialogFooter>
          <Button
            variant="outline"
            onClick={() => handleDialogClose(false)}
            disabled={submitting}
          >
            取消
          </Button>
          <Button onClick={handleSubmit} disabled={submitting}>
            {submitting ? (
              <Loader2 className="mr-2 size-4 animate-spin" />
            ) : (
              <Plus className="mr-2 size-4" />
            )}
            创建
          </Button>
        </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
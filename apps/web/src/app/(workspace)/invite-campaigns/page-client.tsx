"use client";

/**
 * 邀约管理列表页（Stage 1 P1）
 *
 * 显示所有邀约 Campaign 列表，含场景解析状态、邮件投递指标、引导进度。
 *
 * 数据源：
 *   - GET /api/governance/invite-campaigns（列表）
 *   - GET /api/governance/budget-policies（预算策略）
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
import { PageHeader } from "@/components/common/page-header";
import { PageTransition } from "@/components/common/PageTransition";
import { EmptyState } from "@/components/common/empty-state";
import {
  Mail,
  Users,
  Activity,
  Filter,
  RefreshCw,
  ChevronRight,
  CheckCircle2,
  AlertTriangle,
  XCircle,
  Loader2,
  Eye,
  Send,
  Plus,
  Copy,
  Check,
  ExternalLink,
  Archive,
  ArchiveRestore,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { fetchWithWorkspace } from "@/lib/api-client";
import { toast } from "sonner";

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
  archivedAt: string | null;
  archivedBy: string | null;
  archivedPrevStatus: string | null;
  tokens: Array<{
    tokenId: string;
    emailFingerprint: string;
    status: string;
    expiresAt: string;
    redeemedAt: string | null;
  }>;
}

/** 业务终态：可被 admin 归档 */
const ARCHIVABLE_STATUSES = new Set<CampaignSummary["status"]>([
  "CLOSED",
  "EXPIRED",
  "REJECTED",
]);

interface CampaignListResponse {
  success: boolean;
  campaigns: CampaignSummary[];
}

const STATUS_LABEL: Record<string, string> = {
  DRAFT: "草稿",
  PENDING_APPROVAL: "待审批",
  ACTIVE: "进行中",
  REJECTED: "已驳回",
  EXPIRED: "已过期",
  CLOSED: "已关闭",
};

const STATUS_TONE: Record<string, "default" | "secondary" | "destructive" | "outline"> = {
  DRAFT: "outline",
  PENDING_APPROVAL: "secondary",
  ACTIVE: "default",
  REJECTED: "destructive",
  EXPIRED: "outline",
  CLOSED: "outline",
};

const STATUS_ICON: Record<string, React.ElementType> = {
  ACTIVE: CheckCircle2,
  PENDING_APPROVAL: Loader2,
  REJECTED: XCircle,
  EXPIRED: AlertTriangle,
  CLOSED: AlertTriangle,
  DRAFT: AlertTriangle,
};

const FILTER_OPTIONS = [
  { key: "ALL", label: "全部" },
  { key: "ACTIVE", label: "进行中" },
  { key: "PENDING_APPROVAL", label: "待审批" },
  { key: "CLOSED", label: "已关闭" },
  { key: "EXPIRED", label: "已过期" },
];

export default function InviteCampaignsClient() {
  const [filter, setFilter] = useState<string>("ALL");
  const [showArchived, setShowArchived] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [archiveTarget, setArchiveTarget] = useState<CampaignSummary | null>(null);
  const [restoreTarget, setRestoreTarget] = useState<CampaignSummary | null>(null);
  const [actionPending, setActionPending] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const queryClient = useQueryClient();

  const {
    data: listData,
    isLoading,
    isError,
    refetch,
  } = useQuery<CampaignListResponse>({
    queryKey: ["invite-campaigns", "list", { showArchived }],
    queryFn: async () => {
      const url = showArchived
        ? "/api/governance/invite-campaigns?includeArchived=true"
        : "/api/governance/invite-campaigns";
      const res = await fetch(url);
      if (!res.ok) throw new Error("加载邀约列表失败");
      return res.json();
    },
  });

  const campaigns = listData?.campaigns ?? [];
  const archivedCount = campaigns.filter((c) => c.archivedAt !== null).length;
  const filtered =
    filter === "ALL"
      ? showArchived
        ? campaigns // 「全部 + 含归档」时直接列出（含归档）
        : campaigns.filter((c) => c.archivedAt === null)
      : campaigns.filter((c) => c.status === filter && (showArchived || c.archivedAt === null));

  async function handleRefresh() {
    setRefreshing(true);
    await refetch();
    setRefreshing(false);
  }

  function handleCreated() {
    setCreateOpen(false);
    queryClient.invalidateQueries({ queryKey: ["invite-campaigns", "list"] });
  }

  async function handleConfirmArchive() {
    if (!archiveTarget) return;
    setActionPending(true);
    setActionError(null);
    try {
      const res = await fetch(
        `/api/governance/invite-campaigns/${archiveTarget.campaignId}/archive`,
        { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }
      );
      const json = await res.json().catch(() => ({}));
      if (!res.ok || json.success === false) {
        throw new Error(json.message || `归档失败 (${res.status})`);
      }
      setArchiveTarget(null);
      await queryClient.invalidateQueries({ queryKey: ["invite-campaigns", "list"] });
    } catch (e) {
      setActionError((e as Error).message);
    } finally {
      setActionPending(false);
    }
  }

  async function handleConfirmRestore() {
    if (!restoreTarget) return;
    setActionPending(true);
    setActionError(null);
    try {
      const res = await fetch(
        `/api/governance/invite-campaigns/${restoreTarget.campaignId}/restore`,
        { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }
      );
      const json = await res.json().catch(() => ({}));
      if (!res.ok || json.success === false) {
        throw new Error(json.message || `恢复失败 (${res.status})`);
      }
      setRestoreTarget(null);
      await queryClient.invalidateQueries({ queryKey: ["invite-campaigns", "list"] });
    } catch (e) {
      setActionError((e as Error).message);
    } finally {
      setActionPending(false);
    }
  }

  return (
    <PageTransition>
      <div className="w-full max-w-7xl mx-auto py-6 px-6 space-y-6">
        <PageHeader
          title="邀约管理"
          description="管理受控邀约测试活动 — 场景校验、邮件投递、引导进度"
          actions={
            <div className="flex items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                onClick={handleRefresh}
                disabled={isLoading || refreshing}
                className="bg-card border-border h-9 text-xs flex items-center gap-1.5"
              >
                <RefreshCw className={cn("size-3.5", refreshing && "animate-spin")} />
                刷新列表
              </Button>
              <Button
                size="sm"
                onClick={() => setCreateOpen(true)}
                className="bg-primary text-primary-foreground hover:bg-primary/90 h-9 text-xs flex items-center gap-1.5"
              >
                <Plus className="size-3.5" />
                新建邀约
              </Button>
            </div>
          }
        />

        {/* 错误提示 */}
        {isError && (
          <div className="border-danger/30 bg-danger/5 flex items-center gap-2 rounded-xl border px-4 py-3">
            <AlertTriangle className="text-danger size-4 shrink-0" />
            <p className="text-danger text-sm">无法加载邀约列表，请检查网络或刷新重试。</p>
          </div>
        )}

        {/* 状态过滤器 */}
        {!isLoading && !isError && campaigns.length > 0 && (
          <div className="flex items-center gap-2 flex-wrap">
            <Filter className="size-4 text-muted-foreground" />
            {FILTER_OPTIONS.map((opt) => (
              <Button
                key={opt.key}
                variant={filter === opt.key ? "default" : "outline"}
                size="sm"
                onClick={() => setFilter(opt.key)}
              >
                {opt.label}
              </Button>
            ))}
            <Button
              variant={showArchived ? "secondary" : "outline"}
              size="sm"
              onClick={() => setShowArchived((v) => !v)}
              className="ml-2"
              title={showArchived ? "当前显示已归档邀约" : "当前隐藏已归档邀约"}
            >
              {showArchived ? (
                <ArchiveRestore className="mr-1 size-3.5" />
              ) : (
                <Archive className="mr-1 size-3.5" />
              )}
              {showArchived ? "隐藏已归档" : "显示已归档"}
              {!showArchived && archivedCount > 0 && (
                <span className="ml-1.5 rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                  {archivedCount}
                </span>
              )}
            </Button>
            <span className="ml-2 text-xs text-muted-foreground">
              共 {filtered.length} 个
            </span>
          </div>
        )}

        {/* 加载骨架 */}
        {isLoading && (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
            {Array.from({ length: 6 }).map((_, i) => (
              <div
                key={i}
                className="border border-border rounded-xl bg-card/30 p-4 h-[140px] animate-pulse"
              >
                <div className="flex items-start gap-3">
                  <div className="w-10 h-10 rounded-xl bg-accent shrink-0" />
                  <div className="flex-1 space-y-2">
                    <div className="w-24 h-4 rounded bg-accent" />
                    <div className="w-16 h-3 rounded bg-accent" />
                    <div className="w-32 h-3 rounded bg-accent mt-4" />
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}

        {/* Campaign 列表 */}
        {!isLoading && !isError && (
          <>
            {filtered.length > 0 ? (
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
                {filtered.map((campaign) => (
                  <CampaignCard
                    key={campaign.campaignId}
                    campaign={campaign}
                    onArchive={setArchiveTarget}
                    onRestore={setRestoreTarget}
                  />
                ))}
              </div>
            ) : (
              <EmptyState
                icon={Send}
                title="暂无邀约"
                description={campaigns.length === 0 ? "尚未创建任何邀约 Campaign，点击右上角「新建邀约」创建第一个。" : "当前筛选条件下没有匹配的邀约。"}
              />
            )}
          </>
        )}

        {/* 创建 Campaign 弹窗 */}
        <CreateCampaignDialog
          open={createOpen}
          onOpenChange={setCreateOpen}
          onCreated={handleCreated}
        />

        {/* 归档二次确认 */}
        <ConfirmArchiveDialog
          target={archiveTarget}
          onOpenChange={(open) => {
            if (!open) {
              setArchiveTarget(null);
              setActionError(null);
            }
          }}
          onConfirm={handleConfirmArchive}
          pending={actionPending}
          error={actionError}
        />

        {/* 恢复二次确认 */}
        <ConfirmRestoreDialog
          target={restoreTarget}
          onOpenChange={(open) => {
            if (!open) {
              setRestoreTarget(null);
              setActionError(null);
            }
          }}
          onConfirm={handleConfirmRestore}
          pending={actionPending}
          error={actionError}
        />
      </div>
    </PageTransition>
  );
}

function CampaignCard({
  campaign,
  onArchive,
  onRestore,
}: {
  campaign: CampaignSummary;
  onArchive: (campaign: CampaignSummary) => void;
  onRestore: (campaign: CampaignSummary) => void;
}) {
  const Icon = STATUS_ICON[campaign.status] ?? AlertTriangle;
  const statusLabel = STATUS_LABEL[campaign.status] ?? campaign.status;
  const tokenStats = {
    issued: campaign.tokens.length,
    redeemed: campaign.tokens.filter((t) => t.status === "REDEEMED").length,
    expired: campaign.tokens.filter((t) => t.status === "EXPIRED").length,
    revoked: campaign.tokens.filter((t) => t.status === "REVOKED").length,
  };
  const isArchived = campaign.archivedAt !== null;
  const canArchive =
    !isArchived && ARCHIVABLE_STATUSES.has(campaign.status);
  const canRestore = isArchived;

  // 卡片整张可点击跳详情，但归档/恢复按钮需要阻止冒泡触发 Link 跳转
  function stopAndRun(handler: () => void) {
    return (e: React.MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
      handler();
    };
  }

  return (
    <Link
      href={`/invite-campaigns/${campaign.campaignId}`}
      className="block"
    >
      <Card
        className={cn(
          "border rounded-xl bg-card p-4 hover:border-primary/40 hover:bg-primary/2 transition-all group cursor-pointer h-full",
          isArchived
            ? "border-dashed border-muted-foreground/30 opacity-70"
            : "border-border"
        )}
      >
        <div className="flex flex-col h-full">
          <div className="flex items-start gap-3">
            <div className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-accent text-accent-foreground">
              <Icon
                className={cn(
                  "size-5",
                  campaign.status === "PENDING_APPROVAL" && "animate-spin"
                )}
              />
            </div>
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-foreground truncate text-sm font-medium group-hover:text-primary transition-colors">
                  {campaign.name}
                </span>
                <Badge variant={STATUS_TONE[campaign.status] ?? "outline"}>
                  {statusLabel}
                </Badge>
                {isArchived && (
                  <Badge variant="outline" className="text-[10px]">
                    <Archive className="mr-1 size-2.5" />
                    已归档
                  </Badge>
                )}
              </div>
              <p className="text-muted-foreground text-xs mt-1">
                目标场景 {campaign.targetScenarioIds.length} 个
              </p>
              <div className="flex items-center gap-2 mt-3 text-[10px] text-muted-foreground">
                <span>签发 {tokenStats.issued}</span>
                <span>·</span>
                <span>已兑换 {tokenStats.redeemed}</span>
                {tokenStats.expired > 0 && (
                  <>
                    <span>·</span>
                    <span>过期 {tokenStats.expired}</span>
                  </>
                )}
              </div>
            </div>
            <ChevronRight className="size-4 text-muted-foreground shrink-0 mt-1" />
          </div>

          {/* 底部：过期时间 + 归档/恢复操作 */}
          <div className="flex justify-between items-center mt-auto pt-3 gap-2">
            <span className="text-[10px] text-muted-foreground">
              过期：{new Date(campaign.expiresAt).toLocaleDateString("zh-CN")}
            </span>
            <div className="flex items-center gap-1.5">
              {campaign.status === "ACTIVE" && !isArchived && (
                <span className="inline-flex items-center gap-1 text-[10px] text-emerald-500">
                  <CheckCircle2 className="size-3" />
                  运行中
                </span>
              )}
              {canArchive && (
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-6 px-2 text-[10px] text-muted-foreground hover:text-foreground"
                  onClick={stopAndRun(() => onArchive(campaign))}
                  title="归档：从列表中隐藏（不删除）"
                >
                  <Archive className="mr-1 size-3" />
                  归档
                </Button>
              )}
              {canRestore && (
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-6 px-2 text-[10px] text-muted-foreground hover:text-foreground"
                  onClick={stopAndRun(() => onRestore(campaign))}
                  title="恢复：重新显示在列表中"
                >
                  <ArchiveRestore className="mr-1 size-3" />
                  恢复
                </Button>
              )}
            </div>
          </div>
        </div>
      </Card>
    </Link>
  );
}

// ─── 归档 / 恢复 二次确认弹窗 ─────────────────────────────

function ConfirmArchiveDialog({
  target,
  onOpenChange,
  onConfirm,
  pending,
  error,
}: {
  target: CampaignSummary | null;
  onOpenChange: (open: boolean) => void;
  onConfirm: () => void;
  pending: boolean;
  error: string | null;
}) {
  return (
    <Dialog open={target !== null} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Archive className="size-5 text-muted-foreground" />
            归档此邀约？
          </DialogTitle>
          <DialogDescription>
            {target && (
              <>
                将「{target.name}」（{STATUS_LABEL[target.status] ?? target.status}）从默认列表中隐藏。
                数据库记录保留，可通过右上角「显示已归档」重新查看或恢复。
              </>
            )}
          </DialogDescription>
        </DialogHeader>
        {error && (
          <div className="rounded border border-rose-200 bg-rose-50 p-3 text-sm text-rose-700">
            <AlertTriangle className="mr-2 inline size-4" />
            {error}
          </div>
        )}
        <div className="pt-2">
          <Button
            onClick={onConfirm}
            disabled={pending}
            className="w-full"
          >
            {pending ? <Loader2 className="mr-2 size-4 animate-spin" /> : null}
            确认归档
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function ConfirmRestoreDialog({
  target,
  onOpenChange,
  onConfirm,
  pending,
  error,
}: {
  target: CampaignSummary | null;
  onOpenChange: (open: boolean) => void;
  onConfirm: () => void;
  pending: boolean;
  error: string | null;
}) {
  return (
    <Dialog open={target !== null} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <ArchiveRestore className="size-5 text-muted-foreground" />
            恢复此邀约？
          </DialogTitle>
          <DialogDescription>
            {target && (
              <>
                将「{target.name}」（{STATUS_LABEL[target.status] ?? target.status}）重新显示在默认列表中。
              </>
            )}
          </DialogDescription>
        </DialogHeader>
        {error && (
          <div className="rounded border border-rose-200 bg-rose-50 p-3 text-sm text-rose-700">
            <AlertTriangle className="mr-2 inline size-4" />
            {error}
          </div>
        )}
        <div className="pt-2">
          <Button
            onClick={onConfirm}
            disabled={pending}
            className="w-full"
          >
            {pending ? <Loader2 className="mr-2 size-4 animate-spin" /> : null}
            确认恢复
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

// ─── 创建邀约弹窗 ─────────────────────────────────────────────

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
  const [targetScenarioIds, setTargetScenarioIds] = useState("foreign-trade:inquiry-triage-v1");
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
  const [creatingDefault, setCreatingDefault] = useState(false);
  const queryClient = useQueryClient();

  const { data: budgetPolicies } = useQuery<{ policies: BudgetPolicyOption[] }>({
    queryKey: ["budget-policies"],
    queryFn: async () => {
      const res = await fetchWithWorkspace("/api/governance/budget-policies");
      if (!res.ok) throw new Error("加载预算策略失败");
      return res.json();
    },
    enabled: open,
  });

  // P2 动作⑦：内嵌"快速创建默认策略"按钮，解鸡生蛋死锁
  // 当 workspace 无任何策略时，一键创建默认配额策略（与 seed 一致）
  async function handleCreateDefaultPolicy() {
    setCreatingDefault(true);
    try {
      const res = await fetchWithWorkspace("/api/governance/budget-policies", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          dailyTaskQuota: 100,
          dailyRealLlmCallQuota: 50,
          connectorCallQuota: 200,
          llmNodeWhitelist: ["llm_summarize", "llm_classify", "llm_generate"],
          isDefault: true,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        throw new Error(json.message || `创建失败 (${res.status})`);
      }
      toast.success("已创建默认预算策略（100 任务 / 50 LLM / 200 连接器）");
      // 刷新下拉框
      await queryClient.invalidateQueries({ queryKey: ["budget-policies"] });
    } catch (e) {
      toast.error("创建默认策略失败", {
        description: (e as Error).message,
      });
    } finally {
      setCreatingDefault(false);
    }
  }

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
        setSubmitError("请输入邀约名称");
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

      const res = await fetchWithWorkspace("/api/governance/invite-campaigns", {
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
      // 静默降级
    }
  }

  return (
    <Dialog open={open} onOpenChange={handleDialogClose}>
      <DialogContent className="max-w-2xl">
        {/* 创建成功 */}
        {createdResult && (
          <div className="space-y-4">
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2">
                <CheckCircle2 className="size-5 text-emerald-500" />
                邀约创建成功
              </DialogTitle>
              <DialogDescription>
                {createdResult.status === "ACTIVE"
                  ? "以下为邀请链接，发送给受邀人即可开始测试。链接仅此一次展示，请妥善保存。"
                  : "邀约已提交审批，审批通过后将签发邀请链接。请在审批页面查看进度。"}
              </DialogDescription>
            </DialogHeader>

            {createdResult.status === "ACTIVE" && createdResult.inviteTokens.length > 0 ? (
              <div className="max-h-[300px] space-y-2 overflow-y-auto pr-1">
                {createdResult.inviteTokens.map((token, idx) => (
                  <div
                    key={token.tokenId}
                    className="rounded-lg border border-border bg-muted/30 p-3 space-y-2"
                  >
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-xs font-medium text-muted-foreground">
                        邀请 #{idx + 1} · {token.emailFingerprint}
                      </span>
                    </div>
                    <div className="flex items-center gap-1 justify-end">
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
                      <Button
                        nativeButton={false}
                        render={
                          <a
                            href={token.redeemUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                          />
                        }
                        variant="ghost"
                        size="sm"
                        className="h-7 px-2 text-xs"
                      >
                        <ExternalLink className="mr-1 size-3" />
                        打开
                      </Button>
                    </div>
                    <code className="block break-all whitespace-pre-wrap rounded bg-background px-2 py-1.5 text-xs text-foreground">
                      {token.redeemUrl}
                    </code>
                  </div>
                ))}
              </div>
            ) : createdResult.status === "PENDING_APPROVAL" ? (
              <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-700">
                <AlertTriangle className="mr-2 inline size-4" />
                该邀约需要管理员审批（收件人 ≥ 10 或非默认预算策略）。
                审批通过后邀请链接将通过邮件发送。
              </div>
            ) : null}

            <div className="pt-2">
              <Button onClick={() => handleDialogClose(false)} className="w-full">
                完成
              </Button>
            </div>
          </div>
        )}

        {/* 创建表单 */}
        {!createdResult && (
          <>
            <DialogHeader>
              <DialogTitle>新建邀约</DialogTitle>
              <DialogDescription>
                创建后将根据收件人数量和预算策略自动判定是否需要管理员审批。
              </DialogDescription>
            </DialogHeader>

            <div className="space-y-4 py-2">
              <div>
                <Label className="mb-1 block">邀约名称 *</Label>
                <Input
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="例如：7 月外贸询盘场景内测"
                />
              </div>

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
                      {p.dailyTaskQuota} 任务 / {p.dailyRealLlmCallQuota} 大模型调用 / {p.connectorCallQuota} 连接器
                    </option>
                  ))}
                </select>
                {budgetPolicies?.policies.length === 0 && (
                  <div className="mt-2 flex items-center gap-2 rounded border border-amber-200 bg-amber-50 px-3 py-2">
                    <p className="flex-1 text-xs text-amber-700">
                      当前工作空间无预算策略。
                    </p>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="h-7 text-xs"
                      disabled={creatingDefault}
                      onClick={handleCreateDefaultPolicy}
                    >
                      {creatingDefault ? (
                        <Loader2 className="size-3 animate-spin" />
                      ) : (
                        <Plus className="size-3" />
                      )}
                      快速创建默认策略
                    </Button>
                  </div>
                )}
              </div>

              <div>
                <Label className="mb-1 block">目标场景 *</Label>
                <Input
                  value={targetScenarioIds}
                  onChange={(e) => setTargetScenarioIds(e.target.value)}
                  placeholder="packId:scenarioId:version（多个用逗号分隔）"
                />
                <p className="mt-1 text-xs text-muted-foreground">
                  格式：行业包ID:场景ID（如 foreign-trade:inquiry-triage-v1，无需版本号）
                </p>
              </div>

              <div>
                <Label className="mb-1 block">收件人邮箱 *（每行一个或逗号分隔）</Label>
                <Textarea
                  value={emailRecipients}
                  onChange={(e: React.ChangeEvent<HTMLTextAreaElement>) => setEmailRecipients(e.target.value)}
                  placeholder={"user1@example.com\nuser2@example.com"}
                  rows={4}
                />
                <p className="mt-1 text-xs text-muted-foreground">
                  收件人 ≥ 10 人时自动触发管理员审批。
                </p>
              </div>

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

              {submitError && (
                <div className="rounded border border-rose-200 bg-rose-50 p-3 text-sm text-rose-700">
                  <AlertTriangle className="mr-2 inline size-4" />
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

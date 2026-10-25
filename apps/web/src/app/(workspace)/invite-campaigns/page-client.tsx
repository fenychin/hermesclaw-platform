"use client";

/**
 * 邀约管理列表页（Stage 1 P1）
 *
 * 显示所有邀约 Campaign 列表，含场景解析状态、邮件投递指标、引导进度。
 *
 * 数据源：
 *   - GET /api/governance/invite-campaigns（列表）
 */

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { PageHeader } from "@/components/common/page-header";
import { PageTransition } from "@/components/common/PageTransition";
import { EmptyState } from "@/components/common/empty-state";
import {
  Filter,
  RefreshCw,
  ChevronRight,
  CheckCircle2,
  AlertTriangle,
  XCircle,
  Loader2,
  Send,
  Plus,
  Archive,
  ArchiveRestore,
  Mail,
  Users,
} from "lucide-react";
import { cn } from "@/lib/utils";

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
    // P3-S1：列表页默认仅拿掩码 email（maskedEmail），杜绝批量明文导出面。
    // 明文仅在详情页（单 campaign + revealEmail=true + 读审计）返回。
    maskedEmail?: string;
    email?: string;
    emailFingerprint: string;
    status: string;
    expiresAt: string;
    redeemedAt: string | null;
  }>;
}

/** P3-S1：兼容后端 revealEmail 两种形态，列表页恒显示掩码 */
function tokenDisplayEmail(t: { email?: string; maskedEmail?: string }): string {
  return t.maskedEmail ?? t.email ?? "***";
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
  const router = useRouter();
  const [filter, setFilter] = useState<string>("ALL");
  const [showArchived, setShowArchived] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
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
          description="管理受控邀约测试活动 — 录入用户账号、审批、自动创建登录凭证"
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
                variant="outline"
                size="sm"
                onClick={() => router.push("/invite-campaigns/users")}
                className="bg-card border-border h-9 text-xs flex items-center gap-1.5"
              >
                <Users className="size-3.5" />
                用户总览
              </Button>
              <Button
                size="sm"
                onClick={() => router.push("/invite-campaigns/applications")}
                className="bg-primary text-primary-foreground hover:bg-primary/90 h-9 text-xs flex items-center gap-1.5"
              >
                <Plus className="size-3.5" />
                新增申请
              </Button>
            </div>
          }
        />

        {/* 错误提示 */}
        {isError && (
          <div className="border-danger/30 bg-danger/5 flex items-center gap-2 rounded-lg border px-4 py-3">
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
                className="border border-border rounded-lg bg-card/30 p-4 h-[140px] animate-pulse"
              >
                <div className="flex items-start gap-3">
                  <div className="w-10 h-10 rounded-lg bg-accent shrink-0" />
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
                description={campaigns.length === 0 ? "尚未创建任何邀约，点击右上角「新增申请」录入用户账号并审批。" : "当前筛选条件下没有匹配的邀约。"}
              />
            )}
          </>
        )}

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

  // 被邀用户账号列表（email/手机号）—— 单用户邀约直接展示账号，
  // 多用户邀约默认展示前 5 个，可展开查看全部。每个账号配状态色点。
  const [showAllTokens, setShowAllTokens] = useState(false);
  const visibleTokens = showAllTokens
    ? campaign.tokens
    : campaign.tokens.slice(0, 5);
  const remainingCount = campaign.tokens.length - visibleTokens.length;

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
      <div
        className={cn(
          "border rounded-lg bg-card p-4 hover:border-primary/40 hover:bg-primary/2 transition-all group cursor-pointer h-full",
          isArchived
            ? "border-dashed border-muted-foreground/30 opacity-70"
            : "border-border"
        )}
      >
        <div className="flex flex-col h-full">
          <div className="flex items-start gap-3">
            <div className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-accent text-accent-foreground">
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

              {/* 被邀用户账号列表 —— 管理员可在卡片上直接看到 email/手机号 */}
              {visibleTokens.length > 0 && (
                <div className="mt-2 space-y-1">
                  {visibleTokens.map((t) => (
                    <div
                      key={t.tokenId}
                      className="flex items-center gap-1.5 text-[11px]"
                      title={`账号：${tokenDisplayEmail(t)} · 状态：${t.status}`}
                    >
                      <span
                        className={cn(
                          "size-1.5 shrink-0 rounded-full",
                          t.status === "REDEEMED"
                            ? "bg-success"
                            : t.status === "ISSUED"
                              ? "bg-warning"
                              : t.status === "EXPIRED" || t.status === "REVOKED"
                                ? "bg-muted-foreground"
                                : "bg-info",
                        )}
                      />
                      <Mail className="size-3 shrink-0 text-muted-foreground" />
                      <span className="font-mono text-foreground truncate">
                        {tokenDisplayEmail(t)}
                      </span>
                      <span className="ml-auto text-[10px] text-muted-foreground shrink-0">
                        {t.status === "REDEEMED"
                          ? "已激活"
                          : t.status === "ISSUED"
                            ? "待激活"
                            : t.status === "EXPIRED"
                              ? "已过期"
                              : t.status === "REVOKED"
                                ? "已撤销"
                                : t.status}
                      </span>
                    </div>
                  ))}
                  {remainingCount > 0 && (
                    <button
                      type="button"
                      className="text-[10px] text-muted-foreground pl-4 hover:text-foreground underline-offset-2 hover:underline"
                      onClick={stopAndRun(() => setShowAllTokens(true))}
                    >
                      还有 {remainingCount} 个用户，点击展开…
                    </button>
                  )}
                  {showAllTokens && campaign.tokens.length > 5 && (
                    <button
                      type="button"
                      className="text-[10px] text-muted-foreground pl-4 hover:text-foreground underline-offset-2 hover:underline"
                      onClick={stopAndRun(() => setShowAllTokens(false))}
                    >
                      收起
                    </button>
                  )}
                </div>
              )}

              <div className="flex items-center gap-2 mt-3 text-[10px] text-muted-foreground">
                <span>签发 {tokenStats.issued}</span>
                <span>·</span>
                <span>已激活 {tokenStats.redeemed}</span>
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
                <span className="inline-flex items-center gap-1 text-[10px] text-success">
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
      </div>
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
          <div className="rounded border border-destructive/20 bg-destructive/5 p-3 text-sm text-destructive">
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
          <div className="rounded border border-destructive/20 bg-destructive/5 p-3 text-sm text-destructive">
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

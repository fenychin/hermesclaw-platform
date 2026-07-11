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
      href={`/workspace/invite-campaigns/${campaign.campaignId}`}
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
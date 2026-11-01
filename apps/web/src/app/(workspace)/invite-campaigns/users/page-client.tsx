"use client";

/**
 * 受邀用户总览页（2026-10-25，阶段三）
 *
 * 跨全部邀约活动（含已归档）平铺受邀账号：凭证状态、注册账号、绑定状态、申请来源。
 * 支持「显示明文邮箱」（落治理读审计）与 CSV 导出（总计分析用）。
 *
 * 数据源：GET /api/governance/invite-campaigns/users-overview
 */

import { useMemo, useState } from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { PageHeader } from "@/components/common/page-header";
import { PageTransition } from "@/components/common/PageTransition";
import { EmptyState } from "@/components/common/empty-state";
import {
  Users,
  RefreshCw,
  Download,
  Eye,
  EyeOff,
  AlertTriangle,
  ChevronLeft,
  Mail,
  Loader2,
} from "lucide-react";
import { cn } from "@/lib/utils";

interface OverviewRow {
  tokenId: string;
  campaignId: string;
  campaignName: string;
  campaignStatus: string;
  campaignArchived: boolean;
  maskedEmail: string;
  email?: string;
  emailFingerprint: string;
  tokenStatus: string;
  issuedAt: string;
  tokenExpiresAt: string;
  redeemedAt: string | null;
  revokedAt: string | null;
  revokedReason: string | null;
  bindingId: string | null;
  bindingStatus: string | null;
  boundAt: string | null;
  userId: string | null;
  userStatus: string | null;
  userCreatedAt: string | null;
  waitlistSource: string | null;
  waitlistCompany: string | null;
}

interface OverviewResponse {
  success: boolean;
  rows: OverviewRow[];
  summary: {
    total: number;
    byTokenStatus: Record<string, number>;
    registeredAccounts: number;
    boundActive: number;
    boundRevoked: number;
  };
  pagination: { page: number; pageSize: number; total: number; totalPages: number };
}

const TOKEN_STATUS_LABEL: Record<string, string> = {
  ISSUED: "待激活",
  REDEEMED: "已激活",
  EXPIRED: "已过期",
  REVOKED: "已撤销",
};

const TOKEN_STATUS_TONE: Record<string, "default" | "secondary" | "destructive" | "outline"> = {
  ISSUED: "secondary",
  REDEEMED: "default",
  EXPIRED: "outline",
  REVOKED: "destructive",
};

const FILTER_OPTIONS = [
  { key: "", label: "全部" },
  { key: "REDEEMED", label: "已激活" },
  { key: "ISSUED", label: "待激活" },
  { key: "EXPIRED", label: "已过期" },
  { key: "REVOKED", label: "已撤销" },
];

function fmtDate(iso: string | null | undefined): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleString("zh-CN", { hour12: false });
}

export default function InviteUsersOverviewClient() {
  const [revealEmail, setRevealEmail] = useState(false);
  const [tokenStatus, setTokenStatus] = useState("");
  const [search, setSearch] = useState("");
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);

  const {
    data,
    isLoading,
    isError,
    refetch,
    isFetching,
  } = useQuery<OverviewResponse>({
    queryKey: ["invite-users-overview", { revealEmail, tokenStatus }],
    queryFn: async () => {
      const params = new URLSearchParams({ pageSize: "500" });
      if (revealEmail) params.set("revealEmail", "true");
      if (tokenStatus) params.set("status", tokenStatus);
      const res = await fetch(`/api/governance/invite-campaigns/users-overview?${params}`);
      if (!res.ok) throw new Error("加载受邀用户总览失败");
      return res.json();
    },
  });

  const rows = useMemo(() => {
    const all = data?.rows ?? [];
    const kw = search.trim().toLowerCase();
    if (!kw) return all;
    // 搜索在已返回行上进行（明文/掩码/公司/活动名）
    return all.filter(
      (r) =>
        r.email?.toLowerCase().includes(kw) ||
        r.maskedEmail.toLowerCase().includes(kw) ||
        r.campaignName.toLowerCase().includes(kw) ||
        (r.waitlistCompany ?? "").toLowerCase().includes(kw),
    );
  }, [data, search]);

  const summary = data?.summary;

  async function handleExportCsv() {
    setExporting(true);
    setExportError(null);
    try {
      const params = new URLSearchParams({ format: "csv" });
      if (revealEmail) params.set("revealEmail", "true");
      if (tokenStatus) params.set("status", tokenStatus);
      const res = await fetch(`/api/governance/invite-campaigns/users-overview?${params}`);
      if (!res.ok) throw new Error(`导出失败 (${res.status})`);
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `invite-users-${new Date().toISOString().slice(0, 10)}.csv`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (e) {
      setExportError((e as Error).message);
    } finally {
      setExporting(false);
    }
  }

  return (
    <PageTransition>
      <div className="w-full max-w-7xl mx-auto py-6 px-6 space-y-6">
        <PageHeader
          title="受邀用户总览"
          description="跨全部邀约活动的受邀账号汇总 — 凭证状态、注册账号、绑定与申请来源，支持 CSV 导出做总计分析"
          actions={
            <div className="flex items-center gap-2">
              <Link
                href="/invite-campaigns"
                className="inline-flex items-center gap-1.5 rounded-md border border-border bg-card h-9 px-3 text-xs text-muted-foreground hover:text-foreground transition-colors"
              >
                <ChevronLeft className="size-3.5" />
                返回邀约列表
              </Link>
              <Button
                variant="outline"
                size="sm"
                onClick={() => refetch()}
                disabled={isLoading || isFetching}
                className="bg-card border-border h-9 text-xs flex items-center gap-1.5"
              >
                <RefreshCw className={cn("size-3.5", isFetching && "animate-spin")} />
                刷新
              </Button>
              <Button
                size="sm"
                onClick={handleExportCsv}
                disabled={exporting || isLoading}
                className="bg-primary text-primary-foreground hover:bg-primary/90 h-9 text-xs flex items-center gap-1.5"
              >
                {exporting ? (
                  <Loader2 className="size-3.5 animate-spin" />
                ) : (
                  <Download className="size-3.5" />
                )}
                导出 CSV
              </Button>
            </div>
          }
        />

        {/* 错误提示 */}
        {(isError || exportError) && (
          <div className="border-destructive/30 bg-destructive/5 flex items-center gap-2 rounded-lg border px-4 py-3">
            <AlertTriangle className="text-destructive size-4 shrink-0" />
            <p className="text-destructive text-sm">
              {exportError ?? "无法加载受邀用户总览，请刷新重试。"}
            </p>
          </div>
        )}

        {/* 汇总卡片 */}
        {summary && (
          <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
            <SummaryCard label="受邀账号总数" value={summary.total} />
            <SummaryCard label="已注册账户" value={summary.registeredAccounts} />
            <SummaryCard
              label="已激活凭证"
              value={summary.byTokenStatus.REDEEMED ?? 0}
            />
            <SummaryCard label="待激活凭证" value={summary.byTokenStatus.ISSUED ?? 0} />
            <SummaryCard
              label="已撤销/过期"
              value={(summary.byTokenStatus.REVOKED ?? 0) + (summary.byTokenStatus.EXPIRED ?? 0)}
            />
          </div>
        )}

        {/* 过滤器 + 明文开关 */}
        <div className="flex items-center gap-2 flex-wrap">
          {FILTER_OPTIONS.map((opt) => (
            <Button
              key={opt.key || "all"}
              variant={tokenStatus === opt.key ? "default" : "outline"}
              size="sm"
              onClick={() => setTokenStatus(opt.key)}
            >
              {opt.label}
            </Button>
          ))}
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="搜索邮箱 / 公司 / 活动名…"
            className="h-8 w-56 rounded-md border border-border bg-card px-3 text-xs outline-none focus:border-primary/50"
          />
          <Button
            variant={revealEmail ? "secondary" : "outline"}
            size="sm"
            className="ml-2"
            onClick={() => setRevealEmail((v) => !v)}
            title={
              revealEmail
                ? "当前显示明文邮箱（本次读取已落治理审计）"
                : "切换为明文邮箱（需全局管理员，读取将落治理审计）"
            }
          >
            {revealEmail ? <Eye className="mr-1 size-3.5" /> : <EyeOff className="mr-1 size-3.5" />}
            {revealEmail ? "隐藏明文" : "显示明文邮箱"}
          </Button>
          <span className="ml-2 text-xs text-muted-foreground">
            共 {rows.length} 条{search ? `（筛选后）` : ""}
          </span>
        </div>

        {/* 明文提示条 */}
        {revealEmail && (
          <div className="border-warning/30 bg-warning/5 flex items-center gap-2 rounded-lg border px-4 py-2">
            <Eye className="text-warning size-3.5 shrink-0" />
            <p className="text-warning text-xs">
              明文邮箱模式已开启：本次读取与 CSV 导出将记录治理访问审计（含导出行数）。
            </p>
          </div>
        )}

        {/* 表格 */}
        {isLoading ? (
          <div className="border border-border rounded-lg bg-card/30 p-8 text-center text-sm text-muted-foreground animate-pulse">
            加载中…
          </div>
        ) : rows.length === 0 ? (
          <EmptyState
            icon={Users}
            title="暂无受邀用户"
            description="当前筛选条件下没有受邀账号记录。"
          />
        ) : (
          <div className="border border-border rounded-lg bg-card overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-border text-muted-foreground">
                  <th className="px-4 py-3 text-left font-medium">受邀邮箱</th>
                  <th className="px-4 py-3 text-left font-medium">所属邀约</th>
                  <th className="px-4 py-3 text-left font-medium">凭证状态</th>
                  <th className="px-4 py-3 text-left font-medium">签发时间</th>
                  <th className="px-4 py-3 text-left font-medium">激活时间</th>
                  <th className="px-4 py-3 text-left font-medium">注册账户</th>
                  <th className="px-4 py-3 text-left font-medium">绑定状态</th>
                  <th className="px-4 py-3 text-left font-medium">来源 / 公司</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/60">
                {rows.map((r) => (
                  <tr key={r.tokenId} className="hover:bg-accent/30 transition-colors">
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-1.5 font-mono text-foreground">
                        <Mail className="size-3 shrink-0 text-muted-foreground" />
                        {revealEmail ? r.email ?? r.maskedEmail : r.maskedEmail}
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      <Link
                        href={`/invite-campaigns/${r.campaignId}`}
                        className="text-foreground hover:text-primary transition-colors"
                      >
                        {r.campaignName}
                      </Link>
                      {r.campaignArchived && (
                        <Badge variant="outline" className="ml-1.5 text-[10px]">
                          已归档
                        </Badge>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      <Badge variant={TOKEN_STATUS_TONE[r.tokenStatus] ?? "outline"}>
                        {TOKEN_STATUS_LABEL[r.tokenStatus] ?? r.tokenStatus}
                      </Badge>
                    </td>
                    <td className="px-4 py-3 text-muted-foreground">{fmtDate(r.issuedAt)}</td>
                    <td className="px-4 py-3 text-muted-foreground">{fmtDate(r.redeemedAt)}</td>
                    <td className="px-4 py-3">
                      {r.userId ? (
                        <span className="flex flex-col gap-0.5">
                          <Badge
                            variant={r.userStatus === "ACTIVE" ? "default" : "destructive"}
                            className="w-fit"
                          >
                            {r.userStatus ?? "未知"}
                          </Badge>
                          <span className="text-[10px] text-muted-foreground">
                            {fmtDate(r.userCreatedAt)}
                          </span>
                        </span>
                      ) : (
                        <span className="text-muted-foreground">未注册</span>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      {r.bindingStatus ? (
                        <Badge
                          variant={r.bindingStatus === "ACTIVE" ? "default" : "destructive"}
                        >
                          {r.bindingStatus === "ACTIVE" ? "活跃" : "已暂停"}
                        </Badge>
                      ) : (
                        <span className="text-muted-foreground">—</span>
                      )}
                    </td>
                    <td className="px-4 py-3 text-muted-foreground">
                      {r.waitlistSource ?? "—"}
                      {r.waitlistCompany ? ` · ${r.waitlistCompany}` : ""}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </PageTransition>
  );
}

function SummaryCard({ label, value }: { label: string; value: number }) {
  return (
    <div className="border border-border rounded-lg bg-card p-4">
      <p className="text-muted-foreground text-xs">{label}</p>
      <p className="text-foreground text-xl font-semibold mt-1">{value}</p>
    </div>
  );
}

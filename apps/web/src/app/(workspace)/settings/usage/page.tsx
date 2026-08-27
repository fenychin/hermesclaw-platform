"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { toast } from "sonner";
import { useSession } from "next-auth/react";
import {
  Gauge,
  Sparkles,
  Coins,
  Bot,
  ArrowUpRight,
  Plus,
  CalendarDays,
  MessageSquare,
  FileText,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { fetchWithWorkspace } from "@/lib/api-client";
import { cn } from "@/lib/utils";
import { useWorkspaceData } from "@/hooks/use-workspace";
import { isAdmin } from "@/lib/workspace-roles";

// ─── 接口类型（与 GET /api/usage 响应一一对应，全部为真实数据）────────
interface PlanSummary {
  planId: string;
  label: string;
  status: string;
  currentPeriodStart: string | null;
  currentPeriodEnd: string | null;
  monthlyCredits: number;
}

interface LedgerRow {
  id: string;
  amount: number;
  type: string;
  description: string;
  createdAt: string;
}

interface UsageTotals {
  calls: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  creditsUsed: number;
}

interface ModelBreakdown {
  model: string;
  provider: string;
  calls: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  creditsUsed: number;
}

interface DailyPoint {
  day: string;
  calls: number;
  totalTokens: number;
  creditsUsed: number;
}

interface DetailRow {
  id: string;
  createdAt: string;
  product: string;
  source: string | null;
  provider: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  creditsUsed: number;
}

interface UsageApiResponse {
  plan: PlanSummary;
  credits: { balance: number; ledger: LedgerRow[] };
  range: { from: string; to: string; days: number };
  totals: UsageTotals;
  byModel: ModelBreakdown[];
  byDay: DailyPoint[];
  details: DetailRow[];
}

type RangeKey = "today" | "7d" | "30d" | "custom";

const RANGE_TABS: Array<{ key: Exclude<RangeKey, "custom">; label: string }> = [
  { key: "today", label: "今天" },
  { key: "7d", label: "7 天" },
  { key: "30d", label: "30 天" },
];

const fmtInt = new Intl.NumberFormat("zh-CN");
const formatNumber = (n: number) => (Number.isInteger(n) ? fmtInt.format(n) : n.toFixed(2));

/** 服务端 UTC 时间 → 北京时间展示（与落库日桶口径一致） */
function formatTime(iso: string): string {
  const d = new Date(iso);
  if (isNaN(d.getTime())) return iso;
  const cst = new Date(d.getTime() + 8 * 60 * 60 * 1000);
  const pad = (v: number) => String(v).padStart(2, "0");
  return `${cst.getUTCFullYear()}-${pad(cst.getUTCMonth() + 1)}-${pad(cst.getUTCDate())} ${pad(cst.getUTCHours())}:${pad(cst.getUTCMinutes())}:${pad(cst.getUTCSeconds())}`;
}

function formatDate(iso: string): string {
  const d = new Date(iso);
  if (isNaN(d.getTime())) return iso;
  return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日`;
}

const PRODUCT_COLORS: Record<string, string> = {
  Chat: "bg-brand/10 text-brand border-brand/20",
  Research: "bg-chart-2/10 text-chart-2 border-chart-2/20",
  Agent: "bg-chart-1/10 text-chart-1 border-chart-1/20",
  ContentFactory: "bg-chart-3/10 text-chart-3 border-chart-3/20",
  System: "bg-muted text-muted-foreground border-border",
};

export default function UsageSettingsPage() {
  const [loading, setLoading] = useState(true);
  const [data, setData] = useState<UsageApiResponse | null>(null);
  const [range, setRange] = useState<RangeKey>("today");
  const [fromStr, setFromStr] = useState("");
  const [toStr, setToStr] = useState("");

  // 序号守卫：快速切换时间范围时丢弃过期响应，避免旧请求覆盖新数据
  const requestSeqRef = useRef(0);

  // 角色判定：邀约测试阶段，用量管理仅管理员（OWNER / ADMIN）可见
  const { data: session } = useSession();
  const { members, isLoading: membersLoading } = useWorkspaceData();
  const currentRole = members.find((m) => m.email === session?.user?.email)?.role;
  const isAdminUser = isAdmin(currentRole ?? "VIEWER");

  const buildUsageUrl = useCallback(() => {
    if (range === "custom" && fromStr && toStr) {
      return `/api/usage?range=custom&from=${encodeURIComponent(fromStr)}&to=${encodeURIComponent(toStr)}`;
    }
    return `/api/usage?range=${range === "custom" ? "7d" : range}`;
  }, [range, fromStr, toStr]);

  useEffect(() => {
    // 等角色判定完成后再拉取数据，避免非管理员请求被后端 403 拦截
    if (!session || membersLoading) return;
    if (!isAdminUser) return;
    let cancelled = false;
    const seq = ++requestSeqRef.current;
    async function fetchData() {
      try {
        const res = await fetchWithWorkspace(buildUsageUrl());
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const json: UsageApiResponse = await res.json();
        if (!cancelled && seq === requestSeqRef.current) setData(json);
      } catch {
        toast.error("加载用量数据失败，请重试");
      } finally {
        if (!cancelled && seq === requestSeqRef.current) setLoading(false);
      }
    }
    void fetchData();
    return () => {
      cancelled = true;
    };
  }, [buildUsageUrl, session, membersLoading, isAdminUser]);

  // 手动刷新（事件处理器中调用）
  const handleRefresh = useCallback(async () => {
    const seq = ++requestSeqRef.current;
    try {
      const res = await fetchWithWorkspace(buildUsageUrl());
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json: UsageApiResponse = await res.json();
      if (seq === requestSeqRef.current) setData(json);
    } catch {
      toast.error("加载用量数据失败，请重试");
    } finally {
      if (seq === requestSeqRef.current) setLoading(false);
    }
  }, [buildUsageUrl]);

  // ─── 权限守卫：邀约测试阶段仅管理员可访问 ───────────────────────────
  if (!session || membersLoading) {
    return (
      <div className="space-y-8 font-sans animate-pulse select-none">
        <div className="space-y-1.5 pb-5 border-b border-border">
          <Skeleton className="h-7 w-28 bg-muted" />
          <Skeleton className="h-4 w-64 bg-muted" />
        </div>
        <Skeleton className="h-44 bg-card rounded-lg border border-border" />
      </div>
    );
  }

  if (!isAdminUser) {
    return (
      <div className="space-y-8 font-sans">
        <PageHeader planLabel={null} />
        <div className="p-10 bg-card border border-border rounded-lg text-center space-y-3 select-none">
          <Gauge className="size-8 text-muted-foreground mx-auto" />
          <div className="text-sm font-semibold">仅管理员可访问</div>
          <p className="text-xs text-muted-foreground max-w-sm mx-auto">
            用量管理当前处于邀约测试阶段，仅工作空间管理员可查看，感谢理解。
          </p>
        </div>
      </div>
    );
  }

  // ─── 骨架屏 ──────────────────────────────────────────────────────
  if (loading && !data) {
    return (
      <div className="space-y-8 font-sans animate-pulse select-none">
        <div className="space-y-1.5 pb-5 border-b border-border">
          <Skeleton className="h-7 w-28 bg-muted" />
          <Skeleton className="h-4 w-64 bg-muted" />
        </div>
        <Skeleton className="h-44 bg-card rounded-lg border border-border" />
        <div className="grid grid-cols-3 gap-4">
          {[1, 2, 3].map((i) => (
            <Skeleton key={i} className="h-24 bg-card rounded-lg border border-border" />
          ))}
        </div>
        <Skeleton className="h-72 bg-card rounded-lg border border-border" />
      </div>
    );
  }

  if (!data) {
    return (
      <div className="space-y-8 font-sans">
        <PageHeader planLabel={null} />
        <div className="p-10 bg-card border border-border rounded-lg text-center space-y-3 select-none">
          <Gauge className="size-8 text-muted-foreground mx-auto" />
          <div className="text-sm font-semibold">用量数据加载失败</div>
          <Button size="sm" variant="outline" onClick={handleRefresh} className="cursor-pointer h-8 rounded-lg text-xs bg-card border-border hover:bg-accent">
            重试
          </Button>
        </div>
      </div>
    );
  }

  const { plan, credits, totals, byModel, byDay, details } = data;
  const maxDayTokens = Math.max(1, ...byDay.map((d) => d.totalTokens));

  return (
    <div className="space-y-8 font-sans">
      {/* ── 页头：您当前方案为 X ───────────────────────────────────── */}
      <PageHeader planLabel={plan.label} />

      {/* ── 区块1：总可用积分（CreditLedger 真实净额）───────────────── */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 select-none">
        <div className="lg:col-span-2 bg-card border border-border rounded-xl p-5 shadow-sm relative overflow-hidden">
          <div className="absolute -top-16 -right-16 size-48 rounded-full bg-brand/5 blur-2xl pointer-events-none" />
          <div className="space-y-4 relative">
            <span className="text-[10px] text-muted-foreground/60 font-semibold tracking-wider uppercase">总可用积分</span>
            <div className="flex items-end gap-2">
              <Coins className="size-6 text-brand mb-1" />
              <span className="text-4xl font-bold font-mono text-foreground leading-none">
                {formatNumber(credits.balance)}
              </span>
            </div>
            <p className="text-[10px] text-muted-foreground/50 max-w-md leading-relaxed">
              积分随模型调用实时扣减：用量由上游模型返回的真实 token 数计费（输入 / 输出分别按模型费率折算）。
            </p>
            <div className="flex items-center gap-2 pt-1">
              <Link
                href="/settings/billing"
                className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-brand px-3 text-xs font-medium text-foreground cursor-pointer transition-colors hover:bg-brand/90"
              >
                <Plus className="size-3.5" />
                增购积分
              </Link>
              <Link
                href="/settings/billing?tab=plans"
                className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border bg-card px-3 text-xs font-medium text-foreground cursor-pointer transition-colors hover:bg-accent"
              >
                升级权益
                <ArrowUpRight className="size-3.5" />
              </Link>
            </div>
          </div>
        </div>

        {/* 通用积分 / 账户额度 —— 两块真实值 */}
        <div className="grid grid-rows-2 gap-4">
          <div className="bg-card border border-border rounded-xl p-4 shadow-sm flex flex-col justify-between min-h-[92px]">
            <div className="flex justify-between items-start">
              <span className="text-[10px] text-muted-foreground/60 font-semibold tracking-wider uppercase">当前方案</span>
              <Sparkles className={cn("size-4", plan.planId !== "free" ? "text-brand fill-brand" : "text-muted-foreground")} />
            </div>
            <div className="space-y-0.5">
              <div className="text-foreground text-sm font-bold">{plan.label}</div>
              <div className="text-[10px] text-muted-foreground/50">每月赠送 {fmtInt.format(plan.monthlyCredits)} 积分</div>
            </div>
          </div>
          <div className="bg-card border border-border rounded-xl p-4 shadow-sm flex flex-col justify-between min-h-[92px]">
            <div className="flex justify-between items-start">
              <span className="text-[10px] text-muted-foreground/60 font-semibold tracking-wider uppercase">本期消耗（所选范围）</span>
              <Bot className="size-4 text-chart-1" />
            </div>
            <div className="space-y-0.5">
              <div className="text-foreground text-sm font-bold font-mono">{formatNumber(totals.creditsUsed)} 积分</div>
              <div className="text-[10px] text-muted-foreground/50">{fmtInt.format(totals.calls)} 次模型调用</div>
            </div>
          </div>
        </div>
      </div>

      {/* ── 区块2：范围汇总（ModelUsageRecord 聚合，真实 token）──────── */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 select-none">
        <StatCard label="调用次数" value={fmtInt.format(totals.calls)} icon={<MessageSquare className="size-4 text-brand" />} hint={`${RANGE_LABEL(range)}累计`} />
        <StatCard label="输入 Tokens" value={fmtInt.format(totals.inputTokens)} icon={<ArrowUpRight className="size-4 text-chart-1 rotate-180" />} hint="来自上游 usage 帧" />
        <StatCard label="输出 Tokens" value={fmtInt.format(totals.outputTokens)} icon={<ArrowUpRight className="size-4 text-chart-2" />} hint="含反思链输出" />
        <StatCard label="总 Tokens" value={fmtInt.format(totals.totalTokens)} icon={<FileText className="size-4 text-chart-3" />} hint={`折算 ${formatNumber(totals.creditsUsed)} 积分`} />
      </div>

      {/* ── 区块3：按天趋势 + 按模型分布 ─────────────────────────── */}
      <div className="grid grid-cols-1 lg:grid-cols-5 gap-4 select-none">
        <div className="lg:col-span-2 bg-card border border-border rounded-xl p-5 shadow-sm space-y-4">
          <div className="text-foreground text-sm font-semibold flex items-center gap-1.5">
            <CalendarDays className="size-4 text-brand" />
            按天消耗
          </div>
          <div className="flex items-end gap-1.5 h-32">
            {byDay.map((d) => (
              <div key={d.day} className="group flex-1 flex flex-col items-center gap-1 h-full justify-end" title={`${d.day} · ${fmtInt.format(d.totalTokens)} tokens`}>
                <div
                  className="w-full rounded-t bg-brand/70 group-hover:bg-brand transition-colors"
                  style={{ height: `${Math.max(3, (d.totalTokens / maxDayTokens) * 100)}%`, minWidth: 4 }}
                />
                {byDay.length <= 31 && (
                  <span className="text-[8px] text-muted-foreground/40 whitespace-nowrap">{d.day.slice(5)}</span>
                )}
              </div>
            ))}
          </div>
        </div>

        <div className="lg:col-span-3 bg-card border border-border rounded-xl p-5 shadow-sm space-y-3">
          <div className="text-foreground text-sm font-semibold flex items-center gap-1.5">
            <Bot className="size-4 text-brand" />
            模型用量分布
          </div>
          {byModel.length === 0 ? (
            <EmptyHint text="所选范围内暂无模型调用记录" />
          ) : (
            <div className="space-y-1.5">
              {byModel.map((m) => (
                <div key={`${m.provider}-${m.model}`} className="flex items-center gap-3 px-3 py-2 rounded-lg border border-border/50 hover:bg-card/40 transition-colors">
                  <span className="size-2 rounded-full bg-brand shrink-0" />
                  <div className="flex-1 min-w-0">
                    <div className="text-xs text-foreground font-medium truncate">{m.model}</div>
                    <div className="text-[10px] text-muted-foreground/50">{m.provider}</div>
                  </div>
                  <div className="text-right shrink-0">
                    <div className="text-xs text-foreground font-mono font-semibold">{formatNumber(m.creditsUsed)}</div>
                    <div className="text-[9px] text-muted-foreground/40">积分</div>
                  </div>
                  <div className="text-right w-24 shrink-0 hidden sm:block">
                    <div className="text-xs text-muted-foreground font-mono">{fmtInt.format(m.totalTokens)}</div>
                    <div className="text-[9px] text-muted-foreground/40">tokens</div>
                  </div>
                  <div className="text-right w-12 shrink-0 hidden md:block">
                    <div className="text-xs text-muted-foreground font-mono">{m.calls}</div>
                    <div className="text-[9px] text-muted-foreground/40">次</div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* ── 区块4：积分记录（CreditLedger 流水）──────────────────────── */}
      <LedgerSection ledger={credits.ledger} />

      {/* ── 区块5：用量明细（今天 / 7天 / 30天 / 自定义 + 表格）─────── */}
      <div className="bg-card border border-border rounded-xl p-5 shadow-sm space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 select-none">
          <div className="text-foreground text-sm font-semibold flex items-center gap-1.5">
            <Gauge className="size-4 text-brand" />
            用量明细
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex items-center rounded-lg border border-border overflow-hidden">
              {RANGE_TABS.map((t) => (
                <button
                  key={t.key}
                  onClick={() => setRange(t.key)}
                  className={cn(
                    "px-3 h-7 text-xs transition-colors cursor-pointer",
                    range === t.key
                      ? "bg-brand/10 text-brand font-semibold"
                      : "text-muted-foreground hover:text-foreground hover:bg-card/60",
                  )}
                >
                  {t.label}
                </button>
              ))}
            </div>
            <input
              type="date"
              value={fromStr}
              onChange={(e) => {
                setFromStr(e.target.value);
                if (e.target.value && toStr) setRange("custom");
              }}
              className="h-7 px-2 text-xs rounded-lg border border-border bg-card text-foreground outline-none focus:border-brand/50 cursor-pointer"
              aria-label="开始日期"
            />
            <span className="text-xs text-muted-foreground">至</span>
            <input
              type="date"
              value={toStr}
              onChange={(e) => {
                setToStr(e.target.value);
                if (fromStr && e.target.value) setRange("custom");
              }}
              className="h-7 px-2 text-xs rounded-lg border border-border bg-card text-foreground outline-none focus:border-brand/50 cursor-pointer"
              aria-label="结束日期"
            />
          </div>
        </div>

        {loading && data ? (
          <div className="py-12 text-center text-xs text-muted-foreground animate-pulse select-none">切换统计范围中…</div>
        ) : details.length === 0 ? (
          <EmptyHint text="暂无用量记录 —— 与模型对话后，此处的 token 与积分数据将实时更新" />
        ) : (
          <div className="overflow-x-auto border border-border rounded-lg select-none">
            <table className="w-full text-left border-collapse text-xs text-muted-foreground">
              <thead>
                <tr className="border-b border-border text-foreground font-semibold">
                  <th className="p-3 whitespace-nowrap">时间</th>
                  <th className="p-3">使用记录</th>
                  <th className="p-3">模型名称</th>
                  <th className="p-3">产品端</th>
                  <th className="p-3 text-right">积分消耗</th>
                </tr>
              </thead>
              <tbody>
                {details.map((r) => (
                  <tr key={r.id} className="border-b border-border/50 last:border-b-0 hover:bg-card/40 transition-colors align-top">
                    <td className="p-3 whitespace-nowrap font-mono text-[11px]">{formatTime(r.createdAt)}</td>
                    <td className="p-3">
                      <div className="text-foreground font-medium">{r.source || "智能对话"}</div>
                      <div className="text-[10px] text-muted-foreground/50 mt-0.5 font-mono">
                        输入 {fmtInt.format(r.inputTokens)} · 输出 {fmtInt.format(r.outputTokens)} tokens
                      </div>
                    </td>
                    <td className="p-3 text-foreground font-medium whitespace-nowrap">{r.model}</td>
                    <td className="p-3">
                      <span className={cn("inline-flex items-center px-1.5 py-0.5 rounded-md text-[10px] font-semibold border leading-none whitespace-nowrap", PRODUCT_COLORS[r.product] ?? PRODUCT_COLORS.System)}>
                        {r.product}
                      </span>
                    </td>
                    <td className="p-3 text-right font-mono font-semibold text-foreground whitespace-nowrap">
                      {formatNumber(r.creditsUsed)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

const RANGE_LABEL = (r: RangeKey) =>
  r === "today" ? "今天" : r === "7d" ? "近 7 天" : r === "30d" ? "近 30 天" : "自定义范围";

function PageHeader({ planLabel }: { planLabel: string | null }) {
  return (
    <div className="space-y-1.5 border-b border-border pb-5 select-none">
      <div className="text-foreground text-2xl font-bold">用量管理</div>
      <p className="text-muted-foreground text-sm">
        {planLabel ? `您当前方案为 ${planLabel}，可查看模型调用的真实 token 用量与积分消耗明细` : "查看您的方案与用量"}
      </p>
    </div>
  );
}

function StatCard({ label, value, icon, hint }: { label: string; value: string; icon: React.ReactNode; hint?: string }) {
  return (
    <div className="bg-card border border-border rounded-lg p-4 flex flex-col justify-between min-h-[100px] shadow-sm select-none">
      <div className="flex justify-between items-start">
        <span className="text-[10px] text-muted-foreground/60 font-semibold tracking-wider uppercase">{label}</span>
        <div className="size-8 rounded-full bg-muted flex items-center justify-center">{icon}</div>
      </div>
      <div>
        <div className="text-foreground text-base font-bold font-mono mt-0.5 truncate">{value}</div>
        {hint && <div className="text-[10px] text-muted-foreground/50 mt-0.5">{hint}</div>}
      </div>
    </div>
  );
}

function EmptyHint({ text }: { text: string }) {
  return (
    <div className="p-10 border border-border border-dashed rounded-lg text-center select-none">
      <div className="size-10 rounded-full bg-card border border-border mx-auto mb-3 flex items-center justify-center text-muted-foreground">
        <Gauge className="size-5" />
      </div>
      <div className="text-xs text-foreground font-semibold">暂无数据</div>
      <p className="text-[10px] text-muted-foreground/50 mt-1">{text}</p>
    </div>
  );
}

function LedgerSection({ ledger }: { ledger: LedgerRow[] }) {
  return (
    <div className="bg-card border border-border rounded-xl p-5 shadow-sm space-y-3 select-none">
      <div className="text-foreground text-sm font-semibold flex items-center gap-1.5">
        <FileText className="size-4 text-brand" />
        积分记录
      </div>
      {ledger.length === 0 ? (
        <EmptyHint text="账户积分流水将在此处展示" />
      ) : (
        <div className="divide-y divide-border/50">
          {ledger.map((row) => (
            <div key={row.id} className="flex items-center justify-between py-2.5 first:pt-0 last:pb-0">
              <div className="min-w-0">
                <div className="text-xs text-foreground font-medium truncate">{row.description}</div>
                <div className="text-[10px] text-muted-foreground/50 mt-0.5">{formatDate(row.createdAt)}</div>
              </div>
              <span className={cn("text-xs font-mono font-bold shrink-0 ml-4", row.amount >= 0 ? "text-success" : "text-destructive")}>
                {row.amount >= 0 ? "+" : ""}
                {formatNumber(row.amount)}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

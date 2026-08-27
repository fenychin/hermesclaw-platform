"use client";

/**
 * 订阅管理（/settings/billing）
 * 版式：权益方案（当前方案 / 到期时间 / 可用积分 / 升级方案）+ 购买记录
 * 数据与用量管理（/settings/usage）完全同源：
 * - GET /api/billing/overview 内部复用 getCurrentPlan + getCreditBalance，
 *   与 GET /api/usage 调用的是同一组服务端函数，余额/方案两页必然一致
 * - 升级权益 → POST /api/billing/subscription（Subscription + Invoice + CreditLedger 入账）
 * - 积分加量包 → POST /api/billing/purchase（Invoice + CreditLedger 入账）
 * - 购买记录即 Invoice paid 行；入账后余额与用量页「总可用积分」实时一致
 */

import React, { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { fetchWithWorkspace } from "@/lib/api-client";
import { cn } from "@/lib/utils";

// ─── 接口类型（与 GET /api/billing/overview 响应一一对应）────────────

interface OverviewPlan {
  planId: string;
  label: string;
  billingMode: string;
  status: string;
  expiresAt: string | null;
  monthlyCredits: number;
  priceCny: number;
}

interface PlanOption {
  planId: string;
  label: string;
  priceCny: number;
  monthlyCredits: number;
  current: boolean;
}

interface TopupPack {
  id: string;
  label: string;
  credits: number;
  priceCny: number;
  validityDays: number;
}

interface PurchaseRow {
  id: string;
  name: string;
  amountCny: number;
  currency: string;
  paidAt: string;
  expiresAt: string;
  invoiceUrl: string | null;
  invoicePdf: string | null;
}

interface OverviewApiResponse {
  plan: OverviewPlan;
  credits: { balance: number };
  plans: PlanOption[];
  packs: TopupPack[];
  purchases: PurchaseRow[];
}

// ─── 展示格式化（图1：2026/08/26 18:19 / ¥50）────────────────────────

function formatDateTime(iso: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}/${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function formatCny(amount: number): string {
  return `¥${Number.isInteger(amount) ? amount : amount.toFixed(2)}`;
}

function formatCredits(value: number): string {
  return value.toLocaleString("zh-CN", { maximumFractionDigits: 2 });
}

// ─── 页面 ────────────────────────────────────────────────────────────

export default function BillingPage() {
  const [data, setData] = useState<OverviewApiResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [upgradeOpen, setUpgradeOpen] = useState(false);
  const [invoiceOpen, setInvoiceOpen] = useState(false);
  const [selectedPlan, setSelectedPlan] = useState<string | null>(null);
  const [acting, setActing] = useState<string | null>(null);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const requestSeqRef = useRef(0);

  const refresh = useCallback(async () => {
    const seq = ++requestSeqRef.current;
    try {
      const res = await fetchWithWorkspace("/api/billing/overview");
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json: OverviewApiResponse = await res.json();
      if (seq === requestSeqRef.current) setData(json);
    } catch {
      toast.error("加载订阅数据失败，请重试");
    } finally {
      if (seq === requestSeqRef.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    // 首次加载：异步函数内联在 effect 内（与 usage 页同构），避免在 effect 中同步触发 setState
    let cancelled = false;
    const seq = ++requestSeqRef.current;
    (async () => {
      try {
        const res = await fetchWithWorkspace("/api/billing/overview");
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const json: OverviewApiResponse = await res.json();
        if (!cancelled && seq === requestSeqRef.current) setData(json);
      } catch {
        if (!cancelled) toast.error("加载订阅数据失败，请重试");
      } finally {
        if (!cancelled && seq === requestSeqRef.current) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [refresh]);

  async function handleUpgrade() {
    if (!data || !selectedPlan || selectedPlan === data.plan.planId) return;
    setActing(`sub:${selectedPlan}`);
    try {
      const res = await fetchWithWorkspace("/api/billing/subscription", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ planId: selectedPlan }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error || `HTTP ${res.status}`);
      toast.success(`已升级至${json.plan.label}，入账 ${formatCredits(json.plan.monthlyCredits)} 积分`);
      setUpgradeOpen(false);
      setSelectedPlan(null);
      await refresh();
    } catch (err) {
      toast.error(err instanceof Error && err.message ? `升级失败：${err.message}` : "升级失败，请重试");
    } finally {
      setActing(null);
    }
  }

  async function handlePurchase(packId: string) {
    setActing(`pack:${packId}`);
    try {
      const res = await fetchWithWorkspace("/api/billing/purchase", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ packId }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error || `HTTP ${res.status}`);
      toast.success("购买成功，积分已到账");
      await refresh();
    } catch (err) {
      toast.error(err instanceof Error && err.message ? `购买失败：${err.message}` : "购买失败，请重试");
    } finally {
      setActing(null);
    }
  }

  async function handleDownloadInvoice(row: PurchaseRow) {
    setDownloadingId(row.id);
    try {
      const res = await fetchWithWorkspace(`/api/billing/invoices/${row.id}/download`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${row.name}.pdf`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch {
      toast.error("发票下载失败，请重试");
    } finally {
      setDownloadingId(null);
    }
  }

  const plan = data?.plan;
  const upgradeablePlans = data?.plans.filter((p) => !p.current && p.planId !== "free") ?? [];
  const atTopTier = data ? data.plans.filter((p) => p.planId !== "free").every((p) => p.current) : false;

  return (
    <div className="mx-auto w-full max-w-5xl px-6 py-10">
      {/* 页头 */}
      <div>
        <h1 className="text-3xl font-semibold tracking-tight">订阅管理</h1>
        <p className="mt-2 text-sm text-muted-foreground">查看当前权益方案与购买记录</p>
      </div>

      {loading && !data ? (
        <div className="mt-10 space-y-8">
          <div>
            <Skeleton className="h-4 w-20" />
            <Skeleton className="mt-3 h-40 w-full rounded-xl" />
          </div>
          <div>
            <Skeleton className="h-4 w-20" />
            <Skeleton className="mt-3 h-32 w-full rounded-xl" />
          </div>
        </div>
      ) : !data ? (
        <div className="mt-10 rounded-xl border border-dashed px-6 py-16 text-center">
          <p className="text-sm text-muted-foreground">订阅数据加载失败</p>
          <Button variant="outline" size="sm" className="mt-4" onClick={() => void refresh()}>
            重试
          </Button>
        </div>
      ) : (
        <div className="mt-10 space-y-10">
          {/* 权益方案 */}
          <section>
            <h2 className="text-sm font-semibold">权益方案</h2>
            <div className="mt-3 divide-y divide-border rounded-xl border bg-card">
              <div className="flex items-center justify-between px-5 py-5">
                <span className="text-sm text-foreground/90">当前方案</span>
                <span className="text-sm font-medium tabular-nums">
                  {plan?.label}
                  {plan?.billingMode ? ` ${plan.billingMode}` : ""}
                </span>
              </div>
              <div className="flex items-center justify-between px-5 py-5">
                <span className="text-sm text-foreground/90">到期时间</span>
                <span className="text-sm font-medium tabular-nums">{formatDateTime(plan?.expiresAt ?? null)}</span>
              </div>
              <div className="flex items-center justify-between px-5 py-5">
                <span className="text-sm text-foreground/90">可用积分</span>
                <span className="text-sm font-medium tabular-nums" title="与用量管理页「总可用积分」同源">
                  {formatCredits(data.credits.balance)}
                </span>
              </div>
              <div className="flex items-center justify-between px-5 py-5">
                <span className="text-sm text-foreground/90">升级方案</span>
                <Button
                  className="bg-success text-success-foreground hover:bg-success/90"
                  onClick={() => setUpgradeOpen(true)}
                >
                  升级权益
                </Button>
              </div>
            </div>
          </section>

          {/* 购买记录 */}
          <section>
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold">购买记录</h2>
              <Button variant="outline" size="sm" onClick={() => setInvoiceOpen(true)}>
                开票管理
              </Button>
            </div>
            <div className="mt-3 overflow-hidden rounded-xl border bg-card">
              {data.purchases.length === 0 ? (
                <div className="px-5 py-12 text-center">
                  <p className="text-sm text-muted-foreground">暂无购买记录</p>
                  <p className="mt-1 text-xs text-muted-foreground/70">
                    升级权益或购买积分加量包后将展示在这里
                  </p>
                </div>
              ) : (
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-border text-left text-xs text-muted-foreground">
                      <th className="px-5 py-3 font-medium">权益名称</th>
                      <th className="border-l border-border/60 px-5 py-3 font-medium">金额</th>
                      <th className="border-l border-border/60 px-5 py-3 font-medium">支付时间</th>
                      <th className="border-l border-border/60 px-5 py-3 font-medium">权益到期时间</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.purchases.map((row) => (
                      <tr key={row.id} className="border-b border-border/50 last:border-0">
                        <td className="px-5 py-4">{row.name}</td>
                        <td className="border-l border-border/60 px-5 py-4 tabular-nums">{formatCny(row.amountCny)}</td>
                        <td className="border-l border-border/60 px-5 py-4 tabular-nums">
                          {formatDateTime(row.paidAt)}
                        </td>
                        <td className="border-l border-border/60 px-5 py-4 tabular-nums">
                          {formatDateTime(row.expiresAt)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </section>
        </div>
      )}

      {/* 升级权益对话框：套餐变更 + 积分加量包直购 */}
      <Dialog open={upgradeOpen} onOpenChange={setUpgradeOpen}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>升级权益</DialogTitle>
            <DialogDescription>
              {data
                ? `选择权益方案立即生效并入账对应积分，当前可用积分 ${formatCredits(data.credits.balance)}`
                : "选择权益方案立即生效并入账对应积分"}
            </DialogDescription>
          </DialogHeader>

          {atTopTier ? (
            <p className="rounded-lg border bg-muted/40 px-4 py-3 text-sm text-muted-foreground">
              当前已是最高权益方案，可按需购买积分加量包
            </p>
          ) : (
            <div className="space-y-2">
              {upgradeablePlans.map((p) => (
                <button
                  key={p.planId}
                  type="button"
                  onClick={() => setSelectedPlan(p.planId)}
                  className={cn(
                    "flex w-full items-center justify-between rounded-lg border px-4 py-3 text-left transition-colors",
                    selectedPlan === p.planId ? "border-brand bg-brand/10" : "hover:bg-muted/50"
                  )}
                >
                  <div>
                    <div className="text-sm font-medium">{p.label}</div>
                    <div className="mt-0.5 text-xs text-muted-foreground">
                      {formatCredits(p.monthlyCredits)} 积分/期 · 连续包月
                    </div>
                  </div>
                  <div className="text-sm font-semibold tabular-nums">
                    {formatCny(p.priceCny)}
                    <span className="ml-0.5 text-xs font-normal text-muted-foreground">/月</span>
                  </div>
                </button>
              ))}
            </div>
          )}

          <div className="border-t pt-4">
            <div className="text-sm font-medium">积分加量包</div>
            <div className="mt-2 space-y-2">
              {(data?.packs ?? []).map((pack) => (
                <div key={pack.id} className="flex items-center justify-between rounded-lg border px-4 py-3">
                  <div>
                    <div className="text-sm font-medium">{pack.label}</div>
                    <div className="mt-0.5 text-xs text-muted-foreground">
                      +{formatCredits(pack.credits)} 积分 · 有效期 {pack.validityDays} 天
                    </div>
                  </div>
                  <div className="flex items-center gap-3">
                    <span className="text-sm font-semibold tabular-nums">{formatCny(pack.priceCny)}</span>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={acting !== null}
                      onClick={() => void handlePurchase(pack.id)}
                    >
                      {acting === `pack:${pack.id}` ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        "购买"
                      )}
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          </div>

          <DialogFooter>
            <Button variant="outline" onClick={() => setUpgradeOpen(false)}>
              关闭
            </Button>
            {!atTopTier && (
              <Button
                className="bg-success text-success-foreground hover:bg-success/90"
                disabled={!selectedPlan || acting !== null}
                onClick={() => void handleUpgrade()}
              >
                {acting?.startsWith("sub:") ? (
                  <>
                    <Loader2 className="mr-1 h-4 w-4 animate-spin" />
                    升级中
                  </>
                ) : (
                  "确认升级"
                )}
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 开票管理对话框：已支付记录 + 电子发票下载 */}
      <Dialog open={invoiceOpen} onOpenChange={setInvoiceOpen}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>开票管理</DialogTitle>
            <DialogDescription>对已支付记录下载电子发票（PDF）</DialogDescription>
          </DialogHeader>
          {data && data.purchases.length > 0 ? (
            <div className="max-h-80 space-y-2 overflow-y-auto">
              {data.purchases.map((row) => (
                <div key={row.id} className="flex items-center justify-between rounded-lg border px-4 py-3">
                  <div>
                    <div className="text-sm font-medium">{row.name}</div>
                    <div className="mt-0.5 text-xs text-muted-foreground">
                      {formatCny(row.amountCny)} · {formatDateTime(row.paidAt)}
                    </div>
                  </div>
                  {row.invoicePdf ? (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={downloadingId !== null}
                      onClick={() => void handleDownloadInvoice(row)}
                    >
                      {downloadingId === row.id ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        "下载 PDF"
                      )}
                    </Button>
                  ) : (
                    <span className="text-xs text-muted-foreground">暂无电子发票</span>
                  )}
                </div>
              ))}
            </div>
          ) : (
            <div className="py-8 text-center text-sm text-muted-foreground">暂无已支付记录</div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}

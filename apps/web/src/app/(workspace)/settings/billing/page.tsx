"use client";

/**
 * 订阅管理（/settings/billing）——「升级权限」重构
 *
 * 参考图 1（暗色会员卡 + 微信/支付宝扫码收银台）：
 * 1. 权益方案 → 计划卡片网格（6 档，含末尾「企业专属会员 ¥7000/月」），
 *    卡片展示一句话卖点 + 核心权益 + 月价/月赠积分，当前档显示徽标。
 * 2. 升级/加量包 → 走真实支付链路：创建订单 → 生成二维码 → 微信/支付宝扫码 →
 *    轮询状态 → 确认入账（PaymentOrder → Invoice + CreditLedger + Subscription）。
 *    （当前为「网关缝 + 模拟通道」，接入真实 SDK 后流程与前端不变。）
 * 3. 数据与用量管理（/settings/usage）完全同源：
 *    getCurrentPlan / getCreditBalance，余额与本期额度两页必然一致。
 *
 * 接口契约（与 /api/billing/* 一一对应）：
 * - GET  /api/billing/overview
 * - POST /api/billing/payment（创建订单）
 * - GET  /api/billing/payment?orderNo=（查询订单）
 * - POST /api/billing/payment/confirm（支付确认入账）
 * - POST /api/billing/invoices/:id/download（开票 PDF）
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import qrcode from "qrcode-generator";
import {
  AlertCircle,
  Check,
  Crown,
  Loader2,
  ShieldCheck,
  Smartphone,
} from "lucide-react";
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
import { useSession } from "next-auth/react";
import { useWorkspaceData } from "@/hooks/use-workspace";
import { isAdmin, type WorkspaceRole } from "@/lib/workspace-roles";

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
  billingMode: string;
  tagline: string;
  features: string[];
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

// ─── 支付相关类型 ────────────────────────────────────────────────────

type PaymentChannel = "wechat" | "alipay";

interface PayTarget {
  type: "subscription" | "topup";
  targetId: string;
  label: string;
  priceCny: number;
  monthlyCredits: number;
  billingMode?: string;
}

interface PayOrder {
  orderNo: string;
  amount: number;
  qrContent: string;
  expiresAt: string;
}

type PayStatus = "creating" | "pending" | "paid" | "failed";

// ─── 展示格式化 ──────────────────────────────────────────────────────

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

/** 用 qrcode-generator 把支付内容渲染成 SVG 二维码 */
function QrImage({ text }: { text: string }) {
  const svg = useMemo(() => {
    try {
      const qr = qrcode(0, "M");
      qr.addData(text);
      qr.make();
      return qr.createSvgTag({ cellSize: 4, margin: 1, scalable: true });
    } catch {
      return null;
    }
  }, [text]);

  if (!svg) {
    return <p className="text-sm text-muted-foreground">二维码生成失败</p>;
  }
  return <div className="rounded-lg bg-white p-2 shadow-sm" dangerouslySetInnerHTML={{ __html: svg }} />;
}

// ─── 页面 ────────────────────────────────────────────────────────────

export default function BillingPage() {
  const { data: session } = useSession();
  const { members, isLoading: membersLoading } = useWorkspaceData();
  const currentRole = members.find(
    (m) => m.email === session?.user?.email,
  )?.role as WorkspaceRole | undefined;
  const isAdminUser = isAdmin(currentRole ?? "VIEWER");

  const [data, setData] = useState<OverviewApiResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [invoiceOpen, setInvoiceOpen] = useState(false);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const requestSeqRef = useRef(0);

  // 支付收银台状态
  const [payOpen, setPayOpen] = useState(false);
  const [payTarget, setPayTarget] = useState<PayTarget | null>(null);
  const [payChannel, setPayChannel] = useState<PaymentChannel>("wechat");
  const [payOrder, setPayOrder] = useState<PayOrder | null>(null);
  const [payStatus, setPayStatus] = useState<PayStatus>("creating");
  const paySeqRef = useRef(0);

  const refresh = useCallback(async () => {
    // 等角色判定完成且为管理员后再拉取，避免非管理员请求被后端 403 拦截
    if (!session || membersLoading || !isAdminUser) return;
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
  }, [session, membersLoading, isAdminUser]);

  useEffect(() => {
    if (!session || membersLoading || !isAdminUser) return;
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
  }, [refresh, session, membersLoading, isAdminUser]);

  /** 打开收银台并创建订单 */
  async function createOrder(target: PayTarget, channel: PaymentChannel) {
    const seq = ++paySeqRef.current;
    setPayStatus("creating");
    setPayOrder(null);
    try {
      const res = await fetchWithWorkspace("/api/billing/payment", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ type: target.type, targetId: target.targetId, channel }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error || `HTTP ${res.status}`);
      if (seq !== paySeqRef.current) return;
      setPayOrder(json.order);
      setPayStatus("pending");
    } catch (err) {
      if (seq !== paySeqRef.current) return;
      setPayStatus("failed");
      toast.error(err instanceof Error && err.message ? `下单失败：${err.message}` : "下单失败，请重试");
    }
  }

  function openPayment(target: PayTarget) {
    setPayTarget(target);
    setPayChannel("wechat");
    setPayOrder(null);
    setPayStatus("creating");
    setPayOpen(true);
    void createOrder(target, "wechat");
  }

  async function handleConfirmPay(orderNo: string) {
    try {
      const res = await fetchWithWorkspace("/api/billing/payment/confirm", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ orderNo }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error || `HTTP ${res.status}`);
      toast.success(`支付成功，已入账 ${formatCredits(json.credits?.balance ?? 0)} 积分`);
      setPayOpen(false);
      setPayTarget(null);
      setPayOrder(null);
      setPayStatus("creating");
      await refresh();
    } catch (err) {
      toast.error(err instanceof Error && err.message ? `支付确认失败：${err.message}` : "支付确认失败");
      setPayStatus("pending");
    }
  }

  // 轮询订单状态
  useEffect(() => {
    if (!payOpen || !payOrder || payStatus !== "pending") return;
    let cancelled = false;
    const timer = setInterval(async () => {
      if (cancelled) return;
      try {
        const res = await fetchWithWorkspace(`/api/billing/payment?orderNo=${encodeURIComponent(payOrder.orderNo)}`);
        if (!res.ok) return;
        const json = await res.json();
        if (json.status === "paid") {
          setPayStatus("paid");
          await handleConfirmPay(payOrder.orderNo);
        } else if (json.status === "failed" || json.status === "closed") {
          setPayStatus("failed");
          toast.error("订单已关闭，请重新发起支付");
        }
      } catch {
        // 忽略瞬时网络错误
      }
    }, 1500);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [payOrder, payStatus]);

  function switchChannel(channel: PaymentChannel) {
    if (payStatus === "creating") return;
    setPayChannel(channel);
    if (payTarget) void createOrder(payTarget, channel);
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

  // ─── 权限守卫：邀约测试阶段仅管理员可访问 ───────────────────────────
  if (!session || membersLoading) {
    return (
      <div className="mx-auto w-full max-w-5xl px-6 py-10 space-y-8 animate-pulse">
        <div className="space-y-2">
          <Skeleton className="h-8 w-32" />
          <Skeleton className="h-4 w-64" />
        </div>
        <Skeleton className="h-40 w-full rounded-xl" />
      </div>
    );
  }

  if (!isAdminUser) {
    return (
      <div className="mx-auto w-full max-w-5xl px-6 py-10">
        <div className="p-10 bg-card border border-border rounded-lg text-center space-y-3">
          <ShieldCheck className="size-8 text-muted-foreground mx-auto" />
          <div className="text-sm font-semibold">仅管理员可访问</div>
          <p className="text-xs text-muted-foreground max-w-sm mx-auto">
            订阅管理当前处于邀约测试阶段，仅工作空间管理员可查看与操作，感谢理解。
          </p>
        </div>
      </div>
    );
  }

  const plan = data?.plan;
  const cards = data?.plans ?? [];

  return (
    <div className="mx-auto w-full max-w-5xl px-6 py-10">
      {/* 页头 */}
      <div>
        <h1 className="text-3xl font-semibold tracking-tight">订阅管理</h1>
        <p className="mt-2 text-sm text-muted-foreground">升级权限、管理积分与购买记录</p>
      </div>

      {loading && !data ? (
        <div className="mt-10 space-y-8">
          <div>
            <Skeleton className="h-4 w-20" />
            <Skeleton className="mt-3 h-28 w-full rounded-xl" />
          </div>
          <div>
            <Skeleton className="h-4 w-20" />
            <Skeleton className="mt-3 h-64 w-full rounded-xl" />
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
          {/* 当前方案概览 */}
          <section className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div className="rounded-xl border bg-card px-5 py-4">
              <div className="text-xs text-muted-foreground">当前方案</div>
              <div className="mt-1.5 flex items-center gap-2 text-lg font-semibold">
                {plan?.label}
                {plan?.billingMode ? (
                  <span className="rounded-md bg-brand/10 px-1.5 py-0.5 text-xs font-medium text-brand">
                    {plan.billingMode}
                  </span>
                ) : null}
              </div>
            </div>
            <div className="rounded-xl border bg-card px-5 py-4">
              <div className="text-xs text-muted-foreground">到期时间</div>
              <div className="mt-1.5 text-lg font-semibold tabular-nums">
                {formatDateTime(plan?.expiresAt ?? null)}
              </div>
            </div>
            <div className="rounded-xl border bg-card px-5 py-4">
              <div className="text-xs text-muted-foreground">可用积分</div>
              <div
                className="mt-1.5 text-lg font-semibold tabular-nums"
                title="与用量管理页「总可用积分」同源"
              >
                {formatCredits(data.credits.balance)}
              </div>
            </div>
          </section>

          {/* 升级权限：计划卡片网格 */}
          <section>
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold">升级权限</h2>
              <span className="text-xs text-muted-foreground">
                微信 / 支付宝扫码支付，即时生效
              </span>
            </div>
            <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {cards.map((p) => {
                const isEnterprise = p.planId === "enterprise";
                const isCurrent = p.current;
                const isFree = p.planId === "free";
                return (
                  <div
                    key={p.planId}
                    className={cn(
                      "flex flex-col rounded-2xl border p-5 transition-colors",
                      isCurrent
                        ? "border-brand bg-brand/5"
                        : isEnterprise
                          ? "border-brand/40 bg-gradient-to-b from-brand/10 to-transparent"
                          : "bg-card",
                    )}
                  >
                    <div className="flex items-center justify-between">
                      <span className="text-sm font-semibold">{p.label}</span>
                      {isCurrent ? (
                        <span className="rounded-full bg-brand/10 px-2 py-0.5 text-xs font-medium text-brand">
                          当前方案
                        </span>
                      ) : isEnterprise ? (
                        <span className="inline-flex items-center gap-1 rounded-full bg-brand/10 px-2 py-0.5 text-xs font-medium text-brand">
                          <Crown className="h-3 w-3" />
                          企业专属
                        </span>
                      ) : null}
                    </div>

                    <div className="mt-3 flex items-baseline gap-1">
                      <span className="text-2xl font-bold tabular-nums">{formatCny(p.priceCny)}</span>
                      <span className="text-xs text-muted-foreground">
                        {p.billingMode || (isFree ? "/长期" : "/月")}
                      </span>
                    </div>
                    <div className="mt-1 text-xs text-muted-foreground">
                      {formatCredits(p.monthlyCredits)} 积分/期
                    </div>

                    <p className="mt-3 text-xs text-muted-foreground">{p.tagline}</p>

                    <ul className="mt-3 flex-1 space-y-1.5">
                      {(p.features ?? []).map((f) => (
                        <li key={f} className="flex items-start gap-1.5 text-xs text-foreground/80">
                          <Check className="mt-0.5 h-3 w-3 shrink-0 text-brand" />
                          <span>{f}</span>
                        </li>
                      ))}
                    </ul>

                    <div className="mt-4">
                      {isCurrent ? (
                        <Button variant="outline" className="w-full" disabled>
                          当前方案
                        </Button>
                      ) : isFree ? (
                        <Button variant="outline" className="w-full" disabled>
                          免费版
                        </Button>
                      ) : (
                        <Button
                          className="w-full bg-success text-success-foreground hover:bg-success/90"
                          onClick={() =>
                            openPayment({
                              type: "subscription",
                              targetId: p.planId,
                              label: p.label,
                              priceCny: p.priceCny,
                              monthlyCredits: p.monthlyCredits,
                              billingMode: p.billingMode,
                            })
                          }
                        >
                          升级
                        </Button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </section>

          {/* 积分加量包：走同一支付链路 */}
          <section>
            <h2 className="text-sm font-semibold">积分加量包</h2>
            <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-3">
              {(data.packs ?? []).map((pack) => (
                <div
                  key={pack.id}
                  className="flex items-center justify-between rounded-xl border bg-card px-4 py-3"
                >
                  <div>
                    <div className="text-sm font-medium">{pack.label}</div>
                    <div className="mt-0.5 text-xs text-muted-foreground">
                      +{formatCredits(pack.credits)} 积分 · 有效期 {pack.validityDays} 天
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-semibold tabular-nums">{formatCny(pack.priceCny)}</span>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() =>
                        openPayment({
                          type: "topup",
                          targetId: pack.id,
                          label: pack.label,
                          priceCny: pack.priceCny,
                          monthlyCredits: pack.credits,
                        })
                      }
                    >
                      扫码购买
                    </Button>
                  </div>
                </div>
              ))}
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

      {/* 微信 / 支付宝扫码收银台 */}
      <Dialog open={payOpen} onOpenChange={(open) => !open && setPayOpen(false)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              扫码支付
              <ShieldCheck className="h-4 w-4 text-brand" />
            </DialogTitle>
            <DialogDescription>
              {payTarget
                ? `${payTarget.label} · ${formatCny(payTarget.priceCny)} · +${formatCredits(payTarget.monthlyCredits)} 积分`
                : "请选择支付方式"}
            </DialogDescription>
          </DialogHeader>

          {/* 支付渠道切换 */}
          <div className="grid grid-cols-2 gap-2">
            {(["wechat", "alipay"] as PaymentChannel[]).map((ch) => {
              const isActive = payChannel === ch;
              return (
                <button
                  key={ch}
                  type="button"
                  disabled={payStatus === "creating"}
                  onClick={() => switchChannel(ch)}
                  className={cn(
                    "flex items-center justify-center gap-2 rounded-lg border px-4 py-2.5 text-sm font-medium transition-colors",
                    isActive
                      ? ch === "wechat"
                        ? "border-green-500/60 bg-green-500/10 text-green-600"
                        : "border-blue-500/60 bg-blue-500/10 text-blue-600"
                      : "hover:bg-muted/50",
                  )}
                >
                  <Smartphone className="h-4 w-4" />
                  {ch === "wechat" ? "微信支付" : "支付宝"}
                </button>
              );
            })}
          </div>

          {/* 二维码 / 状态 */}
          <div className="flex flex-col items-center justify-center py-4">
            {payStatus === "creating" && !payOrder ? (
              <div className="flex flex-col items-center gap-2 py-10 text-muted-foreground">
                <Loader2 className="h-6 w-6 animate-spin" />
                <span className="text-sm">正在创建订单…</span>
              </div>
            ) : payStatus === "failed" && !payOrder ? (
              <div className="flex flex-col items-center gap-3 py-10">
                <AlertCircle className="h-6 w-6 text-destructive" />
                <p className="text-sm text-muted-foreground">下单失败，请重试</p>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => void createOrder(payTarget!, payChannel)}
                >
                  重新下单
                </Button>
              </div>
            ) : payOrder ? (
              <>
                <QrImage text={payOrder.qrContent} />
                <div className="mt-3 flex items-center gap-2 text-sm text-muted-foreground">
                  {payStatus === "paid" ? (
                    <>
                      <Check className="h-4 w-4 text-success" />
                      <span className="font-medium text-success">支付成功</span>
                    </>
                  ) : (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" />
                      <span>请使用{matchMedia("(pointer:coarse)").matches ? "手机" : payChannel === "wechat" ? "微信" : "支付宝"}扫码支付</span>
                    </>
                  )}
                </div>
                <div className="mt-2 text-xs text-muted-foreground">
                  订单号 {payOrder.orderNo} · {formatCny(payOrder.amount)}
                </div>
              </>
            ) : null}
          </div>

          <DialogFooter>
            <Button variant="outline" onClick={() => setPayOpen(false)} disabled={payStatus === "creating"}>
              取消
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 开票管理对话框 */}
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

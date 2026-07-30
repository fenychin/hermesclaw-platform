"use client";

import React, { useEffect, useState } from "react";
import dynamic from "next/dynamic";
import { toast } from "sonner";
import {
  Sparkles,
  Calendar,
  CreditCard,
  Wallet,
  Loader2,
  Download,
  AlertCircle,
  FileText,
  HelpCircle,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { fetchWithWorkspace } from "@/lib/api-client";

// 自动重试的动态导入包装函数，解决 HMR 编译或网络瞬时抖动导致的 ChunkLoadError
const loadComponentWithRetry = <T,>(importFn: () => Promise<T>, retries = 3, interval = 1000): Promise<T> => {
  return new Promise((resolve, reject) => {
    importFn()
      .then(resolve)
      .catch((error) => {
        // 如果是 ChunkLoadError，尝试重新加载
        if (retries === 0) {
          reject(error);
          return;
        }
        setTimeout(() => {
          loadComponentWithRetry(importFn, retries - 1, interval).then(resolve, reject);
        }, interval);
      });
  });
};

// 异步 SSR-safe 导入折线图组件，加载过程中渲染 Skeleton，包含重试容错与泛型类型保留
const UsageChart = dynamic(() => loadComponentWithRetry(() => import("./_components/usage-chart")), {
  ssr: false,
  loading: () => <Skeleton className="h-[300px] w-full bg-card border border-border rounded-lg animate-pulse" />
});

// React 错误边界，防止图表渲染或加载崩溃导致整个账单主页面白屏
class ChartErrorBoundary extends React.Component<{ children: React.ReactNode }, { hasError: boolean }> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError() {
    return { hasError: true };
  }

  override componentDidCatch(error: any, errorInfo: any) {
    console.error("UsageChart load failed:", error, errorInfo);
  }

  override render() {
    if (this.state.hasError) {
      return (
        <div className="w-full h-[300px] bg-card border border-border rounded-lg p-5 flex flex-col items-center justify-center text-center select-none">
          <AlertCircle className="size-8 text-destructive mb-2" />
          <div className="text-foreground text-sm font-semibold mb-1">使用量图表加载失败</div>
          <p className="text-muted-foreground text-xs max-w-xs mb-4">
            可能是网络抖动或组件热重载所致，点击下方按钮尝试重新加载。
          </p>
          <Button
            size="sm"
            onClick={() => {
              this.setState({ hasError: false });
            }}
            className="h-8 rounded-lg bg-card text-foreground border border-border hover:bg-accent text-xs cursor-pointer"
          >
            重试
          </Button>
        </div>
      );
    }

    return this.props.children;
  }
}

interface BillingOverview {
  plan: {
    name: string;
    active: boolean;
    nextBillingDate: string | null;
    amount: number;
    paymentMethod: {
      last4: string;
      brand: string;
    } | null;
  };
  credits: {
    used: number;
    total: number;
    subscription: number;
    dailyReward: number;
    resetDate: string;
  };
  invoices: Array<{
    id: string;
    date: string;
    planName: string;
    amount: number;
    status: string;
  }>;
}

interface UsageDataItem {
  date: string;
  credits: number;
}

// 格式化日期为 "xxxx年x月x日"
const formatDateToChinese = (dateStr: string | null | undefined) => {
  if (!dateStr) return "无即将到来的收费";
  const date = new Date(dateStr);
  if (isNaN(date.getTime())) return dateStr;
  return `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日`;
};

// 渲染卡品牌图标
const renderCardBrandIcon = (brand: string) => {
  const normalized = brand.toLowerCase();
  if (normalized === "visa") {
    return (
      <svg className="size-6 text-chart-3" viewBox="0 0 24 24" fill="currentColor">
        <path d="M12 2A10 10 0 0 0 2 12a10 10 0 0 0 10 10 10 10 0 0 0 10-10A10 10 0 0 0 12 2m5.2 12.8H15L16.2 9h2.2L17.2 14.8m-6-5.8 1 3.5.4-2.1c.1-.8-.4-1.4-1.2-1.4H8.8L8.7 9l2.1.2c.4 0 .4.2.4.6l-1.3 5h2.2L14.7 9h-3.5M6.2 9H4.1L4 9.2c1.7.4 2.8 1.1 3.2 2.2l.8-4H6.2m-1.2 5.8h.4l.6-2.9 2-2.9H6l-1 5.8z"/>
      </svg>
    );
  }
  return <CreditCard className="size-4 text-muted-foreground" />;
};

export default function BillingSettingsPage() {
  const [loading, setLoading] = useState(true);
  const [overview, setOverview] = useState<BillingOverview | null>(null);
  const [usageData, setUsageData] = useState<UsageDataItem[]>([]);

  // 下载发票中的状态记录
  const [downloadingInvoiceId, setDownloadingInvoiceId] = useState<string | null>(null);

  // 1. 初始化拉取数据
  useEffect(() => {
    async function fetchData() {
      try {
        const [overviewRes, usageRes] = await Promise.all([
          fetchWithWorkspace("/api/billing/overview"),
          fetchWithWorkspace("/api/billing/usage?range=current_cycle")
        ]);

        if (overviewRes.ok && usageRes.ok) {
          const overviewJson = await overviewRes.json();
          const usageJson = await usageRes.json();
          setOverview(overviewJson);
          setUsageData(usageJson);
        }
      } catch (err) {
        toast.error("加载账单信息失败，请重试");
      } finally {
        setLoading(false);
      }
    }
    fetchData();
  }, []);

  // 2. 下载 PDF 发票
  const handleDownloadInvoice = async (invoiceId: string) => {
    setDownloadingInvoiceId(invoiceId);
    try {
      const res = await fetchWithWorkspace(`/api/billing/invoices/${invoiceId}/download`);
      if (res.ok) {
        const blob = await res.blob();
        const url = window.URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = `invoice_${invoiceId}.pdf`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        window.URL.revokeObjectURL(url);
        toast.success(`发票 ${invoiceId} 下载成功`);
      } else {
        throw new Error();
      }
    } catch {
      toast.error("发票下载失败");
    } finally {
      setDownloadingInvoiceId(null);
    }
  };

  // 骨架屏加载态呈现
  if (loading || !overview) {
    return (
      <div className="space-y-8 select-none font-sans animate-pulse">
        {/* 标题 */}
        <div className="space-y-1.5 pb-5 border-b border-border">
          <Skeleton className="h-7 w-28 bg-muted" />
          <Skeleton className="h-4 w-72 bg-muted" />
        </div>
        {/* 4格卡片骨架 */}
        <div className="grid grid-cols-4 gap-4">
          {[1, 2, 3, 4].map((i) => (
            <Skeleton key={i} className="h-28 bg-card rounded-lg border border-border" />
          ))}
        </div>
        {/* 积分详情卡片骨架 */}
        <Skeleton className="h-48 bg-card rounded-lg border border-border" />
        {/* 图表骨架 */}
        <Skeleton className="h-[300px] w-full bg-card rounded-lg border border-border" />
      </div>
    );
  }

  // 计算积分进度百分比
  const usedCredits = overview.credits.used;
  const totalCredits = overview.credits.total;
  const usagePercentage = totalCredits > 0
    ? Math.min(100, parseFloat(((usedCredits / totalCredits) * 100).toFixed(1)))
    : 0;

  // 超出 90% 变警告橙 var(--warning)，否则是品牌紫 var(--brand)
  const isExceededWarning = usagePercentage >= 90;
  const progressColor = isExceededWarning ? "bg-warning" : "bg-brand";
  const progressTextColor = isExceededWarning ? "text-warning" : "text-brand";

  return (
    <div className="space-y-8 font-sans">
      {/* 标题 */}
      <div className="space-y-1.5 border-b border-border pb-5 select-none">
        <div className="text-foreground text-2xl font-bold">账单管理</div>
        <p className="text-muted-foreground text-sm">
          查看您的订阅套餐、账户积分使用情况与历史付款发票
        </p>
      </div>

      {/* ==========================================
          区块1：账单概览（4格信息卡，只读展示）
         ========================================== */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 select-none">
        {/* 卡1：当前套餐 */}
        <div className="bg-card border border-border rounded-lg p-4 flex flex-col justify-between min-h-[110px] shadow-sm">
          <div className="flex justify-between items-start">
            <div className="space-y-1">
              <span className="text-[10px] text-muted-foreground/60 font-semibold tracking-wider uppercase">当前套餐</span>
              <div className="text-foreground text-base font-bold flex items-center gap-1.5">
                {overview.plan.name}
                {overview.plan.active && (
                  <span className="inline-flex items-center px-1.5 py-0.5 rounded-md text-[9px] font-bold bg-success/10 text-success border border-success/20 leading-none">
                    Active
                  </span>
                )}
              </div>
            </div>
            <div className="size-8 rounded-full bg-muted flex items-center justify-center text-brand">
              <Sparkles className="size-4" />
            </div>
          </div>
          <div className="text-[10px] text-muted-foreground/50 mt-2">
            套餐变更请联系管理员
          </div>
        </div>

        {/* 卡2：下次续费 */}
        <div className="bg-card border border-border rounded-lg p-4 flex flex-col justify-between min-h-[110px] shadow-sm">
          <div className="flex justify-between items-start">
            <div className="space-y-1">
              <span className="text-[10px] text-muted-foreground/60 font-semibold tracking-wider uppercase">下次续费</span>
              <div className="text-foreground text-sm font-bold mt-0.5 leading-snug">
                {formatDateToChinese(overview.plan.nextBillingDate)}
              </div>
            </div>
            <div className="size-8 rounded-full bg-muted flex items-center justify-center text-muted-foreground">
              <Calendar className="size-4" />
            </div>
          </div>
          <div className="text-[10px] text-muted-foreground/50">
            自动按月结账
          </div>
        </div>

        {/* 卡3：金额 */}
        <div className="bg-card border border-border rounded-lg p-4 flex flex-col justify-between min-h-[110px] shadow-sm">
          <div className="flex justify-between items-start">
            <div className="space-y-1">
              <span className="text-[10px] text-muted-foreground/60 font-semibold tracking-wider uppercase">下次账单金额</span>
              <div className="text-foreground text-lg font-mono font-bold mt-0.5">
                ${overview.plan.amount.toFixed(2)}
              </div>
            </div>
            <div className="size-8 rounded-full bg-muted flex items-center justify-center text-muted-foreground">
              <Wallet className="size-4" />
            </div>
          </div>
          <div className="text-[10px] text-muted-foreground/50">
            含应纳税款金额
          </div>
        </div>

        {/* 卡4：支付方式（只读展示） */}
        <div className="bg-card border border-border rounded-lg p-4 flex flex-col justify-between min-h-[110px] shadow-sm">
          <div className="flex justify-between items-start">
            <div className="space-y-1">
              <span className="text-[10px] text-muted-foreground/60 font-semibold tracking-wider uppercase">支付方式</span>
              {overview.plan.paymentMethod ? (
                <div className="flex items-center gap-1.5 mt-0.5">
                  {renderCardBrandIcon(overview.plan.paymentMethod.brand)}
                  <span className="text-foreground text-xs font-mono font-bold">
                    •••• {overview.plan.paymentMethod.last4}
                  </span>
                </div>
              ) : (
                <div className="text-muted-foreground/50 text-xs mt-1">未设置支付方式</div>
              )}
            </div>
            <div className="size-8 rounded-full bg-muted flex items-center justify-center text-muted-foreground">
              <CreditCard className="size-4" />
            </div>
          </div>
          <div className="text-[10px] text-muted-foreground/50 mt-2">
            支付方式变更请联系管理员
          </div>
        </div>
      </div>

      {/* ==========================================
          区块2：积分使用情况
         ========================================== */}
      <div className="bg-card border border-border rounded-lg p-5 shadow-sm select-none">
        <div className="space-y-3.5">
          <div className="flex justify-between items-end">
            <div className="space-y-0.5">
              <span className="text-xs text-muted-foreground font-medium">账户积分使用</span>
              <div className="text-foreground text-2xl font-bold font-mono">
                {usedCredits} <span className="text-xs text-muted-foreground/50 font-normal">/ {totalCredits}</span>
              </div>
            </div>
            <div className="text-right">
              <span className={`text-[10px] font-bold ${progressTextColor}`}>
                已使用 {usagePercentage}%
              </span>
              <div className="text-[9px] text-muted-foreground/40 mt-0.5">积分剩余</div>
            </div>
          </div>

          {/* 横向进度条 (超出 90% 变橙色) */}
          <div className="w-full h-2.5 bg-muted rounded-full overflow-hidden border border-border/30">
            <div
              className={`h-full transition-all duration-500 rounded-full ${progressColor}`}
              style={{ width: `${usagePercentage}%` }}
            />
          </div>

          {/* 积分构成明细 */}
          <div className="grid grid-cols-2 gap-2 pt-1">
            <div className="flex items-center gap-2 text-xs text-muted-foreground">
              <span className="size-2 rounded-full bg-brand" />
              <span className="truncate">订阅积分: {overview.credits.subscription}</span>
            </div>
            <div className="flex items-center gap-2 text-xs text-muted-foreground">
              <span className="size-2 rounded-full bg-chart-1" />
              <span className="truncate">每日奖励积分: {overview.credits.dailyReward}</span>
            </div>
          </div>
        </div>

        {/* 底部重置时间 */}
        <div className="border-t border-border pt-3 mt-3 text-[10px] text-muted-foreground/60 flex items-center gap-1">
          <span>🔄 积分重置于 {formatDateToChinese(overview.credits.resetDate)}</span>
        </div>
      </div>

      {/* ==========================================
          区块3：本周期每日使用量（折线图）
         ========================================== */}
      <ChartErrorBoundary>
        <UsageChart data={usageData} />
      </ChartErrorBoundary>

      {/* ==========================================
          区块4：发票记录
         ========================================== */}
      <div className="bg-card border border-border rounded-lg p-5 space-y-4">
        <div className="text-foreground text-sm font-semibold select-none flex items-center gap-1.5">
          <FileText className="size-4 text-brand" />
          历史付款发票
        </div>

        {overview.invoices.length === 0 ? (
          /* 发票空态 */
          <div className="p-10 border border-border border-dashed rounded-lg text-center flex flex-col items-center justify-center space-y-3.5 select-none">
            <div className="size-10 rounded-full bg-card border border-border flex items-center justify-center text-muted-foreground">
              <HelpCircle className="size-5" />
            </div>
            <div className="space-y-0.5">
              <div className="text-xs text-foreground font-semibold">暂无发票</div>
              <p className="text-[10px] text-muted-foreground/50">您的发票将在首次付款后显示在此处</p>
            </div>
          </div>
        ) : (
          /* 发票表格 */
          <div className="overflow-x-auto border border-border rounded-lg select-none">
            <table className="w-full text-left border-collapse text-xs text-muted-foreground">
              <thead>
                <tr className="bg-card border-b border-border text-foreground font-semibold">
                  <th className="p-3">发票日期</th>
                  <th className="p-3">订阅套餐</th>
                  <th className="p-3">付款金额</th>
                  <th className="p-3">付款状态</th>
                  <th className="p-3 text-right">操作</th>
                </tr>
              </thead>
              <tbody>
                {overview.invoices.map((inv) => (
                  <tr key={inv.id} className="border-b border-border/50 hover:bg-card/40 transition-colors">
                    <td className="p-3">{inv.date}</td>
                    <td className="p-3 text-foreground font-medium">{inv.planName}</td>
                    <td className="p-3 font-mono font-semibold">${inv.amount.toFixed(2)}</td>
                    <td className="p-3">
                      <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-success">
                        <span className="size-1.5 rounded-full bg-success" />
                        已付清
                      </span>
                    </td>
                    <td className="p-3 text-right">
                      <button
                        onClick={() => handleDownloadInvoice(inv.id)}
                        disabled={downloadingInvoiceId === inv.id}
                        className="inline-flex items-center gap-1 text-[10px] font-semibold text-muted-foreground hover:text-foreground cursor-pointer bg-transparent border-none outline-none"
                      >
                        {downloadingInvoiceId === inv.id ? (
                          <Loader2 className="size-3 animate-spin" />
                        ) : (
                          <Download className="size-3" />
                        )}
                        下载 PDF
                      </button>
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

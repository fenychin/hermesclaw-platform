/**
 * 订阅管理总览 API（GET /api/billing/overview）
 * 与用量管理（GET /api/usage）共用同一真实数据源：
 * - plan：getCurrentPlan（Subscription active 行）
 * - credits.balance：getCreditBalance（CreditLedger 净额，与用量页"总可用积分"一致）
 * - purchases：Invoice 真实购买记录（升级订阅 + 加量包直购落库）
 */
import { NextRequest, NextResponse } from "next/server";
import { buildWorkspaceContext, guardGlobalAdmin, guardRole } from "@/lib/workspace";
import { writeAuditLog } from "@/lib/server/audit";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import {
  BILLING_PERIOD_DAYS,
  getCurrentPlan,
  getCreditBalance,
  PLAN_FEATURES,
  PLAN_LABELS,
  PLAN_MONTHLY_CREDITS,
  PLAN_ORDER,
  PLAN_PRICES,
  PLAN_TAGLINE,
  TOPUP_PACKS,
} from "@/lib/server/model-usage";

export async function GET(req: NextRequest) {
  const session = await auth();
  if (!session?.user?.id) return NextResponse.json({ error: "请先登录" }, { status: 401 });

  try {
    const ctx = await buildWorkspaceContext(req);
    // 订阅管理仅管理员可访问（邀约测试阶段）
    const guard = guardRole(ctx.role, "ADMIN");
    if (guard) return guard;
    // 绕过修复：防止借个人 ws-user-* workspace 的 OWNER 角色绕过上方检查
    const globalGuard = await guardGlobalAdmin();
    if (globalGuard) return globalGuard;

    await writeAuditLog({
      actor: session.user.email || session.user.id,
      action: "billing.overview.view",
      targetType: "workspace",
      targetId: ctx.workspaceId,
      detail: `访问工作空间 ${ctx.workspaceId} 的订阅管理总览`,
      workspaceId: ctx.workspaceId,
      riskLevel: "low",
    });

    const [plan, balance, invoices] = await Promise.all([
      getCurrentPlan(ctx.workspaceId),
      getCreditBalance(session.user.id),
      prisma.invoice.findMany({
        where: { userId: session.user.id, workspaceId: ctx.workspaceId, status: "paid" },
        orderBy: { paidAt: "desc" },
        take: 20,
      }),
    ]);

    const price = PLAN_PRICES[plan.planId] ?? PLAN_PRICES.free;

    return NextResponse.json({
      plan: {
        planId: plan.planId,
        label: plan.label,
        billingMode: price.billingMode,
        status: plan.status,
        expiresAt: plan.currentPeriodEnd,
        monthlyCredits: plan.monthlyCredits,
        priceCny: price.cny,
      },
      credits: { balance },
      plans: PLAN_ORDER.map((id) => ({
        planId: id,
        label: PLAN_LABELS[id] ?? id,
        priceCny: PLAN_PRICES[id].cny,
        monthlyCredits: PLAN_MONTHLY_CREDITS[id] ?? 0,
        billingMode: PLAN_PRICES[id].billingMode,
        tagline: PLAN_TAGLINE[id] ?? "",
        features: PLAN_FEATURES[id] ?? [],
        current: id === plan.planId,
      })),
      packs: TOPUP_PACKS,
      purchases: invoices.map((inv) => {
        const paidAt = inv.paidAt ?? inv.invoiceDate;
        return {
          id: inv.id,
          name: inv.planName || "订阅",
          amountCny: inv.amount,
          currency: inv.currency,
          paidAt: paidAt.toISOString(),
          // 权益到期时间 = 支付时间 + 30 天（月付订阅周期与加量包有效期统一对齐）
          expiresAt: new Date(paidAt.getTime() + BILLING_PERIOD_DAYS * 86_400_000).toISOString(),
          invoiceUrl: inv.stripeInvoiceUrl,
          invoicePdf: inv.stripeInvoicePdf,
        };
      }),
    });
  } catch (error) {
    console.error("[api/billing/overview] 查询订阅总览失败:", error);
    return NextResponse.json({ error: "获取订阅数据失败" }, { status: 500 });
  }
}

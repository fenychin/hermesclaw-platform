/**
 * Subscription API — 订阅状态查询（GET）与套餐升级（POST）
 * 真实落库：
 * - GET：Subscription 最新行（无则视为 free）
 * - POST：事务内「旧行 canceled + 新行 active」+ Invoice（paid）
 *          + CreditLedger（type=subscription，入账 PLAN_MONTHLY_CREDITS[planId]）
 *          入账额度与用量页展示的"本期额度"同源，保证两页口径一致
 */
import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { buildWorkspaceContext, guardGlobalAdmin, guardRole } from "@/lib/workspace";
import { writeAuditLog } from "@/lib/server/audit";
import {
  BILLING_PERIOD_DAYS,
  getCurrentPlan,
  getCreditBalance,
  PLAN_LABELS,
  PLAN_MONTHLY_CREDITS,
  PLAN_PRICES,
} from "@/lib/server/model-usage";

export async function GET(req: NextRequest) {
  const session = await auth();
  if (!session?.user?.id) return NextResponse.json({ error: "请先登录" }, { status: 401 });

  try {
    const ctx = await buildWorkspaceContext(req);

    // 记录查询订阅状态的审计日志
    await writeAuditLog({
      actor: session.user.email || session.user.id,
      action: "billing.subscription.view",
      targetType: "workspace",
      targetId: ctx.workspaceId,
      detail: `查询工作空间 ${ctx.workspaceId} 的订阅状态`,
      workspaceId: ctx.workspaceId,
      riskLevel: "low",
    });

    const sub = await prisma.subscription.findFirst({
      where: { userId: session.user.id, workspaceId: ctx.workspaceId },
      orderBy: { createdAt: "desc" },
    });

    if (!sub) {
      return NextResponse.json({
        planId: "free",
        status: "active",
        renewalDate: null,
      });
    }

    return NextResponse.json({
      planId: sub.planId,
      status: sub.status,
      renewalDate: sub.currentPeriodEnd?.toISOString().split("T")[0] || null,
      cancelAtPeriodEnd: sub.cancelAtPeriodEnd,
    });
  } catch (error) {
    console.error("Failed to get subscription:", error);
    return NextResponse.json({
      planId: "free",
      status: "active",
      renewalDate: null,
    });
  }
}

export async function POST(req: NextRequest) {
  const session = await auth();
  if (!session?.user?.id) return NextResponse.json({ error: "请先登录" }, { status: 401 });

  try {
    const ctx = await buildWorkspaceContext(req);
    // 订阅变更仅管理员可操作（邀约测试阶段）
    const guard = guardRole(ctx.role, "ADMIN");
    if (guard) return guard;
    // 绕过修复：防止借个人 ws-user-* workspace 的 OWNER 角色绕过上方检查
    const globalGuard = await guardGlobalAdmin();
    if (globalGuard) return globalGuard;
    const body = (await req.json().catch(() => null)) as { planId?: string } | null;
    const planId = typeof body?.planId === "string" ? body.planId : "";

    if (!PLAN_LABELS[planId] || !PLAN_PRICES[planId]) {
      return NextResponse.json({ error: "无效的套餐" }, { status: 400 });
    }

    const current = await getCurrentPlan(ctx.workspaceId);
    if (planId === current.planId) {
      return NextResponse.json({ error: "已是当前套餐" }, { status: 400 });
    }

    const now = new Date();
    const periodEnd = new Date(now.getTime() + BILLING_PERIOD_DAYS * 86_400_000);
    const monthlyCredits = PLAN_MONTHLY_CREDITS[planId] ?? 0;

    const result = await prisma.$transaction(async (tx) => {
      // 旧订阅全部置为 canceled（工作区内仅保留一条 active）
      await tx.subscription.updateMany({
        where: { workspaceId: ctx.workspaceId, status: "active" },
        data: { status: "canceled", canceledAt: now },
      });

      const sub = await tx.subscription.create({
        data: {
          userId: session.user.id,
          workspaceId: ctx.workspaceId,
          planId,
          status: "active",
          currentPeriodStart: now,
          currentPeriodEnd: periodEnd,
        },
      });

      const invoice = await tx.invoice.create({
        data: {
          userId: session.user.id,
          workspaceId: ctx.workspaceId,
          subscriptionId: sub.id,
          amount: PLAN_PRICES[planId].cny,
          currency: "cny",
          status: "paid",
          invoiceDate: now,
          paidAt: now,
          planName: `${PLAN_LABELS[planId]} ${PLAN_PRICES[planId].billingMode}`.trim(),
        },
      });

      await tx.creditLedger.create({
        data: {
          userId: session.user.id,
          workspaceId: ctx.workspaceId,
          amount: monthlyCredits,
          type: "subscription",
          description: `订阅入账：${PLAN_LABELS[planId]}（${monthlyCredits} 积分/期）`,
          referenceId: invoice.id,
        },
      });

      return { sub, invoice };
    });

    await writeAuditLog({
      actor: session.user.email || session.user.id,
      action: "billing.subscription.upgrade",
      targetType: "subscription",
      targetId: result.sub.id,
      detail: `套餐变更 ${current.planId} → ${planId}，入账 ${monthlyCredits} 积分`,
      workspaceId: ctx.workspaceId,
      riskLevel: "medium",
    });

    // 返回变更后的最新方案与余额（与 /api/usage 同源）
    const [newPlan, balance] = await Promise.all([
      getCurrentPlan(ctx.workspaceId),
      getCreditBalance(session.user.id),
    ]);

    return NextResponse.json({
      ok: true,
      plan: newPlan,
      credits: { balance },
      invoiceId: result.invoice.id,
    });
  } catch (error) {
    console.error("[api/billing/subscription] 套餐变更失败:", error);
    return NextResponse.json({ error: "套餐变更失败" }, { status: 500 });
  }
}

/**
 * 支付确认 API（POST /api/billing/payment/confirm）
 * body: { orderNo }
 * 前端轮询到订单 status=paid 后调用，触发入账事务：
 * - subscription：旧订阅 canceled + 新订阅 active + Invoice(paid) + CreditLedger(subscription)
 * - topup：Invoice(paid) + CreditLedger(purchase)
 * 与 /api/billing/subscription、/api/billing/purchase 同源，保证余额与用量页一致。
 */
import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { buildWorkspaceContext, guardGlobalAdmin, guardRole } from "@/lib/workspace";
import { writeAuditLog } from "@/lib/server/audit";
import { fulfilPaymentOrder } from "@/lib/server/payment";
import { getCurrentPlan, getCreditBalance } from "@/lib/server/model-usage";
import { prisma } from "@/lib/prisma";

export async function POST(req: NextRequest) {
  const session = await auth();
  if (!session?.user?.id) return NextResponse.json({ error: "请先登录" }, { status: 401 });

  try {
    const ctx = await buildWorkspaceContext(req);
    // 支付确认仅管理员可操作（邀约测试阶段）
    const guard = guardRole(ctx.role, "ADMIN");
    if (guard) return guard;
    // 绕过修复：防止借个人 ws-user-* workspace 的 OWNER 角色绕过上方检查
    const globalGuard = await guardGlobalAdmin();
    if (globalGuard) return globalGuard;
    const body = (await req.json().catch(() => null)) as { orderNo?: string } | null;
    const orderNo = typeof body?.orderNo === "string" ? body.orderNo : "";

    if (!orderNo) {
      return NextResponse.json({ error: "缺少订单号" }, { status: 400 });
    }

    const order = await prisma.paymentOrder.findUnique({ where: { orderNo } });
    if (!order) {
      return NextResponse.json({ error: "订单不存在" }, { status: 404 });
    }
    if (order.workspaceId !== ctx.workspaceId) {
      return NextResponse.json({ error: "无权访问该订单" }, { status: 403 });
    }
    if (order.status !== "paid") {
      return NextResponse.json({ error: "订单未支付" }, { status: 400 });
    }

    const result = await fulfilPaymentOrder(orderNo);

    await writeAuditLog({
      actor: session.user.email || session.user.id,
      action: "billing.payment.confirm",
      targetType: "invoice",
      targetId: result.id,
      detail: `支付确认入账：${result.planId}（+${result.credits} 积分）`,
      workspaceId: ctx.workspaceId,
      riskLevel: "medium",
    });

    const [plan, balance] = await Promise.all([
      getCurrentPlan(ctx.workspaceId),
      getCreditBalance(session.user.id),
    ]);

    return NextResponse.json({
      ok: true,
      confirmed: result,
      plan,
      credits: { balance },
    });
  } catch (error) {
    console.error("[api/billing/payment/confirm] 支付确认失败:", error);
    return NextResponse.json({ error: error instanceof Error ? error.message : "支付确认失败" }, { status: 500 });
  }
}

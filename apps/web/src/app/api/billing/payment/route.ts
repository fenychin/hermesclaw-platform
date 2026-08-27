/**
 * 支付订单 API
 * - POST /api/billing/payment：创建微信 / 支付宝收银台订单
 *   body: { type: "subscription" | "topup", targetId, channel: "wechat" | "alipay" }
 *   返回 orderNo / amount / qrContent（前端用 qrcode-generator 渲染二维码）
 * - GET /api/billing/payment?orderNo=：查询订单状态（pending → paid/failed/closed）
 *   模拟通道下，pending 超过延迟阈值后会自动置为 paid，端到端打通"扫码支付"
 */
import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { buildWorkspaceContext, guardGlobalAdmin, guardRole } from "@/lib/workspace";
import { writeAuditLog } from "@/lib/server/audit";
import {
  CHANNEL_LABELS,
  createPaymentOrder,
  getPaymentOrderStatus,
} from "@/lib/server/payment";

export async function POST(req: NextRequest) {
  const session = await auth();
  if (!session?.user?.id) return NextResponse.json({ error: "请先登录" }, { status: 401 });

  try {
    const ctx = await buildWorkspaceContext(req);
    // 支付下单仅管理员可操作（邀约测试阶段）
    const guard = guardRole(ctx.role, "ADMIN");
    if (guard) return guard;
    // 绕过修复：防止借个人 ws-user-* workspace 的 OWNER 角色绕过上方检查
    const globalGuard = await guardGlobalAdmin();
    if (globalGuard) return globalGuard;
    const body = (await req.json().catch(() => null)) as {
      type?: string;
      targetId?: string;
      channel?: string;
    } | null;

    const type = body?.type === "topup" ? "topup" : body?.type === "subscription" ? "subscription" : "";
    const targetId = typeof body?.targetId === "string" ? body.targetId : "";
    const channel = body?.channel === "alipay" ? "alipay" : body?.channel === "wechat" ? "wechat" : "";

    if (!type || !targetId || !channel) {
      return NextResponse.json({ error: "参数不完整" }, { status: 400 });
    }

    const order = await createPaymentOrder({
      type,
      targetId,
      channel,
      userId: session.user.id,
      workspaceId: ctx.workspaceId,
    });

    await writeAuditLog({
      actor: session.user.email || session.user.id,
      action: "billing.payment.create",
      targetType: "payment_order",
      targetId: order.orderNo,
      detail: `创建${CHANNEL_LABELS[channel]}收银台订单 ¥${order.amount}（${type}:${targetId}）`,
      workspaceId: ctx.workspaceId,
      riskLevel: "medium",
    });

    return NextResponse.json({ ok: true, order });
  } catch (error) {
    console.error("[api/billing/payment] 创建订单失败:", error);
    return NextResponse.json({ error: error instanceof Error ? error.message : "创建订单失败" }, { status: 500 });
  }
}

export async function GET(req: NextRequest) {
  const session = await auth();
  if (!session?.user?.id) return NextResponse.json({ error: "请先登录" }, { status: 401 });

  try {
    const ctx = await buildWorkspaceContext(req);
    // 支付查询仅管理员可访问（邀约测试阶段）
    const guard = guardRole(ctx.role, "ADMIN");
    if (guard) return guard;
    // 绕过修复：防止借个人 ws-user-* workspace 的 OWNER 角色绕过上方检查
    const globalGuard = await guardGlobalAdmin();
    if (globalGuard) return globalGuard;
    const { searchParams } = new URL(req.url);
    const orderNo = searchParams.get("orderNo") ?? "";

    if (!orderNo) {
      return NextResponse.json({ error: "缺少订单号" }, { status: 400 });
    }

    const { order, autoPaid } = await getPaymentOrderStatus(orderNo);

    // 仅允许查看本工作区的订单（跨租户隔离）
    if (order.workspaceId !== ctx.workspaceId) {
      return NextResponse.json({ error: "无权访问该订单" }, { status: 403 });
    }

    return NextResponse.json({
      ok: true,
      autoPaid,
      status: order.status,
      amount: order.amount,
      channel: order.channel,
      paidAt: order.paidAt?.toISOString() ?? null,
    });
  } catch (error) {
    console.error("[api/billing/payment] 查询订单失败:", error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "查询订单失败" },
      { status: 500 },
    );
  }
}

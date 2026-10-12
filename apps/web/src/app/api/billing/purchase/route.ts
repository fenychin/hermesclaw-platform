/**
 * 积分加量包直购 API（POST /api/billing/purchase）
 * body: { packId }
 * 真实落库（事务）：
 * - Invoice（paid，planName=积分加量包）
 * - CreditLedger（type=purchase，referenceId=invoiceId，余额即时生效）
 * 入账后 CreditLedger 净额增长 → 用量管理页"总可用积分"与订阅页余额同步
 */
import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { buildWorkspaceContext, guardGlobalAdmin, guardRole } from "@/lib/workspace";
import { writeAuditLog } from "@/lib/server/audit";
import { TOPUP_PACKS } from "@/lib/server/model-usage";

export async function POST(req: NextRequest) {
  const session = await auth();
  if (!session?.user?.id) return NextResponse.json({ error: "请先登录" }, { status: 401 });

  try {
    const ctx = await buildWorkspaceContext(req);
    // 加量包购买仅管理员可操作（邀约测试阶段）
    const guard = guardRole(ctx.role, "ADMIN");
    if (guard) return guard;
    // 绕过修复：防止借个人 ws-user-* workspace 的 OWNER 角色绕过上方检查
    const globalGuard = await guardGlobalAdmin();
    if (globalGuard) return globalGuard;
    const body = (await req.json().catch(() => null)) as { packId?: string } | null;
    const packId = typeof body?.packId === "string" ? body.packId : "";

    const pack = TOPUP_PACKS.find((p) => p.id === packId);
    if (!pack) {
      return NextResponse.json({ error: "无效的加量包" }, { status: 400 });
    }

    const now = new Date();
    const invoice = await prisma.$transaction(async (tx) => {
      const inv = await tx.invoice.create({
        data: {
          userId: session.user.id,
          workspaceId: ctx.workspaceId,
          amount: pack.priceCny,
          currency: "cny",
          status: "paid",
          invoiceDate: now,
          paidAt: now,
          planName: `${pack.label}（+${pack.credits.toLocaleString("zh-CN")} 积分）`,
        },
      });

      await tx.creditLedger.create({
        data: {
          userId: session.user.id,
          workspaceId: ctx.workspaceId,
          amount: pack.credits,
          type: "purchase",
          description: `购买${pack.label}：+${pack.credits.toLocaleString("zh-CN")} 积分（有效期 ${pack.validityDays} 天）`,
          referenceId: inv.id,
        },
      });

      return inv;
    });

    await writeAuditLog({
      actor: session.user.email || session.user.id,
      action: "billing.purchase.topup",
      targetType: "invoice",
      targetId: invoice.id,
      detail: `购买${pack.label} ¥${pack.priceCny}，入账 ${pack.credits} 积分`,
      workspaceId: ctx.workspaceId,
      riskLevel: "medium",
    });

    const balance = await prisma.creditLedger.aggregate({
      where: { userId: session.user.id },
      _sum: { amount: true },
    });

    return NextResponse.json({
      ok: true,
      purchase: {
        id: invoice.id,
        name: invoice.planName,
        amountCny: invoice.amount,
        paidAt: invoice.paidAt?.toISOString() ?? invoice.invoiceDate.toISOString(),
      },
      credits: { balance: balance._sum.amount ?? 0 },
    });
  } catch (error) {
    console.error("[api/billing/purchase] 加量包购买失败:", error);
    return NextResponse.json({ error: "购买失败" }, { status: 500 });
  }
}

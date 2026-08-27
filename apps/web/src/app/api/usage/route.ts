import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { buildWorkspaceContext, guardGlobalAdmin } from "@/lib/workspace";
import { isAdmin } from "@/lib/workspace-roles";
import {
  getModelUsagePageData,
  getCurrentPlan,
  getCreditBalance,
  getRecentCreditLedger,
  resolveUsageRange,
} from "@/lib/server/model-usage";

/**
 * 用量管理页数据源（GET /api/usage）
 * 全部为真实数据：
 * - usage：ModelUsageRecord 聚合（LLM 调用时按上游返回的真实 token usage 落库）
 * - plan：当前订阅方案
 * - credits：CreditLedger 积分余额与流水
 */
export async function GET(req: NextRequest) {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: "请先登录" }, { status: 401 });
  }

  try {
    const ctx = await buildWorkspaceContext(req);

    // 邀约测试阶段：用量管理仅管理员（OWNER / ADMIN）可见
    if (!isAdmin(ctx.role)) {
      return NextResponse.json({ error: "仅管理员可访问用量数据" }, { status: 403 });
    }

    // 绕过修复：防止用户借个人 ws-user-* workspace 的 OWNER 角色绕过上方检查
    const globalGuard = await guardGlobalAdmin();
    if (globalGuard) return globalGuard;

    const { searchParams } = new URL(req.url);
    const range = resolveUsageRange(
      searchParams.get("range") ?? undefined,
      searchParams.get("from") ?? undefined,
      searchParams.get("to") ?? undefined,
    );

    const [usage, plan, creditBalance, ledger] = await Promise.all([
      getModelUsagePageData(ctx.workspaceId, range),
      getCurrentPlan(ctx.workspaceId),
      getCreditBalance(session.user.id),
      getRecentCreditLedger(session.user.id),
    ]);

    return NextResponse.json({
      plan,
      credits: { balance: creditBalance, ledger },
      range: { from: range.from.toISOString(), to: range.to.toISOString(), days: range.days },
      totals: usage.totals,
      byModel: usage.byModel,
      byDay: usage.byDay,
      details: usage.details,
    });
  } catch (error) {
    console.error("[api/usage] 查询用量失败:", error);
    return NextResponse.json({ error: "获取用量数据失败" }, { status: 500 });
  }
}

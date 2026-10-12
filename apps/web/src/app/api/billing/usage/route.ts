/**
 * Usage API — 积分用量历史（近 N 天）
 * Phase 2 修复: 从 CreditLedger 查询真实用量（替换 Math.sin mock）
 * 时区口径: 按北京时间（+8）切日，与主用量页 /api/usage 的 dayKeyCST 同源
 */
import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { buildWorkspaceContext, guardGlobalAdmin, guardRole } from "@/lib/workspace";
import { writeAuditLog } from "@/lib/server/audit";
import { cstDayStart, dayKeyCST } from "@/lib/server/model-usage";

export async function GET(req: NextRequest) {
  const session = await auth();
  if (!session?.user?.id) return NextResponse.json({ error: "请先登录" }, { status: 401 });

  try {
    const ctx = await buildWorkspaceContext(req);
    // 订阅用量仅管理员可访问（邀约测试阶段）
    const guard = guardRole(ctx.role, "ADMIN");
    if (guard) return guard;
    // 绕过修复：防止借个人 ws-user-* workspace 的 OWNER 角色绕过上方检查
    const globalGuard = await guardGlobalAdmin();
    if (globalGuard) return globalGuard;
    const { searchParams } = new URL(req.url);
    const range = searchParams.get("range") || "current_cycle";
    const days = range === "current_cycle" ? 30 : parseInt(range) || 30;

    // 记录访问使用量历史审计日志
    await writeAuditLog({
      actor: session.user.email || session.user.id,
      action: "billing.usage.view",
      targetType: "workspace",
      targetId: ctx.workspaceId,
      detail: `查询工作空间 ${ctx.workspaceId} 最近 ${days} 天的积分用量`,
      workspaceId: ctx.workspaceId,
      riskLevel: "low",
    });

    // 北京时间日键窗口：今天-(days-1) … 今天，与输出填充窗口严格一致。
    // 旧实现 startDate 取服务器本地时区零点（setHours），存在时区口径漂移，
    // 且查询窗口比填充窗口多出一天（首日数据被填充循环丢弃）。
    const todayKey = dayKeyCST(new Date());
    const fromDay = new Date(`${todayKey}T00:00:00.000Z`);
    fromDay.setUTCDate(fromDay.getUTCDate() - (days - 1));
    const dayKeys: string[] = [];
    for (let i = 0; i < days; i++) {
      const d = new Date(fromDay.getTime() + i * 86_400_000);
      dayKeys.push(d.toISOString().slice(0, 10));
    }
    const startDate = cstDayStart(dayKeys[0]);

    // 查询最近 N 天的积分消费（负数 = 使用）
    const usages = await prisma.creditLedger.findMany({
      where: {
        userId: session.user.id,
        workspaceId: ctx.workspaceId,
        amount: { lt: 0 }, // 只查消费记录
        createdAt: { gte: startDate },
      },
      orderBy: { createdAt: "asc" },
      select: { amount: true, createdAt: true },
    });

    // 按北京时间日键聚合（旧实现用本地时区 getMonth/getDate，跨时区部署时曲线错位）
    const dailyMap = new Map<string, number>();
    for (const u of usages) {
      const key = dayKeyCST(u.createdAt);
      dailyMap.set(key, (dailyMap.get(key) || 0) + Math.abs(u.amount));
    }

    // 填充 N 天完整数据（M/D 展示格式保持不变，仅日界改为北京时间）
    const data = dayKeys.map((key) => {
      const dateStr = `${Number(key.slice(5, 7))}/${Number(key.slice(8, 10))}`;
      return {
        date: dateStr,
        credits: parseFloat((dailyMap.get(key) || 0).toFixed(1)),
      };
    });

    return NextResponse.json(data);
  } catch (error) {
    console.error("Failed to fetch usage data:", error);
    return NextResponse.json([]);
  }
}

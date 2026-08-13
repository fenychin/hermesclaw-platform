/**
 * GET /api/mvp/audit?traceId=xxx
 *
 * MVP：从 Prisma AuditLog 表拉取本任务的审计条目（含 traceId 关联）。
 * 用于演示 §6 / §8.1「关键操作须留痕」的 MVP 落地。
 */
import { NextRequest } from "next/server";
import { prisma } from "@/lib/prisma";

export const runtime = "nodejs";

export async function GET(req: NextRequest) {
  const traceId = req.nextUrl.searchParams.get("traceId");
  if (!traceId) {
    return Response.json(
      { ok: false, error: { message: "缺少 traceId" } },
      { status: 400 },
    );
  }

  // MVP 范围：直接查 AuditLog；不带严格 RBAC（演示页面已隔离在 /workspace/chat/mvp）
  const entries = await prisma.auditLog.findMany({
    where: { traceId },
    orderBy: { createdAt: "asc" },
    select: {
      id: true,
      action: true,
      actor: true,
      targetType: true,
      targetId: true,
      detail: true,
      riskLevel: true,
      automationLevel: true,
      traceId: true,
      workflowRunId: true,
      status: true,
      triggeredBy: true,
      createdAt: true,
    },
  });

  return Response.json({
    ok: true,
    traceId,
    count: entries.length,
    entries,
  });
}

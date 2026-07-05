/**
 * M8 API: 审计追溯查询
 *
 * 任务 5 要求：每个关键状态展示旁提供 auditTraceId 跳转/复制入口。
 * 此 API 根据 targetId（如 runtimeId/checkpointId）拉取 AuditLog 列表。
 *
 * @module apps/web
 */

import { NextResponse } from "next/server"
import { z } from "zod"
import { auth } from "@/lib/auth"
import { prisma } from "@/lib/prisma"

const QuerySchema = z.object({
  targetId: z.string().min(1),
  workspaceId: z.string().min(1),
  limit: z.coerce.number().int().min(1).max(200).default(50),
})

export async function GET(request: Request) {
  try {
    const session = await auth()
    if (!session?.user) {
      return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 })
    }

    const { searchParams } = new URL(request.url)
    const parsed = QuerySchema.safeParse({
      targetId: searchParams.get("targetId") ?? "",
      workspaceId: searchParams.get("workspaceId") ?? "default",
      limit: searchParams.get("limit") ?? 50,
    })
    if (!parsed.success) {
      return NextResponse.json({ success: false, error: "Invalid query" }, { status: 400 })
    }

    const { targetId, workspaceId, limit } = parsed.data

    // 1. 直接按 targetId 查询（精确匹配）
    const directMatches = await prisma.auditLog.findMany({
      where: {
        workspaceId,
        targetId,
      },
      orderBy: { createdAt: "desc" },
      take: limit,
    })

    // 2. 通过 workflowRunId 关联查询（如果 targetId 是一个 workflowRunId）
    const workflowMatches = await prisma.auditLog.findMany({
      where: {
        workspaceId,
        workflowRunId: targetId,
      },
      orderBy: { createdAt: "desc" },
      take: limit,
    })

    // 合并并去重
    const seen = new Set<string>()
    const traces = [...directMatches, ...workflowMatches]
      .filter((t) => {
        if (seen.has(t.id)) return false
        seen.add(t.id)
        return true
      })
      .map((t) => ({
        id: t.id,
        action: t.action,
        detail: t.detail,
        actor: t.actor,
        targetType: t.targetType,
        targetId: t.targetId,
        riskLevel: t.riskLevel,
        workflowRunId: t.workflowRunId,
        createdAt: t.createdAt.toISOString(),
        workspaceId: t.workspaceId,
      }))

    return NextResponse.json({
      success: true,
      data: {
        traces,
        total: traces.length,
        targetId,
      },
    })
  } catch (err: any) {
    return NextResponse.json(
      { success: false, error: err.message ?? "Internal error" },
      { status: 500 },
    )
  }
}
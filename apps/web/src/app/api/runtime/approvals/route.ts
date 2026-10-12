/**
 * M8 API: Runtime 审批列表查询
 *
 * 数据来源：RuntimeApprovalExecution + ApprovalCheckpoint（持久化 DB）
 *
 * M8 关键设计：
 * - 直接查询 DB 持久化记录，进程重启后仍能返回正确状态（M8 前置任务保证）
 * - 通过 inputSnapshot 中的 domain 字段做过滤（Hermes vs OpenClaw）
 * - source 字段明确标识数据来自 memory 还是 db
 *
 * @module apps/web
 */

import { NextResponse } from "next/server"
import { z } from "zod"
import { buildWorkspaceContext, UnauthorizedError } from "@/lib/workspace"
import {
  listRuntimeApprovalsByWorkspace,
  type RuntimeApprovalRequest,
} from "@/lib/server/runtime-approval-binding"

const QuerySchema = z.object({
  status: z
    .enum(["pending", "approved", "rejected", "expired", "executing", "executed", "failed"])
    .optional(),
  domain: z.enum(["hermes", "openclaw"]).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
})

export async function GET(request: Request) {
  try {
    // P1 租户隔离修复（2026-09-03）：workspaceId 一律取会话解析结果，
    // 不再信任查询串（原先任何登录用户可枚举任意 workspace 的待审批清单）。
    const ctx = await buildWorkspaceContext(request)

    const { searchParams } = new URL(request.url)
    const parsed = QuerySchema.safeParse({
      status: searchParams.get("status") ?? undefined,
      domain: searchParams.get("domain") ?? undefined,
      page: searchParams.get("page") ?? 1,
      pageSize: searchParams.get("pageSize") ?? 20,
    })
    if (!parsed.success) {
      return NextResponse.json(
        { success: false, error: "Invalid query: " + parsed.error.issues.map((i) => i.message).join(", ") },
        { status: 400 },
      )
    }

    const result = await listRuntimeApprovalsByWorkspace(ctx.workspaceId, {
      status: parsed.data.status,
      domain: parsed.data.domain,
      page: parsed.data.page,
      pageSize: parsed.data.pageSize,
    })

    return NextResponse.json({
      success: true,
      data: {
        approvals: result.requests.map((r) => serializeRequest(r)),
        total: result.total,
        page: parsed.data.page,
        pageSize: parsed.data.pageSize,
        dataSource: "db-persistent",
      },
    })
  } catch (err) {
    if (err instanceof UnauthorizedError) {
      return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 })
    }
    const message = err instanceof Error ? err.message : "Internal error"
    return NextResponse.json(
      { success: false, error: message },
      { status: 500 },
    )
  }
}

/**
 * 序列化 RuntimeApprovalRequest 为前端友好格式
 */
function serializeRequest(r: RuntimeApprovalRequest) {
  return {
    checkpointId: r.checkpointId,
    operationType: r.operationType,
    domain: r.domain,
    requestedBy: r.requestedBy,
    workspaceId: r.workspaceId,
    requestedAt: r.requestedAt instanceof Date ? r.requestedAt.toISOString() : String(r.requestedAt),
    expiresAt: r.expiresAt instanceof Date ? r.expiresAt.toISOString() : String(r.expiresAt),
    status: r.status,
    riskLevel: r.checkpoint.riskLevel,
    automationLevel: r.checkpoint.automationLevel,
    actionSummary: r.checkpoint.actionSummary,
    payload: r.payload,
    decidedBy: r.decidedBy,
    decidedAt: r.decidedAt instanceof Date ? r.decidedAt.toISOString() : r.decidedAt,
    rejectionReason: r.rejectionReason,
    executionResult: r.executionResult,
    executionError: r.executionError,
    compensationStatus: r.compensationStatus,
    compensationError: r.compensationError,
    executedAt: r.executedAt instanceof Date ? r.executedAt.toISOString() : r.executedAt,
    completedAt: r.completedAt instanceof Date ? r.completedAt.toISOString() : r.completedAt,
    source: r.source,
  }
}
/**
 * M8 API: Runtime 审批决策
 *
 * 任务 3：审批人批准/拒绝 Runtime 高风险操作。
 * 复用通用 approval.ts 的 decideApprovalCheckpoint，
 * 再调用 runtime-approval-binding.ts 的 resolveRuntimeApproval 同步更新 RuntimeApprovalExecution。
 *
 * @module apps/web
 */

import { NextResponse } from "next/server"
import { z } from "zod"
import { auth } from "@/lib/auth"
import { decideApprovalCheckpoint } from "@/lib/server/approval"
import { resolveRuntimeApproval } from "@/lib/server/runtime-approval-binding"

const BodySchema = z.object({
  decision: z.enum(["approved", "rejected"]),
  decidedBy: z.string().min(1),
  reason: z.string().optional(),
  workspaceId: z.string().min(1),
})

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const session = await auth()
    if (!session?.user) {
      return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 })
    }

    // AGENTS.md §6.5：MEMBER 只能审批自己提交的请求（防止越权）
    if (session.user.role !== "ADMIN" && session.user.role !== "OWNER") {
      return NextResponse.json(
        { success: false, error: "Forbidden: Only ADMIN/OWNER can decide Runtime approvals" },
        { status: 403 },
      )
    }

    const { id: checkpointId } = await params
    if (!checkpointId) {
      return NextResponse.json({ success: false, error: "Missing checkpointId" }, { status: 400 })
    }

    const body = await request.json()
    const parsed = BodySchema.safeParse(body)
    if (!parsed.success) {
      return NextResponse.json(
        { success: false, error: "Invalid body: " + parsed.error.issues.map((i) => i.message).join(", ") },
        { status: 400 },
      )
    }

    // 1. 调用通用审批服务做决策（写入 ApprovalCheckpoint 表）
    const checkpoint = await decideApprovalCheckpoint(
      checkpointId,
      parsed.data.decision,
      parsed.data.decidedBy,
      parsed.data.reason,
      {
        writeAuditLog: async (input) => {
          const { writeAuditLog } = await import("@/lib/server/audit")
          await writeAuditLog(input)
        },
      },
    )

    // 2. 同步更新 RuntimeApprovalExecution 表（M8 持久化）
    try {
      await resolveRuntimeApproval(
        checkpointId,
        parsed.data.decision,
        parsed.data.decidedBy,
        parsed.data.reason,
      )
    } catch (execErr) {
      // Runtime 专用同步失败不应阻断主流程——决策已经在通用审批表落库
      console.error(
        "[RuntimeApprovalDecide] RuntimeApprovalExecution sync failed (non-fatal):",
        execErr,
      )
    }

    return NextResponse.json({
      success: true,
      data: {
        checkpointId,
        decision: parsed.data.decision,
        decidedBy: parsed.data.decidedBy,
        riskLevel: checkpoint.riskLevel,
        automationLevel: checkpoint.automationLevel,
      },
    })
  } catch (err: any) {
    return NextResponse.json(
      { success: false, error: err.message ?? "Internal error" },
      { status: 500 },
    )
  }
}
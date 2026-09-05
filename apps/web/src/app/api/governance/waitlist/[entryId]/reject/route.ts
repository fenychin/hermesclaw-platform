/**
 * POST /api/governance/waitlist/[entryId]/reject
 *
 * 三域归属：Hermes / Governance
 *
 * 拒绝 WaitlistEntry：
 *   1. 校验 entry 状态为 PENDING（幂等：已 REJECTED 直接返回）
 *   2. 更新 entry.status=REJECTED + rejectReason + reviewerId
 *   3. 不签发邀约，不创建 Campaign
 *
 * RBAC：ADMIN+
 *
 * Request Body: { reason?: string }
 *
 * P3 修复：
 *   - N-05: 事务内条件 UPDATE 防 TOCTOU 竞态（与 approve 一致）
 *   - N-06: 添加速率限制（与 approve 一致，每用户每分钟 20 次）
 *   - N-11: reason 字段长度限制（max 500）
 */
import { NextResponse } from "next/server"
import { z } from "zod"
import { prisma } from "@/lib/prisma"
import {
  withRBAC,
  type RouteContext,
} from "@/lib/server/api-handler"
import { writeAuditLog } from "@/lib/server/audit"
import { AuditAction } from "@orrix/agent-os/event-contracts"
import { rateLimitDistributed } from "@/lib/rate-limit"
import { SYSTEM_WORKSPACE_ID } from "@/lib/server/system-workspace"

// P3 N-11 修复：reason 字段长度限制
const rejectBodySchema = z.object({
  reason: z.string().max(500).optional(),
}).strict()

export const POST = withRBAC<RouteContext<{ entryId: string }>>(
  async (request, ctx, routeContext) => {
    const reviewerId = ctx.userId ?? "system"
    const { entryId } = await routeContext.params
    const workspaceId = ctx.workspaceId

    if (!workspaceId) {
      return NextResponse.json(
        { success: false, error: "NO_WORKSPACE", message: "缺少 workspace 上下文" },
        { status: 400 },
      )
    }

    // P3 N-06 修复：添加速率限制（与 approve 一致）
    if (ctx.userId && !(await rateLimitDistributed(`governance:reject:${ctx.userId}`, 20, 60_000))) {
      return NextResponse.json(
        { success: false, error: "RATE_LIMITED", message: "操作过于频繁，请稍后再试" },
        { status: 429 },
      )
    }

    // P3 N-11 修复：使用 Zod 校验 body，限制 reason 长度
    let body: z.infer<typeof rejectBodySchema> = {}
    try {
      const raw = await request.json()
      const parsed = rejectBodySchema.safeParse(raw)
      if (parsed.success) body = parsed.data
    } catch {
      // body 可选
    }
    const reason = body.reason?.trim() || null

    // 1. 取出 entry，校验状态（C-03 修复：按 workspaceId 隔离，防止跨 workspace 越权拒绝）
    const entry = await prisma.waitlistEntry.findFirst({
      where: { id: entryId, workspaceId: { in: [workspaceId, SYSTEM_WORKSPACE_ID] } },
      select: { id: true, status: true, email: true, emailFingerprint: true },
    })
    if (!entry) {
      return NextResponse.json(
        { success: false, error: "NOT_FOUND", message: "申请记录不存在" },
        { status: 404 },
      )
    }
    if (entry.status === "REJECTED") {
      // 幂等
      return NextResponse.json({
        success: true,
        message: "申请已被拒绝",
        idempotent: true,
      })
    }
    if (entry.status === "APPROVED") {
      return NextResponse.json(
        { success: false, error: "ALREADY_APPROVED", message: "申请已通过，无法拒绝" },
        { status: 409 },
      )
    }

    // P3 N-05 修复：事务内条件 UPDATE 防 TOCTOU 竞态
    // —— 原无条件 update 可被并发 approve 覆盖（approve 先改为 APPROVING，reject 再改为 REJECTED）
    // —— 条件 UPDATE 仅当 status='PENDING' 时才更新，避免与 approve 竞态
    const result = await prisma.$transaction(async (tx) => {
      const claim = await tx.waitlistEntry.updateMany({
        where: { id: entryId, status: "PENDING" },
        data: {
          status: "REJECTED",
          reviewedAt: new Date(),
          reviewerId,
          rejectReason: reason,
        },
      })
      if (claim.count === 0) {
        // 并发竞争失败 —— 查询当前状态返回幂等/冲突响应
        const latest = await tx.waitlistEntry.findUnique({
          where: { id: entryId },
          select: { status: true },
        })
        return { kind: "conflict" as const, status: latest?.status ?? "UNKNOWN" }
      }
      return { kind: "success" as const }
    })

    if (result.kind === "conflict") {
      if (result.status === "REJECTED") {
        return NextResponse.json({
          success: true,
          message: "申请已被拒绝",
          idempotent: true,
        })
      }
      if (result.status === "APPROVED" || result.status === "APPROVING") {
        return NextResponse.json(
          { success: false, error: "ALREADY_APPROVED", message: "申请已通过，无法拒绝" },
          { status: 409 },
        )
      }
      return NextResponse.json(
        { success: false, error: "CONFLICT", message: `并发冲突：当前状态为 ${result.status}` },
        { status: 409 },
      )
    }

    // 3. 审计
    try {
      await writeAuditLog({
        actor: reviewerId,
        action: AuditAction.INVITE_CAMPAIGN_REJECT,
        targetType: "WaitlistEntry",
        targetId: entryId,
        detail: `拒绝 waitlist 申请: ${reason || "(无理由)"}`,
        riskLevel: "low",
        workspaceId,
        contextSnapshot: {
          waitlistEntryId: entryId,
          emailFingerprint: entry.emailFingerprint,
          reason,
        },
      })
    } catch (err) {
      // L-01 修复：审计失败不阻断主流程，但必须记录错误（避免静默吞错）
      console.error("[reject] 审计写入失败", err)
    }

    return NextResponse.json({
      success: true,
      message: "申请已拒绝",
    })
  },
  "ADMIN",
)

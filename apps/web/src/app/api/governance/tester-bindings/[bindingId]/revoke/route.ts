/**
 * POST /api/governance/tester-bindings/[bindingId]/revoke
 *
 * 三域归属：Hermes / Governance
 *
 * 暂停单个 TesterWorkspaceBinding（完整 suspend 语义）。
 *
 * 2026-10-23 语义修正：旧实现调用 revokeTesterBinding 仅将 binding 置 REVOKED、
 * 不禁用账户 —— 而 binding 状态不在任何请求路径上校验（会话链路唯一硬闸门是
 * User.status=DISABLED），导致「撤销绑定」对已登录 tester 毫无阻断效果。
 * 现对齐治理端「暂停账户」语义，复用 suspendCampaignAccount 共享服务：
 *   binding ACTIVE→REVOKED + User ACTIVE→DISABLED + 未兑换 token→REVOKED
 *   + 该 TESTER ws 内启用调度置停 + 事务后取消进行中 WorkflowRun。
 *
 * P3-S2 越权收敛（docs/invite-governance-closure-hardening.md §4）：
 *   - RBAC：ADMIN + requireGlobalAdmin（跨租户高风险动作）
 *   - 作用域：resolveCampaignReadScope（跨租户仅 global admin × TESTER ws）
 *   - 归属预检：binding 必须能解析出 campaign 且作用域可达，否则语义化 404
 */

import { NextResponse } from "next/server"
import { z } from "zod"
import { withRBAC, type RouteContext } from "@/lib/server/api-handler"
import { auth } from "@/lib/auth"
import { prisma } from "@/lib/prisma"
import { resolveCampaignReadScope } from "@/lib/server/governance-scope"
import { suspendCampaignAccount } from "@/lib/server/account-suspend"

const RevokeRequestSchema = z.object({
  reason: z.string().max(500).optional(),
  confirm: z.boolean().optional(),
}).optional()

export const POST = withRBAC(
  async (
    request: Request,
    ctx,
    routeContext: RouteContext<{ bindingId: string }>,
  ) => {
    const actor = ctx.userId ?? "system"
    const { bindingId } = await routeContext.params

    const body = await request.json().catch(() => null)
    const parsed = RevokeRequestSchema.safeParse(body)
    if (body !== null && !parsed.success) {
      return NextResponse.json(
        {
          success: false,
          error: "INVALID_REQUEST",
          message: "请求体格式错误",
        },
        { status: 400 },
      )
    }
    const reason = parsed.success ? parsed.data?.reason : undefined

    // 1. 查 binding → campaign（预检 + 作用域解析共用）
    const binding = await prisma.testerWorkspaceBinding.findUnique({
      where: { bindingId },
      select: { bindingId: true, campaignId: true, status: true },
    })
    if (!binding || !binding.campaignId) {
      return NextResponse.json(
        {
          success: false,
          error: "BINDING_NOT_FOUND",
          message: "TesterWorkspaceBinding 不存在",
        },
        { status: 404 },
      )
    }

    // 2. 作用域：campaign 可达（本 ws 直达；跨租户仅 global admin × TESTER ws）
    const session = await auth()
    const globalRole = (session?.user as { role?: string } | undefined)?.role
    const isGlobalAdmin = globalRole === "admin"

    const scope = await resolveCampaignReadScope({
      campaignId: binding.campaignId,
      callerWorkspaceId: ctx.workspaceId,
      callerGlobalAdmin: isGlobalAdmin,
    })
    if (!scope.authorized) {
      const status = scope.reason === "not_found" ? 404 : 403
      return NextResponse.json(
        {
          success: false,
          error: scope.reason === "not_found" ? "CAMPAIGN_NOT_FOUND" : "CAMPAIGN_FORBIDDEN",
          message:
            scope.reason === "not_found" ? "Campaign 不存在" : "无权撤销该邀约的绑定",
        },
        { status },
      )
    }

    // 3. 执行完整暂停（服务内事务 + 审计 + 停调度 + 取消进行中 run）
    const result = await suspendCampaignAccount({
      bindingId,
      campaignId: binding.campaignId,
      actor,
      reason,
    })

    if (result.kind === "not-found") {
      return NextResponse.json(
        { success: false, error: "BINDING_NOT_FOUND", message: "TesterWorkspaceBinding 不存在" },
        { status: 404 },
      )
    }

    if (result.kind === "binding-not-in-campaign") {
      return NextResponse.json(
        { success: false, error: "BINDING_NOT_FOUND", message: "TesterWorkspaceBinding 不存在" },
        { status: 404 },
      )
    }

    if (result.kind === "already-suspended") {
      return NextResponse.json(
        { success: false, error: "BINDING_ALREADY_REVOKED", message: "Binding 已处于 REVOKED 状态" },
        { status: 409 },
      )
    }

    return NextResponse.json({ success: true, bindingId: result.bindingId }, { status: 200 })
  },
  "ADMIN",
  { requireGlobalAdmin: true },
)

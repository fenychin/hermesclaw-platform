/**
 * POST /api/governance/invite-campaigns/[campaignId]/accounts/[bindingId]/resume
 *
 * 三域归属：Hermes / Governance
 *
 * 账户级恢复（P2，docs/invite-governance-closure-hardening.md §B）：
 *   global admin + binding token email 与目标账户一致 →
 *   binding REVOKED→ACTIVE（原地恢复，@@unique([userId, campaignId])）+
 *   User DISABLED→ACTIVE + 调度恢复 + 审计 tester.account.resume。
 *
 * RBAC：ADMIN + requireGlobalAdmin；作用域：resolveCampaignReadScope。
 * 无需自动化门禁（恢复是低风险放行动作，不做 confirm 硬性要求）。
 */

import { NextResponse } from "next/server"
import { z } from "zod"
import type { RouteContext } from "@/lib/server/api-handler"
import { withRBAC } from "@/lib/server/api-handler"
import { auth } from "@/lib/auth"
import { prisma } from "@/lib/prisma"
import { resolveCampaignReadScope } from "@/lib/server/governance-scope"
import { resumeCampaignAccount } from "@/lib/server/account-suspend"

const ResumeRequestSchema = z.object({
  reason: z.string().max(500).optional(),
})

export const POST = withRBAC(
  async (
    request: Request,
    ctx,
    routeContext: RouteContext<{ campaignId: string; bindingId: string }>,
  ) => {
    const actor = ctx.userId ?? "system"
    const { campaignId, bindingId } = await routeContext.params

    const body = await request.json().catch(() => null)
    const parsed = ResumeRequestSchema.safeParse(body)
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

    // 1. 作用域：campaign 可达（本 ws 直达；跨租户 global admin × TESTER）
    const session = await auth()
    const globalRole = (session?.user as { role?: string } | undefined)?.role
    const isGlobalAdmin = globalRole === "admin"

    const scope = await resolveCampaignReadScope({
      campaignId,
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
            scope.reason === "not_found" ? "Campaign 不存在" : "无权恢复该邀约的账户",
        },
        { status },
      )
    }

    // 2. binding 归属预检
    const binding = await prisma.testerWorkspaceBinding.findUnique({
      where: { bindingId },
      select: { bindingId: true, campaignId: true, status: true },
    })
    if (!binding || binding.campaignId !== campaignId) {
      return NextResponse.json(
        {
          success: false,
          error: "BINDING_NOT_FOUND",
          message: "账户绑定不存在或不属于该邀约",
        },
        { status: 404 },
      )
    }

    // 3. 执行恢复（含邮箱一致性校验）
    try {
      const result = await resumeCampaignAccount({
        bindingId,
        campaignId,
        actor,
        reason,
      })

      if (result.kind === "not-found" || result.kind === "binding-not-in-campaign") {
        return NextResponse.json(
          {
            success: false,
            error: "BINDING_NOT_FOUND",
            message: "账户绑定不存在或不属于该邀约",
          },
          { status: 404 },
        )
      }
      if (result.kind === "already-active") {
        return NextResponse.json(
          {
            success: false,
            error: "ALREADY_ACTIVE",
            message: "账户已处于使用中状态",
          },
          { status: 409 },
        )
      }
      if (result.kind === "email-mismatch") {
        return NextResponse.json(
          {
            success: false,
            error: "EMAIL_MISMATCH",
            message: "账户邮箱与绑定令牌不一致，禁止恢复",
          },
          { status: 409 },
        )
      }

      return NextResponse.json(
        {
          success: true,
          bindingId,
          userId: result.userId,
          workspaceId: result.workspaceId,
          restoredScheduleCount: result.restoredScheduleCount,
        },
        { status: 200 },
      )
    } catch (error) {
      console.error("[POST accounts/[bindingId]/resume] 恢复失败", error)
      return NextResponse.json(
        {
          success: false,
          error: "ACCOUNT_RESUME_FAILED",
          message: "账户恢复失败",
        },
        { status: 500 },
      )
    }
  },
  "ADMIN",
  { requireGlobalAdmin: true },
)

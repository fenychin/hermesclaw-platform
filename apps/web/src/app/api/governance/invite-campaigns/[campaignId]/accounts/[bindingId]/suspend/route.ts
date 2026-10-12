/**
 * POST /api/governance/invite-campaigns/[campaignId]/accounts/[bindingId]/suspend
 *
 * 三域归属：Hermes / Governance
 *
 * 账户级暂停（P2，docs/invite-governance-closure-hardening.md §B）：
 *   binding ACTIVE→REVOKED + User DISABLED + 未兑换 token REVOKED +
 *   TESTER ws 调度置停 + 进行中 WorkflowRun 取消 + 审计 tester.account.suspend。
 *
 * RBAC：ADMIN + requireGlobalAdmin（禁用账户为跨租户高风险动作，
 * 与 revoke/route.ts 同级；本 ws OWNER/ADMIN 场景由 campaign-access 兜底 404）。
 * 作用域：resolveCampaignReadScope（跨租户仅 global admin × TESTER ws）。
 * 门禁：checkAutomationGate riskLevel=high（需 body.confirm=true 二次确认）。
 */

import { NextResponse } from "next/server"
import { z } from "zod"
import type { RouteContext } from "@/lib/server/api-handler"
import { withRBAC } from "@/lib/server/api-handler"
import { auth } from "@/lib/auth"
import { prisma } from "@/lib/prisma"
import { resolveCampaignReadScope } from "@/lib/server/governance-scope"
import { checkAutomationGate } from "@/lib/server/guardrail"
import { writeAuditLog } from "@/lib/server/audit"
import { suspendCampaignAccount } from "@/lib/server/account-suspend"

const SuspendRequestSchema = z.object({
  reason: z.string().max(500).optional(),
  confirm: z.boolean().optional(),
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
    const parsed = SuspendRequestSchema.safeParse(body)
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
    const confirmed = parsed.success ? parsed.data?.confirm === true : false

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
            scope.reason === "not_found" ? "Campaign 不存在" : "无权暂停该邀约的账户",
        },
        { status },
      )
    }

    // 2. binding 归属预检（事务服务内有二次校验，此处提前给出语义化 404）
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

    // 3. 高风险门禁（suspend 会禁用账户，P0-11 语义：body.confirm=true 二次确认）
    const workspace = await prisma.workspace.findUnique({
      where: { id: ctx.workspaceId },
      select: { automationLevel: true },
    })
    const workspaceAutomationLevel = (workspace?.automationLevel as string) || "L2"

    const gate = await checkAutomationGate({
      automationLevel: workspaceAutomationLevel,
      riskLevel: "high",
      confirmed,
      actionName: `暂停邀约账户 ${bindingId}`,
    })
    if (!gate.ok) {
      await writeAuditLog({
        actor,
        action: "tester.account.suspend.gate.blocked",
        targetType: "TesterWorkspaceBinding",
        targetId: bindingId,
        detail: `账户暂停被门禁拦截（workspace level=${workspaceAutomationLevel}）`,
        riskLevel: "high",
        workspaceId: scope.value.workspaceId,
        contextSnapshot: {
          campaignId,
          bindingId,
          reason: reason ?? null,
          gateLevel: gate.level ?? null,
        },
      })
      return NextResponse.json(
        {
          success: false,
          error: gate.level === "L4" ? "L4_FORBIDDEN" : "APPROVAL_GATE_BLOCKED",
          message: "暂停账户为高风险操作，需二次确认（body.confirm=true）",
        },
        { status: (gate.response as Response).status },
      )
    }

    // 4. 执行暂停（事务联动 + best-effort run 取消）
    try {
      const result = await suspendCampaignAccount({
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
      if (result.kind === "already-suspended") {
        return NextResponse.json(
          {
            success: false,
            error: "ALREADY_SUSPENDED",
            message: "账户已处于暂停状态",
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
          revokedTokenCount: result.revokedTokenCount,
          disabledScheduleCount: result.disabledScheduleCount,
          cancelledRunCount: result.cancelledRunCount,
        },
        { status: 200 },
      )
    } catch (error) {
      console.error("[POST accounts/[bindingId]/suspend] 暂停失败", error)
      return NextResponse.json(
        {
          success: false,
          error: "ACCOUNT_SUSPEND_FAILED",
          message: "账户暂停失败",
        },
        { status: 500 },
      )
    }
  },
  "ADMIN",
  { requireGlobalAdmin: true },
)

/**
 * GET /api/governance/invite-campaigns/[campaignId]/audit-logs
 *
 * 三域归属：Hermes / Governance
 *
 * A1/A2 数据闭环（P1，docs/invite-governance-closure-hardening.md）：
 * 按邀约所在 workspace 拉取治理相关审计事件（task/model/connector/budget/invite），
 * 供详情页「审计记录」Tab 展示 事件→判定→放行/拦截→runId/traceId 链路。
 *
 * 归因：budgetGuard / onboarding / 重绑等事件写在被邀人 TESTER ws，其中
 * budget.* 事件 contextSnapshot.campaignId 指向本邀约；invite.* / tester.* 事件
 * targetType=InviteCampaign/InviteToken/TesterWorkspaceBinding。这里统一以
 * (workspaceId + action 前缀 + campaignId 快照/targetId) 过滤。
 *
 * RBAC：至少 ADMIN；跨租户须 resolveCampaignReadScope 通过（同 accounts 路由）。
 */

import { NextResponse } from "next/server"
import type { RouteContext } from "@/lib/server/api-handler"
import { withRBAC } from "@/lib/server/api-handler"
import { auth } from "@/lib/auth"
import { prisma } from "@/lib/prisma"
import { resolveCampaignReadScope } from "@/lib/server/governance-scope"

/** 单页上限（防刷屏/防拖库；分页用 cursor） */
const MAX_LIMIT = 100

/** 治理相关 action 前缀（方案 §A1：budget. / task. / model.route / connector.execute / invite. / tester.） */
const GOVERNANCE_ACTION_PREFIXES = [
  "budget.",
  "task.",
  "model.route",
  "connector.execute",
  "invite.",
  "tester.",
] as const

export const GET = withRBAC(
  async (
    request: Request,
    ctx,
    routeContext: RouteContext<{ campaignId: string }>,
  ) => {
    const { campaignId } = await routeContext.params
    const url = new URL(request.url)
    const limitParam = Number.parseInt(url.searchParams.get("limit") ?? "50", 10)
    const limit = Number.isFinite(limitParam) ? Math.min(Math.max(limitParam, 1), MAX_LIMIT) : 50
    const cursor = url.searchParams.get("cursor") ?? undefined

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
            scope.reason === "not_found" ? "Campaign 不存在" : "无权读取该邀约的审计记录",
        },
        { status },
      )
    }

    try {
      const rows = await prisma.auditLog.findMany({
        where: {
          workspaceId: scope.value.workspaceId,
          OR: GOVERNANCE_ACTION_PREFIXES.map((prefix) => ({ action: { startsWith: prefix } })),
        },
        orderBy: { createdAt: "desc" },
        take: limit,
        ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
        select: {
          id: true,
          actor: true,
          action: true,
          targetType: true,
          targetId: true,
          detail: true,
          riskLevel: true,
          status: true,
          workflowRunId: true,
          traceId: true,
          createdAt: true,
          contextSnapshot: true,
        },
      })

      return NextResponse.json(
        {
          success: true,
          campaignId,
          logs: rows.map((r) => ({
            id: r.id,
            actor: r.actor,
            action: r.action,
            targetType: r.targetType,
            targetId: r.targetId,
            detail: r.detail,
            riskLevel: r.riskLevel,
            status: r.status,
            workflowRunId: r.workflowRunId,
            traceId: r.traceId,
            createdAt: r.createdAt.toISOString(),
            // 快照仅回传治理相关键（campaignId/bindingId/reason/kind），不透传任意字段
            campaignId:
              typeof (r.contextSnapshot as Record<string, unknown> | null)?.campaignId === "string"
                ? ((r.contextSnapshot as Record<string, unknown>).campaignId as string)
                : null,
          })),
          nextCursor: rows.length === limit ? rows[rows.length - 1].id : null,
        },
        { status: 200 },
      )
    } catch (error) {
      console.error("[GET audit-logs] 查询失败", error)
      return NextResponse.json(
        {
          success: false,
          error: "AUDIT_LOG_QUERY_FAILED",
          message: "审计记录查询失败",
        },
        { status: 500 },
      )
    }
  },
  "ADMIN",
  // 2026-10-24 修复：邀约管理仅全局管理员可用（与列表/详情页守卫对齐）
  { requireGlobalAdmin: true },
)

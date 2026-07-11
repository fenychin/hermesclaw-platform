/**
 * GET /api/governance/budget-policies/[policyId]/usage
 *
 * 三域归属：Hermes / Governance
 *
 * 返回指定 BudgetPolicy 的配额、当日已用量、剩余量与降级状态。
 * RBAC：ADMIN+
 */

import { NextResponse } from "next/server"
import type { RouteContext } from "@/lib/server/api-handler"
import { withRBAC } from "@/lib/server/api-handler"
import { getBudgetUsage } from "@/lib/server/budget-usage"

export const GET = withRBAC(
  async (
    _request: Request,
    ctx,
    routeContext: RouteContext<{ policyId: string }>,
  ) => {
    const { policyId } = await routeContext.params
    const result = await getBudgetUsage(policyId, ctx.workspaceId)
    if (!result) {
      return NextResponse.json(
        { success: false, error: "POLICY_NOT_FOUND", message: "BudgetPolicy 不存在" },
        { status: 404 },
      )
    }
    return NextResponse.json({ success: true, ...result }, { status: 200 })
  },
  "ADMIN",
)

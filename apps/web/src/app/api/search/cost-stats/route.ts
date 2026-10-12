/**
 * Search Cost Stats API — 搜索成本统计端点
 *
 * Phase 2.5.3: 提供 Tavily + LLM 的使用统计和成本核算数据
 *
 * GET /api/search/cost-stats
 * - 返回 Tavily API credits 消耗
 * - 返回 LLM token 使用统计
 * - 返回成本估算（美元）
 * - 返回分 provider 的成本明细
 */

import { NextResponse } from "next/server"
import { getSearchCostDetails, getSearchCostSummary } from "@/lib/server/search-cost-tracker"
import { withRBAC } from "@/lib/server/api-handler"
import type { WorkspaceContext } from "@/lib/workspace"

// 2026-08-10 安全加固：此端点此前零鉴权，任何匿名请求可读取全站搜索成本统计。
// 统计为进程内全局聚合（无 workspace 维度），属运营指标而非单租户数据，
// 故加登录门禁（MEMBER）即可，无需按 workspace 过滤。
export const GET = withRBAC(
  async (_request: Request, _ctx: WorkspaceContext) => {
    try {
      const summary = getSearchCostSummary()
      const details = getSearchCostDetails()

      return NextResponse.json({
        success: true,
        data: {
          summary,
          details,
        },
      })
    } catch (error) {
      return NextResponse.json(
        {
          success: false,
          error: error instanceof Error ? error.message : "Unknown error",
        },
        { status: 500 },
      )
    }
  },
  "MEMBER",
)

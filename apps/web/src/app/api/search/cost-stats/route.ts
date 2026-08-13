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

export async function GET() {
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
}

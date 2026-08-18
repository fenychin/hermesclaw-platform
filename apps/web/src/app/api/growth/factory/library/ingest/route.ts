import { withRBAC } from "@/lib/server/api-handler"
import {
  ingestHotReferences,
  createSimulatedProvider,
  MAX_HOT_REFERENCE_INGEST,
} from "@/lib/server/growth/hot-reference-service"

/**
 * 爆款库数据摄入（阶段 2.2）
 *   - source=MANUAL：body.items 为采集器/人工整理的原始数据（≤200 条）
 *   - source=SIMULATED：开发环境用模拟 provider 生成确定性样本（ADR-001 D6）
 */
export const POST = withRBAC(async (req: Request, ctx: any) => {
  const body = await req.json()
  const source = body.source === "SIMULATED" ? "SIMULATED" : "MANUAL"

  let items = Array.isArray(body.items) ? body.items : []
  if (source === "SIMULATED") {
    const limit = Math.min(Number(body.limit) || 30, MAX_HOT_REFERENCE_INGEST)
    const provider = createSimulatedProvider()
    items = await provider.fetchHotVideos({
      region: body.region,
      category: body.category,
      limit,
    })
  }

  const result = await ingestHotReferences(ctx.workspaceId, ctx.userId || "system", {
    items,
    source,
  })
  return Response.json({ success: true, data: result }, { status: 201 })
}, "MEMBER")

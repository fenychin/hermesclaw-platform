import { withRBAC } from "@/lib/server/api-handler"
import { recordReplicaOutcome } from "@/lib/server/growth/hot-reference-service"

/**
 * 复刻热度回填（阶段 2.5）：
 *   - outcome=initiated：一键复刻发起（replicaCount +1）
 *   - outcome=succeeded：成片审批通过（replicaSuccessCount +1，复刻成功率分子）
 */
export const POST = withRBAC(async (req: Request, ctx: any) => {
  const body = await req.json()
  if (!body.platform || !body.videoId) {
    return Response.json(
      { success: false, error: "platform 与 videoId 为必填" },
      { status: 400 },
    )
  }
  if (body.outcome !== "initiated" && body.outcome !== "succeeded") {
    return Response.json(
      { success: false, error: "outcome 仅支持 initiated / succeeded" },
      { status: 400 },
    )
  }
  const result = await recordReplicaOutcome(ctx.workspaceId, ctx.userId || "system", {
    platform: String(body.platform),
    videoId: String(body.videoId),
    outcome: body.outcome,
  })
  return Response.json({ success: true, data: result })
}, "MEMBER")

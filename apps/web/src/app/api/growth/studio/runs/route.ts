/**
 * 营销工作室 Auto-Pilot Run 创建 API（三模式统一入口）
 *
 * POST /api/growth/studio/runs —— 按 mode 分发：
 * - template：一键复刻模板（图5 弹窗「重现」）
 * - viral：病毒广告改编（图3 弹窗，粘贴爆款广告 → 同款节奏复刻为自有产品广告）
 * - product_link：产品链接一键视频（图4 弹窗，粘贴商品链接 → TikTok/Reels/Shorts 素材）
 * 服务端自动编排 Campaign → 3 Brief 选优 → Script → generationPrompt 填充 → 镜头自动批准，
 * 返回 run 快照（generatability 探针 + blockers），前端对话框呈现预览与「生成」键。
 * R1 合规：全链路服务端编排；R4 合规：整体审批保留给「生成」键（studioGenerate）。
 */
import { withRBAC } from "@/lib/server/api-handler"
import type { WorkspaceContext } from "@/lib/workspace"
import { AppException } from "@/lib/server/exceptions"
import {
  createStudioRun,
  studioRunCreateSchema,
} from "@/lib/server/content-factory/studio-run-service"

export const POST = withRBAC(async (
  req: Request,
  ctx: WorkspaceContext,
) => {
  const body = await req.json().catch(() => null)
  const parsed = studioRunCreateSchema.safeParse(body)
  if (!parsed.success) {
    throw new AppException(
      "STUDIO_RUN_INPUT_INVALID",
      "营销工作室 run 参数校验失败",
      400,
      parsed.error.flatten(),
    )
  }
  const run = await createStudioRun(ctx.workspaceId, ctx.userId || "system", parsed.data)
  return Response.json({ success: true, data: { run } }, { status: 201 })
}, "MEMBER")

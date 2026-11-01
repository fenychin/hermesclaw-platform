/**
 * POST /api/skills/batch-bindings
 * P1-3 修复（2026-07-19）：批量查询多个 skillId 已绑定的 Agent 列表
 *
 * 设计目的：
 *   替代 SkillsCatalog 中按 skill.usedByAgents JSON 字段读取绑定 agent 的旧路径，
 *   消除「usedByAgents 字段滞后于 SkillBinding 表」的双源一致性问题。
 *   同时避免 N+1 查询（旧实现对每个 agent 调一次 /api/agents/${id}/skill-bindings）。
 *
 * 请求体：{ skillIds: string[] }（最多 200 个）
 * 响应：{ [skillId: string]: Array<{ agentId: string; agentName: string; approvalStatus: string }> }
 *
 * 边界：
 *   - 仅返回当前 workspace 下的绑定
 *   - 仅返回 approvalStatus != 'rejected' 的绑定
 *   - SkillBinding 表为单一真源，usedByAgents JSON 字段不再写入（弃用）
 */
import { successResponse, errorResponse } from "@/lib/api-utils"
import { withRBAC } from "@/lib/server/api-handler"
import type { WorkspaceContext } from "@/lib/workspace"
import { prisma } from "@/lib/prisma"
import { z } from "zod"

const BatchBindingsSchema = z.object({
  skillIds: z.array(z.string().min(1)).min(1).max(200),
})

/** 一次查询所有 skillId 的绑定记录 + JOIN Agent，聚合为 { [skillId]: Array<{agentId, agentName, approvalStatus}> } */
async function queryBindingsBySkill(
  skillIds: string[],
  workspaceId: string,
): Promise<Record<string, Array<{ agentId: string; agentName: string; approvalStatus: string }>>> {
  const bindings = await prisma.skillBinding.findMany({
    where: {
      skillId: { in: skillIds },
      workspaceId,
      approvalStatus: { not: "rejected" },
    },
    select: {
      skillId: true,
      agentId: true,
      approvalStatus: true,
      agent: { select: { id: true, name: true } },
    },
  })
  const result: Record<string, Array<{ agentId: string; agentName: string; approvalStatus: string }>> = {}
  for (const id of skillIds) {
    result[id] = []
  }
  for (const b of bindings) {
    if (!result[b.skillId]) result[b.skillId] = []
    result[b.skillId].push({
      agentId: b.agentId,
      agentName: b.agent?.name ?? b.agentId,
      approvalStatus: b.approvalStatus,
    })
  }
  return result
}

/**
 * GET /api/skills/batch-bindings?ids=a,b,c — 只读批量查询（2026-11-01 新增）
 *
 * 背景：绑定计数是纯读操作，但旧实现只有 POST 通道。proxy.ts 写操作认证门禁
 * 拦截所有未登录 POST（401），导致 guest 会话在 /brain/skills 页面所有技能卡
 * 的「N 个 Agent」计数静默降级为 0（与 SkillBinding 真实数据不符）。
 * GET 属读方法不受写门禁拦截，为只读场景提供等价通道；POST 保留兼容既有调用方。
 */
export const GET = withRBAC(async (req: Request, ctx: WorkspaceContext) => {
  const url = new URL(req.url)
  // 支持逗号分隔（?ids=a,b,c）与重复参数（?ids=a&ids=b）两种形态
  const raw = [...url.searchParams.getAll("ids"), ...url.searchParams.getAll("skillIds")]
  const skillIds = [...new Set(raw.flatMap((v) => v.split(",")).map((s) => s.trim()).filter(Boolean))]
  if (skillIds.length === 0) {
    return errorResponse("缺少 ids 查询参数", 400)
  }
  if (skillIds.length > 200) {
    return errorResponse("ids 数量超出上限（200）", 400)
  }
  const bindingsBySkill = await queryBindingsBySkill(skillIds, ctx.workspaceId)
  return successResponse({ bindingsBySkill })
}, "VIEWER")

export const POST = withRBAC(async (req: Request, ctx: WorkspaceContext) => {
  let body: unknown
  try {
    body = await req.json()
  } catch {
    return errorResponse("请求体必须是 JSON", 400)
  }

  const parsed = BatchBindingsSchema.safeParse(body)
  if (!parsed.success) {
    return errorResponse(`参数校验失败: ${parsed.error.message}`, 400)
  }

  const bindingsBySkill = await queryBindingsBySkill(parsed.data.skillIds, ctx.workspaceId)
  return successResponse({ bindingsBySkill })
}, "MEMBER")

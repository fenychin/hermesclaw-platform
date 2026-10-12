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

  const { skillIds } = parsed.data

  // 一次查询所有 skillId 的绑定记录 + JOIN Agent 拿 name
  const bindings = await prisma.skillBinding.findMany({
    where: {
      skillId: { in: skillIds },
      workspaceId: ctx.workspaceId,
      approvalStatus: { not: "rejected" },
    },
    select: {
      skillId: true,
      agentId: true,
      approvalStatus: true,
      agent: { select: { id: true, name: true } },
    },
  })

  // 聚合为 { [skillId]: Array<{ agentId, agentName, approvalStatus }> }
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

  return successResponse({ bindingsBySkill: result })
}, "MEMBER")

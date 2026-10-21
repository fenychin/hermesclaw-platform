import { z } from "zod"
import { ApiResponse } from "@/lib/server/api-response"
import { withRBAC } from "@/lib/server/api-handler"
import { gatewayComplete } from "@/lib/server/llm-gateway"
import { writeAuditLog } from "@/lib/server/audit"
import type { WorkspaceContext } from "@/lib/workspace"

const CompleteSchema = z.object({
  taskType: z.enum(["chat", "analysis", "generation", "coding", "research"]).default("chat"),
  riskLevel: z.enum(["low", "medium", "high"]).default("low"),
  systemPrompt: z.string().min(1).max(20000),
  userPrompt: z.string().min(1).max(50000),
  maxTokens: z.number().int().min(1).max(32000).optional(),
  provider: z.enum([
    "deepseek",
    "anthropic",
    "openai",
    "gemini",
    "minimax",
    "zai",
    "moonshot",
  ]).optional(),
  model: z.string().min(1).max(100).optional(),
})

/** POST /api/llm-gateway/complete —— Provider 中立补全（含候选回退） */
export const POST = withRBAC(async (request: Request, ctx: WorkspaceContext) => {
  const startedAt = Date.now()
  try {
    const parsed = CompleteSchema.safeParse(await request.json())
    if (!parsed.success) return ApiResponse.error(parsed.error.issues[0]?.message || "参数校验失败", 400)
    const result = await gatewayComplete({ ...parsed.data, workspaceId: ctx.workspaceId })
    await writeAuditLog({
      actor: "system",
      action: "llm.gateway.complete",
      targetType: "llm_gateway",
      targetId: `${result.provider}:${result.model}`,
      detail: `Gateway 补全成功（${Date.now() - startedAt}ms，fallback=${result.fallbackUsed}，attempts=${result.attempts.length}）`,
      riskLevel: "low",
      workspaceId: ctx.workspaceId,
    }).catch(() => undefined)
    return ApiResponse.ok(result)
  } catch (error) {
    return ApiResponse.error(error instanceof Error ? error.message : "LLM Gateway 调用失败", 502)
  }
}, "MEMBER")

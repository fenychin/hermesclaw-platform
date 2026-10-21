import { z } from "zod"
import { ApiResponse } from "@/lib/server/api-response"
import { withRBAC, type RouteContext } from "@/lib/server/api-handler"
import { prisma } from "@/lib/prisma"
import { listGatewayProviders, GATEWAY_PROVIDERS } from "@/lib/server/llm-gateway"
import { writeAuditLog } from "@/lib/server/audit"
import type { WorkspaceContext } from "@/lib/workspace"

const ProviderConfigSchema = z.object({
  provider: z.enum(GATEWAY_PROVIDERS as [string, ...string[]]),
  label: z.string().min(1).max(100),
  baseUrl: z.string().url(),
  modelId: z.string().min(1).max(100),
  priority: z.number().int().min(0).max(1000).optional(),
  enabled: z.boolean().optional(),
})

/** GET /api/llm-gateway/providers —— 端点列表（含 DB 健康状态与环境可用性） */
export const GET = withRBAC(async (_request: Request, ctx: WorkspaceContext) => {
  try {
    const providers = await listGatewayProviders(ctx.workspaceId)
    return ApiResponse.ok({ providers })
  } catch (error) {
    return ApiResponse.error(error instanceof Error ? error.message : "未知错误", 500)
  }
}, "VIEWER")

/** POST /api/llm-gateway/providers —— 注册/更新 Provider 中立端点（ADMIN） */
export const POST = withRBAC(async (request: Request, _ctx: WorkspaceContext) => {
  try {
    const parsed = ProviderConfigSchema.safeParse(await request.json())
    if (!parsed.success) return ApiResponse.error(parsed.error.issues[0]?.message || "参数校验失败", 400)
    const data = parsed.data
    const id = `mpc-${data.provider}`
    const record = await prisma.modelProviderConfig.upsert({
      where: { id },
      update: {
        label: data.label,
        baseUrl: data.baseUrl,
        modelId: data.modelId,
        priority: data.priority ?? 100,
        enabled: data.enabled ?? true,
        health: "unknown",
      },
      create: {
        id,
        workspaceId: null,
        provider: data.provider,
        label: data.label,
        baseUrl: data.baseUrl,
        modelId: data.modelId,
        priority: data.priority ?? 100,
        enabled: data.enabled ?? true,
        health: "unknown",
      },
    })
    await writeAuditLog({
      actor: "system",
      action: "llm.gateway.provider.register",
      targetType: "model_provider_config",
      targetId: record.id,
      detail: `注册 LLM Provider：${data.provider}/${data.modelId}`,
      riskLevel: "medium",
      workspaceId: _ctx.workspaceId,
    }).catch(() => undefined)
    return ApiResponse.ok({ provider: record })
  } catch (error) {
    return ApiResponse.error(error instanceof Error ? error.message : "未知错误", 500)
  }
}, "ADMIN")

// RouteContext 仅为保持与其它行业包路由相同签名风格而引用（避免未使用导入）
export type LlmGatewayProvidersRouteContext = RouteContext<Record<string, never>>

import { prisma } from "@/lib/prisma"; import { logger } from "@/lib/logger"
import { successResponse, errorResponse, parseJsonField } from "@/lib/api-utils"
import { writeAuditLog, actorFromSession } from "@/lib/server/audit"
import { buildWorkspaceContext, guardRole } from "@/lib/workspace"; import { z } from "zod"

// 与 model-router.ts ALL_PROVIDERS / llm-provider.ts LlmProvider 对齐
const ProviderEnum = z.enum(["anthropic", "deepseek", "minimax", "zai", "moonshot"])
// G5：外发搜索分级阈值（与 outbound-query-sanitizer / external-search-policy 保持一致）
const ExternalSearchCeilingEnum = z.enum(["PUBLIC", "INTERNAL", "CONFIDENTIAL", "RESTRICTED"])
const UpdateSettingsSchema = z.object({ defaultModel: z.string().min(1).max(100), taskProviderMap: z.object({ chat: ProviderEnum.optional(), workflow: ProviderEnum.optional(), analysis: ProviderEnum.optional(), generation: ProviderEnum.optional() }).default({}), workflowEngine: z.enum(["local", "hermes"]).default("local"), externalSearchProvider: z.boolean().optional(), externalSearchClassificationCeiling: ExternalSearchCeilingEnum.optional() })

export async function GET(request: Request) {
  try {
    const ctx = await buildWorkspaceContext(request)
    // 模型路由配置仅管理员可读（邀约测试阶段）
    const guard = guardRole(ctx.role, "ADMIN"); if (guard) return guard
    const row = await prisma.workspaceSettings.findUnique({ where: { workspaceId: ctx.workspaceId } })
    if (!row) return successResponse({ defaultModel: "deepseek-v4-flash-vision-exp", taskProviderMap: {}, workflowEngine: "local", externalSearchProvider: true, externalSearchClassificationCeiling: "PUBLIC" })
    return successResponse({ defaultModel: row.defaultModel, taskProviderMap: parseJsonField(row.taskProviderMap, {}), workflowEngine: row.workflowEngine, externalSearchProvider: row.externalSearchProvider, externalSearchClassificationCeiling: row.externalSearchClassificationCeiling })
  } catch (error) { logger.error("GET /api/workspace/settings: 失败", { error: error instanceof Error ? error.message : "未知错误" }); return errorResponse("服务器内部错误") }
}

export async function PATCH(request: Request) {
  try {
    const ctx = await buildWorkspaceContext(request)
    const guard = guardRole(ctx.role, "ADMIN"); if (guard) return guard
    const body = await request.json(); const parsed = UpdateSettingsSchema.safeParse(body)
    if (!parsed.success) return errorResponse(parsed.error.issues.map(i => i.message).join("；"), 400)

    // G5：合并更新（未提交的新字段保持既有值，避免客户端旧字段覆盖）
    const existing = await prisma.workspaceSettings.findUnique({ where: { workspaceId: ctx.workspaceId } })
    const resolvedExternal = {
      externalSearchProvider: parsed.data.externalSearchProvider ?? existing?.externalSearchProvider ?? true,
      externalSearchClassificationCeiling: parsed.data.externalSearchClassificationCeiling ?? existing?.externalSearchClassificationCeiling ?? "PUBLIC",
    }

    const saved = await prisma.workspaceSettings.upsert({ where: { workspaceId: ctx.workspaceId }, create: { workspaceId: ctx.workspaceId, defaultModel: parsed.data.defaultModel, taskProviderMap: JSON.stringify(parsed.data.taskProviderMap), workflowEngine: parsed.data.workflowEngine, ...resolvedExternal }, update: { defaultModel: parsed.data.defaultModel, taskProviderMap: JSON.stringify(parsed.data.taskProviderMap), workflowEngine: parsed.data.workflowEngine, ...resolvedExternal } })
    void writeAuditLog({ actor: await actorFromSession(), action: "update.model-routing", targetType: "workspace", targetId: ctx.workspaceId, detail: `更新模型路由 + 外部搜索策略(provider=${saved.externalSearchProvider}, ceiling=${saved.externalSearchClassificationCeiling})`, riskLevel: "medium", workspaceId: ctx.workspaceId })
    return successResponse({ defaultModel: saved.defaultModel, taskProviderMap: parseJsonField(saved.taskProviderMap, {}), workflowEngine: saved.workflowEngine, externalSearchProvider: saved.externalSearchProvider, externalSearchClassificationCeiling: saved.externalSearchClassificationCeiling })
  } catch (error) { logger.error("PATCH /api/workspace/settings: 失败", { error: error instanceof Error ? error.message : "未知错误" }); return errorResponse("服务器内部错误") }
}
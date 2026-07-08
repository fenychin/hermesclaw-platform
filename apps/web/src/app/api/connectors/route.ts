import { prisma } from "@/lib/prisma"; import { logger } from '@/lib/logger'
import { stringifyJsonField, serializeConnector, successResponse, errorResponse } from "@/lib/api-utils"
import { writeAuditLog, createAuditEntry, updateAuditEntry, actorFromSession } from "@/lib/server/audit"
import { ConnectorCreateSchema, validateBody } from "@/lib/server/validators"
import { buildWorkspaceContext, requireWritable } from "@/lib/workspace"
import { getEnrichedConnectors } from "@/lib/server/connectors"

export async function GET(request: Request) {
  try {
    const ctx = await buildWorkspaceContext(request)
    const connectors = await getEnrichedConnectors(ctx.workspaceId)
    return Response.json({ success: true, data: { connectors } }, { headers: { "Cache-Control": "s-maxage=60, stale-while-revalidate=30" } })
  } catch (error) { logger.error('GET /api/connectors: 失败'); return errorResponse("服务器内部错误") }
}

export async function POST(request: Request) {
  let auditEntry: { auditId: string; ok: boolean } | null = null
  try {
    const ctx = await buildWorkspaceContext(request); requireWritable(ctx.role)
    const rawBody = await request.json(); const parsed = validateBody(rawBody, ConnectorCreateSchema)
    if (parsed instanceof Response) return parsed; const body = parsed
    const actor = await actorFromSession()

    // P2-2：配置与边界变更二阶段审计（AGENTS.md §3.5 v3.28）
    // 阶段一：预记录 pending
    auditEntry = await createAuditEntry({
      actor,
      action: "connector.create",
      targetType: "connector",
      targetId: "pending",
      detail: `创建连接器: ${body.name}`,
      riskLevel: "medium",
      workspaceId: ctx.workspaceId,
      triggeredBy: "user",
    })

    const connector = await prisma.connector.create({ data: { id: crypto.randomUUID(), workspaceId: ctx.workspaceId, name: body.name, iconEmoji: body.iconEmoji, description: body.description, status: body.status, category: body.category, source: body.source, version: body.version, health: body.health, lastSync: body.lastSync, permissions: stringifyJsonField(body.permissions), usedByAgents: stringifyJsonField(body.usedByAgents) } })

    // 阶段二：标记成功
    await updateAuditEntry({ auditId: auditEntry.auditId, status: "success", detail: `创建连接器 ${body.name} (id=${connector.id})` })

    await writeAuditLog({
      actor,
      action: "connector.created",
      targetType: "connector",
      targetId: connector.id,
      detail: `创建连接器: ${connector.name}`,
      riskLevel: "medium",
      workspaceId: ctx.workspaceId,
    }).catch((err) => {
      logger.error("[connectors/route] connector.created 审计写入失败", { error: err instanceof Error ? err.message : String(err) });
    });

    return successResponse({ connector: serializeConnector(connector as any) }, 201)
  } catch (error) {
    logger.error('POST /api/connectors: 失败')
    // 阶段二：标记失败
    if (auditEntry) {
      await updateAuditEntry({ auditId: auditEntry.auditId, status: "failed", detail: `创建连接器失败: ${error instanceof Error ? error.message : '未知错误'}` })
    }
    return errorResponse("服务器内部错误")
  }
}

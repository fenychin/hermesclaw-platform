import { prisma } from "@/lib/prisma"; import { logger } from '@/lib/logger'
import { stringifyJsonField, serializeConnector, successResponse, errorResponse } from "@/lib/api-utils"
import { writeAuditLog, createAuditEntry, updateAuditEntry, actorFromSession } from "@/lib/server/audit"
import { ConnectorCreateSchema, validateBody } from "@/lib/server/validators"
import { requireWritable } from "@/lib/workspace"
import { getEnrichedConnectors } from "@/lib/server/connectors"
import { withRBAC } from "@/lib/server/api-handler"
// R-02 修复（2026-07-19）：L3/L4 新建连接器创建 ApprovalCheckpoint + 审计
import { requestConnectorActivationApproval } from "@/lib/server/connector-automation"
import type { AutomationLevel } from "@orrix/agent-os/event-contracts"

/**
 * GET/POST /api/connectors — 连接器基础 CRUD API（非脑页面）
 *
 * §5.7 P2 评估（2026-07-13）：
 *   本接口与 /api/brain/connectors 并存，**职责不同**：
 *   - /api/connectors（本接口）：基础 GET 列表 + POST 创建
 *     · 被 project-context-panel / add-menu-popover 等业务页面使用
 *     · 中间件白名单强制通过，不能删除
 *     · GET 直接调用 getEnrichedConnectors（与脑页面同一份数据）
 *   - /api/brain/connectors：脑页面专用，附加 PATCH 治理端点
 *     · 含完整审计 + L3/L4 高危激活门禁 + 字段富化（evidence-badges）
 *     · 被脑页面 brain/connectors/page.tsx 专属调用
 *
 *   二者**不重复**——基础 GET 是脑页面的子集，脑页面文档富化不暴露在此处。
 *   POST 创建保持仅有 MEMBER+ 权限，与脑页面 POST 不冲突。
 *
 * P0 修复（2026-07-15）：GET/POST 改用 withRBAC 统一门禁，避免 buildWorkspaceContext
 *   绕过 RBAC 校验（H-17）。
 *
 * @see apps/web/src/app/api/brain/connectors/route.ts  ← 脑页面专用
 */
export const GET = withRBAC(async (_request, ctx) => {
  try {
    const connectors = await getEnrichedConnectors(ctx.workspaceId)
    return Response.json(
      { success: true, data: { connectors } },
      { headers: { "Cache-Control": "s-maxage=60, stale-while-revalidate=30" } },
    )
  } catch (error) {
    logger.error('GET /api/connectors: 失败')
    return errorResponse("服务器内部错误")
  }
}, "VIEWER")

export const POST = withRBAC(async (request, ctx) => {
  let auditEntry: { auditId: string; ok: boolean } | null = null
  try {
    requireWritable(ctx.role)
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

    const connector = await prisma.connector.create({ data: { id: crypto.randomUUID(), workspaceId: ctx.workspaceId, name: body.name, iconEmoji: body.iconEmoji, description: body.description, status: body.status, category: body.category, source: body.source, version: body.version, health: body.health, permissions: stringifyJsonField(body.permissions), usedByAgents: stringifyJsonField(body.usedByAgents), requiredAutomationLevel: body.requiredAutomationLevel } })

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

    // R-02 修复（2026-07-19）：L3/L4 新建连接器创建 ApprovalCheckpoint
    //   设计依据：AGENTS.md §5.2 高危必须审批 + §6.6 物理写连接器租约回校验
    //   - L1/L2：直接返回 connector，前端无需跳转审批
    //   - L3/L4：调用 requestConnectorActivationApproval 创建 pending checkpoint，
    //     并写审计 connector.create.approval_requested（riskLevel=high），
    //     返回 approvalCheckpointId 给前端，前端跳转 /approvals?checkpoint=...
    let approvalCheckpointId: string | undefined;
    const automationLevel = body.requiredAutomationLevel as AutomationLevel;
    if (automationLevel === "L3" || automationLevel === "L4") {
      const checkpoint = await requestConnectorActivationApproval({
        workspaceId: ctx.workspaceId,
        connectorId: connector.id,
        connectorName: connector.name,
        category: connector.category,
        automationLevel,
        creator: actor,
      }).catch((err) => {
        logger.error("[connectors/route] L3/L4 新建连接器审批 checkpoint 创建失败", {
          connectorId: connector.id,
          automationLevel,
          error: err instanceof Error ? err.message : String(err),
        });
        throw err;
      });
      approvalCheckpointId = checkpoint.checkpointId;

      await writeAuditLog({
        actor,
        action: "connector.create.approval_requested",
        targetType: "connector",
        targetId: connector.id,
        detail: `${automationLevel} 连接器「${connector.name}」新建后需审批激活`,
        riskLevel: "high",
        workspaceId: ctx.workspaceId,
        contextSnapshot: {
          approvalCheckpointId,
          automationLevel,
          connectorId: connector.id,
        },
      }).catch((err) => {
        logger.error("[connectors/route] connector.create.approval_requested 审计写入失败", {
          error: err instanceof Error ? err.message : String(err),
        });
      });
    }

    return successResponse({ connector: serializeConnector({ ...connector }), approvalCheckpointId }, 201)
  } catch (error) {
    logger.error('POST /api/connectors: 失败')
    // 阶段二：标记失败
    if (auditEntry) {
      await updateAuditEntry({ auditId: auditEntry.auditId, status: "failed", detail: `创建连接器失败: ${error instanceof Error ? error.message : '未知错误'}` })
    }
    return errorResponse("服务器内部错误")
  }
}, "MEMBER")

import { prisma } from "@/lib/prisma"; import { logger } from '@/lib/logger'
import { stringifyJsonField, serializeConnector, successResponse, errorResponse } from "@/lib/api-utils"
import { writeAuditLog, createAuditEntry, updateAuditEntry, actorFromSession } from "@/lib/server/audit"
import { ConnectorCreateSchema, validateBody } from "@/lib/server/validators"
import { requireWritable } from "@/lib/workspace"
import { getEnrichedConnectors } from "@/lib/server/connectors"
import { withRBAC } from "@/lib/server/api-handler"
// 2026-10-05：从模板创建（REAL_CONNECTORS 单一真相源，含 Zoho CRM / Zoho Mail）
import { REAL_CONNECTORS_BY_ID, buildConnectorConfigFromDef } from "@/lib/server/connectors/real-connectors"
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
      // 2026-11-12：改为 private no-store。原 s-maxage=60 按 URL 共享缓存，
      // 且无 Vary: x-workspace-id —— 大脑页激活连接器后菜单最长 60s 看不到
      // （「装了但列表对不上」的诱因之一），共享缓存部署下还有跨租户串数据风险。
      { headers: { "Cache-Control": "private, no-store" } },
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

    // 2026-10-05：从模板创建 —— 按 REAL_CONNECTORS 模板写入完整 config JSON
    //（registryType / credentialKind / envVars / applyUrl / templateId），修复裸新建
    //  连接器 config 为空导致前端误判「无需凭据」、OAuth 通道不可用的死胡同。
    //  行主键一律用全新随机 UUID（模板 id 仅存于 config.templateId 溯源）——
    //  首启 seed 的 conn-real-* 行是「首个触发 seed 的 workspace」的单例，
    //  直接复用作主键会造成跨 workspace 碰撞（他区已建 → 本区 409 但列表看不到）。
    //  冲突检查按 **当前 workspace** 范围判定（同区已有同模板或同 id 行才拦截）。
    const template = body.templateId ? REAL_CONNECTORS_BY_ID[body.templateId] : undefined;
    if (body.templateId && !template) {
      return errorResponse("模板不存在或已下线", 400)
    }
    if (template) {
      const existing = await prisma.connector.findFirst({
        where: {
          workspaceId: ctx.workspaceId,
          OR: [
            { id: template.id },
            { config: { path: ["templateId"], equals: template.id } },
          ],
        },
        select: { id: true, name: true },
      })
      if (existing) {
        return errorResponse(`「${template.name}」连接器已存在，请直接使用列表中的现有卡片（或先删除再重建）`, 409)
      }
    }

    // P2-2：配置与边界变更二阶段审计（AGENTS.md §3.5 v3.28）
    // 阶段一：预记录 pending
    auditEntry = await createAuditEntry({
      actor,
      action: "connector.create",
      targetType: "connector",
      targetId: "pending",
      detail: `创建连接器: ${body.name}${template ? `（模板: ${template.name}）` : ""}`,
      riskLevel: "medium",
      workspaceId: ctx.workspaceId,
      triggeredBy: "user",
    })

    const connector = await prisma.connector.create({ data: {
      id: crypto.randomUUID(),
      workspaceId: ctx.workspaceId,
      name: body.name,
      iconEmoji: template && !body.iconEmoji?.trim() ? template.iconEmoji : body.iconEmoji,
      description: body.description,
      status: template ? template.defaultStatus : body.status,
      category: template ? template.category : body.category,
      source: template ? template.source : body.source,
      version: body.version,
      health: body.health,
      permissions: stringifyJsonField(template ? template.permissions : body.permissions),
      usedByAgents: stringifyJsonField(body.usedByAgents),
      requiredAutomationLevel: template ? template.requiredAutomationLevel : body.requiredAutomationLevel,
      config: template ? buildConnectorConfigFromDef(template) : undefined,
    } })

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
    // 模板路径：等级以模板为准（如 Zoho CRM/Mail 均为 L3，必须触发审批 checkpoint），
    // 避免前端默认 L1 绕过高危门禁
    const automationLevel = (template
      ? template.requiredAutomationLevel
      : body.requiredAutomationLevel) as AutomationLevel;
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

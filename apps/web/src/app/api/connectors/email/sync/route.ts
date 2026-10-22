import { successResponse, errorResponse } from "@/lib/api-utils"
import {
  createAuditEntry,
  updateAuditEntry,
  writeAuditLog,
  actorFromSession,
} from "@/lib/server/audit"
import { createEmailConnector } from "@/lib/server/connectors/email/sync-connector"
import { buildWorkspaceContext, requireWritable } from "@/lib/workspace"
import { writeAgentLog } from "@/lib/server/agent-log"

export const runtime = "nodejs"

/**
 * ORRIX OS 底座：邮箱连接器只负责 IMAP 拉取与已读标记；需求解析/入库属于
 * foreign-trade 行业包（通过打包 operation 承担），底座不再持有 Inquiry 模型。
 */
export async function POST(request: Request) {
  const ctx = await buildWorkspaceContext(request)
  requireWritable(ctx.role)
  const actor = await actorFromSession()
  const preEntry = await createAuditEntry({
    actor,
    action: "connector.email.sync",
    targetType: "email-sync",
    targetId: `batch-${Date.now()}`,
    detail: "开始邮件同步",
    riskLevel: "low",
    workspaceId: ctx.workspaceId,
    automationLevel: "L2",
    triggeredBy: "system",
    contextSnapshot: { connectorType: "email" },
  })
  const connector = createEmailConnector()
  const startTime = Date.now()
  try {
    const emails = await connector.fetchUnseen(50)
    const duration = `${((Date.now() - startTime) / 1000).toFixed(1)}s`
    void writeAgentLog({
      workspaceId: ctx.workspaceId,
      source: "connector",
      taskName: "Email IMAP 收信",
      status: "success",
      duration,
      detail: `拉取 ${emails.length} 封未读邮件`,
    })
    if (emails.length === 0) {
      await updateAuditEntry({ auditId: preEntry.auditId, status: "success", detail: "无新邮件" })
      return successResponse({ fetched: 0, message: "无新邮件" })
    }
    await connector.markSeen(emails.map((email) => email.uid))
    await updateAuditEntry({
      auditId: preEntry.auditId,
      status: "success",
      detail: `拉取 ${emails.length} 封邮件；行业入库由行业包 operation 承担`,
      contextSnapshot: { fetched: emails.length, synced: 0 },
    })
    return successResponse({
      fetched: emails.length,
      synced: 0,
      message: `已拉取 ${emails.length} 封邮件；需求入库请使用行业包 operation`,
    })
  } catch (error) {
    const duration = `${((Date.now() - startTime) / 1000).toFixed(1)}s`
    const msg = error instanceof Error ? error.message : "同步失败"
    void writeAgentLog({
      workspaceId: ctx.workspaceId,
      source: "connector",
      taskName: "Email IMAP 收信",
      status: "failed",
      duration,
      detail: `IMAP 拉取失败: ${msg}`,
    })
    await updateAuditEntry({ auditId: preEntry.auditId, status: "failed", detail: `同步失败: ${msg}` })
    void writeAuditLog({
      actor,
      action: "connector.email.sync.failed",
      targetType: "email-sync",
      targetId: `error-${Date.now()}`,
      detail: `同步失败: ${msg}`,
      riskLevel: "medium",
      workspaceId: ctx.workspaceId,
    })
    return errorResponse(`邮件同步失败: ${msg}`)
  } finally {
    await connector.dispose()
  }
}

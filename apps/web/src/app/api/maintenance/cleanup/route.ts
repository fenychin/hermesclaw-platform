import { prisma } from "@/lib/prisma"
import { logger } from "@/lib/logger"
import { createAuditEntry, updateAuditEntry } from "@/lib/server/audit"
import { SYSTEM_WORKSPACE_ID } from "@/lib/server/system-workspace"
// P1-11 修复：接入集中鉴权（时序安全比较），替换本地 validateCronSecret
import { verifyCronSecret } from "@/lib/server/cron-auth"
export const runtime = "nodejs"

async function runCleanup(): Promise<{ archivedLogs: number; deletedShortMemory: number }> {
  const now = Date.now()
  // AgentLog 归档：软标记（updateMany），符合禁止物理删除约定
  const archivedLogs = await prisma.agentLog.updateMany({
    where: { status: "success", createdAt: { lt: new Date(now - 30 * 86400000) }, archivedAt: null },
    data: { archivedAt: new Date() }
  })
  // Memory type=short frozen=false 允许物理清理（AGENTS.md §3.5），清理前后须写审计
  const deletedShortMemory = await prisma.memory.deleteMany({
    where: { type: "short", frozen: false, createdAt: { lt: new Date(now - 7 * 86400000) } }
  })
  return { archivedLogs: archivedLogs.count, deletedShortMemory: deletedShortMemory.count }
}

// P1-1 修复：Vercel Cron 默认发送 GET 请求，原仅有 POST 处理器导致 405
// 新增 GET handler 供 Vercel Cron 调用，内部调用相同清理逻辑
export async function GET(request: Request) {
  // P1-11 修复：使用 verifyCronSecret 集中鉴权（时序安全比较）
  const authError = verifyCronSecret(request)
  if (authError) return authError

  const auditEntry = await createAuditEntry({
    actor: "cron",
    action: "maintenance.cleanup.started",
    targetType: "system",
    targetId: "cleanup",
    detail: "Short-term memory purge and AgentLog archival initiated (GET via Vercel Cron)",
    riskLevel: "medium",
    // P2-6 修复（2026-08-21）：系统级审计统一归属系统工作区 ws-system。
    // —— M-7 曾改为 "system" 以示区分，但 Workspace 表无 system 行，
    //    AuditLog_workspaceId_fkey 外键拦截导致维护审计从未落库。
    // —— 现约定：ws-system 为系统作用域（由 seed 最后创建）；系统级条目凭
    //    action 前缀（maintenance.*）与 actor（cron/system）识别。
    workspaceId: SYSTEM_WORKSPACE_ID,
    triggeredBy: "cron",
  })

  try {
    const { archivedLogs, deletedShortMemory } = await runCleanup()

    await updateAuditEntry({
      auditId: auditEntry.auditId,
      status: "success",
      detail: `maintenance.cleanup.completed — Archived ${archivedLogs} AgentLogs, Cleaned ${deletedShortMemory} short-term memories`,
    })

    return Response.json({ cleaned: { agentLogs: archivedLogs, shortMemories: deletedShortMemory }, timestamp: new Date().toISOString() })
  } catch (error) {
    logger.error("GET /api/maintenance/cleanup: 失败")
    await updateAuditEntry({
      auditId: auditEntry.auditId,
      status: "failed",
      detail: `maintenance.cleanup.failed — ${error instanceof Error ? error.message : "未知错误"}`,
    })
    return Response.json({ success: false, error: error instanceof Error ? error.message : "未知错误" }, { status: 500 })
  }
}

export async function POST(request: Request) {
  // P1-11 修复：使用 verifyCronSecret 集中鉴权（时序安全比较）
  const authError = verifyCronSecret(request)
  if (authError) return authError

  // AGENTS.md §3.5 维护清理约定：清理前写预审计，清理后更新状态
  const auditEntry = await createAuditEntry({
    actor: "cron",
    action: "maintenance.cleanup.started",
    targetType: "system",
    targetId: "cleanup",
    detail: "Short-term memory purge and AgentLog archival initiated",
    riskLevel: "medium",
    // P2-6 修复：系统级审计统一归属系统工作区 ws-system（有对应 Workspace 行，FK 通过）
    workspaceId: SYSTEM_WORKSPACE_ID,
    triggeredBy: "cron",
  })

  try {
    const { archivedLogs, deletedShortMemory } = await runCleanup()

    // 清理成功：更新审计条目为 success，记录计数
    await updateAuditEntry({
      auditId: auditEntry.auditId,
      status: "success",
      detail: `maintenance.cleanup.completed — Archived ${archivedLogs} AgentLogs, Cleaned ${deletedShortMemory} short-term memories`,
    })

    return Response.json({ cleaned: { agentLogs: archivedLogs, shortMemories: deletedShortMemory }, timestamp: new Date().toISOString() })
  } catch (error) {
    logger.error("POST /api/maintenance/cleanup: 失败")
    // 清理失败：更新审计条目为 failed
    await updateAuditEntry({
      auditId: auditEntry.auditId,
      status: "failed",
      detail: `maintenance.cleanup.failed — ${error instanceof Error ? error.message : "未知错误"}`,
    })
    return Response.json({ success: false, error: error instanceof Error ? error.message : "未知错误" }, { status: 500 })
  }
}


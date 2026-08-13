import { prisma } from "@/lib/prisma"
import { logger } from "@/lib/logger"
import { createAuditEntry, updateAuditEntry } from "@/lib/server/audit"
export const runtime = "nodejs"

/**
 * CRON_SECRET 鉴权校验
 * 与其他 cron route 保持一致，防止未认证调用执行数据清理
 */
function validateCronSecret(request: Request): boolean {
  const authHeader = request.headers.get("authorization")
  const bearerToken = authHeader?.replace("Bearer ", "")
  const queryToken = new URL(request.url).searchParams.get("secret")
  const expected = process.env.CRON_SECRET
  if (!expected) {
    // CRON_SECRET 未配置时拒绝所有请求，防止误开放
    return false
  }
  return bearerToken === expected || queryToken === expected
}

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
  if (!validateCronSecret(request)) {
    return Response.json({ success: false, error: "Unauthorized: CRON_SECRET required" }, { status: 401 })
  }

  const auditEntry = await createAuditEntry({
    actor: "cron",
    action: "maintenance.cleanup.started",
    targetType: "system",
    targetId: "cleanup",
    detail: "Short-term memory purge and AgentLog archival initiated (GET via Vercel Cron)",
    riskLevel: "medium",
    workspaceId: "default",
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
  // P0-003 修复：添加 CRON_SECRET 鉴权（AGENTS.md §6.1 RBAC + §6.2 审计必备）
  if (!validateCronSecret(request)) {
    return Response.json({ success: false, error: "Unauthorized: CRON_SECRET required" }, { status: 401 })
  }

  // AGENTS.md §3.5 维护清理约定：清理前写预审计，清理后更新状态
  const auditEntry = await createAuditEntry({
    actor: "cron",
    action: "maintenance.cleanup.started",
    targetType: "system",
    targetId: "cleanup",
    detail: "Short-term memory purge and AgentLog archival initiated",
    riskLevel: "medium",
    workspaceId: "default",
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


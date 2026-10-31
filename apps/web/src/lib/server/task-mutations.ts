/**
 * Task Mutation Service
 */
import { randomUUID } from "crypto"
import { prisma } from "@/lib/prisma"
import { createAuditEntry, updateAuditEntry, actorFromSession } from "@/lib/server/audit"
import { emitTaskRoomEvent } from "@/lib/server/task-room-events"

export class TaskMutationError extends Error {
  constructor(public readonly httpStatus: number, message: string) { super(message); this.name = "TaskMutationError" }
}

export async function patchTask(id: string, workspaceId: string, status?: string, priority?: string) {
  if (!status && !priority) throw new TaskMutationError(400, "至少提供 status 或 priority 字段")
  const existing = await prisma.task.findFirst({ where: { id, workspaceId } })
  if (!existing) throw new TaskMutationError(404, "任务不存在")
  const actor = await actorFromSession()
  const audit = await createAuditEntry({ actor, action: "task.update", targetType: "task", targetId: id, detail: `更新任务: ${existing.title}`, riskLevel: "low", workspaceId, automationLevel: "L2", triggeredBy: "user", contextSnapshot: { previousStatus: existing.status, newStatus: status, newPriority: priority } })
  try {
    const updated = await prisma.task.update({ where: { id }, data: { ...(status ? { status } : {}), ...(priority ? { priority } : {}) } })
    await updateAuditEntry({ auditId: audit.auditId, status: "success" })
    // P0-18 修复：补 ExecutionEvent
    void prisma.executionEvent.create({ data: { eventId: `evt-task-${randomUUID()}`, taskId: id, workflowRunId: id, runtimeId: "task-mutation", eventType: "task.updated", status: "completed", timestamp: new Date(), payload: { previousStatus: existing.status, newStatus: status, newPriority: priority }, version: "1.0", workspaceId } }).catch(() => {})
    // P2-9：状态变化回流群聊房间
    if (existing.projectId && status && status !== existing.status) {
      emitTaskRoomEvent(existing.projectId, workspaceId, "room.task.updated", {
        taskId: id, title: existing.title, status, previousStatus: existing.status, byName: actor,
      })
    }
    return updated
  } catch (e) { await updateAuditEntry({ auditId: audit.auditId, status: "failed", detail: `更新失败: ${e instanceof Error ? e.message : "未知错误"}` }); throw new TaskMutationError(500, "更新任务失败") }
}

export async function cancelTask(id: string, workspaceId: string) {
  const existing = await prisma.task.findFirst({ where: { id, workspaceId } })
  if (!existing) throw new TaskMutationError(404, "任务不存在")
  if (existing.status === "CANCELLED") throw new TaskMutationError(409, "任务已取消")
  const actor = await actorFromSession()
  const audit = await createAuditEntry({ actor, action: "task.cancel", targetType: "task", targetId: id, detail: `取消任务: ${existing.title}`, riskLevel: "low", workspaceId, automationLevel: "L2", triggeredBy: "user", contextSnapshot: { previousStatus: existing.status } })
  try {
    const cancelled = await prisma.task.update({ where: { id }, data: { status: "CANCELLED" } })
    await updateAuditEntry({ auditId: audit.auditId, status: "success" })
    // P0-18 修复：补 ExecutionEvent
    void prisma.executionEvent.create({ data: { eventId: `evt-task-${randomUUID()}`, taskId: id, workflowRunId: id, runtimeId: "task-mutation", eventType: "task.cancelled", status: "completed", timestamp: new Date(), payload: { previousStatus: existing.status }, version: "1.0", workspaceId } }).catch(() => {})
    // P2-9：取消也是状态变化，回流群聊房间
    if (existing.projectId) {
      emitTaskRoomEvent(existing.projectId, workspaceId, "room.task.updated", {
        taskId: id, title: existing.title, status: "CANCELLED", previousStatus: existing.status, byName: actor,
      })
    }
    return cancelled
  } catch (e) { await updateAuditEntry({ auditId: audit.auditId, status: "failed" }); throw new TaskMutationError(500, "取消任务失败") }
}

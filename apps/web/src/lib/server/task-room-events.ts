/**
 * 任务 → 群聊房间事件发射（P2-9/P2-10 共享助手，2026-10-29）
 *
 * 三调用方：/api/tasks POST（通用创建）、task-mutations（状态变更/取消）、
 * projects/[id]/tasks/from-message（群聊决议转任务）。
 * fail-safe：房间广播失败绝不影响任务主链路（与消息广播同款防护）。
 */
import { randomUUID } from "crypto"
import { emitProjectRoomEvent, type RoomTaskPayload } from "@/lib/server/project-chat-emitter"
import { PROJECT_ROOM_ID_PREFIX } from "@/lib/server/project-chat-service"

export function emitTaskRoomEvent(
  projectId: string,
  workspaceId: string,
  eventType: "room.task.created" | "room.task.updated",
  payload: RoomTaskPayload,
): void {
  try {
    emitProjectRoomEvent({
      eventId: `evt-${randomUUID()}`,
      eventType,
      projectId,
      conversationId: `${PROJECT_ROOM_ID_PREFIX}${projectId}`,
      workspaceId,
      payload,
      timestamp: new Date().toISOString(),
      version: "1.0",
    })
  } catch {
    // 房间广播失败不影响任务主链路
  }
}

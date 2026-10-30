/**
 * P2-10 群聊决议转任务 —— 单元测试（2026-10-29）
 *
 * 覆盖：
 *   1. deriveTaskTitle 纯函数：markdown 修饰剥离 / 列表序号剥离 / 首行优先 / 截断 / 空兜底
 *   2. convertRoomMessageToTask：血缘绑定（source/relatedType/relatedId）+ 房间事件回流
 *   3. 幂等去重：同一条消息重复转化只落一条任务
 *   4. 归属校验：会话不属于项目 / 消息不属于会话 → 404（防伪造转化来源）
 */
import { describe, it, expect, vi, beforeEach } from "vitest"

vi.mock("@/lib/prisma", () => ({ prisma: {} as unknown as import("@/generated/prisma-v3/client").PrismaClient }))

vi.mock("@/lib/server/audit", () => ({
  writeAuditLog: vi.fn().mockResolvedValue(undefined),
  actorFromSession: vi.fn().mockResolvedValue("tester@example.com"),
  createAuditEntry: vi.fn().mockResolvedValue({ auditId: "audit-1" }),
  updateAuditEntry: vi.fn().mockResolvedValue(undefined),
}))

vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
  createLogger: vi.fn(),
}))

vi.mock("@/lib/server/task-room-events", () => ({
  emitTaskRoomEvent: vi.fn(),
}))

import { prisma } from "@/lib/prisma"
import { createAuditEntry, updateAuditEntry, actorFromSession } from "@/lib/server/audit"
import { emitTaskRoomEvent } from "@/lib/server/task-room-events"
import {
  convertRoomMessageToTask,
  deriveTaskTitle,
  ProjectTaskConversionError,
} from "@/lib/server/project-task-conversion"

const prismaMock = prisma as unknown as {
  conversation: { findFirst: ReturnType<typeof vi.fn> }
  conversationMessage: { findFirst: ReturnType<typeof vi.fn> }
  task: { findFirst: ReturnType<typeof vi.fn>; create: ReturnType<typeof vi.fn> }
}

const BASE_INPUT = {
  projectId: "proj-1",
  workspaceId: "ws-1",
  conversationId: "room-proj-1",
  messageId: "msg-1",
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(createAuditEntry).mockResolvedValue({ auditId: "audit-1" } as never)
  vi.mocked(actorFromSession).mockResolvedValue("tester@example.com")
  prismaMock.conversation = { findFirst: vi.fn() }
  prismaMock.conversationMessage = { findFirst: vi.fn() }
  prismaMock.task = { findFirst: vi.fn(), create: vi.fn() }
})

// ── deriveTaskTitle 纯函数 ────────────────────────────────────────────────

describe("deriveTaskTitle", () => {
  it("剥离 markdown 加粗等修饰符", () => {
    expect(deriveTaskTitle("**决定**：跟进北美客户报价")).toBe("决定：跟进北美客户报价")
  })

  it("剥离列表符号与数字序号", () => {
    expect(deriveTaskTitle("- 优先发货 500 套")).toBe("优先发货 500 套")
    expect(deriveTaskTitle("1. 安排样品寄送")).toBe("安排样品寄送")
    expect(deriveTaskTitle("2、整理报关单据")).toBe("整理报关单据")
  })

  it("取首个非空行为标题（跳过空行与失效行）", () => {
    expect(deriveTaskTitle("\n\n## 会议结论\n\n后续再谈")).toBe("会议结论")
  })

  it("链接保留锚文本", () => {
    expect(deriveTaskTitle("[合同评审](https://example.com/doc) 本周完成")).toBe(
      "合同评审 本周完成",
    )
  })

  it("超长标题截断到 50 字符加省略号", () => {
    const long = "很".repeat(80)
    const title = deriveTaskTitle(long)
    expect(title.length).toBe(51)
    expect(title.endsWith("…")).toBe(true)
  })

  it("空内容兜底为「群聊决议」", () => {
    expect(deriveTaskTitle("")).toBe("群聊决议")
    expect(deriveTaskTitle("\n\n  \n")).toBe("群聊决议")
  })
})

// ── convertRoomMessageToTask ─────────────────────────────────────────────

describe("convertRoomMessageToTask", () => {
  it("创建任务并绑定决议血缘 + 房间事件回流", async () => {
    prismaMock.conversation.findFirst.mockResolvedValue({ id: BASE_INPUT.conversationId })
    prismaMock.conversationMessage.findFirst.mockResolvedValue({
      id: BASE_INPUT.messageId,
      content: "**拍板**：周五前寄送样品给 Schmidt",
      senderName: "张三",
      createdAt: new Date("2026-10-29T10:00:00Z"),
    })
    prismaMock.task.findFirst.mockResolvedValue(null)
    // 镜像 Prisma 契约：create 返回的行携带传入的 id
    prismaMock.task.create.mockImplementation(async (args: { data: { id: string; title: string } }) => ({
      id: args.data.id,
      title: args.data.title,
      status: "OPEN",
      projectId: BASE_INPUT.projectId,
    }))

    const result = await convertRoomMessageToTask(BASE_INPUT)

    expect(result.deduped).toBe(false)
    const created = vi.mocked(prismaMock.task.create).mock.calls[0][0] as {
      data: Record<string, unknown>
    }
    expect(result.task.id).toBe(created.data.id)
    expect(created.data.source).toBe("room_chat")
    expect(created.data.relatedType).toBe("room_message")
    expect(created.data.relatedId).toBe(BASE_INPUT.messageId)
    expect(created.data.projectId).toBe(BASE_INPUT.projectId)
    expect(created.data.status).toBe("OPEN")
    expect(created.data.title).toBe("拍板：周五前寄送样品给 Schmidt")
    expect(emitTaskRoomEvent).toHaveBeenCalledWith(
      BASE_INPUT.projectId,
      BASE_INPUT.workspaceId,
      "room.task.created",
      expect.objectContaining({ taskId: created.data.id, byName: "张三" }),
    )
    expect(updateAuditEntry).toHaveBeenCalledWith(
      expect.objectContaining({ auditId: "audit-1", status: "success" }),
    )
  })

  it("幂等去重：同一条消息重复转化返回既有任务，不再创建", async () => {
    prismaMock.conversation.findFirst.mockResolvedValue({ id: BASE_INPUT.conversationId })
    prismaMock.conversationMessage.findFirst.mockResolvedValue({
      id: BASE_INPUT.messageId,
      content: "决定 A",
      senderName: null,
      createdAt: new Date(),
    })
    prismaMock.task.findFirst.mockResolvedValue({
      id: "task-existing",
      title: "决定 A",
      status: "OPEN",
      projectId: BASE_INPUT.projectId,
    })

    const result = await convertRoomMessageToTask(BASE_INPUT)

    expect(result.deduped).toBe(true)
    expect(result.task.id).toBe("task-existing")
    expect(prismaMock.task.create).not.toHaveBeenCalled()
    expect(emitTaskRoomEvent).not.toHaveBeenCalled()
  })

  it("会话不属于该项目 → 404", async () => {
    prismaMock.conversation.findFirst.mockResolvedValue(null)
    await expect(convertRoomMessageToTask(BASE_INPUT)).rejects.toMatchObject({
      httpStatus: 404,
      name: "ProjectTaskConversionError",
    })
    expect(ProjectTaskConversionError).toBeDefined()
  })

  it("消息不属于该会话 → 404", async () => {
    prismaMock.conversation.findFirst.mockResolvedValue({ id: BASE_INPUT.conversationId })
    prismaMock.conversationMessage.findFirst.mockResolvedValue(null)
    await expect(convertRoomMessageToTask(BASE_INPUT)).rejects.toMatchObject({
      httpStatus: 404,
    })
  })

  it("创建失败 → 审计置 failed 并抛 500", async () => {
    prismaMock.conversation.findFirst.mockResolvedValue({ id: BASE_INPUT.conversationId })
    prismaMock.conversationMessage.findFirst.mockResolvedValue({
      id: BASE_INPUT.messageId,
      content: "决定 B",
      senderName: null,
      createdAt: new Date(),
    })
    prismaMock.task.findFirst.mockResolvedValue(null)
    prismaMock.task.create.mockRejectedValue(new Error("db down"))

    await expect(convertRoomMessageToTask(BASE_INPUT)).rejects.toMatchObject({
      httpStatus: 500,
    })
    expect(updateAuditEntry).toHaveBeenCalledWith(
      expect.objectContaining({ status: "failed" }),
    )
  })
})

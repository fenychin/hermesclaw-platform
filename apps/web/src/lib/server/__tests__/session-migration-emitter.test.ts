/**
 * session-migration-adapter 双写发射器测试（M11.2 / Capability #2）
 *
 * 覆盖：
 * - writeCognitiveSessionDual 成功后 emit session.created
 * - writeDeliverySessionDual 成功后 emit session.created
 * - 事件 payload 含 sessionId / source（区分 cognitive / delivery）
 * - emit 失败不阻塞双写主流程
 *
 * 策略：mock prisma（不连真实 DB）+ spy emitEvent。
 */

import { describe, it, expect, vi, beforeEach } from "vitest"

// ============================================================
// 捕获 emitEvent 调用
// ============================================================

const capturedEvents: any[] = []
const emitEventSpy = vi.fn((event: any) => {
  capturedEvents.push(event)
})

vi.mock("@hermesclaw/openclaw-adapter", async () => {
  const actual = await vi.importActual<any>("@hermesclaw/openclaw-adapter")
  return {
    ...actual,
    emitEvent: emitEventSpy,
  }
})

// ============================================================
// Prisma mock
// ============================================================

const mockCognitiveRows: any[] = []
const mockDeliveryRows: any[] = []

vi.mock("@/lib/prisma", () => ({
  prisma: {
    hermesCognitiveSession: {
      upsert: vi.fn(async ({ where, create }: any) => {
        const existing = mockCognitiveRows.find(
          (r) => r.cognitiveSessionId === where.cognitiveSessionId,
        )
        if (existing) return existing
        const row = {
          id: `id-${create.cognitiveSessionId}`,
          cognitiveSessionId: create.cognitiveSessionId,
          workspaceId: create.workspaceId,
          mode: create.mode ?? "sequential",
          goal: create.goal ?? "",
          status: create.status ?? "initializing",
          agentId: create.agentId ?? null,
          userId: create.userId ?? null,
          createdAt: new Date(),
          updatedAt: new Date(),
        }
        mockCognitiveRows.push(row)
        return row
      }),
    },
    openClawDeliverySession: {
      upsert: vi.fn(async ({ where, create }: any) => {
        const existing = mockDeliveryRows.find(
          (r) => r.deliverySessionId === where.deliverySessionId,
        )
        if (existing) return existing
        const row = {
          id: `id-${create.deliverySessionId}`,
          deliverySessionId: create.deliverySessionId,
          workspaceId: create.workspaceId,
          channelType: create.channelType ?? "browser",
          channelId: create.channelId ?? null,
          deviceId: create.deviceId ?? null,
          connectorIds: create.connectorIds ?? "[]",
          runtimeId: create.runtimeId ?? null,
          leaseId: create.leaseId ?? null,
          presenceStatus: "unknown",
          lastHeartbeatAt: null,
          lastDeliveredAt: null,
          status: create.status ?? "opening",
          openedAt: new Date(),
          closedAt: null,
          userId: create.userId ?? null,
          channelMetadata: create.channelMetadata ?? null,
          channelMetadataSchemaVersion: create.channelMetadataSchemaVersion ?? "1.0.0",
          workflowSessionId: create.workflowSessionId ?? null,
          createdAt: new Date(),
          updatedAt: new Date(),
        }
        mockDeliveryRows.push(row)
        return row
      }),
    },
    orchestrationSession: {
      findUnique: vi.fn(async () => null),
    },
    liveBrowserSession: {
      findUnique: vi.fn(async () => null),
    },
    workflowRun: {
      update: vi.fn(async () => null),
    },
  },
}))

// ============================================================
// 测试
// ============================================================

beforeEach(() => {
  mockCognitiveRows.length = 0
  mockDeliveryRows.length = 0
  capturedEvents.length = 0
  emitEventSpy.mockClear()
})

describe("session-migration-adapter 双写 → SessionEvent 真实 producer", () => {
  it("writeCognitiveSessionDual 成功后 emit session.created", async () => {
    const { writeCognitiveSessionDual } = await import(
      "@/lib/server/session-migration-adapter"
    )

    await writeCognitiveSessionDual({
      cognitiveSessionId: "cog-001",
      workspaceId: "ws-001",
      userId: "user-001",
      goal: "test goal",
    })

    expect(capturedEvents).toHaveLength(1)
    expect(capturedEvents[0].eventType).toBe("session.created")
    expect(capturedEvents[0].payload.sessionId).toBe("cog-001")
    expect(capturedEvents[0].payload._sessionKind).toBe("cognitive")
    expect(capturedEvents[0].payload.userId).toBe("user-001")
    expect(capturedEvents[0].status).toBe("started")
    expect(capturedEvents[0].runtimeId).toBe("openclaw-runtime")
  })

  it("writeDeliverySessionDual 成功后 emit session.created", async () => {
    const { writeDeliverySessionDual } = await import(
      "@/lib/server/session-migration-adapter"
    )

    await writeDeliverySessionDual({
      deliverySessionId: "del-001",
      workspaceId: "ws-001",
      channelType: "telegram",
      channelId: "chat-001",
      userId: "user-001",
    })

    expect(capturedEvents).toHaveLength(1)
    expect(capturedEvents[0].eventType).toBe("session.created")
    expect(capturedEvents[0].payload.sessionId).toBe("del-001")
    expect(capturedEvents[0].payload._sessionKind).toBe("delivery")
  })

  it("delivery session 含 channelMetadata → 仍 emit session.created", async () => {
    const { writeDeliverySessionDual } = await import(
      "@/lib/server/session-migration-adapter"
    )

    await writeDeliverySessionDual({
      deliverySessionId: "del-002",
      workspaceId: "ws-001",
      channelType: "telegram",
      channelId: "chat-002",
      channelMetadata: {
        channelType: "telegram",
        botUsername: "testbot",
        chatId: "chat-002",
      },
    })

    expect(capturedEvents).toHaveLength(1)
    expect(capturedEvents[0].eventType).toBe("session.created")
  })

  it("emitSessionEvent 直接调用 → 构造标准 SessionPayload 事件", async () => {
    const { emitSessionEvent } = await import(
      "@/lib/server/session-migration-adapter"
    )

    emitSessionEvent({
      eventType: "session.resumed",
      sessionId: "sess-resume",
      workspaceId: "ws-001",
      source: "cognitive",
      userId: "user-x",
    })

    expect(capturedEvents).toHaveLength(1)
    expect(capturedEvents[0].eventType).toBe("session.resumed")
    expect(capturedEvents[0].status).toBe("started")
    expect(capturedEvents[0].payload.sessionId).toBe("sess-resume")
  })

  it("emitSessionEvent 内部异常不向上抛出", async () => {
    // 第一次 spy 触发异常，验证 catch 路径
    emitEventSpy.mockImplementationOnce(() => {
      throw new Error("publisher failed")
    })

    const { emitSessionEvent } = await import(
      "@/lib/server/session-migration-adapter"
    )

    expect(() =>
      emitSessionEvent({
        eventType: "session.ended",
        sessionId: "sess-end",
        workspaceId: "ws-001",
        source: "delivery",
      }),
    ).not.toThrow()
  })
})
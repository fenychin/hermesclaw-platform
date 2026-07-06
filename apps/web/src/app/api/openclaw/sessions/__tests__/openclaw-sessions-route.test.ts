/**
 * /api/openclaw/sessions 路由集成测试（M11.2 / Capability #2）
 *
 * 覆盖：
 * - GET 列表（workspaceId 隔离、过滤、expand 字段）
 * - POST 创建（kind=delivery / kind=cognitive、校验失败、workspaceId 不匹配）
 * - GET /[sessionId] 单条详情（含 expand）
 * - PATCH /[sessionId] 状态更新（状态终结转换触发 session.ended/expired）
 * - DELETE /[sessionId] 删除
 * - GET /[sessionId]/events 事件流
 *
 * 测试策略：
 * - mock prisma + buildWorkspaceContext（无真实 DB）
 * - 校验业务语言翻译（ok/error 格式，message/reason/nextStep 三段）
 */

import { describe, it, expect, vi, beforeEach } from "vitest"

// ============================================================
// Prisma mock
// ============================================================

const mockDeliveryRows: any[] = []
let mockNextDeliveryRow: any = null

vi.mock("@/lib/prisma", () => ({
  prisma: {
    openClawDeliverySession: {
      findMany: vi.fn(async ({ where, take }: any) => {
        const filtered = mockDeliveryRows.filter(
          (r) =>
            r.workspaceId === where.workspaceId &&
            (!where.status || r.status === where.status) &&
            (!where.channelType || r.channelType === where.channelType),
        )
        return take ? filtered.slice(0, take) : filtered
      }),
      findFirst: vi.fn(async ({ where }: any) => {
        return (
          mockDeliveryRows.find(
            (r) =>
              r.deliverySessionId === where.deliverySessionId &&
              r.workspaceId === where.workspaceId,
          ) ?? null
        )
      }),
      findUnique: vi.fn(),
      create: vi.fn(async ({ data }: any) => {
        const row = {
          id: `id-${data.deliverySessionId}`,
          deliverySessionId: data.deliverySessionId,
          workspaceId: data.workspaceId,
          channelType: data.channelType ?? "browser",
          channelId: data.channelId ?? null,
          deviceId: data.deviceId ?? null,
          connectorIds: data.connectorIds ?? "[]",
          runtimeId: data.runtimeId ?? null,
          leaseId: data.leaseId ?? null,
          presenceStatus: "unknown",
          lastHeartbeatAt: null,
          lastDeliveredAt: null,
          status: data.status ?? "opening",
          openedAt: new Date(),
          closedAt: null,
          userId: data.userId ?? null,
          channelMetadata: data.channelMetadata ?? null,
          channelMetadataSchemaVersion:
            data.channelMetadataSchemaVersion ?? "1.0.0",
          workflowSessionId: data.workflowSessionId ?? null,
          createdAt: new Date(),
          updatedAt: new Date(),
        }
        mockDeliveryRows.push(row)
        return row
      }),
      upsert: vi.fn(async ({ where, create, update }: any) => {
        const existing = mockDeliveryRows.find(
          (r) => r.deliverySessionId === where.deliverySessionId,
        )
        if (existing) {
          Object.assign(existing, update, { updatedAt: new Date() })
          return existing
        }
        const row = {
          id: `id-${create.deliverySessionId}`,
          ...create,
          presenceStatus: "unknown",
          lastHeartbeatAt: null,
          lastDeliveredAt: null,
          openedAt: new Date(),
          closedAt: null,
          createdAt: new Date(),
          updatedAt: new Date(),
        }
        mockDeliveryRows.push(row)
        return row
      }),
      update: vi.fn(async ({ where, data }: any) => {
        const row = mockDeliveryRows.find(
          (r) => r.deliverySessionId === where.deliverySessionId,
        )
        if (!row) throw new Error("not found")
        Object.assign(row, data, { updatedAt: new Date() })
        return row
      }),
      delete: vi.fn(async ({ where }: any) => {
        const idx = mockDeliveryRows.findIndex(
          (r) => r.deliverySessionId === where.deliverySessionId,
        )
        if (idx < 0) throw new Error("not found")
        const [removed] = mockDeliveryRows.splice(idx, 1)
        return removed
      }),
      count: vi.fn(async ({ where }: any) => {
        return mockDeliveryRows.filter((r) => r.workspaceId === where.workspaceId).length
      }),
    },
    hermesCognitiveSession: {
      findMany: vi.fn(async () => []),
      findUnique: vi.fn(),
    },
    workflowSession: {
      findFirst: vi.fn(async () => null),
      findUnique: vi.fn(),
    },
    auditLog: {
      findMany: vi.fn(async () => []),
    },
  },
}))

// ============================================================
// workspace context mock
// ============================================================

vi.mock("@/lib/workspace", async () => {
  const actual = await vi.importActual<any>("@/lib/workspace")
  return {
    ...actual,
    buildWorkspaceContext: vi.fn(async () => ({
      workspaceId: "ws-test",
      role: "OWNER",
      userId: "user-test",
      industryId: undefined,
    })),
  }
})

// ============================================================
// session-migration-adapter mock（避免触发真实 DB）
// ============================================================

const mockEmittedEvents: any[] = []
vi.mock("@hermesclaw/openclaw-adapter", async () => {
  const actual = await vi.importActual<any>("@hermesclaw/openclaw-adapter")
  return {
    ...actual,
    emitEvent: vi.fn((event: any) => {
      mockEmittedEvents.push(event)
    }),
  }
})

// ============================================================
// 测试
// ============================================================

beforeEach(() => {
  mockDeliveryRows.length = 0
  mockNextDeliveryRow = null
  mockEmittedEvents.length = 0
})

describe("GET /api/openclaw/sessions", () => {
  it("返回空列表时给出业务语言提示", async () => {
    const { GET } = await import("../route")
    const req = new Request("http://localhost/api/openclaw/sessions", {
      headers: { "x-workspace-id": "ws-test" },
    })
    const res = await GET(req as any)
    const json = await res.json()

    expect(json.ok).toBe(true)
    expect(json.data.sessions).toEqual([])
    expect(json.data.total).toBe(0)
    expect(json.data.hint).toMatch(/尚无投递会话/)
  })

  it("limit 越界 → 400", async () => {
    const { GET } = await import("../route")
    const req = new Request(
      "http://localhost/api/openclaw/sessions?limit=999",
      { headers: { "x-workspace-id": "ws-test" } },
    )
    const res = await GET(req as any)
    const json = await res.json()

    expect(res.status).toBe(400)
    expect(json.ok).toBe(false)
    expect(json.error.message).toMatch(/查询参数不合法/)
    expect(json.error.reason).toBeTruthy()
    expect(json.error.nextStep).toBeTruthy()
  })
})

describe("POST /api/openclaw/sessions", () => {
  it("kind=delivery 缺少 channelType → 400", async () => {
    const { POST } = await import("../route")
    const req = new Request("http://localhost/api/openclaw/sessions", {
      method: "POST",
      headers: {
        "x-workspace-id": "ws-test",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        deliverySessionId: "d-1",
        workspaceId: "ws-test",
        channelId: "c-1",
      }),
    })
    const res = await POST(req as any)
    const json = await res.json()

    expect(res.status).toBe(400)
    expect(json.ok).toBe(false)
    expect(json.error.message).toMatch(/请求参数不合法/)
    expect(json.error.nextStep).toMatch(/channelType/)
  })

  it("kind=delivery workspaceId 不匹配 → 403", async () => {
    const { POST } = await import("../route")
    const req = new Request("http://localhost/api/openclaw/sessions", {
      method: "POST",
      headers: {
        "x-workspace-id": "ws-test",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        deliverySessionId: "d-1",
        workspaceId: "ws-other", // 与 ctx.workspaceId=ws-test 不一致
        channelType: "telegram",
        channelId: "c-1",
      }),
    })
    const res = await POST(req as any)
    const json = await res.json()

    expect(res.status).toBe(403)
    expect(json.ok).toBe(false)
    expect(json.error.message).toMatch(/workspaceId 不匹配/)
  })

  it("kind=delivery 合法请求 → 201 + 业务语言字段", async () => {
    const { POST } = await import("../route")
    const req = new Request("http://localhost/api/openclaw/sessions", {
      method: "POST",
      headers: {
        "x-workspace-id": "ws-test",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        deliverySessionId: "d-200",
        workspaceId: "ws-test",
        channelType: "telegram",
        channelId: "chat-123",
        userId: "user-1",
      }),
    })
    const res = await POST(req as any)
    const json = await res.json()

    expect(res.status).toBe(201)
    expect(json.ok).toBe(true)
    expect(json.data.sessionId).toBe("d-200")
    expect(json.data.channelType).toBe("telegram")
    expect(json.data.workspaceId).toBe("ws-test")
  })

  it("kind=delivery 错误 JSON → 400", async () => {
    const { POST } = await import("../route")
    const req = new Request("http://localhost/api/openclaw/sessions", {
      method: "POST",
      headers: {
        "x-workspace-id": "ws-test",
        "content-type": "application/json",
      },
      body: "not-json",
    })
    const res = await POST(req as any)
    const json = await res.json()

    expect(res.status).toBe(400)
    expect(json.error.message).toMatch(/请求体格式错误/)
  })

  it("channelMetadata 与 channelType 不一致 → 400", async () => {
    const { POST } = await import("../route")
    const req = new Request("http://localhost/api/openclaw/sessions", {
      method: "POST",
      headers: {
        "x-workspace-id": "ws-test",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        deliverySessionId: "d-300",
        workspaceId: "ws-test",
        channelType: "telegram",
        channelId: "chat-1",
        // 故意提供缺字段的 telegram metadata（缺 chatId / botUsername） → discriminated union 拒绝
        channelMetadata: {
          channelType: "telegram",
          messageThreadId: "abc",
        },
      }),
    })
    const res = await POST(req as any)
    const json = await res.json()

    expect(res.status).toBe(400)
    expect(json.error.message).toMatch(/channelMetadata 校验失败/)
  })
})

describe("GET /api/openclaw/sessions/[sessionId]", () => {
  beforeEach(() => {
    // 预置一条
    mockDeliveryRows.push({
      id: "id-pre",
      deliverySessionId: "d-pre",
      workspaceId: "ws-test",
      channelType: "telegram",
      channelId: "chat-pre",
      deviceId: null,
      status: "active",
      presenceStatus: "online",
      openedAt: new Date("2026-07-06T00:00:00Z"),
      closedAt: null,
      lastHeartbeatAt: null,
      userId: "user-pre",
    })
  })

  it("存在时返回业务语言视图", async () => {
    const { GET } = await import("../[sessionId]/route")
    const req = new Request(
      "http://localhost/api/openclaw/sessions/d-pre",
      { headers: { "x-workspace-id": "ws-test" } },
    )
    const res = await GET(req as any, { params: Promise.resolve({ sessionId: "d-pre" }) })
    const json = await res.json()

    expect(json.ok).toBe(true)
    expect(json.data.sessionId).toBe("d-pre")
    expect(json.data.channelType).toBe("telegram")
    expect(json.data.presence).toBe("online")
    expect(json.data.status).toBe("active")
  })

  it("不存在 → 404 + 业务语言错误", async () => {
    const { GET } = await import("../[sessionId]/route")
    const req = new Request(
      "http://localhost/api/openclaw/sessions/d-missing",
      { headers: { "x-workspace-id": "ws-test" } },
    )
    const res = await GET(req as any, {
      params: Promise.resolve({ sessionId: "d-missing" }),
    })
    const json = await res.json()

    expect(res.status).toBe(404)
    expect(json.ok).toBe(false)
    expect(json.error.message).toMatch(/投递会话不存在/)
    expect(json.error.nextStep).toBeTruthy()
  })

  it("空 sessionId → 400", async () => {
    const { GET } = await import("../[sessionId]/route")
    const req = new Request(
      "http://localhost/api/openclaw/sessions/%20",
      { headers: { "x-workspace-id": "ws-test" } },
    )
    const res = await GET(req as any, {
      params: Promise.resolve({ sessionId: "  " }),
    })
    const json = await res.json()

    expect(res.status).toBe(400)
    expect(json.error.message).toMatch(/sessionId 路径参数无效/)
  })
})

describe("PATCH /api/openclaw/sessions/[sessionId]", () => {
  beforeEach(() => {
    mockDeliveryRows.push({
      id: "id-p",
      deliverySessionId: "d-p",
      workspaceId: "ws-test",
      channelType: "telegram",
      channelId: "chat",
      deviceId: null,
      status: "active",
      presenceStatus: "online",
      openedAt: new Date(),
      closedAt: null,
      lastHeartbeatAt: null,
      userId: "u-1",
    })
  })

  it("active → closed 触发 session.ended 事件", async () => {
    const { PATCH } = await import("../[sessionId]/route")
    const req = new Request(
      "http://localhost/api/openclaw/sessions/d-p",
      {
        method: "PATCH",
        headers: {
          "x-workspace-id": "ws-test",
          "content-type": "application/json",
        },
        body: JSON.stringify({ status: "closed" }),
      },
    )
    const res = await PATCH(req as any, {
      params: Promise.resolve({ sessionId: "d-p" }),
    })
    const json = await res.json()

    expect(json.ok).toBe(true)
    expect(json.data.status).toBe("closed")

    // 验证 session.ended 事件已 emit
    const ended = mockEmittedEvents.find(
      (e) => e.eventType === "session.ended" && e.payload.sessionId === "d-p",
    )
    expect(ended).toBeDefined()
    expect(ended.status).toBe("completed")
  })

  it("active → expired 触发 session.expired 事件", async () => {
    const { PATCH } = await import("../[sessionId]/route")
    const req = new Request(
      "http://localhost/api/openclaw/sessions/d-p",
      {
        method: "PATCH",
        headers: {
          "x-workspace-id": "ws-test",
          "content-type": "application/json",
        },
        body: JSON.stringify({ status: "expired" }),
      },
    )
    const res = await PATCH(req as any, {
      params: Promise.resolve({ sessionId: "d-p" }),
    })
    const json = await res.json()

    expect(json.ok).toBe(true)

    const expired = mockEmittedEvents.find(
      (e) => e.eventType === "session.expired" && e.payload.sessionId === "d-p",
    )
    expect(expired).toBeDefined()
    expect(expired.status).toBe("failed")
  })

  it("非法 status → 400", async () => {
    const { PATCH } = await import("../[sessionId]/route")
    const req = new Request(
      "http://localhost/api/openclaw/sessions/d-p",
      {
        method: "PATCH",
        headers: {
          "x-workspace-id": "ws-test",
          "content-type": "application/json",
        },
        body: JSON.stringify({ status: "INVALID" }),
      },
    )
    const res = await PATCH(req as any, {
      params: Promise.resolve({ sessionId: "d-p" }),
    })
    const json = await res.json()

    expect(res.status).toBe(400)
    expect(json.error.message).toMatch(/请求参数不合法/)
  })
})

describe("DELETE /api/openclaw/sessions/[sessionId]", () => {
  beforeEach(() => {
    mockDeliveryRows.push({
      id: "id-d",
      deliverySessionId: "d-del",
      workspaceId: "ws-test",
      channelType: "telegram",
      channelId: "chat",
      deviceId: null,
      status: "closed",
      presenceStatus: "offline",
      openedAt: new Date(),
      closedAt: new Date(),
      lastHeartbeatAt: null,
      userId: null,
    })
  })

  it("删除成功 → 返回 deleted=true", async () => {
    const { DELETE } = await import("../[sessionId]/route")
    const req = new Request(
      "http://localhost/api/openclaw/sessions/d-del",
      { method: "DELETE", headers: { "x-workspace-id": "ws-test" } },
    )
    const res = await DELETE(req as any, {
      params: Promise.resolve({ sessionId: "d-del" }),
    })
    const json = await res.json()

    expect(json.ok).toBe(true)
    expect(json.data.deleted).toBe(true)
  })

  it("删除不存在的 session → 404", async () => {
    const { DELETE } = await import("../[sessionId]/route")
    const req = new Request(
      "http://localhost/api/openclaw/sessions/d-missing",
      { method: "DELETE", headers: { "x-workspace-id": "ws-test" } },
    )
    const res = await DELETE(req as any, {
      params: Promise.resolve({ sessionId: "d-missing" }),
    })
    const json = await res.json()

    expect(res.status).toBe(404)
    expect(json.error.message).toMatch(/投递会话不存在/)
  })
})

describe("GET /api/openclaw/sessions/[sessionId]/events", () => {
  it("空 events 返回 hint 业务提示", async () => {
    const { GET } = await import("../[sessionId]/events/route")
    const req = new Request(
      "http://localhost/api/openclaw/sessions/d-x/events",
      { headers: { "x-workspace-id": "ws-test" } },
    )
    const res = await GET(req as any, {
      params: Promise.resolve({ sessionId: "d-x" }),
    })
    const json = await res.json()

    expect(json.ok).toBe(true)
    expect(json.data.events).toEqual([])
    expect(json.data.hint).toMatch(/暂无关联事件/)
  })

  it("limit 越界 → 400", async () => {
    const { GET } = await import("../[sessionId]/events/route")
    const req = new Request(
      "http://localhost/api/openclaw/sessions/d-x/events?limit=999",
      { headers: { "x-workspace-id": "ws-test" } },
    )
    const res = await GET(req as any, {
      params: Promise.resolve({ sessionId: "d-x" }),
    })
    const json = await res.json()

    expect(res.status).toBe(400)
    expect(json.error.message).toMatch(/limit 参数不合法/)
  })
})
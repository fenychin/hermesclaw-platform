// @vitest-environment node
/**
 * M4 双写对 LiveBrowserSession.status 的镜像写入回归测试（2026-09-13）
 *
 * 事故：会话路由在浏览器真的起来后把 LiveBrowserSession.status 置为 "running"，
 *   紧接着的 M4 双写却用投递侧状态 "opening" → mapDeliveryStatusToLiveStatus → "starting"
 *   无条件覆盖写回，导致 2026-09-11 起**所有**浏览器会话在库里永远停在 "starting"
 *   （实测 3 天内无一例外）。UI/服务端都以为会话没起来，用户重开面板就可能再建会话 →
 *   /session/acquire → pkill chromium → 正在使用的浏览器被重启、登录被打断。
 *
 * 修复语义：镜像写入必须**单调不回退** —— 只有当映射后的状态更靠后才写 status，
 *   其余情况只更新 lastHeartbeatAt。
 */

import { describe, it, expect, vi, beforeEach } from "vitest"
import { writeDeliverySessionDual } from "../session-migration-adapter"

vi.mock("@/lib/logger", () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

vi.mock("@/lib/server/audit", () => ({
  writeAuditLog: vi.fn().mockResolvedValue({}),
}))

// 事件发射（session.created 等）不在本测试范围
vi.mock("@/lib/server/session-migration-emitter", () => ({
  emitSessionEvent: vi.fn().mockResolvedValue(undefined),
  emitSessionCreated: vi.fn().mockResolvedValue(undefined),
  emitSessionEnded: vi.fn().mockResolvedValue(undefined),
}))

const mockDeliveryUpsert = vi.fn()
const mockLiveFindUnique = vi.fn()
const mockLiveUpdate = vi.fn()

vi.mock("@/lib/prisma", () => ({
  prisma: {
    openClawDeliverySession: { upsert: (...a: unknown[]) => mockDeliveryUpsert(...a) },
    liveBrowserSession: {
      findUnique: (...a: unknown[]) => mockLiveFindUnique(...a),
      update: (...a: unknown[]) => mockLiveUpdate(...a),
    },
  },
}))

const BASE = {
  deliverySessionId: "sess-mirror-1",
  workspaceId: "ws-1",
  channelType: "browser" as const,
  userId: "u-1",
}

beforeEach(() => {
  mockDeliveryUpsert.mockReset().mockResolvedValue({ deliverySessionId: BASE.deliverySessionId })
  mockLiveFindUnique.mockReset()
  mockLiveUpdate.mockReset().mockResolvedValue({})
})

describe("writeDeliverySessionDual × LiveBrowserSession 状态镜像", () => {
  it("投递侧 opening（→starting）不得把已 running 的会话打回 starting", async () => {
    mockLiveFindUnique.mockResolvedValue({ sessionId: BASE.deliverySessionId, status: "running" })

    await writeDeliverySessionDual({ ...BASE, status: "opening" })

    expect(mockLiveUpdate).toHaveBeenCalledTimes(1)
    const data = (mockLiveUpdate.mock.calls[0][0] as { data: Record<string, unknown> }).data
    // 关键断言：只更新心跳，不回退状态
    expect(data.status).toBeUndefined()
    expect(data.lastHeartbeatAt).toBeInstanceOf(Date)
  })

  it("投递侧 active（→running）可以把 starting 推进为 running", async () => {
    mockLiveFindUnique.mockResolvedValue({ sessionId: BASE.deliverySessionId, status: "starting" })

    await writeDeliverySessionDual({ ...BASE, status: "active" })

    const data = (mockLiveUpdate.mock.calls[0][0] as { data: Record<string, unknown> }).data
    expect(data.status).toBe("running")
  })

  it("已终止的会话不会被镜像写回 running（不回退终态）", async () => {
    mockLiveFindUnique.mockResolvedValue({ sessionId: BASE.deliverySessionId, status: "stopped" })

    await writeDeliverySessionDual({ ...BASE, status: "active" })

    const data = (mockLiveUpdate.mock.calls[0][0] as { data: Record<string, unknown> }).data
    expect(data.status).toBeUndefined()
  })

  it("无 channelMetadata 时不触碰旧表（镜像仅在能定位 profile 时发生）", async () => {
    mockLiveFindUnique.mockResolvedValue(null)

    await writeDeliverySessionDual({ ...BASE, status: "opening" })

    expect(mockDeliveryUpsert).toHaveBeenCalledTimes(1)
    expect(mockLiveUpdate).not.toHaveBeenCalled()
  })
})

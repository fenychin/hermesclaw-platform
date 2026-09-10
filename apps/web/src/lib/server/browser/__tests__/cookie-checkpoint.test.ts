// @vitest-environment node
/**
 * Cookie Checkpoint 单测（2026-09-10 根因修复）
 *
 * 覆盖：
 * 1. 非空 storageState → 加密回写 BrowserProfile，且可用同 key 解密还原
 * 2. 空 cookie 快照 → 不回写（绝不覆盖已保存登录态）
 * 3. 周期性 checkpoint：内容变化才写库（去重）
 * 4. stop() 后不再执行 checkpoint
 * 5. 缺少 exportStorageState 的会话实现 → 安全降级为 no-op
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import { persistStorageState, startCookieCheckpoint } from "../cookie-checkpoint"
import { decryptCookies } from "@/lib/server/browser-cookie-crypto"

vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

vi.mock("@/lib/server/audit", () => ({
  writeAuditLog: vi.fn().mockResolvedValue({}),
}))

const mockProfileUpdate = vi.fn()

vi.mock("@/lib/prisma", () => ({
  prisma: {
    browserProfile: {
      update: (...args: unknown[]) => mockProfileUpdate(...args),
    },
  },
}))

const BASE = {
  sessionId: "sess-1",
  profileDbId: "prof-db-1",
  profileId: "bp-1",
  workspaceId: "ws-test-123",
  ownerUserId: "u-test-123",
}

function storageStateWithCookie(name = "SID", value = "v1"): string {
  return JSON.stringify({
    cookies: [{ name, value, domain: ".example.com", path: "/", expires: -1, httpOnly: true, secure: true, sameSite: "Lax" }],
    origins: [],
  })
}

beforeEach(() => {
  mockProfileUpdate.mockReset().mockResolvedValue({})
})

afterEach(() => {
  vi.useRealTimers()
})

describe("persistStorageState", () => {
  it("非空快照 → 加密回写且可用 (workspaceId, ownerUserId) 解密还原", async () => {
    const state = storageStateWithCookie()
    const result = await persistStorageState({ ...BASE, storageState: state, reason: "test" })

    expect(result.persisted).toBe(true)
    expect(result.cookieCount).toBe(1)
    expect(mockProfileUpdate).toHaveBeenCalledTimes(1)

    const args = mockProfileUpdate.mock.calls[0][0] as {
      where: { id: string }
      data: { encryptedCookies: string }
    }
    expect(args.where.id).toBe("prof-db-1")
    // 解密 key 必须与 session 路由 decryptCookies(profile.workspaceId, profile.ownerUserId) 一致
    const decrypted = decryptCookies(args.data.encryptedCookies, BASE.workspaceId, BASE.ownerUserId)
    expect(JSON.parse(decrypted)).toEqual(JSON.parse(state))
  })

  it("空 cookie 快照 → 不回写（避免抹掉已有登录态）", async () => {
    const result = await persistStorageState({
      ...BASE,
      storageState: JSON.stringify({ cookies: [], origins: [] }),
      reason: "test",
    })

    expect(result.persisted).toBe(false)
    expect(result.skippedReason).toBe("empty_cookies")
    expect(mockProfileUpdate).not.toHaveBeenCalled()
  })

  it("非法 JSON → 不回写且不抛错", async () => {
    const result = await persistStorageState({ ...BASE, storageState: "{not-json", reason: "test" })
    expect(result.persisted).toBe(false)
    expect(result.skippedReason).toBe("invalid_json")
    expect(mockProfileUpdate).not.toHaveBeenCalled()
  })
})

describe("startCookieCheckpoint", () => {
  it("周期执行：内容变化写库、内容不变去重", async () => {
    vi.useFakeTimers()
    let current = storageStateWithCookie("SID", "v1")
    const browserSession = { exportStorageState: vi.fn(async () => current) }

    const cp = startCookieCheckpoint({ ...BASE, browserSession, intervalMs: 1000 })

    await vi.advanceTimersByTimeAsync(1000)
    expect(mockProfileUpdate).toHaveBeenCalledTimes(1)
    expect(cp.persistedCount()).toBe(1)

    // 内容未变化 → 第二轮不写库
    await vi.advanceTimersByTimeAsync(1000)
    expect(mockProfileUpdate).toHaveBeenCalledTimes(1)

    // 登录态变化（例如用户登录成功）→ 第三轮写库
    current = storageStateWithCookie("SID", "v2")
    await vi.advanceTimersByTimeAsync(1000)
    expect(mockProfileUpdate).toHaveBeenCalledTimes(2)
    expect(cp.persistedCount()).toBe(2)

    cp.stop()
  })

  it("stop() 之后不再执行 checkpoint", async () => {
    vi.useFakeTimers()
    const browserSession = { exportStorageState: vi.fn(async () => storageStateWithCookie()) }
    const cp = startCookieCheckpoint({ ...BASE, browserSession, intervalMs: 500 })
    cp.stop()

    await vi.advanceTimersByTimeAsync(5000)
    expect(browserSession.exportStorageState).not.toHaveBeenCalled()
    expect(mockProfileUpdate).not.toHaveBeenCalled()
  })

  it("会话未实现 exportStorageState → 安全降级（不抛错、不写库）", async () => {
    vi.useFakeTimers()
    const cp = startCookieCheckpoint({ ...BASE, browserSession: {}, intervalMs: 100 })
    await vi.advanceTimersByTimeAsync(1000)
    expect(mockProfileUpdate).not.toHaveBeenCalled()

    const changed = await cp.checkpointNow("manual")
    expect(changed).toBe(false)
    cp.stop()
  })

  it("导出抛错 → checkpoint 不抛出（会话主流程不受影响）", async () => {
    const browserSession = {
      exportStorageState: vi.fn(async () => {
        throw new Error("context closed")
      }),
    }
    const cp = startCookieCheckpoint({ ...BASE, browserSession, intervalMs: 100 })
    await expect(cp.checkpointNow("manual")).resolves.toBe(false)
    cp.stop()
  })
})

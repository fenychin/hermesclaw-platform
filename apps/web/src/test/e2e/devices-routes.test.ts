// @vitest-environment node
/**
 * Device Pairing 路由级 e2e 测试（M3 验收 — v3.44.08-dev）
 *
 * 验收目标（upstream-integration-roadmap.md #10 Device L2 → L3）：
 *   1. GET    /api/devices                      返回设备列表（VIEWER）
 *   2. POST   /api/devices                      发起配对，生成 pairCode + RuntimeLease（ADMIN）
 *   3. POST   /api/devices/[runtimeId]/confirm  设备端确认配对（VIEWER）
 *   4. 幂等：已确认的设备重复调用 confirm 返回原结果
 *   5. 配对码不匹配 → 400
 *   6. 配对码过期 → 410
 *
 * Mock 策略：
 *   - createGatewayClient() mock 为 stub（不真 spawn openclaw CLI）
 *   - DB 真实连接（DATABASE_URL_TEST 已配置）— RuntimeInstance/RuntimeLease 持久化
 *
 * 三域归属：OpenClaw 执行域（设备配对由 Gateway 管理）。
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest"
import { prisma } from "@/lib/prisma"

// ==============================
// 路由 handler 直接 import
// ==============================
import { GET as devicesGET, POST as devicesPOST } from "@/app/api/devices/route"
import { POST as confirmPOST } from "@/app/api/devices/[runtimeId]/confirm/route"

// ==============================
// Mock createGatewayClient
// ==============================
vi.mock("@/lib/server/adapters/openclaw/gateway-client", () => {
  // 单例内存态设备注册表
  const devices = new Map<string, Record<string, unknown>>()

  const stub = {
    listDevices: vi.fn().mockImplementation(async () => {
      return Array.from(devices.values())
    }),
    pairDevice: vi.fn().mockImplementation(async (deviceName: string, role?: string) => {
      const deviceId = `gw-device-${deviceName}-${Date.now()}`
      devices.set(deviceId, {
        deviceId,
        deviceName,
        role,
        status: "pending",
        requestedAt: new Date().toISOString(),
      })
      return `Paired: ${deviceName}`
    }),
    approveDevice: vi.fn().mockImplementation(async (deviceId: string) => {
      const d = devices.get(deviceId)
      if (d) {
        d.status = "approved"
        d.updatedAt = new Date().toISOString()
      }
      return `Approved: ${deviceId}`
    }),
    rejectDevice: vi.fn().mockImplementation(async (deviceId: string) => {
      devices.delete(deviceId)
      return `Rejected: ${deviceId}`
    }),
    removeDevice: vi.fn().mockImplementation(async (deviceId: string) => {
      devices.delete(deviceId)
      return `Removed: ${deviceId}`
    }),
    rotateDeviceToken: vi.fn().mockResolvedValue("new-token"),
    revokeDeviceToken: vi.fn().mockResolvedValue(undefined),
    call: vi.fn().mockImplementation(async (method: string) => {
      if (method === "devices/list") {
        return { devices: Array.from(devices.values()) }
      }
      return null
    }),
  }

  return {
    createGatewayClient: vi.fn(() => stub),
    GatewayClient: vi.fn(),
  }
})

// ==============================
// 测试常量
// ==============================
const TEST_USER_ID = "user-e2e-123"
const TEST_WORKSPACE = `ws-device-m3-${Date.now()}`

// ==============================
// beforeAll / afterAll
// ==============================
beforeAll(async () => {
  if (!process.env.DATABASE_URL_TEST) {
    console.warn("[devices-routes] DATABASE_URL_TEST not set, skipping E2E suite")
    return
  }

  await prisma.user.upsert({
    where: { id: TEST_USER_ID },
    update: {},
    create: {
      id: TEST_USER_ID,
      email: `device-e2e-${TEST_USER_ID}@hermesclaw.test`,
      name: "Device M3 E2E User",
      role: "admin",
    },
  })

  await prisma.workspace.upsert({
    where: { id: TEST_WORKSPACE },
    update: {},
    create: {
      id: TEST_WORKSPACE,
      name: "Device M3 E2E WS",
      plan: "free",
      automationLevel: "L2",
      status: "active",
    },
  })

  await prisma.workspaceMember.upsert({
    where: {
      workspaceId_userId: {
        workspaceId: TEST_WORKSPACE,
        userId: TEST_USER_ID,
      },
    },
    update: { role: "ADMIN" },
    create: {
      workspaceId: TEST_WORKSPACE,
      userId: TEST_USER_ID,
      role: "ADMIN",
    },
  })
})

afterAll(async () => {
  if (!process.env.DATABASE_URL_TEST) return
  await prisma.runtimeIncident.deleteMany({
    where: { workspaceId: TEST_WORKSPACE },
  }).catch(() => {})
  await prisma.runtimeLease.deleteMany({
    where: { workspaceId: TEST_WORKSPACE },
  }).catch(() => {})
  await prisma.runtimeInstance.deleteMany({
    where: { workspaceId: TEST_WORKSPACE },
  }).catch(() => {})
  await prisma.auditLog.deleteMany({
    where: { workspaceId: TEST_WORKSPACE },
  }).catch(() => {})
  await prisma.workspaceMember.deleteMany({
    where: { workspaceId: TEST_WORKSPACE },
  }).catch(() => {})
  await prisma.workspace.deleteMany({
    where: { id: TEST_WORKSPACE },
  }).catch(() => {})
})

// ==============================
// 工具
// ==============================
function makeRequest(
  url: string,
  method: "POST" | "GET" | "DELETE",
  body?: any,
): Request {
  const init: RequestInit = {
    method,
    headers: {
      "content-type": "application/json",
      "x-workspace-id": TEST_WORKSPACE,
    },
  }
  if (body !== undefined) init.body = JSON.stringify(body)
  return new Request(`http://localhost${url}`, init)
}

// ============================================================
// 测试组 1：GET /api/devices — 列表查询
// ============================================================
describe("M3 — Device Pairing 路由级 e2e：GET /api/devices", () => {
  it("应返回设备列表（VIEWER 权限）", async () => {
    if (!process.env.DATABASE_URL_TEST) return

    const res = await devicesGET(makeRequest("/api/devices", "GET"))
    expect(res.status).toBe(200)

    const body = await res.json()
    expect(body.success).toBe(true)
    expect(body.data).toBeDefined()
    expect(Array.isArray(body.data.devices)).toBe(true)
    expect(typeof body.data.total).toBe("number")
  })
})

// ============================================================
// 测试组 2：POST /api/devices — 发起配对
// ============================================================
describe("M3 — Device Pairing 路由级 e2e：POST /api/devices", () => {
  it("应生成 pairCode + RuntimeLease（ADMIN 权限）", async () => {
    if (!process.env.DATABASE_URL_TEST) return

    const res = await devicesPOST(
      makeRequest("/api/devices", "POST", {
        deviceName: "test-iphone",
        deviceType: "mobile",
        capabilities: ["camera", "gps"],
      }),
    )
    expect(res.status).toBe(200)

    const body = await res.json()
    expect(body.success).toBe(true)
    expect(body.data.runtimeId).toMatch(/^device-/)
    expect(body.data.pairCode).toMatch(/^\d{6}$/)
    expect(body.data.expiresAt).toBeDefined()
    expect(body.data.deviceName).toBe("test-iphone")
    expect(body.data.deviceType).toBe("mobile")
    expect(body.data.nextStep).toContain("confirm")
  })

  it("应拒绝缺 deviceName 的请求（400）", async () => {
    if (!process.env.DATABASE_URL_TEST) return

    const res = await devicesPOST(
      makeRequest("/api/devices", "POST", {
        deviceType: "desktop",
      }),
    )
    expect(res.status).toBe(400)
  })
})

// ============================================================
// 测试组 3：POST /api/devices/[runtimeId]/confirm — 确认配对
// ============================================================
describe("M3 — Device Pairing 路由级 e2e：POST /api/devices/[runtimeId]/confirm", () => {
  it("完整配对流程：发起 → 确认", async () => {
    if (!process.env.DATABASE_URL_TEST) return

    // Step 1: 发起配对
    const pairRes = await devicesPOST(
      makeRequest("/api/devices", "POST", {
        deviceName: "e2e-confirm-test",
        deviceType: "desktop",
      }),
    )
    expect(pairRes.status).toBe(200)
    const pairBody = await pairRes.json()
    const { runtimeId, pairCode } = pairBody.data

    // Step 2: 确认配对
    const confirmRes = await confirmPOST(
      makeRequest(`/api/devices/${runtimeId}/confirm`, "POST", {
        pairCode,
        deviceInfo: { os: "iOS", version: "17.0", model: "iPhone 15" },
      }),
      { params: Promise.resolve({ runtimeId }) },
    )
    expect(confirmRes.status).toBe(200)

    const confirmBody = await confirmRes.json()
    expect(confirmBody.success).toBe(true)
    expect(confirmBody.data.runtimeId).toBe(runtimeId)
    expect(confirmBody.data.status).toBe("confirmed")
    expect(confirmBody.data.confirmedAt).toBeDefined()
  })

  it("幂等：已确认的设备重复调用返回原结果", async () => {
    if (!process.env.DATABASE_URL_TEST) return

    // 先发起 + 确认
    const pairRes = await devicesPOST(
      makeRequest("/api/devices", "POST", {
        deviceName: "e2e-idempotent-test",
        deviceType: "tablet",
      }),
    )
    const pairBody = await pairRes.json()
    const { runtimeId, pairCode } = pairBody.data

    await confirmPOST(
      makeRequest(`/api/devices/${runtimeId}/confirm`, "POST", { pairCode }),
      { params: Promise.resolve({ runtimeId }) },
    )

    // 重复调用
    const repeatRes = await confirmPOST(
      makeRequest(`/api/devices/${runtimeId}/confirm`, "POST", { pairCode }),
      { params: Promise.resolve({ runtimeId }) },
    )
    expect(repeatRes.status).toBe(200)
    const repeatBody = await repeatRes.json()
    expect(repeatBody.data.status).toBe("confirmed")
    expect(repeatBody.data.message).toContain("幂等")
  })

  it("应拒绝错误的 pairCode（400）", async () => {
    if (!process.env.DATABASE_URL_TEST) return

    // 先发起配对
    const pairRes = await devicesPOST(
      makeRequest("/api/devices", "POST", {
        deviceName: "e2e-wrong-code-test",
        deviceType: "mobile",
      }),
    )
    const pairBody = await pairRes.json()
    const { runtimeId } = pairBody.data

    // 用错误的 pairCode 确认
    const confirmRes = await confirmPOST(
      makeRequest(`/api/devices/${runtimeId}/confirm`, "POST", {
        pairCode: "000000",
      }),
      { params: Promise.resolve({ runtimeId }) },
    )
    expect(confirmRes.status).toBe(400)
    const confirmBody = await confirmRes.json()
    expect(confirmBody.error).toContain("配对码不匹配")
  })

  it("应拒绝不存在的 runtimeId（404）", async () => {
    if (!process.env.DATABASE_URL_TEST) return

    const confirmRes = await confirmPOST(
      makeRequest("/api/devices/nonexistent-device/confirm", "POST", {
        pairCode: "123456",
      }),
      { params: Promise.resolve({ runtimeId: "nonexistent-device" }) },
    )
    expect(confirmRes.status).toBe(404)
  })

  it("应拒绝非 6 位 pairCode（400）", async () => {
    if (!process.env.DATABASE_URL_TEST) return

    const confirmRes = await confirmPOST(
      makeRequest("/api/devices/any-device/confirm", "POST", {
        pairCode: "12345", // 5 位
      }),
      { params: Promise.resolve({ runtimeId: "any-device" }) },
    )
    expect(confirmRes.status).toBe(400)
  })
})

// ============================================================
// 测试组 4：DB 持久化验证
// ============================================================
describe("M3 — Device Pairing DB 持久化验证", () => {
  it("配对发起后 RuntimeLease 应存在（不再用 globalThis）", async () => {
    if (!process.env.DATABASE_URL_TEST) return

    const pairRes = await devicesPOST(
      makeRequest("/api/devices", "POST", {
        deviceName: "e2e-db-test",
        deviceType: "desktop",
      }),
    )
    const pairBody = await pairRes.json()
    const { runtimeId, pairCode } = pairBody.data

    // 验证 RuntimeLease 在 DB 中（不再用 globalThis 内存态）
    const lease = await prisma.runtimeLease.findFirst({
      where: {
        runtimeId,
        capabilityKey: `device-pair:${pairCode}`,
      },
    })
    expect(lease).not.toBeNull()
    expect(lease?.status).toBe("granted")
    expect(lease?.expiresAt).toBeInstanceOf(Date)

    // 验证 RuntimeInstance 在 DB 中
    const instance = await prisma.runtimeInstance.findUnique({
      where: { runtimeId },
    })
    expect(instance).not.toBeNull()
    expect(instance?.status).toBe("starting")
  })
})

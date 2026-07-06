/**
 * DevicePairingAdapter 调用类型契约测试
 *
 * 验证 DevicePairingAdapter 在 M11.2 #6 修复后，所有 6 个曾触发 TS2554 的方法
 * （pairDevice / approveDevice / rejectDevice / removeDevice / rotateToken / revokeToken）
 * 都正确委托给 GatewayClient 的对应具体方法，而不是泛型 `gateway.call(method, params)`
 * （后者是单参签名）。
 *
 * 这些测试是类型 + 行为双重契约：
 * - 类型层：编译期保证 `gateway.pairDevice(name, role, token, timeout)` 不报错
 * - 行为层：断言每个方法被调用时 GatewayClient 的对应具体方法被以正确参数调用
 *
 * 不真 spawn openclaw CLI：mock GatewayClient 的具体方法（pairDevice /
 * approveDevice / rejectDevice / removeDevice / rotateDeviceToken /
 * revokeDeviceToken），验证 DevicePairingAdapter 正确委托。
 */

import { describe, it, expect, vi, beforeEach } from "vitest"
import { GatewayClient } from "../gateway-client"
import {
  DevicePairingAdapter,
  createDevicePairingAdapter,
} from "../device-pairing"

type GatewayStub = {
  pairDevice: ReturnType<typeof vi.fn>
  approveDevice: ReturnType<typeof vi.fn>
  rejectDevice: ReturnType<typeof vi.fn>
  removeDevice: ReturnType<typeof vi.fn>
  rotateDeviceToken: ReturnType<typeof vi.fn>
  revokeDeviceToken: ReturnType<typeof vi.fn>
  listDevices: ReturnType<typeof vi.fn>
  // 用法参考
  call: ReturnType<typeof vi.fn>
}

function makeStub(): { client: GatewayClient; stub: GatewayStub } {
  const stub: GatewayStub = {
    pairDevice: vi.fn(),
    approveDevice: vi.fn(),
    rejectDevice: vi.fn(),
    removeDevice: vi.fn(),
    rotateDeviceToken: vi.fn(),
    revokeDeviceToken: vi.fn(),
    listDevices: vi.fn(),
    call: vi.fn(),
  }
  // 将 stub 直接挂在真实 client 实例上，绕过构造逻辑（mock 全部方法）
  const client = new GatewayClient({ timeoutMs: 1000 })
  ;(client as unknown as GatewayStub).pairDevice = stub.pairDevice
  ;(client as unknown as GatewayStub).approveDevice = stub.approveDevice
  ;(client as unknown as GatewayStub).rejectDevice = stub.rejectDevice
  ;(client as unknown as GatewayStub).removeDevice = stub.removeDevice
  ;(client as unknown as GatewayStub).rotateDeviceToken = stub.rotateDeviceToken
  ;(client as unknown as GatewayStub).revokeDeviceToken = stub.revokeDeviceToken
  ;(client as unknown as GatewayStub).listDevices = stub.listDevices
  ;(client as unknown as GatewayStub).call = stub.call
  return { client, stub }
}

describe("DevicePairingAdapter — M11.2 #6 调用契约", () => {
  let client: GatewayClient
  let stub: GatewayStub
  let adapter: DevicePairingAdapter

  beforeEach(() => {
    const s = makeStub()
    client = s.client
    stub = s.stub
    adapter = createDevicePairingAdapter(client)
  })

  describe("pairDevice — 调用 GatewayClient.pairDevice", () => {
    it("完整参数透传：deviceName + role + approvalTimeoutSec", async () => {
      stub.pairDevice.mockResolvedValue("ok pair stdout")
      const result = await adapter.pairDevice({
        deviceName: "iphone-15",
        role: "mobile",
        approvalTimeoutSec: 300,
      })
      expect(result.ok).toBe(true)
      expect(result.stdout).toBe("ok pair stdout")
      expect(stub.pairDevice).toHaveBeenCalledWith(
        "iphone-15",
        "mobile",
        undefined,
        300
      )
    })

    it("省略 role/timeout 时仍调用 GatewayClient.pairDevice", async () => {
      stub.pairDevice.mockResolvedValue("")
      const result = await adapter.pairDevice({ deviceName: "android-1" })
      expect(result.ok).toBe(true)
      expect(result.stdout).toBeUndefined()
      expect(stub.pairDevice).toHaveBeenCalledWith(
        "android-1",
        undefined,
        undefined,
        undefined
      )
    })

    it("CLI 抛错 → ok=false + 业务翻译错误信息", async () => {
      stub.pairDevice.mockRejectedValue(new Error("spawn ENOENT"))
      const result = await adapter.pairDevice({ deviceName: "x" })
      expect(result.ok).toBe(false)
      expect(result.error).toContain("设备配对失败")
      expect(result.error).toContain("spawn ENOENT")
    })
  })

  describe("approveDevice — 调用 GatewayClient.approveDevice", () => {
    it("成功路径 → ok=true", async () => {
      stub.approveDevice.mockResolvedValue("approved")
      const result = await adapter.approveDevice("device-001")
      expect(result.ok).toBe(true)
      expect(stub.approveDevice).toHaveBeenCalledWith("device-001")
    })

    it("失败路径 → ok=false + 业务翻译", async () => {
      stub.approveDevice.mockRejectedValue(new Error("not found"))
      const result = await adapter.approveDevice("device-001")
      expect(result.ok).toBe(false)
      expect(result.error).toContain("审批设备 device-001 失败")
      expect(result.error).toContain("not found")
    })
  })

  describe("rejectDevice — 调用 GatewayClient.rejectDevice", () => {
    it("成功路径 → ok=true", async () => {
      stub.rejectDevice.mockResolvedValue("rejected")
      const result = await adapter.rejectDevice("device-002")
      expect(result.ok).toBe(true)
      expect(stub.rejectDevice).toHaveBeenCalledWith("device-002")
    })

    it("失败路径 → ok=false + 业务翻译", async () => {
      stub.rejectDevice.mockRejectedValue(new Error("timeout"))
      const result = await adapter.rejectDevice("device-002")
      expect(result.ok).toBe(false)
      expect(result.error).toContain("拒绝设备 device-002 失败")
      expect(result.error).toContain("timeout")
    })
  })

  describe("removeDevice — 调用 GatewayClient.removeDevice", () => {
    it("成功路径 → ok=true", async () => {
      stub.removeDevice.mockResolvedValue("removed")
      const result = await adapter.removeDevice("device-003")
      expect(result.ok).toBe(true)
      expect(stub.removeDevice).toHaveBeenCalledWith("device-003")
    })

    it("失败路径 → ok=false + 业务翻译", async () => {
      stub.removeDevice.mockRejectedValue(new Error("permission denied"))
      const result = await adapter.removeDevice("device-003")
      expect(result.ok).toBe(false)
      expect(result.error).toContain("移除设备 device-003 失败")
      expect(result.error).toContain("permission denied")
    })
  })

  describe("rotateToken — 调用 GatewayClient.rotateDeviceToken", () => {
    it("带 role → 透传给 GatewayClient.rotateDeviceToken", async () => {
      stub.rotateDeviceToken.mockResolvedValue("new-token-xyz")
      const result = await adapter.rotateToken("device-004", "mobile")
      expect(result.ok).toBe(true)
      expect(result.token).toBe("new-token-xyz")
      expect(stub.rotateDeviceToken).toHaveBeenCalledWith("device-004", "mobile")
    })

    it("省略 role → 仍调用 rotateDeviceToken（GatewayClient 默认 'mobile'）", async () => {
      stub.rotateDeviceToken.mockResolvedValue("token-2")
      const result = await adapter.rotateToken("device-004")
      expect(result.ok).toBe(true)
      expect(result.token).toBe("token-2")
      expect(stub.rotateDeviceToken).toHaveBeenCalledWith("device-004", undefined)
    })

    it("空 stdout → token 字段为 undefined", async () => {
      stub.rotateDeviceToken.mockResolvedValue("")
      const result = await adapter.rotateToken("device-004", "mobile")
      expect(result.ok).toBe(true)
      expect(result.token).toBeUndefined()
    })

    it("失败路径 → ok=false + 业务翻译", async () => {
      stub.rotateDeviceToken.mockRejectedValue(new Error("auth failed"))
      const result = await adapter.rotateToken("device-004", "mobile")
      expect(result.ok).toBe(false)
      expect(result.error).toContain("轮换设备 device-004 Token 失败")
      expect(result.error).toContain("auth failed")
    })
  })

  describe("revokeToken — 调用 GatewayClient.revokeDeviceToken", () => {
    it("带 role → 透传给 GatewayClient.revokeDeviceToken", async () => {
      stub.revokeDeviceToken.mockResolvedValue("revoked")
      const result = await adapter.revokeToken("device-005", "mobile")
      expect(result.ok).toBe(true)
      expect(stub.revokeDeviceToken).toHaveBeenCalledWith("device-005", "mobile")
    })

    it("省略 role → 仍调用 revokeDeviceToken", async () => {
      stub.revokeDeviceToken.mockResolvedValue("ok")
      const result = await adapter.revokeToken("device-005")
      expect(result.ok).toBe(true)
      expect(stub.revokeDeviceToken).toHaveBeenCalledWith("device-005", undefined)
    })

    it("失败路径 → ok=false + 业务翻译", async () => {
      stub.revokeDeviceToken.mockRejectedValue(new Error("not approved"))
      const result = await adapter.revokeToken("device-005", "mobile")
      expect(result.ok).toBe(false)
      expect(result.error).toContain("吊销设备 device-005 Token 失败")
      expect(result.error).toContain("not approved")
    })
  })

  describe("回归保护：M11.2 #6 修复的 6 个方法不再调用 gateway.call 双参", () => {
    // 关键回归保护：M11.2 #6 修复前，6 个方法都调用 gateway.call("method", params)
    // （双参），导致 TS2554 错误。修复后必须调用 GatewayClient 的具体方法，
    // 不再触碰 gateway.call。
    it("pairDevice / approveDevice / rejectDevice / removeDevice / rotateToken / revokeToken 均不调用 gateway.call", async () => {
      // 6 个方法的 stub 都设置为成功
      stub.pairDevice.mockResolvedValue("")
      stub.approveDevice.mockResolvedValue("")
      stub.rejectDevice.mockResolvedValue("")
      stub.removeDevice.mockResolvedValue("")
      stub.rotateDeviceToken.mockResolvedValue("")
      stub.revokeDeviceToken.mockResolvedValue("")

      await adapter.pairDevice({ deviceName: "d1" })
      await adapter.approveDevice("d1")
      await adapter.rejectDevice("d1")
      await adapter.removeDevice("d1")
      await adapter.rotateToken("d1", "mobile")
      await adapter.revokeToken("d1", "mobile")

      expect(stub.call).not.toHaveBeenCalled()
    })
  })
})
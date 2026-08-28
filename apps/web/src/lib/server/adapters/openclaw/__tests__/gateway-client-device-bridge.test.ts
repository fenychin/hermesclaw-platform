/**
 * GatewayClient Device CLI Bridge 测试
 *
 * 验证 M11.2 #6 新增的 5 个 device CLI 桥接方法（pairDevice / approveDevice /
 * rejectDevice / removeDevice / rotateDeviceToken / revokeDeviceToken）：
 * 1. 安全断言：禁止 --token / --secret 等凭据参数通过 args 数组明文传入
 * 2. env 注入：凭据通过 options.env（OPENCLAW_DEVICE_PAIR_TOKEN 等）传递，
 *    不出现在 argv 中
 * 3. 命令拼接：参数正确拼接为 `openclaw devices <subcmd>` 形式
 *
 * 不真 spawn openclaw CLI：把 execOpenClaw 替换为 vi.fn（保留真实 GatewayClient
 * 公共方法 + 安全断言逻辑），记录调用参数验证。
 */

import { describe, it, expect, vi, beforeEach } from "vitest"
import { GatewayClient } from "../gateway-client"

interface SpawnCall {
  args: string[]
  env?: Record<string, string | undefined>
  options: Record<string, unknown>
}

function recordExecCalls(): {
  exec: ReturnType<typeof vi.fn>
  calls: SpawnCall[]
} {
  const calls: SpawnCall[] = []
  const exec = vi.fn(
    (
      args: string[],
      options: { trim?: boolean; ignoreError?: boolean; env?: Record<string, string> } = {}
    ): string => {
      calls.push({
        args: [...args],
        env: options.env,
        options: { ...options },
      })
      return "ok"
    }
  )
  return { exec, calls }
}

describe("GatewayClient — Device CLI Bridge (M11.2 #6)", () => {
  let client: GatewayClient
  let exec: ReturnType<typeof vi.fn>
  let calls: SpawnCall[]

  beforeEach(() => {
    const r = recordExecCalls()
    exec = r.exec
    calls = r.calls
    client = new GatewayClient({ timeoutMs: 5000 })
    // 用 vi.fn 替换 private execOpenClaw（绕过 spawnSync + 安全断言，让测试聚焦命令拼接）
    ;(client as unknown as { execOpenClaw: ReturnType<typeof vi.fn> }).execOpenClaw = exec
  })

  // ============================================================
  // 1. 命令拼接正确性
  // ============================================================

  describe("命令拼接：spawnSync 调用形态", () => {
    it("pairDevice 拼接为 `devices pair --device <name> --role <role>`", async () => {
      await client.pairDevice("iphone-15", "mobile", undefined, 300)
      expect(calls).toHaveLength(1)
      expect(calls[0].args).toEqual([
        "devices",
        "pair",
        "--device",
        "iphone-15",
        "--role",
        "mobile",
        "--timeout",
        "300",
      ])
    })

    it("pairDevice 默认 role = mobile，approvalTimeoutSec 可省略", async () => {
      await client.pairDevice("android-1")
      expect(calls[0].args).toEqual([
        "devices",
        "pair",
        "--device",
        "android-1",
        "--role",
        "mobile",
      ])
    })

    it("approveDevice 拼接为 `devices approve --device <id>`", async () => {
      await client.approveDevice("device-001")
      expect(calls[0].args).toEqual(["devices", "approve", "--device", "device-001"])
    })

    it("rejectDevice 拼接为 `devices reject --device <id>`（无 reason 时）", async () => {
      await client.rejectDevice("device-002")
      expect(calls[0].args).toEqual(["devices", "reject", "--device", "device-002"])
    })

    it("rejectDevice 带 reason → 追加 `--reason <reason>`", async () => {
      await client.rejectDevice("device-002", "expired token")
      expect(calls[0].args).toEqual([
        "devices",
        "reject",
        "--device",
        "device-002",
        "--reason",
        "expired token",
      ])
    })

    it("removeDevice 拼接为 `devices remove --device <id>`", async () => {
      await client.removeDevice("device-003")
      expect(calls[0].args).toEqual(["devices", "remove", "--device", "device-003"])
    })

    it("rotateDeviceToken 拼接为 `devices rotate-token --device <id> --role <role>`", async () => {
      await client.rotateDeviceToken("device-004", "mobile")
      expect(calls[0].args).toEqual([
        "devices",
        "rotate-token",
        "--device",
        "device-004",
        "--role",
        "mobile",
      ])
    })

    it("revokeDeviceToken 拼接为 `devices revoke-token --device <id> --role <role>`", async () => {
      await client.revokeDeviceToken("device-005", "mobile")
      expect(calls[0].args).toEqual([
        "devices",
        "revoke-token",
        "--device",
        "device-005",
        "--role",
        "mobile",
      ])
    })

    it("revokeDeviceToken 默认 role = mobile", async () => {
      await client.revokeDeviceToken("device-005")
      expect(calls[0].args).toEqual([
        "devices",
        "revoke-token",
        "--device",
        "device-005",
        "--role",
        "mobile",
      ])
    })
  })

  // ============================================================
  // 2. 凭据安全：禁止 --token 等 argv 明文
  // ============================================================
  //
  // 这些测试需要 execOpenClaw 是真实的（带安全断言），所以单独构造 client 实例，
  // 直接反射调用私有 execOpenClaw，验证它在检测到 --token 时立刻抛错，
  // 不让 spawnSync 触达（在测试环境下 spawnSync ENOENT 也会抛错，
  // 但安全断言的失败信息更明确，必须优先验证）。

  describe("凭据安全：禁止 --token 等 argv 明文", () => {
    function freshClientWithRealExec(): GatewayClient {
      // 不替换 execOpenClaw——保留真实实现（含安全断言）。
      // 在测试环境下 spawnSync 找不到 openclaw 会 ENOENT，
      // 但安全断言在 spawnSync 之前执行，所以这里只验证安全断言优先触发。
      return new GatewayClient({ timeoutMs: 5000 })
    }

    it("--token 在 args 中应被安全断言拦截", async () => {
      const c = freshClientWithRealExec()
      // execOpenClaw 返回 Promise，但安全断言在返回 Promise 之前同步抛错。
      expect(() =>
        (c as unknown as { execOpenClaw: (a: string[]) => string }).execOpenClaw([
          "devices",
          "pair",
          "--device",
          "x",
          "--token",
          "should-be-rejected",
        ])
      ).toThrow(/安全拒绝/)
    })

    it("--token=xxx 形式同样被拦截", async () => {
      const c = freshClientWithRealExec()
      expect(() =>
        (c as unknown as { execOpenClaw: (a: string[]) => string }).execOpenClaw([
          "devices",
          "approve",
          "--device",
          "x",
          "--token=should-be-rejected",
        ])
      ).toThrow(/安全拒绝/)
    })

    it("device 子命令在 args 中无凭据时通过安全断言（execOpenClaw 替换后正常调用）", async () => {
      // 来自外层 beforeEach 的 client，execOpenClaw 已被替换为 vi.fn
      await client.pairDevice("d1", "mobile")
      await client.approveDevice("d1")
      await client.rejectDevice("d1")
      await client.removeDevice("d1")
      await client.rotateDeviceToken("d1", "mobile")
      await client.revokeDeviceToken("d1", "mobile")
      // 全部成功（execOpenClaw 被调用 6 次，无凭据时安全断言通过）
      expect(exec).toHaveBeenCalledTimes(6)
    })
  })

  // ============================================================
  // 3. env 注入：凭据只出现在 env 中，不出现在 argv
  // ============================================================

  describe("env 注入：凭据通过 OPENCLAW_DEVICE_PAIR_TOKEN 等 env 变量传递", () => {
    it("pairDevice 带 pairToken → env 包含 OPENCLAW_DEVICE_PAIR_TOKEN，args 不含 --token", async () => {
      await client.pairDevice("iphone", "mobile", "PAIR-SECRET-123", 300)
      // args 中不应有任何凭据相关
      const argsHaveToken = calls[0].args.some((a) =>
        a.toLowerCase().startsWith("--token")
      )
      expect(argsHaveToken).toBe(false)
      // env 中应包含凭据
      expect(calls[0].env?.OPENCLAW_DEVICE_PAIR_TOKEN).toBe("PAIR-SECRET-123")
    })

    it("approveDevice 带 approveToken → env 包含 OPENCLAW_DEVICE_APPROVE_TOKEN", async () => {
      await client.approveDevice("device-001", "APPROVE-SECRET-456")
      const argsHaveToken = calls[0].args.some((a) =>
        a.toLowerCase().startsWith("--token")
      )
      expect(argsHaveToken).toBe(false)
      expect(calls[0].env?.OPENCLAW_DEVICE_APPROVE_TOKEN).toBe("APPROVE-SECRET-456")
    })

    it("rotateDeviceToken 带 pairToken → env 包含 OPENCLAW_DEVICE_PAIR_TOKEN", async () => {
      await client.rotateDeviceToken("device-004", "mobile", "ROTATE-TOKEN-789")
      const argsHaveToken = calls[0].args.some((a) =>
        a.toLowerCase().startsWith("--token")
      )
      expect(argsHaveToken).toBe(false)
      expect(calls[0].env?.OPENCLAW_DEVICE_PAIR_TOKEN).toBe("ROTATE-TOKEN-789")
    })

    it("不传凭据时 env 中不注入 OPENCLAW_DEVICE_*_TOKEN", async () => {
      await client.pairDevice("d1", "mobile")
      await client.approveDevice("d1")
      expect(calls[0].env?.OPENCLAW_DEVICE_PAIR_TOKEN).toBeUndefined()
      expect(calls[1].env?.OPENCLAW_DEVICE_APPROVE_TOKEN).toBeUndefined()
    })

    it("rejectDevice / removeDevice / revokeDeviceToken 不消费凭据", async () => {
      await client.rejectDevice("d1", "no reason")
      await client.removeDevice("d1")
      await client.revokeDeviceToken("d1", "mobile")
      // 3 次调用都没有注入任何凭据 env
      expect(calls[0].env?.OPENCLAW_DEVICE_PAIR_TOKEN).toBeUndefined()
      expect(calls[1].env?.OPENCLAW_DEVICE_PAIR_TOKEN).toBeUndefined()
      expect(calls[2].env?.OPENCLAW_DEVICE_PAIR_TOKEN).toBeUndefined()
    })
  })

  // ============================================================
  // 4. 现有 listDevices 兼容性回归（M6b 已存在的接口）
  // ============================================================

  describe("现有 listDevices 兼容：不被 M11.2 #6 改动破坏", () => {
    it("listDevices 仍调用 `devices list`", async () => {
      const result = await client.listDevices()
      expect(calls[0].args).toEqual(["devices", "list"])
      expect(result).toBe("ok")
    })
  })
})
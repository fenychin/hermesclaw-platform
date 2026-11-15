/**
 * ChannelConfigAdapter 单元测试
 *
 * 不真 spawn openclaw CLI：mock GatewayClient 的具体方法（addChannel /
 * removeChannel / listChannels / sendMessage），验证 ChannelConfigAdapter
 * 正确委托并构造返回值。
 */

import { describe, it, expect, vi, beforeEach } from "vitest"
import { GatewayClient } from "../gateway-client"
import { ChannelConfigAdapter, createChannelConfigAdapter } from "../channel-config"

type GatewayStub = {
  addChannel: ReturnType<typeof vi.fn>
  removeChannel: ReturnType<typeof vi.fn>
  listChannels: ReturnType<typeof vi.fn>
  sendMessage: ReturnType<typeof vi.fn>
  health: ReturnType<typeof vi.fn>
  status: ReturnType<typeof vi.fn>
}

function makeStub(): { client: GatewayClient; stub: GatewayStub } {
  const stub: GatewayStub = {
    addChannel: vi.fn(),
    removeChannel: vi.fn(),
    listChannels: vi.fn(),
    sendMessage: vi.fn(),
    // 默认实现：health 成功、status 返回空结构（避免 P3-1 分支抛错）
    health: vi.fn().mockResolvedValue({ ok: true, ts: Date.now(), durationMs: 0 }),
    status: vi.fn().mockResolvedValue({
      runtimeVersion: "test",
      channelSummary: [],
      tasks: { total: 0, active: 0, terminal: 0, failures: 0, byStatus: {} },
      sessions: { count: 0, recent: [] },
      eventLoop: { degraded: false, utilization: 0 },
    }),
  }
  // 将 stub 直接挂在真实 client 实例上，绕过构造逻辑（mock 全部方法）
  const client = new GatewayClient({ timeoutMs: 1000 })
  ;(client as unknown as GatewayStub).addChannel = stub.addChannel
  ;(client as unknown as GatewayStub).removeChannel = stub.removeChannel
  ;(client as unknown as GatewayStub).listChannels = stub.listChannels
  ;(client as unknown as GatewayStub).sendMessage = stub.sendMessage
  ;(client as unknown as GatewayStub).health = stub.health
  ;(client as unknown as GatewayStub).status = stub.status
  return { client, stub }
}

describe("ChannelConfigAdapter", () => {
  let client: GatewayClient
  let stub: GatewayStub
  let adapter: ChannelConfigAdapter

  beforeEach(() => {
    const s = makeStub()
    client = s.client
    stub = s.stub
    adapter = createChannelConfigAdapter(client)
  })

  describe("addChannel", () => {
    it("token 在 config 中 → 直接调用 addChannel(channel, token)（关闭 SecretRef 持久化）", async () => {
      stub.addChannel.mockResolvedValue("ok telegram")
      const result = await adapter.addChannel(
        {
          channel: "telegram",
          token: "T-123",
          name: "bot1",
          accountId: "acc1",
        },
        { persistSecretRef: false },
      )
      expect(result.ok).toBe(true)
      expect(stub.addChannel).toHaveBeenCalledWith("telegram", "T-123")
    })

    it("token 来自 secrets → 取 ${channel}_token", async () => {
      stub.addChannel.mockResolvedValue("ok feishu")
      const result = await adapter.addChannel(
        { channel: "feishu" },
        { persistSecretRef: false },
        { feishu_token: "F-123" },
      )
      expect(result.ok).toBe(true)
      expect(stub.addChannel).toHaveBeenCalledWith("feishu", "F-123")
    })

    it("token 来自 OPENCLAW_CHANNEL_TOKEN 兜底", async () => {
      stub.addChannel.mockResolvedValue("ok wecom")
      const result = await adapter.addChannel(
        { channel: "wecom" },
        { persistSecretRef: false },
        { OPENCLAW_CHANNEL_TOKEN: "W-1" },
      )
      expect(result.ok).toBe(true)
      expect(stub.addChannel).toHaveBeenCalledWith("wecom", "W-1")
    })

    it("token 缺失 → 返回 ok=false", async () => {
      const result = await adapter.addChannel({ channel: "slack" }, { persistSecretRef: false })
      expect(result.ok).toBe(false)
      expect(result.error).toMatch(/缺少凭据/)
      expect(stub.addChannel).not.toHaveBeenCalled()
    })

    it("CLI 抛错 → 返回 ok=false + 业务翻译", async () => {
      stub.addChannel.mockRejectedValue(new Error("cli exit 1"))
      const result = await adapter.addChannel(
        { channel: "telegram", token: "T" },
        { persistSecretRef: false },
      )
      expect(result.ok).toBe(false)
      expect(result.error).toContain("cli exit 1")
    })

    it("支持 feishu 渠道类型", async () => {
      stub.addChannel.mockResolvedValue("ok")
      const result = await adapter.addChannel(
        { channel: "feishu", token: "x" },
        { persistSecretRef: false },
      )
      expect(result.ok).toBe(true)
      expect(stub.addChannel).toHaveBeenCalledWith("feishu", "x")
    })

    it("支持 wecom 渠道类型", async () => {
      stub.addChannel.mockResolvedValue("ok")
      const result = await adapter.addChannel(
        { channel: "wecom", token: "x" },
        { persistSecretRef: false },
      )
      expect(result.ok).toBe(true)
      expect(stub.addChannel).toHaveBeenCalledWith("wecom", "x")
    })

    it("SecretRef 持久化：缺 userId/workspaceId → ok=false", async () => {
      const result = await adapter.addChannel(
        { channel: "telegram", token: "T" },
        { persistSecretRef: true },
      )
      expect(result.ok).toBe(false)
      expect(result.error).toMatch(/userId 和 workspaceId/)
      expect(stub.addChannel).not.toHaveBeenCalled()
    })
  })

  describe("removeChannel", () => {
    it("成功移除（无 SecretRef 关联）", async () => {
      stub.removeChannel.mockResolvedValue("ok")
      const result = await adapter.removeChannel("telegram")
      expect(result.ok).toBe(true)
      expect(stub.removeChannel).toHaveBeenCalledWith("telegram")
    })

    it("CLI 抛错 → ok=false", async () => {
      stub.removeChannel.mockRejectedValue(new Error("not found"))
      const result = await adapter.removeChannel("wecom")
      expect(result.ok).toBe(false)
      expect(result.error).toContain("not found")
    })
  })

  describe("listChannels", () => {
    it("JSON {chat: {...}} 格式解析为 ChannelStatus[]", async () => {
      stub.listChannels.mockResolvedValue(
        JSON.stringify({
          chat: {
            telegram: { name: "bot1", health: "healthy", lastHeartbeat: "2026-07-01T00:00:00Z" },
            feishu: { name: "f1", health: "degraded" },
          },
        })
      )
      const list = await adapter.listChannels()
      expect(list).toHaveLength(2)
      const tg = list.find((c) => c.channel === "telegram")!
      expect(tg.channel).toBe("telegram")
      expect(tg.health).toBe("healthy")
      expect(tg.lastHeartbeat).toBe("2026-07-01T00:00:00Z")
      const fs = list.find((c) => c.channel === "feishu")!
      expect(fs.channel).toBe("feishu")
    })

    it("2026.11 新形状 {accounts,label,installed,origin} 解析为 ChannelStatus[]（label 映射 name）", async () => {
      stub.listChannels.mockResolvedValue(
        JSON.stringify({
          chat: {
            whatsapp: { accounts: ["default"], label: "WhatsApp", installed: true, origin: "configured" },
            telegram: { accounts: [], label: "Telegram", installed: false, origin: "installable" },
          },
        })
      )
      const list = await adapter.listChannels()
      expect(list).toHaveLength(2)
      const wa = list.find((c) => c.channel === "whatsapp")!
      expect(wa.name).toBe("WhatsApp")
      expect(wa.health).toBe("unknown")
      expect(list.find((c) => c.channel === "telegram")!.name).toBe("Telegram")
    })

    it("chat 为空对象 → 空数组", async () => {
      stub.listChannels.mockResolvedValue(JSON.stringify({ chat: {} }))
      const list = await adapter.listChannels()
      expect(list).toEqual([])
    })

    it("空输出 → 无法解析占位（实现：无 JSON 匹配返回 error 占位）", async () => {
      stub.listChannels.mockResolvedValue("")
      const list = await adapter.listChannels()
      expect(list).toHaveLength(1)
      expect(list[0].channel).toBe("all")
      expect(list[0].health).toBe("unknown")
      expect(list[0].error).toMatch(/无法解析/)
    })

    it("CLI 抛错 → 返回带 error 的单条占位", async () => {
      stub.listChannels.mockRejectedValue(new Error("timeout"))
      const list = await adapter.listChannels()
      expect(list).toHaveLength(1)
      expect(list[0].channel).toBe("all")
      expect(list[0].health).toBe("unknown")
      expect(list[0].error).toContain("timeout")
    })

    it("无法解析的非空输出 → 带 error 占位", async () => {
      // 输入故意是单引号格式（不符合 JSON.parse 语法），触发解析失败
      stub.listChannels.mockResolvedValue("{'not':'json'}")
      const list = await adapter.listChannels()
      expect(list).toHaveLength(1)
      expect(list[0].error).toMatch(/无法解析|JSON 解析失败/)
    })

    // ─── 快速 health 探测降级（避免 CLI 不可达时 spawnSync 阻塞 30s）───
    // 回归测试：渠道页面 30s 卡顿 → 修复后应 < 3.5s 内返回占位

    it("health 探测失败 → 立即返回 Gateway 不可达占位（不再走 listChannels）", async () => {
      stub.health.mockRejectedValue(new Error("spawn ENOENT openclaw"))
      stub.listChannels.mockResolvedValue('{"channel":"telegram"}') // 不应被调用
      const list = await adapter.listChannels()
      expect(list).toHaveLength(1)
      expect(list[0].channel).toBe("all")
      expect(list[0].health).toBe("unknown")
      expect(list[0].error).toMatch(/ENOENT|openclaw/)
      expect(stub.listChannels).not.toHaveBeenCalled()
    })

    it("health 探测超时（>3s）→ 3.5s 内降级返回占位", async () => {
      // 模拟 health 卡住 5s（超过 HEALTH_PROBE_TIMEOUT_MS=3000）
      stub.health.mockImplementation(
        () => new Promise((resolve) => setTimeout(() => resolve({ ok: true, ts: 0, durationMs: 5000 }), 5000))
      )
      const t0 = Date.now()
      const list = await adapter.listChannels()
      const elapsed = Date.now() - t0
      expect(elapsed).toBeLessThan(3500) // < 3.5s 内返回
      expect(list[0].channel).toBe("all")
      expect(list[0].error).toMatch(/health-probe timeout/)
    })
  })

  describe("getChannelHealth", () => {
    it("找到时返回 health", async () => {
      stub.listChannels.mockResolvedValue(
        JSON.stringify({ chat: { telegram: { name: "bot1", health: "healthy" } } })
      )
      const status = await adapter.getChannelHealth("telegram")
      expect(status.channel).toBe("telegram")
      expect(status.health).toBe("healthy")
    })

    it("未找到 → unconfigured", async () => {
      stub.listChannels.mockResolvedValue(
        JSON.stringify({ chat: { telegram: { name: "b", health: "healthy" } } })
      )
      const status = await adapter.getChannelHealth("wecom")
      expect(status.channel).toBe("wecom")
      expect(status.health).toBe("unconfigured")
    })
  })

  describe("sendMessage", () => {
    it("成功 → 返回 ok=true + messageId 解析", async () => {
      stub.sendMessage.mockResolvedValue('{"messageId":"m-123"}')
      const r = await adapter.sendMessage({
        channel: "telegram",
        target: "@u",
        body: "hi",
      })
      expect(r.ok).toBe(true)
      expect(r.messageId).toBe("m-123")
      expect(r.channel).toBe("telegram")
      expect(stub.sendMessage).toHaveBeenCalledWith("telegram", "@u", "hi", undefined, undefined)
    })

    it("CLI 抛错 → ok=false + 业务翻译", async () => {
      stub.sendMessage.mockRejectedValue(new Error("down"))
      const r = await adapter.sendMessage({ channel: "wecom", target: "u", body: "hi" })
      expect(r.ok).toBe(false)
      expect(r.error).toContain("down")
      expect(r.channel).toBe("wecom")
      expect(r.messageId).toBeUndefined()
    })

    it("凭据通过 metadata.token 注入", async () => {
      stub.sendMessage.mockResolvedValue("ok")
      await adapter.sendMessage({
        channel: "feishu",
        target: "ou_1",
        body: "hi",
        metadata: { token: "F-1" },
      })
      expect(stub.sendMessage).toHaveBeenCalledWith("feishu", "ou_1", "hi", undefined, "F-1")
    })

    it("subject 透传", async () => {
      stub.sendMessage.mockResolvedValue("ok")
      await adapter.sendMessage({
        channel: "email",
        target: "u@x.com",
        body: "body",
        subject: "subj",
      })
      expect(stub.sendMessage).toHaveBeenCalledWith("email", "u@x.com", "body", "subj", undefined)
    })

    it("messageId 兜底取首段 token", async () => {
      stub.sendMessage.mockResolvedValue("first-token rest")
      const r = await adapter.sendMessage({
        channel: "telegram",
        target: "@u",
        body: "hi",
      })
      expect(r.ok).toBe(true)
      expect(r.messageId).toBe("first-token")
    })
  })
})

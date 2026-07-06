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
}

function makeStub(): { client: GatewayClient; stub: GatewayStub } {
  const stub: GatewayStub = {
    addChannel: vi.fn(),
    removeChannel: vi.fn(),
    listChannels: vi.fn(),
    sendMessage: vi.fn(),
  }
  // 将 stub 直接挂在真实 client 实例上，绕过构造逻辑（mock 全部方法）
  const client = new GatewayClient({ timeoutMs: 1000 })
  ;(client as unknown as GatewayStub).addChannel = stub.addChannel
  ;(client as unknown as GatewayStub).removeChannel = stub.removeChannel
  ;(client as unknown as GatewayStub).listChannels = stub.listChannels
  ;(client as unknown as GatewayStub).sendMessage = stub.sendMessage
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
    it("token 在 config 中 → 直接调用 addChannel(channel, token)", async () => {
      stub.addChannel.mockResolvedValue("ok telegram")
      const result = await adapter.addChannel({
        channel: "telegram",
        token: "T-123",
        name: "bot1",
        accountId: "acc1",
      })
      expect(result.ok).toBe(true)
      expect(stub.addChannel).toHaveBeenCalledWith("telegram", "T-123")
    })

    it("token 来自 secrets → 取 ${channel}_token", async () => {
      stub.addChannel.mockResolvedValue("ok feishu")
      const result = await adapter.addChannel(
        { channel: "feishu" },
        { feishu_token: "F-123" }
      )
      expect(result.ok).toBe(true)
      expect(stub.addChannel).toHaveBeenCalledWith("feishu", "F-123")
    })

    it("token 来自 OPENCLAW_CHANNEL_TOKEN 兜底", async () => {
      stub.addChannel.mockResolvedValue("ok wecom")
      const result = await adapter.addChannel({ channel: "wecom" }, { OPENCLAW_CHANNEL_TOKEN: "W-1" })
      expect(result.ok).toBe(true)
      expect(stub.addChannel).toHaveBeenCalledWith("wecom", "W-1")
    })

    it("token 缺失 → 返回 ok=false", async () => {
      const result = await adapter.addChannel({ channel: "slack" })
      expect(result.ok).toBe(false)
      expect(result.error).toMatch(/缺少凭据/)
      expect(stub.addChannel).not.toHaveBeenCalled()
    })

    it("CLI 抛错 → 返回 ok=false + 业务翻译", async () => {
      stub.addChannel.mockRejectedValue(new Error("cli exit 1"))
      const result = await adapter.addChannel({ channel: "telegram", token: "T" })
      expect(result.ok).toBe(false)
      expect(result.error).toContain("cli exit 1")
    })

    it("支持 feishu 渠道类型", async () => {
      stub.addChannel.mockResolvedValue("ok")
      const result = await adapter.addChannel({ channel: "feishu", token: "x" })
      expect(result.ok).toBe(true)
      expect(stub.addChannel).toHaveBeenCalledWith("feishu", "x")
    })

    it("支持 wecom 渠道类型", async () => {
      stub.addChannel.mockResolvedValue("ok")
      const result = await adapter.addChannel({ channel: "wecom", token: "x" })
      expect(result.ok).toBe(true)
      expect(stub.addChannel).toHaveBeenCalledWith("wecom", "x")
    })
  })

  describe("removeChannel", () => {
    it("成功移除", async () => {
      stub.removeChannel.mockResolvedValue("ok")
      const result = await adapter.removeChannel("telegram", "acc1")
      expect(result.ok).toBe(true)
      // accountId 应被忽略（CLI 版本不支持多账户）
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
    it("JSON 行数组解析为 ChannelStatus[]", async () => {
      stub.listChannels.mockResolvedValue(
        [
          '{"channel":"telegram","name":"bot1","health":"healthy","lastHeartbeat":"2026-07-01T00:00:00Z"}',
          '{"channel":"feishu","name":"f1","health":"degraded"}',
        ].join("\n")
      )
      const list = await adapter.listChannels()
      expect(list).toHaveLength(2)
      expect(list[0].channel).toBe("telegram")
      expect(list[0].health).toBe("healthy")
      expect(list[0].lastHeartbeat).toBe("2026-07-01T00:00:00Z")
      expect(list[1].channel).toBe("feishu")
    })

    it("空格分隔行：channel name health", async () => {
      stub.listChannels.mockResolvedValue("telegram bot1 healthy\nslack bot2 down")
      const list = await adapter.listChannels()
      expect(list).toHaveLength(2)
      expect(list[0]).toEqual({ channel: "telegram", name: "bot1", health: "healthy" })
      expect(list[1].channel).toBe("slack")
      expect(list[1].health).toBe("down")
    })

    it("空输出 → 空数组", async () => {
      stub.listChannels.mockResolvedValue("")
      const list = await adapter.listChannels()
      expect(list).toEqual([])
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
      // 输入故意是 JSONL 单引号格式（不符合 JSON.parse 语法），触发解析失败
      stub.listChannels.mockResolvedValue("{'not':'json'}")
      const list = await adapter.listChannels()
      expect(list).toHaveLength(1)
      expect(list[0].error).toMatch(/无法解析/)
    })
  })

  describe("getChannelHealth", () => {
    it("找到时返回 health", async () => {
      stub.listChannels.mockResolvedValue(
        '{"channel":"telegram","name":"bot1","health":"healthy"}'
      )
      const status = await adapter.getChannelHealth("telegram")
      expect(status.channel).toBe("telegram")
      expect(status.health).toBe("healthy")
    })

    it("未找到 → unconfigured", async () => {
      stub.listChannels.mockResolvedValue('{"channel":"telegram","name":"b","health":"healthy"}')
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

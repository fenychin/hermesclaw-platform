/**
 * /api/openclaw/channels 系列路由 单元测试
 *
 * 覆盖：
 * - GET /api/openclaw/channels — 列出渠道
 * - POST /api/openclaw/channels — 添加渠道（含校验失败）
 * - POST /api/openclaw/channels/send — 发送（含校验失败）
 * - DELETE /api/openclaw/channels/[channel] — 删除
 * - POST /api/openclaw/channels/webhook/[channel] — 入站 webhook
 *   （包括 url_verification / 验签失败）
 *
 * 策略：mock GatewayClient 子进程侧（不真 spawn openclaw）以及
 *       NextRequest 用全局 fetch mock（setup.ts）即可。
 */

import { describe, it, expect, vi, beforeEach } from "vitest"

// Mock gateway-client 让 createGatewayClient 返回可控实例
vi.mock("@/lib/server/adapters/openclaw/gateway-client", () => {
  class FakeGateway {
    state = "connected"
    async addChannel(channel: string, _token: string) {
      return `added ${channel}`
    }
    async removeChannel(channel: string) {
      return `removed ${channel}`
    }
    async listChannels() {
      return '{"channel":"telegram","name":"b1","health":"healthy"}'
    }
    async sendMessage(_c: string, _t: string, _b: string, _s?: string, _token?: string) {
      return '{"messageId":"m-1"}'
    }
  }
  return {
    createGatewayClient: vi.fn(() => new FakeGateway()),
    GatewayClient: FakeGateway,
  }
})

import { GET as listChannelsGet, POST as listChannelsPost } from "../route"
import { POST as sendMessagePost } from "../send/route"
import {
  GET as singleChannelGet,
  DELETE as singleChannelDelete,
} from "../[channel]/route"
import { POST as webhookPost } from "../webhook/[channel]/route"

function makeJsonRequest(body: unknown, headers: Record<string, string> = {}): Request {
  const headersInit = new Headers({ "content-type": "application/json", ...headers })
  return new Request("http://localhost/api/openclaw/channels", {
    method: "POST",
    headers: headersInit,
    body: typeof body === "string" ? body : JSON.stringify(body),
  })
}

function makePathRequest(url: string, headers: Record<string, string> = {}): Request {
  const headersInit = new Headers(headers)
  return new Request(url, { method: "POST", headers: headersInit, body: "" })
}

describe("GET /api/openclaw/channels", () => {
  it("列出渠道", async () => {
    const res = await listChannelsGet()
    expect(res.status).toBe(200)
    const json = await res.json()
    expect(json.ok).toBe(true)
    expect(Array.isArray(json.data.channels)).toBe(true)
    expect(json.data.channels[0].channel).toBe("telegram")
    expect(json.data.count).toBe(1)
  })
})

describe("POST /api/openclaw/channels", () => {
  it("happy path 添加 telegram", async () => {
    const req = makeJsonRequest({ channel: "telegram", token: "T" }) as unknown as Request & { headers: Headers }
    const res = await listChannelsPost(req as never)
    expect(res.status).toBe(200)
    const json = await res.json()
    expect(json.ok).toBe(true)
    expect(json.data.channel).toBe("telegram")
  })

  it("支持 feishu 渠道", async () => {
    const req = makeJsonRequest({ channel: "feishu", token: "F" }) as unknown as Request & { headers: Headers }
    const res = await listChannelsPost(req as never)
    const json = await res.json()
    expect(json.ok).toBe(true)
    expect(json.data.channel).toBe("feishu")
  })

  it("channel 字段缺失 → 400 + 业务语言", async () => {
    const req = makeJsonRequest({ token: "T" }) as unknown as Request & { headers: Headers }
    const res = await listChannelsPost(req as never)
    expect(res.status).toBe(400)
    const json = await res.json()
    expect(json.ok).toBe(false)
    expect(json.error.message).toMatch(/渠道/)
    expect(json.error.nextStep).toBeDefined()
  })

  it("channel 类型不在枚举中 → 400", async () => {
    const req = makeJsonRequest({ channel: "magic-channel", token: "T" }) as unknown as Request & { headers: Headers }
    const res = await listChannelsPost(req as never)
    expect(res.status).toBe(400)
  })

  it("body 非 JSON → 400", async () => {
    const req = makeJsonRequest("{not-json") as unknown as Request & { headers: Headers }
    const res = await listChannelsPost(req as never)
    expect(res.status).toBe(400)
    const json = await res.json()
    expect(json.error.reason).toMatch(/JSON/)
  })
})

describe("POST /api/openclaw/channels/send", () => {
  it("happy path", async () => {
    const req = makeJsonRequest({ channel: "telegram", target: "@u", body: "hi" }) as unknown as Request & { headers: Headers }
    const res = await sendMessagePost(req as never)
    expect(res.status).toBe(200)
    const json = await res.json()
    expect(json.ok).toBe(true)
    expect(json.data.messageId).toBe("m-1")
  })

  it("body 字段为空 → 400", async () => {
    const req = makeJsonRequest({ channel: "telegram", target: "@u", body: "" }) as unknown as Request & { headers: Headers }
    const res = await sendMessagePost(req as never)
    expect(res.status).toBe(400)
  })
})

describe("GET /api/openclaw/channels/[channel]", () => {
  it("feishu 单渠道 → 200", async () => {
    const req = makePathRequest("http://localhost/api/openclaw/channels/feishu") as unknown as Request & { headers: Headers }
    const ctx = { params: Promise.resolve({ channel: "feishu" }) }
    const res = await singleChannelGet(req as never, ctx)
    expect(res.status).toBe(200)
    const json = await res.json()
    expect(json.ok).toBe(true)
    expect(["healthy", "degraded", "down", "unknown", "unconfigured"]).toContain(json.data.health)
  })

  it("未知渠道 → 400", async () => {
    const req = makePathRequest("http://localhost/api/openclaw/channels/magic") as unknown as Request & { headers: Headers }
    const ctx = { params: Promise.resolve({ channel: "magic" }) }
    const res = await singleChannelGet(req as never, ctx)
    expect(res.status).toBe(400)
  })
})

describe("DELETE /api/openclaw/channels/[channel]", () => {
  it("happy path 删除", async () => {
    const req = makePathRequest("http://localhost/api/openclaw/channels/feishu") as unknown as Request & { headers: Headers }
    const ctx = { params: Promise.resolve({ channel: "feishu" }) }
    const res = await singleChannelDelete(req as never, ctx)
    expect(res.status).toBe(200)
    const json = await res.json()
    expect(json.ok).toBe(true)
    expect(json.data.channel).toBe("feishu")
  })

  it("未知渠道 → 400", async () => {
    const ctx = { params: Promise.resolve({ channel: "magic" }) }
    const res = await singleChannelDelete({} as never, ctx)
    expect(res.status).toBe(400)
  })
})

describe("POST /api/openclaw/channels/webhook/[channel]", () => {
  const feishuCreds = { appId: "cli_a", appSecret: "secret", verificationToken: "tok" }
  const wecomCreds = { corpId: "ww_c", corpSecret: "sec", agentId: "1000002" }

  beforeEach(() => {
    // 清除 between-test 的 mock 计数器（vi.mock 在 describe 顶层自动隔离）
  })

  it("feishu url_verification happy path", async () => {
    const body = JSON.stringify({
      type: "url_verification",
      challenge: "challenge-abc",
      token: feishuCreds.verificationToken,
    })
    const headers: Record<string, string> = {
      "content-type": "application/json",
      "x-channel-credentials": JSON.stringify(feishuCreds),
      "x-lark-request-timestamp": "1700000000",
      "x-lark-request-nonce": "n1",
    }
    const req = makePathRequest("http://localhost/api/openclaw/channels/webhook/feishu", headers)
    Object.defineProperty(req, "text", { value: async () => body })
    const ctx = { params: Promise.resolve({ channel: "feishu" }) }
    const res = await webhookPost(req as unknown as never, ctx)
    expect(res.status).toBe(200)
    const json = await res.json()
    expect(json.ok).toBe(true)
    expect(json.data.message.messageType).toBe("url_verification")
    expect(json.data.message.text).toBe("challenge-abc")
  })

  it("wecom 普通事件 happy path", async () => {
    const body = JSON.stringify({
      FromUserName: "UserA",
      ChatId: "ChatX",
      MsgId: "m-1",
      MsgType: "text",
      Content: "hello",
      CreateTime: 1700000000,
    })
    const headers: Record<string, string> = {
      "content-type": "application/json",
      "x-channel-credentials": JSON.stringify(wecomCreds),
      "msg_signature": "fake-signature",
    }
    const req = makePathRequest("http://localhost/api/openclaw/channels/webhook/wecom", headers)
    Object.defineProperty(req, "text", { value: async () => body })
    const ctx = { params: Promise.resolve({ channel: "wecom" }) }
    const res = await webhookPost(req as unknown as never, ctx)
    expect(res.status).toBe(200)
    const json = await res.json()
    expect(json.ok).toBe(true)
    expect(json.data.message.text).toBe("hello")
  })

  it("未带凭据 → 500", async () => {
    const req = makePathRequest("http://localhost/api/openclaw/channels/webhook/feishu", { "content-type": "application/json" })
    Object.defineProperty(req, "text", { value: async () => "{}" })
    const ctx = { params: Promise.resolve({ channel: "feishu" }) }
    const res = await webhookPost(req as unknown as never, ctx)
    expect(res.status).toBe(500)
    const json = await res.json()
    expect(json.error.message).toMatch(/凭据/)
  })

  it("feishu 凭据 token 不匹配 → 401", async () => {
    const body = JSON.stringify({ type: "url_verification", challenge: "x", token: "WRONG" })
    const headers: Record<string, string> = {
      "content-type": "application/json",
      "x-channel-credentials": JSON.stringify(feishuCreds),
      "x-lark-request-timestamp": "1700000000",
      "x-lark-request-nonce": "n1",
    }
    const req = makePathRequest("http://localhost/api/openclaw/channels/webhook/feishu", headers)
    Object.defineProperty(req, "text", { value: async () => body })
    const ctx = { params: Promise.resolve({ channel: "feishu" }) }
    const res = await webhookPost(req as unknown as never, ctx)
    expect(res.status).toBe(401)
  })

  it("不支持的渠道 → 404", async () => {
    const req = makePathRequest("http://localhost/api/openclaw/channels/webhook/magic")
    const ctx = { params: Promise.resolve({ channel: "magic" }) }
    const res = await webhookPost(req as unknown as never, ctx)
    expect(res.status).toBe(404)
  })

  it("加密模式 body → 401", async () => {
    const body = JSON.stringify({ encrypt: "encrypted-blob" })
    const headers: Record<string, string> = {
      "content-type": "application/json",
      "x-channel-credentials": JSON.stringify(feishuCreds),
    }
    const req = makePathRequest("http://localhost/api/openclaw/channels/webhook/feishu", headers)
    Object.defineProperty(req, "text", { value: async () => body })
    const ctx = { params: Promise.resolve({ channel: "feishu" }) }
    const res = await webhookPost(req as unknown as never, ctx)
    expect(res.status).toBe(401)
  })
})

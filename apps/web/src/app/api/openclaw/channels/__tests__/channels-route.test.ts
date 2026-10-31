// @vitest-environment node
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

import { createHash } from "node:crypto"
import { describe, it, expect, vi, beforeEach } from "vitest"

// jsdom 环境（vitest.config 全局）下 @anthropic-ai/sdk 会以 "browser-like
// environment" 拒绝实例化。webhook → im/inbound-pipeline → cs-router-service
// （v3.00.25.10 新增客服路由）会传递性加载 lib/anthropic 顶层单例；
// 本套件不触达 LLM 调用路径，替换为空客户端以断开 SDK 加载。
vi.mock("@/lib/anthropic", () => ({ default: {} }))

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

// Mock workspace for RBAC（OWNER 角色通过所有权限校验）
vi.mock("@/lib/workspace", async () => {
  const actual = await vi.importActual<typeof import("@/lib/workspace-roles")>("@/lib/workspace-roles")
  return {
    ...actual,
    buildWorkspaceContext: vi.fn(() =>
      Promise.resolve({
        workspaceId: "ws-test",
        role: "OWNER",
        userId: "u-test",
      })
    ),
    ForbiddenError: class extends Error {},
  }
})

// 2026-08-28 渠道管理收敛：路由加 requireGlobalAdmin 后以 User.role === "admin"
// （小写，大小写敏感）判定；全局 setup.ts 的 auth mock 为 "ADMIN"（大写）会被拒，
// 此处本地覆盖为全局管理员会话
vi.mock("@/lib/auth", () => ({
  auth: vi.fn(async () => ({
    user: {
      id: "user-e2e-123",
      email: "e2e-admin@hermesclaw.ai",
      name: "E2E Admin",
      role: "admin",
    },
  })),
}))

// Mock logger（api-handler 与路由均依赖）
vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

// Mock audit（api-handler RBAC 拒绝日志 + send 路由审计）
vi.mock("@/lib/server/audit", () => ({
  actorFromSession: vi.fn(() => Promise.resolve("test-user@hermesclaw.ai")),
  writeAuditLog: vi.fn(() => Promise.resolve({})),
  createAuditEntry: vi.fn(() => Promise.resolve({ ok: true, auditId: "audit-1" })),
  updateAuditEntry: vi.fn(() => Promise.resolve({})),
}))

// Mock guardrail（send 路由自动化门禁）
vi.mock("@/lib/server/guardrail", () => ({
  checkAutomationGate: vi.fn(() => Promise.resolve({ ok: true, response: null })),
}))

// Mock receipt-store（send 路由 ActionReceipt 写入）
vi.mock("@/lib/server/receipt-store", () => ({
  storeReceipt: vi.fn(() => Promise.resolve(undefined)),
}))

// Mock IM 异步派发服务（webhook 中均为 fire-and-forget）：其 import 链会拖入
// run-chat-turn → llm-provider → Anthropic SDK，jsdom 下 SDK 拒绝初始化，
// 导致整个 suite 在模块加载阶段就崩溃
vi.mock("@/lib/server/im/chat-turn-consumer", () => ({
  dispatchChatTurnAsync: vi.fn(),
}))
vi.mock("@/lib/server/im/task-dispatch-im", () => ({
  handleTaskDispatch: vi.fn(),
}))
vi.mock("@/lib/server/im/approval-im", () => ({
  handleApprovalDecision: vi.fn(),
}))

// Mock prisma（send 路由 ExecutionEvent 写入 + webhook 路由审计写入）
vi.mock("@/lib/prisma", () => ({
  prisma: {
    executionEvent: { create: vi.fn(() => Promise.resolve({})) },
    auditLog: { create: vi.fn(() => Promise.resolve({})) },
    // webhook 路由 P0 改为 DB 优先取凭据：findAccountForIngress 会查询 ImChannelAccount，
    // 返回空 → kind=not_found → 走 x-channel-credentials 请求头回退路径（与原测试预期一致）
    imChannelAccount: {
      findUnique: vi.fn(() => Promise.resolve(null)),
      findMany: vi.fn(() => Promise.resolve([])),
    },
  },
}))

// Mock channel-config adapter（绕过真实适配器的 gateway.health() 探测与 CLI 解析）
vi.mock("@/lib/server/adapters/openclaw/channel-config", () => ({
  createChannelConfigAdapter: vi.fn(() => ({
    listChannels: vi.fn(async () => [
      { channel: "telegram", name: "b1", health: "healthy" },
    ]),
    addChannel: vi.fn(async () => ({ ok: true })),
    removeChannel: vi.fn(async () => ({ ok: true })),
    sendMessage: vi.fn(async () => ({
      ok: true,
      messageId: "m-1",
      channel: "telegram",
      sentAt: new Date().toISOString(),
    })),
    getChannelHealth: vi.fn(async (channel: string) => ({
      channel,
      health: "healthy",
    })),
  })),
  registerChannelConfig: vi.fn(async () => ({
    status: "active",
    channelId: "test",
    channelType: "http",
  })),
  validateChannelConfig: vi.fn(async () => true),
  validateLeaseToken: vi.fn(async () => undefined),
  LeaseTokenValidationError: class LeaseTokenValidationError extends Error {},
}))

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
    // withRBAC 需要真实 Request 执行 CSRF 校验（GET 幂等直接放行）
    const req = new Request("http://localhost/api/openclaw/channels", { method: "GET" })
    const res = await listChannelsGet(req)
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
    const req = makeJsonRequest({ channel: "telegram", target: "@u", body: "hi", taskId: "task-1", workflowRunId: "run-1" }) as unknown as Request & { headers: Headers }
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
    // withRBAC 需要真实 Request 执行 CSRF 校验（测试环境 NODE_ENV≠production，缺 Origin 放行）
    const req = new Request("http://localhost/api/openclaw/channels/magic", { method: "DELETE" })
    const res = await singleChannelDelete(req, ctx)
    expect(res.status).toBe(400)
  })
})

describe("POST /api/openclaw/channels/webhook/[channel]", () => {
  const feishuCreds = { appId: "cli_a", appSecret: "secret", verificationToken: "tok" }
  // 2026-09 wecom 验签 fail-closed 加固：token 为验签必需字段
  const wecomCreds = { corpId: "ww_c", corpSecret: "sec", agentId: "1000002", token: "wecom-token" }

  // 企微普通事件签名协议：SHA1(sort([token, timestamp, nonce, rawBody]).join(""))
  function wecomSign(token: string, timestamp: string, nonce: string, msg: string): string {
    return createHash("sha1").update([token, timestamp, nonce, msg].sort().join(""), "utf8").digest("hex")
  }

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
    // 飞书 url_verification 协议要求响应体为裸 { challenge }（不得包 ok/data 壳，否则平台无法保存回调地址）
    expect(json).toEqual({ challenge: "challenge-abc" })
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
    // fail-closed 验签：timestamp/nonce/msg_signature 必须按企微协议真实计算
    const timestamp = "1700000000"
    const nonce = "n1"
    const headers: Record<string, string> = {
      "content-type": "application/json",
      "x-channel-credentials": JSON.stringify(wecomCreds),
      timestamp,
      nonce,
      msg_signature: wecomSign(wecomCreds.token, timestamp, nonce, body),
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

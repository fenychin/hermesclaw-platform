import { describe, it, expect, afterEach } from "vitest"
import { WebSocketServer } from "ws"
import { GatewayWsClient } from "../gateway-ws-client"

/**
 * 回归（2026-09-08 生产候选验证发现）：
 * request() 的 not_connected 守卫要求 state==="connected"，但握手期发送
 * connect 帧时 state 仍为 "connecting"（hello-ok 后才置 connected），
 * 导致每轮握手都被自己拦截（"Gateway WS 未连接，无法调用 connect"）。
 * 本用例验证对真实本地网关可完成挑战→connect→hello-ok 全握手。
 */

const servers: WebSocketServer[] = []

function startFakeGateway(): Promise<{ port: number }> {
  return new Promise((resolve) => {
    const wss = new WebSocketServer({ host: "127.0.0.1", port: 0 })
    servers.push(wss)
    wss.on("connection", (socket) => {
      // 对齐 openclaw 网关：连接后立即推送挑战帧
      socket.send(
        JSON.stringify({
          type: "event",
          event: "connect.challenge",
          payload: { nonce: "nonce-1", ts: Date.now() },
        }),
      )
      socket.on("message", (data) => {
        let frame: { type?: string; id?: string; method?: string; params?: unknown }
        try {
          frame = JSON.parse(String(data))
        } catch {
          return
        }
        if (frame.type === "req" && frame.method === "connect") {
          socket.send(
            JSON.stringify({
              type: "res",
              id: frame.id,
              ok: true,
              payload: {
                type: "hello-ok",
                protocol: 4,
                server: { version: "test", connId: "conn-1" },
                auth: { role: "admin", scopes: [] },
              },
            }),
          )
        }
      })
    })
    wss.on("listening", () => {
      const addr = wss.address()
      resolve({ port: typeof addr === "object" && addr ? addr.port : 0 })
    })
  })
}

async function waitUntil(
  fn: () => boolean,
  timeoutMs = 5000,
  intervalMs = 50,
): Promise<void> {
  const start = Date.now()
  while (!fn()) {
    if (Date.now() - start > timeoutMs) {
      throw new Error("waitUntil timeout")
    }
    await new Promise((r) => setTimeout(r, intervalMs))
  }
}

afterEach(() => {
  for (const s of servers) {
    s.close()
  }
  servers.length = 0
})

describe("GatewayWsClient 握手", () => {
  it("connecting 状态下允许发送 connect 帧并完成 hello-ok 握手", async () => {
    const { port } = await startFakeGateway()
    const client = new GatewayWsClient({
      url: `ws://127.0.0.1:${port}`,
      token: "test-token",
      clientVersion: "0.0.0-test",
      handshakeTimeoutMs: 3000,
      reconnectBaseDelayMs: 100,
      reconnectMaxDelayMs: 500,
    })
    client.start()

    try {
      await waitUntil(() => client.isConnected())
      expect(client.isConnected()).toBe(true)
      const hello = client.getHelloOk()
      expect(hello?.type).toBe("hello-ok")
      expect(hello?.server?.version).toBe("test")
    } finally {
      client.stop()
    }
  })

  it("未连接时普通 RPC 仍被守卫拒绝", async () => {
    const client = new GatewayWsClient({
      url: "ws://127.0.0.1:1",
      token: "test-token",
      clientVersion: "0.0.0-test",
      reconnectMaxDelayMs: 200,
    })
    client.start()
    try {
      await expect(client.request("health")).rejects.toMatchObject({
        code: "not_connected",
      })
    } finally {
      client.stop()
    }
  })
})

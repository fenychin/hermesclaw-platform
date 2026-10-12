import { describe, it, expect, afterEach } from "vitest"
import { createServer } from "node:net"
import { WebSocketServer } from "ws"
import { GatewayWsClient } from "../gateway-ws-client"

/**
 * 回归（2026-09-08 生产候选验证发现）：
 * 1. request() 的 not_connected 守卫要求 state==="connected"，但握手期发送
 *    connect 帧时 state 为 connecting/reconnecting（hello-ok 后才置 connected），
 *    导致每轮握手都被自己拦截（"Gateway WS 未连接，无法调用 connect"）。
 * 2. 服务端在 WS open 后立即推送 connect.challenge，客户端却在 waitForOpen 之后
 *    才安装 challengeWaiter，早到挑战帧被丢 → 15s 超时。
 * 本用例覆盖「网关晚于客户端就绪」的真实生产时序：首轮失败进入重连后，
 * 在同一地址上仍能完成 challenge → connect → hello-ok 全握手。
 */

const servers: WebSocketServer[] = []

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer()
    srv.once("error", reject)
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address()
      const port = typeof addr === "object" && addr ? addr.port : 0
      srv.close(() => resolve(port))
    })
  })
}

function startFakeGateway(port: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const wss = new WebSocketServer({ host: "127.0.0.1", port })
    servers.push(wss)
    wss.on("error", reject)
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
        let frame: { type?: string; id?: string; method?: string }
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
    wss.on("listening", () => resolve())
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
  it("网关晚于客户端就绪时，经重连(reconnecting)完成 hello-ok 握手", async () => {
    const port = await getFreePort()
    // 先启动客户端（此刻端口无网关监听 → 首轮连接失败进入重连）
    const client = new GatewayWsClient({
      url: `ws://127.0.0.1:${port}`,
      token: "test-token",
      clientVersion: "0.0.0-test",
      handshakeTimeoutMs: 3000,
      reconnectBaseDelayMs: 50,
      reconnectMaxDelayMs: 200,
    })
    client.start()
    // 给首轮失败留出时间，再在同一地址启动网关
    await new Promise((r) => setTimeout(r, 300))
    await startFakeGateway(port)

    try {
      await waitUntil(() => client.isConnected())
      expect(client.isConnected()).toBe(true)
      expect(client.getHelloOk()?.server?.version).toBe("test")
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

/**
 * Browser Screencast WebSocket 服务器
 *
 * Phase 5.8.1：CDP Screencast 双向转发的 WS 传输层。
 *
 * 职责：
 *   - 在独立端口（默认 7001）启动 WebSocket 服务器
 *   - 维护 sessionId → ScreencastBrowserSession 映射（registry）
 *   - 前端 WS 连接时按 `?sessionId=xxx` 查找 session，调 attachViewer
 *   - 包装 WS 连接为 ScreencastViewer 接口（供 screencast-session 使用）
 *
 * 启动时机：
 *   - 由 instrumentation.ts 在 Next.js 启动时调用 startScreencastServer()
 *   - 用 globalThis 单例避免 dev hot reload 重复启动
 *
 * 注册 session：
 *   - session/route.ts 创建 screencast session 后调 registerScreencastSession()
 *   - 前端连接时按 sessionId 查找
 *
 * 连接 URL 格式：
 *   ws://localhost:7001?sessionId=sess-xxx
 */

import type { WebSocketServer, WebSocket } from "ws"
import crypto from "crypto"

/** Screencast session 句柄（由 openclaw-adapter 创建） */
interface ScreencastSessionHandle {
  attachViewer: (viewer: import("@hermesclaw/openclaw-adapter/browser").ScreencastViewer) => void
  detachViewer: () => void
}

/** Screencast session 归属（2026-08-10 安全加固：WS connection 校验越权接管） */
export interface ScreencastSessionOwner {
  workspaceId: string
  userId: string
}

/** 注册的 session 条目（handle + 归属） */
interface ScreencastRegistryEntry {
  handle: ScreencastSessionHandle
  owner: ScreencastSessionOwner
}

/** globalThis 单例（避免 dev hot reload 重建） */
declare global {
  // eslint-disable-next-line no-var
  var __screencastServer: {
    wss: WebSocketServer
    registry: Map<string, ScreencastRegistryEntry>
    port: number
  } | undefined
}

/** ScreencastViewer 的 WS 包装实现 */
class WsViewerAdapter {
  private ws: WebSocket
  private messageHandler: ((data: string) => void) | null = null
  private closeHandler: (() => void) | null = null

  constructor(ws: WebSocket) {
    this.ws = ws
    this.ws.on("message", (data: Buffer) => {
      if (this.messageHandler) {
        this.messageHandler(data.toString())
      }
    })
    this.ws.on("close", () => {
      if (this.closeHandler) {
        this.closeHandler()
      }
    })
  }

  send(data: string): void {
    if (this.ws.readyState === this.ws.OPEN) {
      this.ws.send(data)
    }
  }

  close(): void {
    try {
      this.ws.close()
    } catch {
      // best-effort
    }
  }

  onMessage(handler: (data: string) => void): void {
    this.messageHandler = handler
  }

  onClose(handler: () => void): void {
    this.closeHandler = handler
  }
}

/**
 * 启动 Screencast WS 服务器。
 *
 * 由 instrumentation.ts 调用。用 globalThis 单例避免重复启动。
 * 端口由环境变量 BROWSER_SCREENCAST_WS_PORT 控制（默认 7001）。
 */
export async function startScreencastServer(): Promise<void> {
  if (globalThis.__screencastServer) {
    // 已启动
    return
  }

  const port = Number(process.env.BROWSER_SCREENCAST_WS_PORT ?? 7001)

  // 动态导入 ws（避免客户端 bundle 误引入）
  // ws 7.x 是 CJS 模块，ESM 互操作需要处理 default 包装
  const wsMod = await import("ws")
  // ws 的导出：{ default: WebSocket, WebSocket: WebSocket, WebSocketServer: WebSocket.Server, Server: WebSocket.Server }
  // Turbopack CJS-to-ESM 互操作可能把整个 module.exports 放在 default
  const WebSocketServer = (wsMod as unknown as {
    WebSocketServer?: typeof import("ws").WebSocketServer
    default?: { WebSocketServer?: typeof import("ws").WebSocketServer; Server?: typeof import("ws").WebSocketServer }
  }).WebSocketServer
    ?? (wsMod as unknown as { default?: { WebSocketServer?: typeof import("ws").WebSocketServer } }).default?.WebSocketServer
    ?? (wsMod as unknown as { default?: { Server?: typeof import("ws").WebSocketServer } }).default?.Server
  if (!WebSocketServer) {
    throw new Error("ws 模块导出格式不兼容：无法找到 WebSocketServer 构造函数")
  }

  // 修复（2026-08-05）：用 noServer 模式，附加到 HTTP server 处理 WS upgrade
  //   根因：之前用独立端口 7001，生产环境前端无法访问（容器端口未映射 + mixed content）
  //   修复：用 noServer 模式，由 custom server 的 upgrade 事件转发到 WS 服务器
  //   路径：/api/browser/screencast/ws?sessionId=xxx
  const wss = new WebSocketServer({ noServer: true })

  const registry = new Map<string, ScreencastRegistryEntry>()

  // 存储 wss 到 globalThis，供 custom server 的 upgrade 事件使用
  globalThis.__screencastServer = { wss, registry, port }

  wss.on("connection", (ws: WebSocket, req: { url?: string }) => {
    // 从 URL query string 解析 sessionId
    const url = req.url ?? ""
    const sessionId = parseSessionIdFromUrl(url)

    console.log(`[screencast-server] WS 连接到达: url=${url}, sessionId=${sessionId ?? "null"}, registry size=${registry.size}`)

    if (!sessionId) {
      ws.send(JSON.stringify({ type: "error", message: "缺少 sessionId 参数" }))
      ws.close(4000, "missing sessionId")
      return
    }

    const entry = registry.get(sessionId)
    if (!entry) {
      console.warn(`[screencast-server] session 不存在: ${sessionId}（registry 中有 ${registry.size} 个 session）`)
      ws.send(JSON.stringify({ type: "error", message: `session ${sessionId} 不存在或已过期` }))
      ws.close(4001, "session not found")
      return
    }

    // 2026-08-10 安全加固：校验连接者身份与 session 归属一致，防止越权接管他人浏览器
    // HMAC token 由 route.ts 签发并随 viewerWsUrl 返回（60 秒有效，绑定 sessionId + userId），
    // server.js 在 upgrade 阶段已校验 token 签名；这里兜底校验 token 内的 sessionId 与归属。
    const token = parseTokenFromUrl(url)
    const owner = entry.owner
    if (!token || !verifyScreencastToken(token, sessionId, owner.userId)) {
      console.warn(`[screencast-server] 拒绝：连接 token 无效或与 session 归属不符`, {
        sessionId,
        hasToken: !!token,
        ownerUserId: owner.userId,
      })
      ws.send(JSON.stringify({ type: "error", message: "连接未授权" }))
      ws.close(4003, "unauthorized")
      return
    }

    console.log(`[screencast-server] session 匹配成功，attachViewer: ${sessionId}`)
    // 包装 WS 为 ScreencastViewer，注入 session
    const viewer = new WsViewerAdapter(ws)
    entry.handle.attachViewer(viewer)

    // WS 关闭时从 registry 清理（如果 session 已被 route.ts 清理则无操作）
    ws.on("close", () => {
      // viewer.detachViewer 由 session.attachViewer 内部的 onClose 处理
      // 这里不做额外操作，session 由 route.ts 的 stop API 管理生命周期
    })
  })

  wss.on("error", (err: Error) => {
    console.error("[screencast-server] WebSocket 服务器错误:", err)
  })

  console.log(`[screencast-server] WebSocket 服务器已启动（noServer 模式，等待 HTTP server upgrade）`)
}

/**
 * 获取 WS 服务器实例（供 custom server 的 upgrade 事件使用）。
 *
 * 路径匹配：/api/browser/screencast/ws?sessionId=xxx
 * 匹配时调 wss.handleUpgrade 升级连接
 */
export function getScreencastWss() {
  return globalThis.__screencastServer?.wss ?? null
}

/**
 * 注册 screencast session 到 registry。
 *
 * 由 session/route.ts 创建 screencast session 后调用。
 * 前端 WS 连接时按 sessionId 查找。
 *
 * @param sessionId 会话 ID
 * @param session session 句柄（attachViewer / detachViewer）
 * @param owner session 归属（workspaceId + userId，2026-08-10 安全加固）
 */
export function registerScreencastSession(
  sessionId: string,
  session: ScreencastSessionHandle,
  owner?: ScreencastSessionOwner,
): void {
  if (!globalThis.__screencastServer) {
    // WS 服务器未启动（可能是 instrumentation 未运行或环境不支持）
    console.warn("[screencast-server] WS 服务器未启动，无法注册 session")
    return
  }
  globalThis.__screencastServer.registry.set(sessionId, {
    handle: session,
    owner: owner ?? { workspaceId: "", userId: "" },
  })
}

/**
 * 注销 screencast session。
 *
 * 由 session/route.ts 的 stop API 或 session 清理时调用。
 */
export function unregisterScreencastSession(sessionId: string): void {
  if (!globalThis.__screencastServer) return
  const entry = globalThis.__screencastServer.registry.get(sessionId)
  if (entry) {
    try { entry.handle.detachViewer() } catch {}
  }
  globalThis.__screencastServer.registry.delete(sessionId)
}

/** 从 URL query string 解析 token 参数 */
function parseTokenFromUrl(url: string): string | null {
  try {
    const queryStart = url.indexOf("?")
    if (queryStart < 0) return null
    const query = url.substring(queryStart + 1)
    const params = new URLSearchParams(query)
    return params.get("token")
  } catch {
    return null
  }
}

/**
 * 校验 Screencast WS 连接 token（HMAC-SHA256，AUTH_SECRET 签名，与 session 同 TTL 30min）。
 * 与 server.js 的 VNC token 校验同算法；这里额外校验 token 内绑定的 sessionId + userId
 * 与本次连接目标一致，防止 token 被重放到其他 session。
 */
function verifyScreencastToken(token: string, sessionId: string, userId: string): boolean {
  try {
    const secret = process.env.AUTH_SECRET
    if (!secret) return false
    const parts = token.split(".")
    if (parts.length !== 2) return false
    const [payloadB64, sigB64] = parts
    const expectedSig = crypto
      .createHmac("sha256", secret)
      .update(payloadB64)
      .digest("base64url")
    const expectedBuf = Buffer.from(expectedSig)
    const actualBuf = Buffer.from(sigB64)
    if (expectedBuf.length !== actualBuf.length) return false
    if (!crypto.timingSafeEqual(expectedBuf, actualBuf)) return false
    const payload = JSON.parse(Buffer.from(payloadB64, "base64url").toString())
    if (!payload.exp || Date.now() > payload.exp) return false
    if (payload.sid !== sessionId) return false
    if (payload.uid !== userId) return false
    return true
  } catch {
    return false
  }
}

/** 获取 screencast WS 服务器的端口（供 route.ts 拼接 viewerWsUrl） */
export function getScreencastServerPort(): number {
  return globalThis.__screencastServer?.port ?? Number(process.env.BROWSER_SCREENCAST_WS_PORT ?? 7001)
}

/** 从 URL query string 解析 sessionId */
function parseSessionIdFromUrl(url: string): string | null {
  try {
    const queryStart = url.indexOf("?")
    if (queryStart < 0) return null
    const query = url.substring(queryStart + 1)
    const params = new URLSearchParams(query)
    return params.get("sessionId")
  } catch {
    return null
  }
}

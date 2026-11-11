/**
 * OpenClaw Gateway WebSocket 直连客户端 — P4 阶段
 *
 * 与 gateway-client.ts（CLI Bridge）并存，职责互补：
 * - CLI Bridge：health/status/渠道/MCP 管理等短生命周期操作（spawn 子进程）
 * - 本模块：长连接事件流 —— Telegram/Discord/WhatsApp 渠道经 Gateway 入站
 *   分发到 im-router 的传输底座（P4-3/4/5 渠道适配复用）
 *
 * ## 线上协议契约（源码锁定：openclaw-sandbox src/gateway + packages/gateway-protocol）
 *
 * 1. WS 建立后服务端立即推送挑战帧（server/ws-connection.ts）：
 *      {type:"event", event:"connect.challenge", payload:{nonce, ts}}
 * 2. 客户端必须以 connect 作为第一帧（迟到 connect 被拒并 close 1008）：
 *      {type:"req", id, method:"connect", params:ConnectParams}
 *    - minProtocol/maxProtocol 必须覆盖 PROTOCOL_VERSION = 4
 *    - client.id / client.mode 属闭合白名单（client-info.ts）：
 *      id="gateway-client" + mode="backend"（与 CLI bridge 一致）
 *    - 无 device 身份时自声明 scopes 被服务端清除 → 不发送 scopes，
 *      权限由共享 token 认证路径在服务端授予
 * 3. 握手成功响应：{type:"res", id, ok:true, payload:helloOk}
 *    - 握手前帧上限 64KB（MAX_PREAUTH_PAYLOAD_BYTES，connect 帧必须精简）
 *    - 握手后帧上限 25MB（MAX_PAYLOAD_BYTES）
 * 4. 服务端握手窗口默认 15s（DEFAULT_PREAUTH_HANDSHAKE_TIMEOUT_MS）→
 *    客户端握手各阶段 watchdog 对齐 15s
 * 5. 连接建立后服务端每 25s 发协议层 ping（ws 库自动回 pong）
 * 6. 会话消息订阅 seam：sessions.messages.subscribe {key}（需 operator.read）→
 *    服务端按订阅键推送 {type:"event", event:"session.message",
 *    payload:{sessionKey, agentId?, message, messageId?, messageSeq?, ...}}
 *
 * ## 断线策略
 *
 * - 指数退避重连（1s 起、60s 封顶、±20% 抖动），hello-ok 成功后计数清零
 * - 活性看门狗：90s 内无任何帧/ping/pong（服务端 ping 周期 25s / tick 30s）
 *   → terminate 主动断开触发重连
 * - close 4001（网关凭据轮换）/ 1002（协议不匹配）/ 1008（握手非法）均走统一
 *   退避；token 每次连接尝试时重新读取（provider 形式），支持轮换后自动恢复
 *
 * @module apps/web
 */

import { randomUUID } from "node:crypto"
import WebSocket, { type RawData } from "ws"
import { logger } from "@/lib/logger"

// ============================================================
// 协议常量（对齐 openclaw-sandbox gateway-protocol / server-constants）
// ============================================================

export const GATEWAY_PROTOCOL_VERSION = 4

/** 服务端 preauth 握手窗口默认值（客户端各阶段 watchdog 上限对齐此值） */
const PREAUTH_HANDSHAKE_TIMEOUT_MS = 15_000
/** 活性检测扫描周期 */
const LIVENESS_CHECK_INTERVAL_MS = 15_000
/** 默认活性超时：3 个以上服务端 ping 周期（25s）无任何帧即判定失活 */
const DEFAULT_LIVENESS_TIMEOUT_MS = 90_000
/** 默认单次 RPC 超时 */
const DEFAULT_REQUEST_TIMEOUT_MS = 30_000
const RECONNECT_BASE_DELAY_MS = 1_000
const RECONNECT_MAX_DELAY_MS = 60_000

// ============================================================
// 帧类型（对齐 gateway-protocol schema/frames.ts）
// ============================================================

export interface GatewayHelloOk {
  type: "hello-ok"
  protocol: number
  server: { version: string; connId: string }
  features: { methods: string[]; events: string[] }
  auth?: { role?: string; scopes?: string[] }
  policy?: {
    maxPayload?: number
    maxBufferedBytes?: number
    tickIntervalMs?: number
  }
}

export interface GatewayErrorShape {
  code: string
  message: string
  details?: unknown
  retryable?: boolean
  retryAfterMs?: number
}

export interface GatewayEventFrame {
  type: "event"
  event: string
  payload?: unknown
  seq?: number
  stateVersion?: unknown
}

/** session.message 事件载荷（server-session-events.ts broadcastToConnIds 构造） */
export interface SessionMessagePayload {
  sessionKey: string
  agentId?: string
  message: unknown
  messageId?: string
  messageSeq?: number
  [key: string]: unknown
}

export type GatewayEventHandler = (payload: unknown, frame: GatewayEventFrame) => void

export type GatewayWsClientState = "stopped" | "connecting" | "connected" | "reconnecting"

export type GatewayStateListener = (state: GatewayWsClientState, detail?: string) => void

// ============================================================
// 错误类型
// ============================================================

export class GatewayWsHandshakeError extends Error {
  constructor(
    message: string,
    readonly reason: string,
  ) {
    super(message)
    this.name = "GatewayWsHandshakeError"
  }
}

export class GatewayWsRequestError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly details?: unknown,
  ) {
    super(message)
    this.name = "GatewayWsRequestError"
  }
}

// ============================================================
// 配置
// ============================================================

export interface GatewayWsClientConfig {
  /** Gateway WS 地址（默认 OPENCLAW_GATEWAY_URL，兜底 ws://127.0.0.1:18789） */
  url?: string
  /** 共享 token：字符串或 provider（provider 在每次连接尝试时求值，支持轮换） */
  token?: string | (() => string | undefined)
  /** 客户端版本号（hello-ok 协商展示用） */
  clientVersion?: string
  /** connect 声明的角色（默认 operator） */
  role?: string
  /** connect 声明的 scope 列表（默认 read+write，覆盖读路径 RPC 与 outbound send） */
  scopes?: string[]
  /** 握手各阶段 watchdog（默认 15s，对齐服务端 preauth 窗口） */
  handshakeTimeoutMs?: number
  /** 默认 RPC 超时（默认 30s） */
  requestTimeoutMs?: number
  /** 活性超时（默认 90s） */
  livenessTimeoutMs?: number
  reconnectBaseDelayMs?: number
  reconnectMaxDelayMs?: number
}

/**
 * connect 默认声明 scopes（2026-09-15 服务器实测定案；2026-11-10 增补 admin）：
 * - 不声明时服务端授予 scopes=[]（空），读方法与 sessions.list/subscribe 全部
 *   拒绝（missing scope: operator.read），send 拒绝（missing scope: operator.write）
 * - read+write 覆盖：health/skills.status/status/channels.status/
 *   sessions.list/sessions.messages.subscribe/send
 * - admin 仅用于 WhatsApp 个人号扫码接入的 `web.login.start` / `web.login.wait`
 *   与 `channels.logout`（网关方法策略表硬性要求 operator.admin）。本客户端只
 *   在 Node 服务端持有共享 token，不接受浏览器直连，权限等价于部署侧 owner
 *   token；admin 不扩大实际攻击面（token 泄露本身已等价于网关完全控制）。
 * - 可经 OPENCLAW_WS_SCOPES（逗号分隔）/ OPENCLAW_WS_ROLE 覆盖；最小权限部署
 *   可显式去掉 admin，此时 WhatsApp 扫码返回权限不足提示而非静默失败
 */
export const GATEWAY_CONNECT_DEFAULT_ROLE = "operator"
export const GATEWAY_CONNECT_DEFAULT_SCOPES = [
  "operator.read",
  "operator.write",
  "operator.admin",
]

export function resolveGatewayWsConfigFromEnv(): GatewayWsClientConfig {
  const rawScopes = process.env.OPENCLAW_WS_SCOPES
  const scopes = rawScopes != null && rawScopes.trim() !== ""
    ? rawScopes
        .split(",")
        .map((s) => s.trim())
        .filter((s) => s !== "")
    : undefined
  return {
    url: process.env.OPENCLAW_GATEWAY_URL || "ws://127.0.0.1:18789",
    token: () => process.env.OPENCLAW_GATEWAY_TOKEN,
    clientVersion: process.env.HERMES_VERSION || "0.0.0-dev",
    role: process.env.OPENCLAW_WS_ROLE || undefined,
    scopes,
  }
}

/**
 * WS 客户端启停开关判定：
 * - OPENCLAW_WS_CLIENT_ENABLED 显式 true/1/false/0 优先
 * - 未设置时默认：配置了 OPENCLAW_GATEWAY_TOKEN 即启用
 */
export function isGatewayWsEnabled(): boolean {
  const raw = process.env.OPENCLAW_WS_CLIENT_ENABLED
  if (raw != null && raw !== "") {
    const normalized = raw.trim().toLowerCase()
    if (normalized === "true" || normalized === "1") return true
    if (normalized === "false" || normalized === "0") return false
  }
  return Boolean(process.env.OPENCLAW_GATEWAY_TOKEN)
}

// ============================================================
// 内部帧/等待器类型
// ============================================================

interface PendingRequest {
  resolve: (payload: unknown) => void
  reject: (err: Error) => void
  timer: NodeJS.Timeout
}

interface ChallengeWaiter {
  resolve: (nonce: string) => void
  reject: (err: Error) => void
  timer: NodeJS.Timeout
}

interface IncomingFrame {
  type?: unknown
  id?: unknown
  ok?: unknown
  method?: unknown
  payload?: unknown
  error?: unknown
  event?: unknown
  seq?: unknown
  stateVersion?: unknown
}

// ============================================================
// GatewayWsClient
// ============================================================

export class GatewayWsClient {
  private readonly url: string
  private readonly tokenProvider: () => string | undefined
  private readonly clientVersion: string
  private readonly role: string
  private readonly scopes: string[]
  private readonly handshakeTimeoutMs: number
  private readonly requestTimeoutMs: number
  private readonly livenessTimeoutMs: number
  private readonly reconnectBaseDelayMs: number
  private readonly reconnectMaxDelayMs: number

  private state: GatewayWsClientState = "stopped"
  private stopped = true
  private ws: WebSocket | null = null
  private helloOk: GatewayHelloOk | null = null
  private reconnectAttempts = 0
  private reconnectTimer: NodeJS.Timeout | null = null
  private livenessTimer: NodeJS.Timeout | null = null
  private lastActivityAt = 0
  private reqCounter = 0

  private readonly pending = new Map<string, PendingRequest>()
  private readonly handlers = new Map<string, Set<GatewayEventHandler>>()
  private readonly anyHandlers = new Set<GatewayEventHandler>()
  private readonly stateListeners = new Set<GatewayStateListener>()

  constructor(config: GatewayWsClientConfig = {}) {
    this.url = config.url ?? process.env.OPENCLAW_GATEWAY_URL ?? "ws://127.0.0.1:18789"
    const tokenOption = config.token
    this.tokenProvider = () =>
      typeof tokenOption === "function"
        ? tokenOption()
        : tokenOption ?? process.env.OPENCLAW_GATEWAY_TOKEN
    this.clientVersion = config.clientVersion ?? "0.0.0-dev"
    this.role = config.role ?? GATEWAY_CONNECT_DEFAULT_ROLE
    this.scopes = config.scopes ?? GATEWAY_CONNECT_DEFAULT_SCOPES
    this.handshakeTimeoutMs = config.handshakeTimeoutMs ?? PREAUTH_HANDSHAKE_TIMEOUT_MS
    this.requestTimeoutMs = config.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS
    this.livenessTimeoutMs = config.livenessTimeoutMs ?? DEFAULT_LIVENESS_TIMEOUT_MS
    this.reconnectBaseDelayMs = config.reconnectBaseDelayMs ?? RECONNECT_BASE_DELAY_MS
    this.reconnectMaxDelayMs = config.reconnectMaxDelayMs ?? RECONNECT_MAX_DELAY_MS
  }

  // ============================================================
  // 生命周期
  // ============================================================

  /** 启动客户端（幂等）。已启动时为空操作。 */
  start(): void {
    if (!this.stopped) return
    this.stopped = false
    logger.info("[gateway-ws] 客户端启动", {
      url: sanitizeWsUrl(this.url),
    })
    this.scheduleConnect(0)
  }

  /** 停止客户端：清空定时器、拒绝未完成请求、优雅关闭连接，不再重连。 */
  async stop(): Promise<void> {
    this.stopped = true
    this.clearReconnectTimer()
    this.stopLivenessWatch()
    this.rejectAllPending(new GatewayWsRequestError("客户端已停止", "client_stopped"))

    const ws = this.ws
    this.ws = null
    this.helloOk = null
    this.setState("stopped")

    if (!ws) return
    if (ws.readyState === WebSocket.CLOSED) return

    await new Promise<void>((resolve) => {
      const safety = setTimeout(() => {
        try {
          ws.terminate()
        } catch {
          /* 已关闭 */
        }
        resolve()
      }, 3_000)
      ws.once("close", () => {
        clearTimeout(safety)
        resolve()
      })
      try {
        ws.close(1000, "client shutdown")
      } catch {
        try {
          ws.terminate()
        } catch {
          /* 已关闭 */
        }
      }
    })
  }

  // ============================================================
  // 状态
  // ============================================================

  getState(): GatewayWsClientState {
    return this.state
  }

  isConnected(): boolean {
    return this.state === "connected" && this.ws?.readyState === WebSocket.OPEN
  }

  /** 握手成功后的 hello-ok（未连接时为 null） */
  getHelloOk(): GatewayHelloOk | null {
    return this.helloOk
  }

  getReconnectAttempts(): number {
    return this.reconnectAttempts
  }

  onStateChange(listener: GatewayStateListener): () => void {
    this.stateListeners.add(listener)
    return () => this.stateListeners.delete(listener)
  }

  // ============================================================
  // RPC
  // ============================================================

  /**
   * 发起一次 Gateway RPC（req → res 关联）。
   *
   * @param method - 方法名（如 "sessions.messages.subscribe"、"send"）
   * @param params - 方法参数（服务端 TypeBox 严格校验，禁止携带额外字段）
   * @param opts.timeoutMs - 覆盖默认 30s 超时
   */
  async request<T = unknown>(
    method: string,
    params?: unknown,
    opts?: { timeoutMs?: number },
  ): Promise<T> {
    const ws = this.ws
    // 握手期的 connect 帧属于「建立期帧」：此时 state=connecting/reconnecting
    // （hello-ok 后才置 connected），不能套用已连接守卫，否则每轮握手都会被
    // 自己拦截（2026-09-08 生产候选验证发现的回归：旧 gateway-client 无此守卫，
    // green 可连；新 client 全被拒）。重连轮次 state 为 reconnecting，同样需放行。
    const isHandshakeConnect =
      method === "connect" &&
      (this.state === "connecting" || this.state === "reconnecting")
    if (
      !ws ||
      ws.readyState !== WebSocket.OPEN ||
      (this.state !== "connected" && !isHandshakeConnect)
    ) {
      throw new GatewayWsRequestError(`Gateway WS 未连接，无法调用 ${method}`, "not_connected")
    }

    const timeoutMs = opts?.timeoutMs ?? this.requestTimeoutMs
    const id = `hermes-${Date.now().toString(36)}-${++this.reqCounter}-${randomUUID().slice(0, 8)}`
    // 握手前帧上限 64KB；常规 RPC params 远小于该值，无需分片
    const frame: Record<string, unknown> = { type: "req", id, method }
    if (params !== undefined) frame.params = params

    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(
          new GatewayWsRequestError(`Gateway 请求超时 (${timeoutMs}ms): ${method}`, "timeout", {
            method,
          }),
        )
      }, timeoutMs)
      if (typeof timer.unref === "function") timer.unref()

      this.pending.set(id, {
        resolve: (payload) => resolve(payload as T),
        reject,
        timer,
      })

      try {
        ws.send(JSON.stringify(frame), (sendErr) => {
          if (!sendErr) return
          const entry = this.pending.get(id)
          if (!entry) return
          this.pending.delete(id)
          clearTimeout(entry.timer)
          entry.reject(
            new GatewayWsRequestError(
              `Gateway 请求发送失败: ${sendErr.message}`,
              "send_failed",
              { method },
            ),
          )
        })
      } catch (err) {
        const entry = this.pending.get(id)
        if (!entry) return
        this.pending.delete(id)
        clearTimeout(entry.timer)
        entry.reject(
          new GatewayWsRequestError(
            `Gateway 请求发送异常: ${err instanceof Error ? err.message : String(err)}`,
            "send_failed",
            { method },
          ),
        )
      }
    })
  }

  // ============================================================
  // 会话消息订阅（sessions.messages.subscribe seam）
  // ============================================================

  /**
   * 订阅一个会话的消息流（session.message 事件，需 operator.read scope）。
   * 参数形状对齐 SessionsMessagesSubscribeParamsSchema：{key, agentId?}。
   */
  async subscribeSessionMessages(
    sessionKey: string,
    opts?: { agentId?: string; timeoutMs?: number },
  ): Promise<{ subscribed: boolean; key: string }> {
    const params: Record<string, unknown> = { key: sessionKey }
    if (opts?.agentId) params.agentId = opts.agentId
    const result = await this.request<{ subscribed: boolean; key: string }>(
      "sessions.messages.subscribe",
      params,
      opts,
    )
    logger.info("[gateway-ws] 已订阅会话消息流", {
      sessionKey: result.key,
      requestedKey: sessionKey,
    })
    return result
  }

  /** 取消会话消息流订阅。 */
  async unsubscribeSessionMessages(
    sessionKey: string,
    opts?: { agentId?: string; timeoutMs?: number },
  ): Promise<{ subscribed: boolean; key: string }> {
    const params: Record<string, unknown> = { key: sessionKey }
    if (opts?.agentId) params.agentId = opts.agentId
    return this.request("sessions.messages.unsubscribe", params, opts)
  }

  // ============================================================
  // 事件订阅
  // ============================================================

  /** 注册指定事件处理器（如 "session.message"、"chat"、"agent"）。返回取消函数。 */
  on(event: string, handler: GatewayEventHandler): () => void {
    let set = this.handlers.get(event)
    if (!set) {
      set = new Set()
      this.handlers.set(event, set)
    }
    set.add(handler)
    return () => {
      set?.delete(handler)
      if (set && set.size === 0) this.handlers.delete(event)
    }
  }

  off(event: string, handler: GatewayEventHandler): void {
    const set = this.handlers.get(event)
    if (!set) return
    set.delete(handler)
    if (set.size === 0) this.handlers.delete(event)
  }

  /** 注册全量事件处理器（观察所有 event 帧）。返回取消函数。 */
  onAny(handler: GatewayEventHandler): () => void {
    this.anyHandlers.add(handler)
    return () => this.anyHandlers.delete(handler)
  }

  // ============================================================
  // 内部：连接循环
  // ============================================================

  private scheduleConnect(delayMs: number): void {
    if (this.stopped) return
    if (this.reconnectTimer) return

    const isRetry = delayMs > 0 || this.reconnectAttempts > 0
    this.setState(isRetry ? "reconnecting" : "connecting")

    const timer = setTimeout(() => {
      this.reconnectTimer = null
      void this.connectOnce().catch((err) => {
        logger.warn("[gateway-ws] 连接尝试失败，安排重连", {
          error: err instanceof Error ? err.message : String(err),
          attempt: this.reconnectAttempts + 1,
        })
        this.scheduleReconnect()
      })
    }, delayMs)
    if (typeof timer.unref === "function") timer.unref()
    this.reconnectTimer = timer
  }

  private scheduleReconnect(): void {
    if (this.stopped) return
    if (this.reconnectTimer) return

    this.reconnectAttempts += 1
    const attempt = this.reconnectAttempts
    const exponential = Math.min(
      this.reconnectBaseDelayMs * 2 ** (attempt - 1),
      this.reconnectMaxDelayMs,
    )
    // ±20% 抖动，避免多客户端同步惊群
    const delay = Math.round(exponential * (0.8 + 0.4 * Math.random()))
    logger.info("[gateway-ws] 安排重连", {
      attempt,
      delayMs: delay,
    })
    this.scheduleConnect(delay)
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
  }

  private async connectOnce(): Promise<void> {
    const token = this.tokenProvider()
    if (!token) {
      throw new GatewayWsHandshakeError(
        "缺少 OPENCLAW_GATEWAY_TOKEN，无法完成网关认证",
        "missing_token",
      )
    }

    // 每次新连接重置挑战帧缓存，避免消费上一条失败连接的陈旧 nonce
    this.pendingChallengeNonce = null

    const ws = new WebSocket(this.url, {
      handshakeTimeout: this.handshakeTimeoutMs,
    })
    this.ws = ws
    this.lastActivityAt = Date.now()

    ws.on("message", (data: RawData) => this.handleRawData(data))
    // 服务端每 25s 协议层 ping；ws 库自动回 pong，这里仅刷新活性时间戳
    ws.on("ping", () => {
      this.lastActivityAt = Date.now()
    })
    ws.on("pong", () => {
      this.lastActivityAt = Date.now()
    })
    ws.on("error", (err: Error) => {
      logger.warn("[gateway-ws] 连接异常", {
        error: err.message,
        state: this.state,
      })
    })
    ws.on("close", (code: number, reason: Buffer) => {
      this.handleClose(code, reason)
    })

    // ── 阶段 1：等待 TCP/WS open ──
    await this.waitForOpen(ws)

    // ── 阶段 2：等待服务端挑战帧（连接后立即推送） ──
    const nonce = await this.waitForChallenge(ws)

    // ── 阶段 3：connect 第一帧 + 等待 hello-ok ──
    let helloOk: GatewayHelloOk
    try {
      helloOk = await this.sendConnect(ws, nonce, token)
    } catch (err) {
      if (err instanceof GatewayWsRequestError) {
        throw new GatewayWsHandshakeError(`connect 被拒绝: ${err.message}`, err.code)
      }
      throw err
    }

    // ── 握手完成 ──
    this.helloOk = helloOk
    this.reconnectAttempts = 0
    this.setState("connected")
    this.startLivenessWatch()
    logger.info("[gateway-ws] 握手完成", {
      serverVersion: helloOk.server?.version,
      connId: helloOk.server?.connId,
      protocol: helloOk.protocol,
      role: helloOk.auth?.role,
      scopes: helloOk.auth?.scopes,
    })
  }

  private waitForOpen(ws: WebSocket): Promise<void> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        cleanup()
        safeTerminate(ws)
        reject(
          new GatewayWsHandshakeError(
            `连接 ${sanitizeWsUrl(this.url)} 超时 (${this.handshakeTimeoutMs}ms)`,
            "open_timeout",
          ),
        )
      }, this.handshakeTimeoutMs)
      if (typeof timer.unref === "function") timer.unref()

      const onOpen = () => {
        cleanup()
        resolve()
      }
      const onClose = (code: number) => {
        cleanup()
        reject(
          new GatewayWsHandshakeError(
            `连接在握手前被关闭 (close ${code})`,
            "open_rejected",
          ),
        )
      }
      const onError = (err: Error) => {
        cleanup()
        reject(
          new GatewayWsHandshakeError(
            `连接异常: ${err.message}`,
            "open_error",
          ),
        )
      }
      function cleanup() {
        clearTimeout(timer)
        ws.off("open", onOpen)
        ws.off("close", onClose)
        ws.off("error", onError)
      }
      ws.once("open", onOpen)
      ws.once("close", onClose)
      ws.once("error", onError)
    })
  }

  private waitForChallenge(ws: WebSocket): Promise<string> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.challengeWaiter = null
        safeTerminate(ws)
        reject(
          new GatewayWsHandshakeError(
            `等待 connect.challenge 超时 (${this.handshakeTimeoutMs}ms)`,
            "challenge_timeout",
          ),
        )
      }, this.handshakeTimeoutMs)
      if (typeof timer.unref === "function") timer.unref()

      this.challengeWaiter = {
        resolve: (nonce) => {
          clearTimeout(timer)
          this.challengeWaiter = null
          resolve(nonce)
        },
        reject: (err) => {
          clearTimeout(timer)
          this.challengeWaiter = null
          reject(err)
        },
        timer,
      }
      // open 事件与首帧竞态兜底：waitForChallenge 安装前 challenge 帧已到达则立即消费
      if (this.pendingChallengeNonce !== null) {
        const nonce = this.pendingChallengeNonce
        this.pendingChallengeNonce = null
        clearTimeout(timer)
        this.challengeWaiter = null
        resolve(nonce)
      }
    })
  }

  private challengeWaiter: ChallengeWaiter | null = null
  /**
   * 挑战帧缓存：服务端在 WS open 后立即推送 connect.challenge，若 open 事件与
   * waitForChallenge 安装 waiter 之间存在竞态，早到的挑战帧先缓存于此，waiter
   * 就绪后立刻消费（2026-09-08 生产候选验证发现：挑战帧被丢 → 每轮握手
   * "等待 connect.challenge 超时"）。
   */
  private pendingChallengeNonce: string | null = null

  private sendConnect(
    _ws: WebSocket,
    nonce: string,
    token: string,
  ): Promise<GatewayHelloOk> {
    // ConnectParamsSchema 严格 additionalProperties:false。role/scopes 为服务端
    // 实测接受的声明字段（2026-09-15 probe5/probe10）：不声明时授予 scopes=[]，
    // 读方法与 send 全部被拒（missing scope），故必须显式声明（默认 read+write）。
    const params = {
      minProtocol: GATEWAY_PROTOCOL_VERSION,
      maxProtocol: GATEWAY_PROTOCOL_VERSION,
      client: {
        id: "gateway-client",
        version: this.clientVersion,
        platform: `${process.platform}-${process.arch}`,
        mode: "backend",
      },
      role: this.role,
      scopes: [...this.scopes],
      auth: { token },
      userAgent: `ORRIX/${this.clientVersion} gateway-ws-client`,
    }

    return this.request<GatewayHelloOk>("connect", params, {
      timeoutMs: this.handshakeTimeoutMs,
    }).then((payload) => {
      if (!payload || (payload as GatewayHelloOk).type !== "hello-ok") {
        throw new GatewayWsHandshakeError(
          "hello-ok 载荷形状异常（缺少 type=hello-ok）",
          "bad_hello_ok",
        )
      }
      void nonce
      return payload
    })
  }

  private handleClose(code: number, reason: Buffer): void {
    const wasConnected = this.state === "connected"
    this.stopLivenessWatch()
    this.ws = null
    this.helloOk = null
    this.rejectAllPending(
      new GatewayWsRequestError("Gateway WS 连接已断开", "connection_closed"),
    )

    if (this.stopped) {
      this.setState("stopped")
      return
    }

    const reasonText = reason?.toString("utf8") || ""
    logger.warn("[gateway-ws] 连接关闭", {
      code,
      reason: reasonText || undefined,
      wasConnected,
      attempt: this.reconnectAttempts + 1,
    })

    this.scheduleReconnect()
  }

  // ============================================================
  // 内部：帧处理
  // ============================================================

  private handleRawData(data: RawData): void {
    this.lastActivityAt = Date.now()

    let text: string
    if (Array.isArray(data)) {
      text = Buffer.concat(data).toString("utf8")
    } else if (data instanceof ArrayBuffer) {
      text = Buffer.from(data).toString("utf8")
    } else {
      text = (data as Buffer).toString("utf8")
    }

    let frame: IncomingFrame
    try {
      frame = JSON.parse(text) as IncomingFrame
    } catch {
      logger.warn("[gateway-ws] 收到非 JSON 帧，忽略", {
        preview: text.slice(0, 120),
      })
      return
    }

    if (frame.type === "event" && typeof frame.event === "string") {
      const eventFrame: GatewayEventFrame = {
        type: "event",
        event: frame.event,
        payload: frame.payload,
        ...(typeof frame.seq === "number" ? { seq: frame.seq } : {}),
        ...(frame.stateVersion !== undefined
          ? { stateVersion: frame.stateVersion }
          : {}),
      }

      // 握手挑战帧：仅在等待挑战阶段消费；waiter 未就绪时缓存（open/首帧竞态）
      if (eventFrame.event === "connect.challenge") {
        const payload = eventFrame.payload as { nonce?: unknown } | undefined
        const nonce = typeof payload?.nonce === "string" ? payload.nonce : ""
        if (!nonce) {
          this.challengeWaiter?.reject(
            new GatewayWsHandshakeError("connect.challenge 帧 nonce 缺失", "bad_challenge"),
          )
          return
        }
        if (this.challengeWaiter) {
          this.challengeWaiter.resolve(nonce)
        } else {
          this.pendingChallengeNonce = nonce
        }
        return
      }

      this.dispatchEvent(eventFrame)
      return
    }

    if (frame.type === "res" && typeof frame.id === "string") {
      this.handleResponse(frame.id, frame)
      return
    }

    // 服务端可能下发 req（node-host 特性），backend 客户端不消费
    if (frame.type === "req") {
      logger.debug("[gateway-ws] 忽略服务端 req 帧", {
        method: typeof frame.method === "string" ? frame.method : undefined,
      })
    }
  }

  private handleResponse(id: string, frame: IncomingFrame): void {
    const entry = this.pending.get(id)
    if (!entry) {
      // 超时后迟到的响应，忽略
      return
    }
    this.pending.delete(id)
    clearTimeout(entry.timer)

    if (frame.ok === true) {
      entry.resolve(frame.payload)
      return
    }

    const err = frame.error as GatewayErrorShape | undefined
    entry.reject(
      new GatewayWsRequestError(
        err?.message || "Gateway 请求失败",
        err?.code || "unknown",
        err?.details,
      ),
    )
  }

  private dispatchEvent(frame: GatewayEventFrame): void {
    const set = this.handlers.get(frame.event)
    if (set) {
      for (const handler of set) {
        try {
          handler(frame.payload, frame)
        } catch (err) {
          logger.warn("[gateway-ws] 事件处理器异常", {
            event: frame.event,
            error: err instanceof Error ? err.message : String(err),
          })
        }
      }
    }
    for (const handler of this.anyHandlers) {
      try {
        handler(frame.payload, frame)
      } catch (err) {
        logger.warn("[gateway-ws] 全量事件处理器异常", {
          event: frame.event,
          error: err instanceof Error ? err.message : String(err),
        })
      }
    }
  }

  // ============================================================
  // 内部：活性看门狗
  // ============================================================

  private startLivenessWatch(): void {
    this.stopLivenessWatch()
    this.lastActivityAt = Date.now()
    this.livenessTimer = setInterval(() => {
      if (this.state !== "connected") return
      const idleMs = Date.now() - this.lastActivityAt
      if (idleMs <= this.livenessTimeoutMs) return
      logger.warn("[gateway-ws] 连接失活，主动断开触发重连", {
        idleMs,
        livenessTimeoutMs: this.livenessTimeoutMs,
      })
      // terminate 立即断开；close 事件将调度重连
      try {
        this.ws?.terminate()
      } catch {
        /* 已关闭 */
      }
    }, LIVENESS_CHECK_INTERVAL_MS)
    if (typeof this.livenessTimer.unref === "function") this.livenessTimer.unref()
  }

  private stopLivenessWatch(): void {
    if (this.livenessTimer) {
      clearInterval(this.livenessTimer)
      this.livenessTimer = null
    }
  }

  // ============================================================
  // 内部：通用
  // ============================================================

  private rejectAllPending(err: Error): void {
    for (const [id, entry] of this.pending) {
      clearTimeout(entry.timer)
      entry.reject(err)
      this.pending.delete(id)
    }
  }

  private setState(next: GatewayWsClientState, detail?: string): void {
    if (this.state === next) return
    this.state = next
    for (const listener of this.stateListeners) {
      try {
        listener(next, detail)
      } catch {
        /* 监听器异常不影响状态机 */
      }
    }
  }
}

// ============================================================
// 单例与启动辅助（p4-6 生命周期接线复用）
// ============================================================

let singleton: GatewayWsClient | null = null

/**
 * 获取进程级单例（惰性创建，配置来自环境变量）。
 * p4-3/4/5 渠道适配与生命周期接线统一经此获取实例。
 */
export function getGatewayWsClient(): GatewayWsClient {
  if (!singleton) {
    singleton = new GatewayWsClient(resolveGatewayWsConfigFromEnv())
  }
  return singleton
}

/**
 * 若启用（isGatewayWsEnabled）则确保客户端已启动；返回 null 表示未启用。
 * 幂等：start() 内部保证重复调用安全。
 */
export function ensureGatewayWsStarted(): GatewayWsClient | null {
  if (!isGatewayWsEnabled()) {
    logger.info("[gateway-ws] 未启用（缺少 OPENCLAW_GATEWAY_TOKEN 或显式关闭），跳过启动")
    return null
  }
  const client = getGatewayWsClient()
  client.start()
  return client
}

/** 测试辅助：销毁单例（供 vitest 使用） */
export function __resetGatewayWsClientForTests(): void {
  void singleton?.stop()
  singleton = null
}

// ============================================================
// 内部辅助
// ============================================================

/** 日志脱敏：去除 URL 中的用户信息与查询串（本客户端不在 URL 携带 token，防御性处理） */
function sanitizeWsUrl(url: string): string {
  try {
    const parsed = new URL(url)
    parsed.username = ""
    parsed.password = ""
    parsed.search = ""
    return parsed.toString()
  } catch {
    return "<invalid-url>"
  }
}

function safeTerminate(ws: WebSocket): void {
  try {
    ws.terminate()
  } catch {
    /* 已关闭 */
  }
}

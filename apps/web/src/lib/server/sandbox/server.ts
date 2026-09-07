/**
 * Intel Sandbox Server — 行业情报中心独立沙盒进程
 *
 * 设计目的（CLAUDE.md §11.8 反模式 7 → 方案 B）：
 * - Agent 心跳调度、Web Search、LLM 调用与 Next.js Web 服务分离到独立进程
 * - 消除 readFileSync / Prisma 写锁 / LLM API 调用对主进程事件循环的阻塞
 * - 沙盒崩溃不影响页面浏览和其他板块功能
 *
 * 启动方式：
 *   tsx apps/web/src/lib/server/sandbox/server.ts
 *   或 npm run dev:sandbox
 *
 * 端口：3001（可通过 INTEL_SANDBOX_PORT 环境变量覆盖）
 * 端点：
 *   GET /health  → { status: "ok", uptime, agentStatuses }
 *   GET /stream  → SSE 事件流（text/event-stream）
 */

import "dotenv/config"
import { createServer, IncomingMessage, ServerResponse } from "http"
import { prisma } from "../../prisma"
import { logger } from "../../logger"
import {
  startHeartbeatScheduler,
  stopHeartbeatScheduler,
  getSchedulerStatus,
  resolveInstalledPackId,
} from "../agent-runtime/heartbeat-scheduler"
import {
  subscribeIntelStream,
  unsubscribeIntelStream,
  sendIntelHeartbeat,
  sendFlowTickCompensation,
  isIntelMockRunning,
} from "@orrix/agent-os/adapter"

// ─── 配置 ──────────────────────────────────────────────────────────────

const PORT = parseInt(process.env.INTEL_SANDBOX_PORT ?? "3001", 10)
const HEARTBEAT_INTERVAL_MS = 30_000
const CORS_ORIGIN = process.env.INTEL_SANDBOX_CORS_ORIGIN ?? ""
const encoder = new TextEncoder()

// ─── CORS 校验 ─────────────────────────────────────────────────────────

function getAllowedOrigin(req: IncomingMessage): string | null {
  const origin = req.headers["origin"]
  if (!origin) return null
  // 开发环境：允许 localhost
  if (process.env.NODE_ENV !== "production") {
    if (origin.startsWith("http://localhost:") || origin.startsWith("http://127.0.0.1:")) {
      return origin
    }
  }
  // 生产环境：精确匹配配置的 CORS 域名
  if (CORS_ORIGIN && origin === CORS_ORIGIN) return origin
  return null
}

// ─── SSE 连接管理 ──────────────────────────────────────────────────────

interface SseConnection {
  id: string
  controller: ReadableStreamDefaultController
  timer: ReturnType<typeof setInterval> | null
}

const sseConnections = new Map<string, SseConnection>()

function addSseConnection(
  connectionId: string,
  controller: ReadableStreamDefaultController,
  workspaceId?: string,
): void {
  // 注册到 openclaw-adapter 的事件总线
  // 2026-08-10 安全加固：workspaceId 由 web proxy 从登录 ctx 传入，
  // 禁止硬编码 "default" —— 否则所有租户共享同一事件流，新用户可看到管理员数据。
  subscribeIntelStream(connectionId, controller, {
    workspaceId,
    industryId: "industry-intelligence-v2",
  })

  // 补偿最近 30 条 flow tick
  sendFlowTickCompensation(connectionId, 30)

  // 心跳保活
  const timer = setInterval(() => {
    sendIntelHeartbeat(connectionId)
  }, HEARTBEAT_INTERVAL_MS)

  sseConnections.set(connectionId, {
    id: connectionId,
    controller,
    timer,
  })
}

function removeSseConnection(connectionId: string): void {
  const conn = sseConnections.get(connectionId)
  if (conn) {
    if (conn.timer) clearInterval(conn.timer)
    unsubscribeIntelStream(connectionId)
    sseConnections.delete(connectionId)
  }
}

// ─── HTTP 路由 ─────────────────────────────────────────────────────────

function handleHealth(_req: IncomingMessage, res: ServerResponse): void {
  const agentStatuses = getSchedulerStatus()
  res.writeHead(200, { "Content-Type": "application/json" })
  res.end(
    JSON.stringify({
      status: "ok",
      uptime: process.uptime(),
      sseConnections: sseConnections.size,
      agents: agentStatuses,
      memory: process.memoryUsage(),
    }),
  )
}

function handleStream(req: IncomingMessage, res: ServerResponse): void {
  const connectionId = `sse-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  const isMock = isIntelMockRunning()
  // 2026-08-10 安全加固：workspaceId 由 web proxy（已登录 ctx）经 query 传入。
  // 沙盒仅监听 localhost，且 web proxy 已做登录鉴权，此处按实际租户订阅事件流。
  const url = new URL(req.url ?? "/", `http://localhost:${PORT}`)
  const workspaceId = url.searchParams.get("workspaceId") ?? undefined

  // 安全：校验 Origin 头，拒绝跨域非授权请求
  const allowedOrigin = getAllowedOrigin(req)
  const headers: Record<string, string> = {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
    // v3.43: 数据源模式标识 — 前端据此显示 MOCK DATA badge
    "X-Intel-Data-Mode": isMock ? "mock" : "real",
  }
  if (allowedOrigin) {
    headers["Access-Control-Allow-Origin"] = allowedOrigin
  }

  res.writeHead(200, headers)

  // 连接确认
  res.write(`:ok ${connectionId}\n\n`)

  // 创建 SSE 流控制器
  const streamController: ReadableStreamDefaultController = {
    enqueue(chunk: Uint8Array) {
      try {
        res.write(Buffer.from(chunk).toString("utf-8"))
      } catch {
        removeSseConnection(connectionId)
      }
    },
    close() {
      try {
        res.end()
      } catch { /* 已关闭 */ }
    },
    error(err: unknown) {
      try {
        res.end()
      } catch { /* 已关闭 */ }
    },
    get desiredSize() {
      return 1
    },
  }

  addSseConnection(connectionId, streamController, workspaceId)

  // 客户端断开时清理
  req.on("close", () => {
    removeSseConnection(connectionId)
    logger.info("[Sandbox SSE] 客户端断开", { connectionId })
  })
}

function handleOptions(req: IncomingMessage, res: ServerResponse): void {
  const allowedOrigin = getAllowedOrigin(req)
  const headers: Record<string, string> = {
    "Allow": "GET, OPTIONS",
    "Cache-Control": "max-age=86400",
  }
  if (allowedOrigin) {
    headers["Access-Control-Allow-Origin"] = allowedOrigin
  }
  res.writeHead(204, headers)
  res.end()
}

function handleNotFound(_req: IncomingMessage, res: ServerResponse): void {
  res.writeHead(404, { "Content-Type": "application/json" })
  res.end(JSON.stringify({ error: "Not found" }))
}

// ─── 服务器启动 ────────────────────────────────────────────────────────

export function startSandbox(): void {
  // 1. 验证 Prisma 连接
  prisma
    .$connect()
    .then(() => {
      logger.info("[Sandbox] Prisma 连接成功")
    })
    .catch((err: unknown) => {
      logger.error("[Sandbox] Prisma 连接失败", {
        error: err instanceof Error ? err.message : String(err),
      })
      process.exit(1)
    })

  // 2. 启动 Agent 心跳调度器（含 Mock 数据发生器，开发环境）
  // P2-6：禁止依赖 NODE_ENV 隐式推断，改为显式环境变量 INTEL_ENABLE_MOCK 控制。
  // 仅当 INTEL_ENABLE_MOCK="true" 时启用 Mock，其余值（含未设置）一律禁用。
  // P0-2 修复：packId 不再硬编码，从最近一条 installed 安装记录派生；
  // 数据库无任何已安装行业包时不启动调度，避免对未安装租户写入数据。
  const enableMock = process.env.INTEL_ENABLE_MOCK === "true"
  resolveInstalledPackId()
    .then((packId) => {
      if (!packId) {
        logger.warn("[Sandbox] 数据库无处于 installed 状态的行业包，心跳调度器未启动")
        return
      }
      startHeartbeatScheduler(packId, enableMock)
      logger.info("[Sandbox] Agent 心跳调度器已启动", { packId, enableMock })
    })
    .catch((err: unknown) => {
      logger.error("[Sandbox] 派生 packId 失败，心跳调度器未启动", {
        error: err instanceof Error ? err.message : String(err),
      })
    })

  // 3. 启动 HTTP 服务
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", `http://localhost:${PORT}`)

    // OPTIONS 预检请求
    if (req.method === "OPTIONS") {
      handleOptions(req, res)
      return
    }

    switch (url.pathname) {
      case "/health":
        handleHealth(req, res)
        break
      case "/stream":
        handleStream(req, res)
        break
      default:
        handleNotFound(req, res)
        break
    }
  })

  server.listen(PORT, "127.0.0.1", () => {
    logger.info(`[Sandbox] 情报中心沙盒已启动`, {
      port: PORT,
      pid: process.pid,
      healthUrl: `http://localhost:${PORT}/health`,
      streamUrl: `http://localhost:${PORT}/stream`,
    })
    console.log(`\n🧠 Intel Sandbox → http://localhost:${PORT}`)
    console.log(`   Health: http://localhost:${PORT}/health`)
    console.log(`   Stream: http://localhost:${PORT}/stream\n`)
  })

  // 4. 优雅关闭
  const shutdown = () => {
    logger.info("[Sandbox] 正在关闭…")
    stopHeartbeatScheduler()
    for (const [id] of sseConnections) {
      removeSseConnection(id)
    }
    prisma.$disconnect().then(() => process.exit(0))
  }

  process.on("SIGTERM", shutdown)
  process.on("SIGINT", shutdown)
}

// ─── 启动 ──────────────────────────────────────────────────────────────

startSandbox()

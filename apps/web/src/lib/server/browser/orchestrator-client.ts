/**
 * Browser Orchestrator Client —— per-profile 浏览器容器编排服务的应用侧薄封装
 *
 * 动态浏览器改造（2026-09-13，对齐 creao.ai/browser-use 原理）：
 *   每个浏览器画像（BrowserProfile）= 一个独立容器 + 独立 named volume，
 *   登录态由 Chromium 原生持久化。本 client 负责与 browser-orchestrator
 *   服务（docker/browser-orchestrator，唯一 docker.sock 持有者）通信：
 *     - ensureProfileContainerStarted：会话建立前幂等启动画像容器
 *     - keepaliveProfileContainer：心跳续期（防空闲回收）
 *     - resizeProfileContainer：服务端视口 resize（exec xrandr --fb，面板尺寸=画布尺寸）
 *     - getProfileContainerInfo：查询容器状态与 VNC 密码（credentials 路由用）
 *     - deleteProfileContainer：删除画像时清理容器+卷（用户"删除已保存登录信息"落地）
 *
 * 三域边界（CLAUDE.md §3.2）：apps/web 集成层基础设施。
 *
 * 错误语义：orchestrator 返回 { ok, error, code }（docker 内网服务风格，沿用
 * clear-cookies.py 惯例，不受 apps/web 对前端 API 的 success/error 规范约束）；
 * 本模块统一翻译为本应用的异常类型（OrchestratorCapacityError → 路由层 409 BUSY）。
 */

import { logger } from "@/lib/logger"

const ORCHESTRATOR_URL = (process.env.BROWSER_ORCHESTRATOR_URL ?? "http://browser-orchestrator:8090").replace(/\/+$/, "")
const ORCHESTRATOR_TOKEN = process.env.BROWSER_ORCHESTRATOR_TOKEN ?? ""

/**
 * 瞬时网络错误重试（2026-11-05 生产事故加固）。
 *
 * 生产实锤：§13.3 构建流程会停非核心 sidecar 释放内存，browser-orchestrator
 * 容器在部署窗口内停机数分钟（2026-11-05 21:18-21:35 实测停机 17 分钟），
 * 停机期间容器 DNS 别名注销 → app 侧 fetch 抛 TypeError "fetch failed" →
 * 用户点击【+】直接看到 503 硬失败。短重试只能吸收秒级抖动（容器重启瞬间、
 * DNS 短暂抖动），分钟级停机窗口仍会失败——因此同时把底层 cause（如 ENOTFOUND）
 * 透出到错误消息，并在 ENOTFOUND/ECONNREFUSED 场景附上「部署维护窗口」指引，
 * 让用户与运维一眼定位，替代本次事故中毫无诊断价值的裸 "fetch failed"。
 */
const TRANSIENT_RETRY_MAX_ATTEMPTS = 3
const TRANSIENT_RETRY_BACKOFF_MS = [400, 800] as const

/** 并发上限已满（409 capacity_exceeded）→ 路由层返回 409，前端走 BUSY 提示链路 */
export class OrchestratorCapacityError extends Error {
  readonly code = "CAPACITY_EXCEEDED"
  constructor(message: string) {
    super(message)
    this.name = "OrchestratorCapacityError"
  }
}

/** 容器启动后 CDP 未就绪（start_timeout）→ 路由层返回 503 */
export class OrchestratorStartTimeoutError extends Error {
  readonly code = "START_TIMEOUT"
  constructor(message: string) {
    super(message)
    this.name = "OrchestratorStartTimeoutError"
  }
}

/** orchestrator 服务不可达/未配置 → 路由层返回 503（fail-closed，不降级到共享模式） */
export class OrchestratorUnavailableError extends Error {
  readonly code = "ORCHESTRATOR_UNAVAILABLE"
  constructor(message: string) {
    super(message)
    this.name = "OrchestratorUnavailableError"
  }
}

export interface EnsureStartedResult {
  container: string
  cdpEndpoint: string
  vncWsEndpoint: string
  vncPassword: string
  reused: boolean
}

export interface ProfileContainerInfo {
  container: string
  running: boolean
  state: string
}

interface OrchestratorResponse {
  ok: boolean
  error?: string
  code?: string
  [key: string]: unknown
}

/** GET /profiles 响应：运行中/已停止的画像容器清单 */
interface ProfilesListResponse extends OrchestratorResponse {
  profiles: Array<ProfileContainerInfo & { profileDbId: string }>
}

/** DELETE /profiles/:id 响应：数据卷是否已物理删除 */
interface DeleteProfileResponse extends OrchestratorResponse {
  removedVolume: boolean
}

/**
 * 提取网络层错误的底层原因码（undici 的 TypeError: fetch failed 会把
 * ENOTFOUND / ECONNREFUSED 等藏在 err.cause 里，不透出则完全无法诊断）。
 */
function describeNetworkError(err: unknown): string {
  const base = err instanceof Error ? err.message : String(err)
  const cause = (err as { cause?: { code?: string; message?: string } })?.cause
  const code = cause?.code ?? ""
  const detail = code || (cause?.message ? cause.message.slice(0, 80) : "")
  return detail ? `${base}（${detail}）` : base
}

/**
 * 是否瞬时网络错误（可安全重试）：undici 对 DNS 解析失败 / 连接拒绝 / 连接重置
 * 统一抛 TypeError "fetch failed"。AbortSignal 超时抛的是 DOMException
 * （TimeoutError/AbortError），不属于瞬时错误——90s 级启动超时重试只会翻倍等待，
 * 不重试（start 本身幂等，但超时往往意味着容器确实起不来）。
 */
function isTransientNetworkError(err: unknown): boolean {
  return err instanceof TypeError
}

/**
 * 调用 orchestrator API（内部工具）。
 * 409 → CapacityError；start_timeout → StartTimeoutError；不可达 → UnavailableError。
 * 瞬时网络错误（DNS/连接拒绝）自动重试 2 次（400ms/800ms 退避，总增量 <1.5s）。
 */
async function callOrchestrator<T extends OrchestratorResponse>(
  method: "GET" | "POST" | "DELETE",
  path: string,
  options: {
    timeoutMs?: number
    errorMessage: string
    body?: Record<string, unknown>
  } = { errorMessage: "调用 browser-orchestrator 失败" },
): Promise<T> {
  if (!ORCHESTRATOR_TOKEN) {
    throw new OrchestratorUnavailableError(
      "BROWSER_ORCHESTRATOR_TOKEN 未配置（vnc-profile 模式必须配置，见 production.env.example）",
    )
  }
  let res: Response | undefined
  let lastNetworkErr: unknown
  for (let attempt = 1; attempt <= TRANSIENT_RETRY_MAX_ATTEMPTS; attempt++) {
    try {
      res = await fetch(`${ORCHESTRATOR_URL}${path}`, {
        method,
        headers: {
          "Content-Type": "application/json",
          "X-Orchestrator-Token": ORCHESTRATOR_TOKEN,
        },
        body: options.body ? JSON.stringify(options.body) : undefined,
        signal: AbortSignal.timeout(options.timeoutMs ?? 90_000),
      })
      break
    } catch (err) {
      lastNetworkErr = err
      if (attempt >= TRANSIENT_RETRY_MAX_ATTEMPTS || !isTransientNetworkError(err)) break
      logger.warn("[orchestrator-client] 调用瞬时网络错误，退避重试", {
        method,
        path,
        attempt,
        cause: describeNetworkError(err),
      })
      await new Promise((r) => setTimeout(r, TRANSIENT_RETRY_BACKOFF_MS[attempt - 1]))
    }
  }
  if (!res) {
    const described = describeNetworkError(lastNetworkErr)
    // ENOTFOUND/ECONNREFUSED：容器停机（典型为部署窗口停 sidecar）的标志性原因码
    const guidance =
      /ENOTFOUND|ECONNREFUSED|EAI_AGAIN/.test(described)
        ? "（服务可能正在部署维护窗口内停机，请 1-2 分钟后重试）"
        : ""
    throw new OrchestratorUnavailableError(
      `browser-orchestrator 服务不可达（${ORCHESTRATOR_URL}）：${described}${guidance}`,
    )
  }

  const body = (await res.json().catch(() => null)) as T | null

  if (res.status === 409 || body?.code === "capacity_exceeded") {
    throw new OrchestratorCapacityError(
      (body?.error as string) ?? "动态浏览器并发已满（最多同时运行 2 个），请稍后再试",
    )
  }
  if (body?.code === "start_timeout") {
    throw new OrchestratorStartTimeoutError(body?.error ?? "浏览器容器启动超时，请重试")
  }
  if (!res.ok || !body?.ok) {
    throw new Error(`${options.errorMessage}: HTTP ${res.status} ${body?.error ?? ""}`.trim())
  }
  return body
}

/**
 * 幂等启动画像容器（会话建立前调用）。
 * 超时 90s：首次冷启动含 volume create + 容器 create + Chromium 启动（~10-15s），
 * 留足余量；复用路径毫秒级返回。
 */
export async function ensureProfileContainerStarted(profileDbId: string): Promise<EnsureStartedResult> {
  const body = await callOrchestrator<EnsureStartedResult & OrchestratorResponse>(
    "POST",
    `/profiles/${encodeURIComponent(profileDbId)}/start`,
    { timeoutMs: 90_000, errorMessage: "启动 per-profile 浏览器容器失败" },
  )
  logger.info("[orchestrator-client] 画像容器已就绪", {
    profileDbId,
    container: body.container,
    reused: body.reused,
  })
  return body
}

/** 心跳续期（由 heartbeat 路由的 renewLease 转发；best-effort，失败仅告警不抛错） */
export async function keepaliveProfileContainer(profileDbId: string): Promise<void> {
  try {
    await callOrchestrator("POST", `/profiles/${encodeURIComponent(profileDbId)}/keepalive`, {
      timeoutMs: 8_000,
      errorMessage: "续期画像容器失败",
    })
  } catch (err) {
    // best-effort：心跳失败不阻塞会话；容器由空闲回收兜底（默认 10 分钟）
    logger.warn("[orchestrator-client] keepalive 失败（不阻塞，由空闲回收兜底）", {
      profileDbId,
      error: err instanceof Error ? err.message : String(err),
    })
  }
}

/** POST /profiles/:id/resize 响应 */
export interface ResizeProfileResult {
  container: string
  width: number
  height: number
}

/**
 * 调整画像容器 Xvfb 分辨率（容器内 exec `xrandr --fb WxH`）：
 * x11vnc（-randr）跟随 X 事件后以 NewFBSize 推给 noVNC —— 面板尺寸=画布尺寸，
 * 从根上消灭「1280x800 大画布缩进 ~440px 小面板」的带宽/缩放浪费（卡顿根治）。
 * 20~4096 整数校验在 orchestrator 侧兜底；失败由调用方决定容错（下次触发重试）。
 */
export async function resizeProfileContainer(
  profileDbId: string,
  width: number,
  height: number,
): Promise<ResizeProfileResult> {
  const body = await callOrchestrator<ResizeProfileResult & OrchestratorResponse>(
    "POST",
    `/profiles/${encodeURIComponent(profileDbId)}/resize`,
    {
      timeoutMs: 15_000,
      errorMessage: "调整浏览器分辨率失败",
      body: { width, height },
    },
  )
  logger.info("[orchestrator-client] 画像容器分辨率已调整", {
    profileDbId,
    container: body.container,
    width: body.width,
    height: body.height,
  })
  return { container: body.container, width: body.width, height: body.height }
}

/**
 * 查询画像容器信息（vnc/credentials 路由用）。
 * 返回 null = 容器不存在（已回收/从未启动）——调用方据此走 legacy 凭证路径。
 */
export async function getProfileContainerInfo(
  profileDbId: string,
): Promise<ProfileContainerInfo | null> {
  try {
    const body = await callOrchestrator<ProfilesListResponse>(
      "GET",
      "/profiles",
      { timeoutMs: 8_000, errorMessage: "查询画像容器列表失败" },
    )
    const hit = (body.profiles ?? []).find((p) => p.profileDbId === profileDbId)
    return hit ?? null
  } catch (err) {
    logger.warn("[orchestrator-client] 查询画像容器失败（返回 null，走 legacy 凭证）", {
      profileDbId,
      error: err instanceof Error ? err.message : String(err),
    })
    return null
  }
}

/**
 * 删除画像容器 + 数据卷（DELETE /api/browser/profiles/[id] 调用）。
 * best-effort 语义由调用方决定：失败不阻断 DB 删除（孤儿卷可经
 * orchestrator /profiles + DELETE 手动清理），此处抛错仅用于审计记录。
 */
export async function deleteProfileContainer(
  profileDbId: string,
): Promise<{ removedVolume: boolean }> {
  const body = await callOrchestrator<DeleteProfileResponse>(
    "DELETE",
    `/profiles/${encodeURIComponent(profileDbId)}`,
    { timeoutMs: 30_000, errorMessage: "删除画像容器失败" },
  )
  return { removedVolume: Boolean(body.removedVolume) }
}

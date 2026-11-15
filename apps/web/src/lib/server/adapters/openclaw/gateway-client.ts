/**
 * OpenClaw Gateway CLI Bridge — M6b 阶段 + M7 安全加固
 *
 * 与真实 OpenClaw Gateway (2026.6.11) 建立通信，
 * 通过 openclaw CLI 子进程调用实现 health check、status query 和 Channel 管理。
 *
 * ## 为什么读路径是 RPC 直连优先 + CLI 降级（2026-09 改造）
 *
 * 读路径（health / status / skills）已改为经 GatewayWsClient 单例直连常驻
 * Gateway 的 WS RPC（同容器 loopback，实测 health 24ms / status 251ms /
 * skills.status 211ms）。此前 CLI bridge 每次调用 spawn 双进程结构（launcher
 * → 真实执行进程），子进程冷加载 272 包模块图付出 ~10s 纯 CPU 税，是
 * /brain/mcp 等管理页响应慢的根因。
 *
 * - RPC 失败/未就绪时自动回退 CLI 子进程路径（功能不中断，仅变慢）
 * - 一键回滚开关：OPENCLAW_RPC_READS=false 强制走 CLI
 * - 写路径（channels/devices/mcp 管理）仍走 CLI：详见各方法注释
 *
 * ## 与 M5 Hermes Adapter 的协议差异（已确认）
 *
 * | 维度       | Hermes Agent (M5)              | OpenClaw Gateway (M6b)         |
 * |-----------|-------------------------------|--------------------------------|
 * | 传输层     | child_process.spawn + stdio    | child_process.spawn (CLI)     |
 * | 消息格式   | MCP JSON-RPC 2.0               | openclaw CLI args + stdout     |
 * | 握手机制   | MCP initialize/initialized      | CLI 自身的 config/state 管理   |
 * | 进程模型   | 每 workspace+runtimeId 一进程   | 单 Gateway 进程 + 多 Agent      |
 * | 凭据注入   | 环境变量 (SecretsProvider)      | child_process.spawn + env 注入 |
 * | 管理方式   | stdio MCP client 直接调用       | CLI 子进程调用                  |
 *
 * ## 凭据安全（M7 前置任务 2 加固）
 *
 * - **禁止** Token 等敏感信息以命令行参数明文形式出现（此前为 execSync + 字符串拼接）
 * - 统一使用 child_process.spawn + 参数数组 + 环境变量注入
 * - 所有凭据相关环境变量通过 options.env 传入，不拼接到命令字符串中
 * - Token 值不会出现在子进程 argv 中（进程列表中不可见）
 * - 与 M5 的 SecretsProvider 模式对齐：凭据只出现在进程环境变量中
 *
 * ## 设计约束
 *
 * - 此模块属于 apps/web 集成层
 * - 不允许使用 openclaw 本地凭据存储的硬编码路径（配置文件路径可配置）
 * - 连接失败时明确降级，抛出结构化错误（GatewayUnreachableError）
 *
 * @module apps/web
 */

import { spawn, type ChildProcess, type SpawnOptions } from "node:child_process"

import {
  ensureGatewayWsStarted,
  isGatewayWsEnabled,
  type GatewayWsClient,
} from "./gateway-ws-client"

// ============================================================
// 错误类型
// ============================================================

export class GatewayUnreachableError extends Error {
  constructor(reason: string) {
    super(`Orrix Gateway 不可达: ${reason}`)
    this.name = "GatewayUnreachableError"
  }
}

export class GatewayCommandError extends Error {
  constructor(command: string, stderr: string) {
    super(`网关命令执行失败: ${sanitizeGatewayText(stderr)}`)
    this.name = "GatewayCommandError"
  }
}

/**
 * 隐藏网关输出中的 openclaw 品牌字样（含二进制路径 / 可执行文件后缀）。
 * 仅用于用户可见的错误信息，避免向普通用户暴露底层 CLI 关联。
 */
function sanitizeGatewayText(text: string): string {
  if (!text) return text
  return text.replace(/openclaw/gi, "网关命令")
}

// ============================================================
// CLI 全局并发闸门（v3.46 P0 修复）
// ============================================================
//
// 现场复盘（2026-09-10「MCP 添加后又消失」）：页面一次 GET 并发触发
// listServers + listServerStatus + N 个 probeServer，8+ 个 CLI 子进程
// 同时冷启动（单次需初始化 SQLite 状态库，实测 12s+），竞争下单次调用
// 超过超时阈值被 kill → listServers 返回 [] → 前端误显示「全部消失」。
//
// CLI bridge 每次调用都是完整冷启动，并发只会互相拖慢而非加速，
// 因此在进程级用信号量限流：默认最多 2 个 CLI 子进程同时执行，
// 其余 FIFO 排队（排队等待不占用超时预算，超时只衡量真实执行时长）。

const DEFAULT_CLI_TIMEOUT_MS = (() => {
  const raw = Number(process.env.OPENCLAW_CLI_TIMEOUT_MS)
  return Number.isFinite(raw) && raw >= 5000 ? Math.floor(raw) : 60000
})()

const CLI_MAX_CONCURRENCY = (() => {
  const raw = Number(process.env.OPENCLAW_CLI_MAX_CONCURRENCY)
  return Number.isFinite(raw) && raw >= 1 ? Math.floor(raw) : 2
})()

let cliActiveCount = 0
const cliWaitQueue: Array<() => void> = []

function acquireCliSlot(): Promise<void> {
  if (cliActiveCount < CLI_MAX_CONCURRENCY) {
    cliActiveCount++
    return Promise.resolve()
  }
  return new Promise<void>((resolve) => {
    cliWaitQueue.push(() => {
      cliActiveCount++
      resolve()
    })
  })
}

function releaseCliSlot(): void {
  const next = cliWaitQueue.shift()
  if (next) {
    next()
  } else {
    cliActiveCount = Math.max(0, cliActiveCount - 1)
  }
}

// ============================================================
// 类型定义
// ============================================================

export interface GatewayClientConfig {
  /** openclaw CLI 可执行文件路径（默认 "openclaw"，从 PATH 查找） */
  cliPath?: string
  /** node 可执行文件路径（绕过 .cmd，直接调用 node.exe） */
  cliNode?: string
  /** openclaw JS 入口模块路径（与 cliNode 配合使用） */
  cliModule?: string
  /** 命令超时（毫秒），默认 60000（可用环境变量 OPENCLAW_CLI_TIMEOUT_MS 覆盖） */
  timeoutMs?: number
}

export interface GatewayHealth {
  ok: boolean
  ts: number
  durationMs: number
  eventLoop?: { degraded: boolean; utilization: number; reasons: string[] }
  plugins?: { loaded: string[]; errors: string[] }
  channels?: Record<string, unknown>
  agents?: Array<{ agentId: string; isDefault: boolean }>
}

export interface GatewayStatus {
  runtimeVersion: string
  channelSummary: Array<{ channel: string; status: string }>
  tasks: {
    total: number; active: number; terminal: number; failures: number
    byStatus: Record<string, number>
  }
  sessions: { count: number; recent?: Array<Record<string, unknown>> }
  eventLoop: { degraded: boolean; utilization: number }
}

// ============================================================
// Skills（OpenClaw skills CLI 桥接类型，Phase 0 实测契约）
// ============================================================

/** `openclaw skills list --json` 单条技能元数据 */
export interface ClawhubSkillMeta {
  name: string
  description: string
  emoji?: string
  /** 依赖是否齐备（缺 bin/env/config/os 时为 false） */
  eligible: boolean
  disabled: boolean
  blockedByAllowlist?: boolean
  blockedByAgentFilter?: boolean
  modelVisible?: boolean
  userInvocable?: boolean
  commandVisible?: boolean
  /** 上游来源标识（agents-skills-personal / openclaw-bundled / openclaw-workspace 等） */
  source?: string
  bundled?: boolean
  homepage?: string
  missing?: {
    bins?: string[]
    anyBins?: string[]
    env?: string[]
    config?: string[]
    os?: string[]
  }
}

/** `openclaw skills list --json` 顶层结构 */
export interface OpenClawSkillsListResult {
  workspaceDir?: string
  managedSkillsDir?: string
  skills: ClawhubSkillMeta[]
}

/**
 * `openclaw skills search <query> --json` 单条结果（ClawHub 外接仓库，2026-10-30 实测契约）。
 * 返回数组本身即仓库排名序（score 相关度排序），不重排。
 */
export interface ClawhubRepoSearchResult {
  slug: string
  summary?: string
  icon?: string | null
  kind?: string
  /** 仓库排名/热度指标（score 为上游综合排名分） */
  score?: number
  downloads?: number | null
  installs?: number | null
  bookmarks?: number | null
  featured?: boolean
  official?: boolean
  categories?: Array<string | { name?: string; slug?: string }> | null
  version?: string | null
  updatedAt?: number | null
  createdAt?: number | null
  owner?: {
    handle?: string
    displayName?: string
    image?: string | null
  } | null
  /** 上游安全初审（第一道审查由 ClawHub 完成） */
  trust?: {
    clawHubVerdict?: string | null
    installability?: string | null
    sourceFreshness?: string | null
    upstreamScanners?: unknown
    visibility?: string | null
  } | null
  isSuspicious?: boolean
  badges?: Array<Record<string, unknown>> | null
  canonicalUrl?: string | null
  source?: string | null
}

/** `openclaw skills info <name> --json` 返回结构（含 SKILL.md 物理路径） */
export interface OpenClawSkillInfo {
  name: string
  description?: string
  /** SKILL.md 绝对路径（由同步服务读取全文） */
  filePath?: string
  /** 技能目录绝对路径 */
  baseDir?: string
  source?: string
  [key: string]: unknown
}

/**
 * Gateway 客户端状态。
 *
 * ⚠️ "connected" 不表示 WebSocket 长连接存在。
 * 它仅表示"最近一次 CLI health 调用成功"——每次 RPC 都是独立的
 * spawn 子进程，不存在跨请求复用的网络连接。
 */
export type GatewayClientState = "disconnected" | "connected" | "degraded" | "error"

// ============================================================
// 读路径 RPC 直连辅助（2026-09 改造）
// ============================================================

/** RPC 读路径超时：同容器 loopback WS 实测 health 24ms / status 251ms / skills.status 211ms，8s 已富余 */
const GATEWAY_RPC_READ_TIMEOUT_MS = 8000

/** 等待 WS 连接就绪的窗口：超时即回退 CLI 降级路径（快速失败优先于长等待） */
const GATEWAY_WS_READY_WAIT_MS = 5000

/** 一键回滚开关：OPENCLAW_RPC_READS=false/0 时读路径强制走 CLI */
export function isGatewayRpcReadsEnabled(): boolean {
  const raw = process.env.OPENCLAW_RPC_READS
  if (raw != null && raw !== "") {
    const normalized = raw.trim().toLowerCase()
    if (normalized === "false" || normalized === "0") return false
  }
  return true
}

/**
 * 等待 WS 单例连接就绪。
 *
 * - 未配置 OPENCLAW_GATEWAY_TOKEN（isGatewayWsEnabled=false）→ null（回退 CLI）
 * - 已连接 → 立即返回
 * - 连接中 → 最多等 GATEWAY_WS_READY_WAIT_MS，超时 null（回退 CLI）
 */
async function waitForGatewayWsReady(): Promise<GatewayWsClient | null> {
  const client = ensureGatewayWsStarted()
  if (!client) return null
  if (client.isConnected()) return client

  return new Promise<GatewayWsClient | null>((resolve) => {
    let settled = false
    const finish = (result: GatewayWsClient | null) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      off()
      resolve(result)
    }
    const timer = setTimeout(() => finish(null), GATEWAY_WS_READY_WAIT_MS)
    const off = client.onStateChange((state) => {
      if (state === "connected") finish(client)
      else if (state === "stopped") finish(null)
    })
  })
}

/**
 * 尝试经 WS 单例直连调用一个只读 Gateway 方法。
 *
 * 任何失败（未启用 / 未就绪 / 超时 / 请求错误）一律返回 null，
 * 由调用方回退 CLI 降级路径——RPC 是快路径，绝不放大错误。
 */
async function tryGatewayRpcRead<T>(
  method: string,
  params: Record<string, unknown> = {},
): Promise<T | null> {
  if (!isGatewayRpcReadsEnabled()) return null
  try {
    const client = await waitForGatewayWsReady()
    if (!client) return null
    return await client.request<T>(method, params, {
      timeoutMs: GATEWAY_RPC_READ_TIMEOUT_MS,
    })
  } catch {
    return null
  }
}

// ============================================================
// GatewayClient
//
// ⚠️ 整体架构：RPC 直连优先（读路径）+ CLI Bridge 降级/写路径
//
// 读路径（health / status / skills）经 GatewayWsClient 单例直连常驻
// Gateway 的 WebSocket RPC（长连接复用，毫秒级响应）；RPC 未就绪或
// 失败时自动回退 CLI 子进程路径。
//
// 写路径（channels add/remove、mcp add/remove/probe、device 管理）
// 仍走 CLI 子进程：这些命令需要本地状态库写入与交互式确认语义。
//
// class 命名中的 "Gateway" 指"与 OpenClaw Gateway 通信的客户端"。
// ============================================================

export class GatewayClient {
  private readonly cliPath: string
  private readonly cliNode: string | null
  private readonly cliModule: string | null
  private readonly timeoutMs: number
  private state: GatewayClientState = "disconnected"
  private lastError: string | null = null

  // dev mock 注册表：addMCPServer 的 mock 分支写入，listMCPServers 的
  // mock 分支读回——修复「mock 添加成功但 mock 列表永远为空」的不对称。
  // 模块级共享（多个 GatewayClient 实例间可见），仅 dev mock 模式使用。
  private static mockServers = new Map<
    string,
    { transport: string; command?: string; args?: string[]; url?: string }
  >()

  constructor(config: GatewayClientConfig = {}) {
    // 优先级：显式配置 > 环境变量 OPENCLAW_CLI_PATH > 默认 "openclaw"
    // Windows 上 Node.js spawn 不带 shell:true 时不会自动查找 .cmd 文件，
    // 需通过环境变量指定完整路径（如 C:\nvm4w\nodejs\openclaw.cmd）
    this.cliPath = config.cliPath ?? process.env.OPENCLAW_CLI_PATH ?? "openclaw"
    // 可选：指定 node 可执行文件路径 + JS 入口模块路径，绕过 .cmd 文件
    // 当 OPENCLAW_CLI_NODE 设置时，spawn(node.exe, [module, ...args]) 调用
    this.cliNode = config.cliNode ?? process.env.OPENCLAW_CLI_NODE ?? null
    this.cliModule = config.cliModule ?? process.env.OPENCLAW_CLI_MODULE ?? null
    // CLI 首次启动需初始化 SQLite 状态库（约 8-10s，并发竞争下实测 12s+），
    // v3.46 P0：默认 30s 在 CLI 排队/竞争场景下会误杀正常调用，提升至 60s
    this.timeoutMs = config.timeoutMs ?? DEFAULT_CLI_TIMEOUT_MS
  }

  // ============================================================
  // 连接管理
  // ============================================================

  /**
   * 验证 Gateway 可连通性（CLI bridge：一次性 health check，非长连接握手）。
   *
   * 实际执行：spawn openclaw gateway call health --json。
   * state="connected" 仅语义标记，不代表 WebSocket 连接存在。
   *
   * P1 MVP 修复：在 dev 模式下 OPENCLAW_GATEWAY_BASE_URL 为 mock URL 时，
   *   自动返回 true（避免 CLI 不在 PATH 的阻塞）。
   *
   * @returns true 表示 CLI 调用成功且 Gateway 返回 ok=true
   */
  async connect(): Promise<boolean> {
    // P1 MVP：dev mock 模式（OpenClaw CLI 未安装或 OPENCLAW_GATEWAY_BASE_URL 为 mock）
    if (
      process.env.NODE_ENV === "development" &&
      (process.env.OPENCLAW_GATEWAY_BASE_URL?.includes("localhost") ||
        process.env.OPENCLAW_GATEWAY_BASE_URL?.includes("mock"))
    ) {
      this.state = "connected"
      this.lastError = null
      return true
    }

    try {
      const health = await this.health()
      if (health.ok) {
        this.state = "connected"
        this.lastError = null
        return true
      }
      this.state = "degraded"
      this.lastError = "Gateway 返回 ok=false"
      return false
    } catch (err) {
      this.state = "error"
      this.lastError = err instanceof Error ? err.message : String(err)
      return false
    }
  }

  /** 断开连接（CLI bridge 模式下为空操作，无长连接需要关闭）。 */
  disconnect(): void {
    this.state = "disconnected"
  }

  /**
   * dev mock 模式判定（与 connect()/addMCPServer 的 P1 MVP 条件一致）：
   * development 且 OPENCLAW_GATEWAY_BASE_URL 含 localhost/mock 时，
   * CLI 不真实 spawn——用于 CLI 未安装的本地开发环境。
   */
  private isDevMockMode(): boolean {
    const baseUrl = process.env.OPENCLAW_GATEWAY_BASE_URL ?? ""
    return (
      process.env.NODE_ENV === "development" &&
      (baseUrl.includes("localhost") || baseUrl.includes("mock"))
    )
  }

  /** 获取当前状态。 */
  getState(): GatewayClientState {
    return this.state
  }

  /** 是否已连接（Gateway 可达且健康）。 */
  isConnected(): boolean {
    return this.state === "connected"
  }

  /** 获取最后一次错误信息。 */
  getLastError(): string | null {
    return this.lastError
  }

  // ============================================================
  // CLI Bridge RPC（非 WebSocket RPC）
  //
  // ⚠️ 所有以下方法均通过 spawn 执行独立的 CLI 子进程。
  // 每次调用启动一个新的 openclaw 进程 → 读取 stdout → 解析 JSON。
  // 不存在跨请求复用的网络连接、会话状态或事件流。
  //
  // 命名中的 "RPC" / "call" 指的是逻辑上的"远程调用"语义，
  // 传输层为 CLI 子进程而非 WebSocket。
  // ============================================================

  /**
   * 通过 CLI 子进程调用 Gateway 方法。
   *
   * 读方法（health/status）已 RPC-first（见下），call() 保留为 CLI 通用桥：
   * 写路径与任意命令执行仍经 CLI spawn，每次调用是独立进程，无连接复用。
   *
   * @param method - 方法名（"health" 或 "status"）
   * @returns 解析后的 JSON 响应
   */
  async call<T = unknown>(method: string): Promise<T> {
    const output = await this.execOpenClaw(
      ["gateway", "call", method, "--json", "--timeout", `${Math.floor(this.timeoutMs * 0.8)}`],
      { trim: true }
    )

    // 从 CLI 输出中提取 JSON（openclaw 输出包含 ANSI 颜色码和日志行）
    const jsonMatch = output.match(/\{[\s\S]*\}/)
    if (!jsonMatch) {
      throw new GatewayUnreachableError(
        `无法解析 ${method} 响应 JSON（原始输出前 200 字符: ${output.slice(0, 200)}）`
      )
    }

    try {
      return JSON.parse(jsonMatch[0]) as T
    } catch {
      throw new GatewayUnreachableError(
        `${method} 响应 JSON 解析失败: ${jsonMatch[0].slice(0, 200)}`
      )
    }
  }

  /**
   * 检查 Gateway 健康状态。
   *
   * RPC 直连优先（毫秒级）；WS 未就绪/失败时回退 CLI spawn（~10s 冷启动税）。
   * RPC health payload 与 GatewayHealth 契约逐字段匹配（2026-09-15 服务器实测）。
   */
  async health(): Promise<GatewayHealth> {
    const rpc = await tryGatewayRpcRead<GatewayHealth>("health")
    if (rpc) return rpc
    return this.call<GatewayHealth>("health")
  }

  /**
   * 获取 Gateway 完整状态。
   *
   * RPC 直连优先；payload 顶层含 runtimeVersion/channelSummary/tasks/sessions/
   * eventLoop，与 GatewayStatus 契约匹配（2026-09-15 probe11 实测）。
   */
  async status(): Promise<GatewayStatus> {
    const rpc = await tryGatewayRpcRead<GatewayStatus>("status")
    if (rpc) return rpc
    return this.call<GatewayStatus>("status")
  }

  // ============================================================
  // 网关在线配置读写（2026-11-15：修复网关运行时 CLI 写配置被拒）
  // ============================================================
  //
  // 现场复盘：OpenClaw 2026.11+ 引入「独占离线状态所有权」——网关进程运行时，
  // `openclaw mcp add/unset` 等离线写命令直接被拒绝：
  //   Cannot admit mcp set ... This operation requires exclusive offline state
  //   ownership. No local mutation was attempted.
  // 官方文档明确：网关运行时保存定义等写操作必须走网关在线配置通道
  // （Control UI 的 Save & Publish 即 config.patch），CLI 只保留读取能力。
  // 因此新增 config.get / config.patch 在线读写，供 MCP 注册等写路径使用。

  /** 在线配置通道是否可能可用（网关 WS 已配置 token）。 */
  isOnlineConfigAvailable(): boolean {
    return isGatewayWsEnabled()
  }

  /**
   * 读取网关当前配置快照（`config.get`），返回写入所需的 `hash` 与配置对象。
   *
   * `hash` 为 config.patch 的乐观锁基准（配置已存在时必填）。
   * 网关以 `--allow-unconfigured` 启动且尚无配置文件时可能没有 hash，
   * 此时返回 null——首次写入网关允许跳过 baseHash 校验。
   */
  async getGatewayConfig(): Promise<{ hash: string | null; config: Record<string, unknown> }> {
    const client = await waitForGatewayWsReady()
    if (!client) {
      throw new GatewayUnreachableError("网关未连接（WS 未启用或不可达），无法读取在线配置")
    }
    const snapshot = await client.request<{
      hash?: string
      config?: Record<string, unknown>
    }>("config.get", {}, { timeoutMs: GATEWAY_RPC_READ_TIMEOUT_MS })
    return {
      hash: typeof snapshot?.hash === "string" && snapshot.hash ? snapshot.hash : null,
      config: snapshot?.config ?? {},
    }
  }

  /**
   * 通过网关在线写入配置片段（`config.patch`，JSON merge patch 语义）。
   *
   * - `patch` 序列化为 JSON 作为 `raw` 传入（JSON 是 JSON5 的子集，网关可直接解析）
   * - `baseHash` 缺省时自动调用 config.get 获取；hash 冲突（并发写入）自动重取重试一次
   * - 删除含数组的对象时，调用方需在 `replacePaths` 声明其内部数组路径，
   *   否则网关会拒绝破坏性数组变更（官方契约）
   */
  async patchGatewayConfig(
    patch: Record<string, unknown>,
    opts: { replacePaths?: string[]; note?: string; baseHash?: string } = {},
  ): Promise<{ changedPaths: string[] }> {
    const client = await waitForGatewayWsReady()
    if (!client) {
      throw new GatewayUnreachableError("网关未连接（WS 未启用或不可达），无法在线写入配置")
    }

    const raw = JSON.stringify(patch)
    let lastErr: unknown = null

    for (let attempt = 0; attempt < 2; attempt += 1) {
      const baseHash =
        (attempt === 0 ? opts.baseHash : undefined) ??
        (await this.getGatewayConfig()).hash ??
        undefined
      const params: Record<string, unknown> = { raw }
      if (baseHash) params.baseHash = baseHash
      if (opts.replacePaths && opts.replacePaths.length > 0) {
        params.replacePaths = opts.replacePaths
      }
      if (opts.note) params.note = opts.note

      try {
        const res = await client.request<{ changedPaths?: string[] }>("config.patch", params, {
          timeoutMs: 20000,
        })
        return { changedPaths: Array.isArray(res?.changedPaths) ? res.changedPaths : [] }
      } catch (err) {
        lastErr = err
        const message = err instanceof Error ? err.message : String(err)
        // 并发写入导致 baseHash 失配：重取快照后再试一次
        if (attempt === 0 && /hash|conflict|stale|revision/i.test(message)) continue
        throw err
      }
    }

    throw lastErr instanceof Error ? lastErr : new Error(String(lastErr))
  }

  // ============================================================
  // Channel 管理（通过独立 CLI 命令）
  // ============================================================

  /**
   * 列出已配置的 Channel（JSON 格式）。
   *
   * 对应命令: openclaw channels list --json
   * 注意：冷启动时 CLI 初始化 SQLite 状态库约需 30-40s，超时设为 60s
   *
   * 保留 CLI 的决策（2026-09-15 RPC 直连改造）：下游 channel-config.ts
   * 解析器硬依赖 CLI 输出的 data.chat 映射（{<channel>: {name, health,
   * lastHeartbeat, connectedSince}}），RPC channels.* 响应形状未确认含该
   * 字段（此前探针观察提示 channels.status 无 chat 映射；形状核查探针
   * scripts/_perf_rpc_probe13.sh 因宿主机缺 docker 未能执行）。RPC 化前
   * 需先在容器内实测对齐形状。
   */
  async listChannels(): Promise<string> {
    return this.execOpenClaw(["channels", "list", "--json"], { ignoreError: true, timeoutMs: 60000 })
  }

  /**
   * 添加 Channel 账户。
   *
   * ## 凭据安全
   *
   * 使用 child_process.spawn + 环境变量注入（OPENCLAW_CHANNEL_TOKEN），
   * 而不是命令行参数 --token <value>。避免 Token 出现在进程列表中。
   *
   * 对应命令: openclaw channels add --channel {channel} --token <via env>
   */
  async addChannel(channel: string, token: string): Promise<string> {
    // 通过环境变量注入 token（不可见于进程列表、不出现于 argv）
    return this.execOpenClaw(
      ["channels", "add", "--channel", channel],
      {
        trim: true,
        env: {
          ...process.env,
          OPENCLAW_CHANNEL_TOKEN: token,
        },
      }
    )
  }

  /**
   * 删除 Channel 配置。
   *
   * 对应命令: openclaw channels remove --channel {channel}
   */
  async removeChannel(channel: string): Promise<string> {
    return this.execOpenClaw(["channels", "remove", "--channel", channel], { ignoreError: true })
  }

  /**
   * 发送消息到已配置的渠道（CLI 兜底路径）。
   *
   * ## 2026-11-12 根因修复
   *
   * 旧实现调用 `openclaw channels send --body ...` —— 该子命令在 OpenClaw
   * 2026.6.11/2026.11.2 中**不存在**（`channels` 只有 add/list/login/logout/
   * status 等），正确入口是顶层 `openclaw message send`，且正文参数是
   * `--message` 而非 `--body`。因此自动化「海外 IM」通知经本方法分发时
   * 100% 失败（用户投诉：自动化填了目标但永远收不到）。
   *
   * ## 凭据安全
   *
   * 凭据通过环境变量注入（OPENCLAW_CHANNEL_TOKEN 等），不出现在命令行参数中。
   * `message send` 的鉴权由运行中的 Gateway 承担；该 env 仅向后兼容保留。
   *
   * 对应命令: openclaw message send --channel {channel} --target {target}
   *          --message {body} --json
   */
  async sendMessage(
    channel: string,
    target: string,
    body: string,
    subject?: string,
    token?: string
  ): Promise<string> {
    // message send 无 --subject；如有主题则并入正文首行（当前无生产调用方使用）
    const message = subject ? `${subject}\n\n${body}` : body
    const args = [
      "message", "send",
      "--channel", channel,
      "--target", target,
      "--message", message,
      "--json",
    ]
    const env: Record<string, string> = {}
    if (token) {
      env.OPENCLAW_CHANNEL_TOKEN = token
    }
    return this.execOpenClaw(args, { trim: true, env })
  }

  // ============================================================
  // MCP 管理（通过独立 CLI 命令）
  // ============================================================

  /**
   * 列出已配置的 MCP Server。
   *
   * 对应命令: openclaw mcp list --json
   * dev mock 模式下返回内存注册表（与 addMCPServer mock 写入对称）。
   */
  async listMCPServers(): Promise<string> {
    if (this.isDevMockMode()) {
      const servers = [...GatewayClient.mockServers.entries()].map(([name, cfg]) => ({
        name,
        ...cfg,
      }))
      return JSON.stringify({ servers })
    }
    return this.execOpenClaw(["mcp", "list", "--json"], { ignoreError: true })
  }

  /**
   * 查看 MCP Server 状态。
   *
   * 对应命令: openclaw mcp status --json
   * 输出形态（2026.9 实测）: { path, servers: [{ name, configured, enabled, ok, transport, launch }] }
   * 必须带 --json：纯文本输出上层 parseMCPJsonResponse 解析失败，
   * 会降级直读配置导致 connected 恒为 false（2026-09-10 巡检 0/6 实证）。
   */
  async mcpStatus(): Promise<string> {
    return this.execOpenClaw(["mcp", "status", "--json"], { ignoreError: true })
  }

  /**
   * 查看单个 MCP Server 的详细配置。
   *
   * 对应命令（OpenClaw CLI 2026.6+ 实测，name 为位置参数，--name 已弃用）:
   * openclaw mcp show <name> [--json]
   */
  async showMCPServer(name: string): Promise<string> {
    return this.execOpenClaw(["mcp", "show", name], { trim: true })
  }

  /**
   * 添加或更新一个 MCP Server 配置。
   *
   * ## 凭据安全
   *
   * 环境变量通过 `options.env` 注入（OPENCLAW_MCP_SERVER_ENV），以
   * `JSON.stringify(env)` 字符串形式传递（避免 `--env key=value` 形式 argv 暴露）。
   * `args` 数组走 spawn 子进程参数数组，不走 shell。
   *
   * 对应命令（OpenClaw CLI 2026.6+ 实测格式，name 为位置参数）:
   * openclaw mcp add <name> --transport {transport}
   *          [--command {command}] [--arg <a> --arg <b> ...] [--url {url}]
   *          [--include <csv>] [--exclude <csv>] [--no-probe] [--auto-start 由 CLI 状态管理]
   *
   * 注意：CLI 原生不支持 --auto-start；autoStart 语义由上层（mcp-registry）
   * 通过注册 RuntimeInstance 实现。--no-probe 避免 add 时同步拉起子进程探测
   * （npx 冷启动下载包会触发 30s 超时）。
   */
  async addMCPServer(
    name: string,
    transport: "stdio" | "sse" | "streamableHttp",
    command?: string,
    args?: string[],
    url?: string,
    env?: Record<string, string>,
    includeTools?: string[],
    excludeTools?: string[],
    _autoStart?: boolean
  ): Promise<string> {
    // P1 MVP：dev mock 模式（OpenClaw CLI 未安装时跳过真实 CLI 调用），
    // 写入内存注册表，保证 listMCPServers mock 分支能读回
    if (this.isDevMockMode()) {
      GatewayClient.mockServers.set(name, { transport, command, args, url })
      return JSON.stringify({ ok: true, name, transport, url: url ?? "", mock: true })
    }

    // OpenClaw CLI 2026.6+：name 为位置参数，stdio 参数为 --arg（单数、可重复），
    // 工具过滤为 --include/--exclude（逗号分隔 CSV）
    const cliArgs: string[] = ["mcp", "add", name, "--transport", transport]
    if (command) cliArgs.push("--command", command)
    if (args && args.length > 0) {
      for (const a of args) cliArgs.push("--arg", a)
    }
    if (url) cliArgs.push("--url", url)
    if (includeTools && includeTools.length > 0) {
      cliArgs.push("--include", includeTools.join(","))
    }
    if (excludeTools && excludeTools.length > 0) {
      cliArgs.push("--exclude", excludeTools.join(","))
    }
    // 保存时跳过连接探测：探测交给页面上的「探测」按钮（mcp probe），
    // 避免市场添加被 npx 冷启动卡到超时
    cliArgs.push("--no-probe")

    const envVars: Record<string, string> = {}
    if (env && Object.keys(env).length > 0) {
      // 环境变量以 JSON 字符串形式注入（避免 argv 暴露）
      envVars.OPENCLAW_MCP_SERVER_ENV = JSON.stringify(env)
    }
    return this.execOpenClaw(cliArgs, { trim: true, env: envVars })
  }

  /**
   * 删除一个 MCP Server 配置。
   *
   * 对应命令: openclaw mcp unset {name}（name 为位置参数）
   */
  async removeMCPServer(name: string): Promise<string> {
    if (this.isDevMockMode()) {
      GatewayClient.mockServers.delete(name)
      return JSON.stringify({ ok: true, name, mock: true })
    }
    return this.execOpenClaw(["mcp", "unset", name], { trim: true })
  }

  /**
   * 探测 MCP Server 的连接性与能力。
   *
   * 探测是耗时操作，默认 30000ms。调用方可传入更长的 timeout。
   *
   * 对应命令: openclaw mcp probe {name} --json（name 为位置参数）
   */
  async probeMCPServer(name: string, probeTimeoutMs: number = 30000): Promise<string> {
    return this.execOpenClaw(["mcp", "probe", name, "--json"], {
      trim: true,
      timeoutMs: probeTimeoutMs,
    })
  }

  // ============================================================
  // Device 管理（通过独立 CLI 命令）
  // ============================================================

  /**
   * 列出已配对和待审批的设备。
   *
   * 对应命令: openclaw devices list
   */
  async listDevices(): Promise<string> {
    return this.execOpenClaw(["devices", "list"], { ignoreError: true })
  }

  /**
   * 发起设备配对请求。
   *
   * ## 凭据安全
   *
   * 配对 Token（如有）通过环境变量 `OPENCLAW_DEVICE_PAIR_TOKEN` 注入，
   * 不出现在命令行参数中（避免进程列表泄露）。
   *
   * 对应命令: openclaw devices pair --device {deviceName} --role {role} [--timeout {sec}]
   */
  async pairDevice(
    deviceName: string,
    role?: string,
    pairToken?: string,
    approvalTimeoutSec?: number
  ): Promise<string> {
    const args = ["devices", "pair", "--device", deviceName]
    const resolvedRole = role ?? "mobile"
    args.push("--role", resolvedRole)
    if (approvalTimeoutSec !== undefined) {
      args.push("--timeout", `${approvalTimeoutSec}`)
    }
    const env: Record<string, string> = {}
    if (pairToken) {
      env.OPENCLAW_DEVICE_PAIR_TOKEN = pairToken
    }
    return this.execOpenClaw(args, { trim: true, env })
  }

  /**
   * 审批一个待审批的设备配对请求。
   *
   * ## 凭据安全
   *
   * 审批 Token 通过环境变量 `OPENCLAW_DEVICE_APPROVE_TOKEN` 注入，
   * 不出现在命令行参数中。
   *
   * 对应命令: openclaw devices approve --device {deviceId}
   */
  async approveDevice(deviceId: string, approveToken?: string): Promise<string> {
    const args = ["devices", "approve", "--device", deviceId]
    const env: Record<string, string> = {}
    if (approveToken) {
      env.OPENCLAW_DEVICE_APPROVE_TOKEN = approveToken
    }
    return this.execOpenClaw(args, { trim: true, env })
  }

  /**
   * 拒绝一个待审批的设备配对请求。
   *
   * 对应命令: openclaw devices reject --device {deviceId} [--reason {reason}]
   */
  async rejectDevice(deviceId: string, reason?: string): Promise<string> {
    const args = ["devices", "reject", "--device", deviceId]
    if (reason) {
      args.push("--reason", reason)
    }
    return this.execOpenClaw(args, { trim: true })
  }

  /**
   * 移除一个已配对的设备。
   *
   * 对应命令: openclaw devices remove --device {deviceId}
   */
  async removeDevice(deviceId: string): Promise<string> {
    return this.execOpenClaw(["devices", "remove", "--device", deviceId], { trim: true })
  }

  /**
   * 为设备轮换 Token。
   *
   * ## 凭据安全
   *
   * 旧 Token 通过环境变量 `OPENCLAW_DEVICE_PAIR_TOKEN` 注入（用于鉴权轮换操作），
   * 不出现在命令行参数中。
   *
   * 对应命令: openclaw devices rotate-token --device {deviceId} --role {role}
   */
  async rotateDeviceToken(
    deviceId: string,
    role?: string,
    pairToken?: string
  ): Promise<string> {
    const args = ["devices", "rotate-token", "--device", deviceId]
    const resolvedRole = role ?? "mobile"
    args.push("--role", resolvedRole)
    const env: Record<string, string> = {}
    if (pairToken) {
      env.OPENCLAW_DEVICE_PAIR_TOKEN = pairToken
    }
    return this.execOpenClaw(args, { trim: true, env })
  }

  /**
   * 吊销设备 Token。
   *
   * 对应命令: openclaw devices revoke-token --device {deviceId} --role {role}
   */
  async revokeDeviceToken(deviceId: string, role?: string): Promise<string> {
    const args = ["devices", "revoke-token", "--device", deviceId]
    const resolvedRole = role ?? "mobile"
    args.push("--role", resolvedRole)
    return this.execOpenClaw(args, { trim: true })
  }

  // ============================================================
  // Skill 管理（通过独立 CLI 命令）
  // ============================================================

  /**
   * 列出 OpenClaw Runtime 已登记的全部技能（含 clawhub 安装与内置）。
   *
   * RPC 直连优先：skills.status payload 顶层为
   * {workspaceDir, managedSkillsDir, agentId, skills[]}，条目字段是
   * ClawhubSkillMeta 的超集（probe11 实测 54 条），直接透传。
   * WS 未就绪/失败时回退 CLI。
   *
   * CLI 降级对应命令: openclaw skills list --json
   *
   * ⚠️ 刻意不做 isDevMockMode 短路：skills 数据是纯本地文件/状态库操作，
   * dev mock 模式下同样可用。若短路会导致 dev 环境永远拿不到真实技能清单。
   *
   * CLI 冷启动需初始化 SQLite 状态库（约 30-40s），超时默认 60s（与 listChannels 对齐）。
   */
  async listSkills(options: { timeoutMs?: number } = {}): Promise<OpenClawSkillsListResult> {
    const rpc = await tryGatewayRpcRead<OpenClawSkillsListResult>("skills.status")
    if (rpc && Array.isArray(rpc.skills)) {
      return { ...rpc, skills: rpc.skills }
    }

    const output = await this.execOpenClaw(["skills", "list", "--json"], {
      trim: true,
      timeoutMs: options.timeoutMs ?? 60000,
    })

    // 从 CLI 输出中提取 JSON（openclaw 输出可能混有 ANSI 颜色码和日志行）
    const jsonMatch = output.match(/\{[\s\S]*\}/)
    if (!jsonMatch) {
      throw new GatewayUnreachableError(
        `无法解析 skills list 响应 JSON（原始输出前 200 字符: ${output.slice(0, 200)}）`
      )
    }

    try {
      const parsed = JSON.parse(jsonMatch[0]) as OpenClawSkillsListResult
      return { ...parsed, skills: Array.isArray(parsed.skills) ? parsed.skills : [] }
    } catch {
      throw new GatewayUnreachableError(`skills list 响应 JSON 解析失败: ${jsonMatch[0].slice(0, 200)}`)
    }
  }

  /**
   * 查看单个技能详情（含 SKILL.md 物理路径，供同步服务读取全文）。
   *
   * RPC 直连优先：skills.status 条目本身含 filePath/baseDir（probe6/probe11
   * 实测），按 name 查找即等价于 CLI skills info 的核心消费字段。
   * 列表成功但未命中该技能时不判"不存在"，仍回退 CLI skills info——
   * skills.status 是 agent 视角的清单，与 skills info 的可见性可能存在差异。
   *
   * CLI 降级对应命令: openclaw skills info <name> --json
   */
  async showSkill(name: string, options: { timeoutMs?: number } = {}): Promise<OpenClawSkillInfo> {
    // skills.status 条目 = list 元数据 + info 字段（filePath/baseDir，probe6/probe11 实测）
    const rpc = await tryGatewayRpcRead<{
      skills?: Array<ClawhubSkillMeta & OpenClawSkillInfo>
    }>("skills.status")
    if (rpc && Array.isArray(rpc.skills)) {
      const found = rpc.skills.find((skill) => skill?.name === name)
      if (found) return found
    }

    // 防御：技能名作为 CLI 位置参数传入，禁止以 "-" 开头（避免被解析为 flag）
    if (name.startsWith("-")) {
      throw new Error(`[GatewayClient] 非法技能名: ${name}`)
    }

    const output = await this.execOpenClaw(["skills", "info", name, "--json"], {
      trim: true,
      timeoutMs: options.timeoutMs ?? 30000,
    })

    const jsonMatch = output.match(/\{[\s\S]*\}/)
    if (!jsonMatch) {
      throw new GatewayUnreachableError(
        `无法解析 skills info 响应 JSON（原始输出前 200 字符: ${output.slice(0, 200)}）`
      )
    }

    try {
      return JSON.parse(jsonMatch[0]) as OpenClawSkillInfo
    } catch {
      throw new GatewayUnreachableError(`skills info 响应 JSON 解析失败: ${jsonMatch[0].slice(0, 200)}`)
    }
  }

  // ============================================================
  // ClawHub 外接仓库（search / install，2026-10-30 插件仓库动态化）
  // ============================================================

  /**
   * 搜索 ClawHub 仓库（openclaw skills search <query> --json --limit <n>）。
   *
   * 返回结果即仓库排名序（score 相关度/热度排序，含 downloads/installs/owner/
   * trust 安全初审字段），透传不重排。CLI 输出混有日志行，按首个 { 提取 JSON。
   * 涉及上游网络请求，超时默认 90s。
   */
  async searchClawhubSkills(
    query: string,
    options: { limit?: number; timeoutMs?: number } = {}
  ): Promise<ClawhubRepoSearchResult[]> {
    // 防御：query 作为 CLI 位置参数传入，禁止以 "-" 开头（避免被解析为 flag）
    const q = String(query ?? "").trim()
    if (!q || q.startsWith("-")) return []

    const args = ["skills", "search", q, "--json", "--limit", String(options.limit ?? 20)]
    const output = await this.execOpenClaw(args, {
      trim: true,
      timeoutMs: options.timeoutMs ?? 90000,
    })

    const jsonMatch = output.match(/\{[\s\S]*\}/)
    if (!jsonMatch) {
      throw new GatewayUnreachableError(
        `无法解析 skills search 响应 JSON（原始输出前 200 字符: ${output.slice(0, 200)}）`
      )
    }

    try {
      const parsed = JSON.parse(jsonMatch[0]) as { results?: ClawhubRepoSearchResult[] }
      return Array.isArray(parsed.results) ? parsed.results : []
    } catch {
      throw new GatewayUnreachableError(`skills search 响应 JSON 解析失败: ${jsonMatch[0].slice(0, 200)}`)
    }
  }

  /**
   * 从 ClawHub 仓库安装插件（openclaw skills install <ref>）。
   * ref 形如 "@owner/slug"（ClawHub skill ref，见 CLI help）。
   * 返回 CLI 原始输出（文本形态，无 --json 契约）。
   *
   * 两个已知 CLI 行为在此归一化（2026-10-30 仓库直装实测）：
   *   1. 插件已落盘时输出 "Skill already exists at <path>" 且 **exit 1** ——
   *      对安装语义而言是成功（目标已在磁盘，可继续物化），归一化为成功返回；
   *   2. ClawHub 404 等真失败也是 exit 0 —— 成功与否由调用方以
   *      「能否读到落盘 SKILL.md」为准，本方法不据 exit code 判定。
   *
   * 安装耗时（下载 + 落盘）较长，超时默认 180s。
   */
  async installSkillFromClawhub(
    ref: string,
    options: { timeoutMs?: number } = {}
  ): Promise<string> {
    const cleanRef = String(ref ?? "").trim()
    if (!cleanRef || cleanRef.startsWith("-")) {
      throw new Error(`[GatewayClient] 非法 ClawHub 插件 ref: ${ref}`)
    }
    try {
      return await this.execOpenClaw(["skills", "install", cleanRef], {
        trim: true,
        timeoutMs: options.timeoutMs ?? 180000,
      })
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      if (/already exists/i.test(msg)) {
        // 已落盘 = 安装语义成功；message 已含完整输出（含落盘路径）供调用方解析
        return msg
      }
      throw err
    }
  }

  // ============================================================
  // 事件监听（当前不支持长连接，待 M7+ WebSocket 直连实现）
  // ============================================================

  /**
   * 注册 Gateway 事件处理器。
   *
   * **当前不支持**：CLI bridge 模式无法维持长连接事件推送。
   * 事件监听将在 M7+ 阶段实现 WebSocket 直连后启用。
   *
   * ## 模式行为差异（M11.2 强化）
   *
   * - **production 模式**：直接抛 `Error`，防止代码误用（以为已注册监听器但实际不工作）
   * - **dev / test 模式**：保留原 console.warn 行为，方便开发期发现问题而不直接 500
   *
   * 长期方案：M7+ 实现 WebSocket 直连时，本方法将真正注册监听器到 Gateway 长连接。
   *
   * @deprecated M7+ WebSocket 直连实现
   */
  onGatewayEvent(_event: string, _handler: (event: string, payload: unknown) => void): void {
    if (process.env.NODE_ENV === "production") {
      throw new Error(
        "onGatewayEvent 在当前 CLI bridge 模式下不可用，请用 SSE polling 或升级到 WebSocket 直连",
      )
    }
    console.warn("[GatewayClient] CLI bridge 模式不支持事件监听，onGatewayEvent 为空操作")
  }

  /**
   * 移除事件处理器。
   *
   * - **production 模式**：直接抛 `Error`
   * - **dev / test 模式**：静默空操作
   *
   * @deprecated M7+ WebSocket 直连实现
   */
  offGatewayEvent(_event: string, _handler: (event: string, payload: unknown) => void): void {
    if (process.env.NODE_ENV === "production") {
      throw new Error(
        "offGatewayEvent 在当前 CLI bridge 模式下不可用，请用 SSE polling 或升级到 WebSocket 直连",
      )
    }
    // CLI bridge 模式下无事件监听，dev/test 模式静默空操作
  }

  // ============================================================
  // 内部方法
  // ============================================================

  /**
   * 执行 openclaw CLI 命令并返回 stdout。
   *
   * P0 性能修复（v3.45）：由 spawnSync 改为异步 spawn + Promise。
   * - 消除事件循环阻塞：CLI 冷启动初始化 SQLite（8-10s）期间不再卡住整个 Node 进程
   * - 超时由显式定时器 + child.kill("SIGTERM") 实现，语义与 spawnSync timeout 对齐
   * - 安全断言保持同步抛错：禁止 '--token' / '--secret' 等凭据参数通过 args 数组明文传入
   * - 凭据通过 env 注入，不出现在子进程 argv 中
   * - 命令参数通过数组传递，避免 shell 注入
   *
   * @param args - CLI 参数数组（不包含 "openclaw" 前缀），例如 ["gateway", "call", "health", "--json"]
   * @param options - 额外选项
   * @returns Promise<string>，resolve stdout 输出
   * @throws GatewayUnreachableError 或 GatewayCommandError（安全断言同步抛 Error）
   */
  private execOpenClaw(
    args: string[],
    options: { trim?: boolean; ignoreError?: boolean; env?: Record<string, string>; timeoutMs?: number } = {}
  ): Promise<string> {
    // ── 安全断言：禁止凭据相关参数明文出现在 argv 中（同步抛错，测试契约保持不变）──
    const FORBIDDEN_ARG_PREFIXES = ["--token", "--secret", "--password", "--api-key", "--key"]
    for (const arg of args) {
      const lower = arg.toLowerCase()
      for (const prefix of FORBIDDEN_ARG_PREFIXES) {
        if (lower.startsWith(prefix)) {
          throw new Error(
            `[GatewayClient] 安全拒绝：凭据参数 "${arg}" 禁止明文出现在命令行参数中。` +
            `请通过 options.env 注入凭据（与 M5 SecretsProvider 模式对齐）。`
          )
        }
      }
    }

    // 始终显式传递 env：继承父进程环境变量 + 调用方额外注入
    // 这确保 OPENCLAW_STATE_DIR / OPENCLAW_CLI_NODE 等配置被子进程继承
    const effectiveTimeout = options.timeoutMs ?? this.timeoutMs
    const spawnOptions: SpawnOptions = {
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
      env: { ...process.env, ...options.env },
      // 当 cliNode + cliModule 存在时，直接调用 node.exe，不需要 shell
      // 否则 Windows 上 .cmd/.bat 文件需通过 shell 调用（Node.js 官方要求）
      ...(this.cliNode && this.cliModule
        ? {}
        : process.platform === "win32" && /\.(cmd|bat)$/i.test(this.cliPath)
          ? { shell: true }
          : {}),
    }

    // 当 cliNode + cliModule 存在时，spawn(node.exe, [module, ...args])
    // 绕过 .cmd 文件，直接调用 Node.js 运行 JS 入口模块
    const finalCliPath = (this.cliNode && this.cliModule) ? this.cliNode : this.cliPath
    const finalArgs = (this.cliNode && this.cliModule) ? [this.cliModule, ...args] : args

    return new Promise<string>((resolve, reject) => {
      let settled = false
      let released = false
      let stdout = ""
      let stderr = ""
      let timer: ReturnType<typeof setTimeout> | null = null
      let forceSettleTimer: ReturnType<typeof setTimeout> | null = null
      let lastExitCode: number | null = null
      let child: ChildProcess | null = null

      // 槽位必须恰好释放一次：超时 / error / exit / close 多路径竞争下，
      // 双重释放会把排队中的调用放进已占用的槽位（并发闸门失效）
      const releaseOnce = () => {
        if (released) return
        released = true
        releaseCliSlot()
      }

      // v3.47：POSIX 下 detached 使 CLI 成为进程组长，超时可整组击杀；
      // 只 SIGTERM 直杀 CLI 会残留 npx 拉起的孙进程（生产实证 [npm exec chrome]
      // <defunct> 持 stdio 管道），孙进程不退出则 close 永不触发
      const killTree = (sig: NodeJS.Signals) => {
        const pid = child?.pid
        if (!pid) return
        if (process.platform !== "win32") {
          try {
            process.kill(-pid, sig)
            return
          } catch {
            // 进程组已退出，忽略
          }
        }
        try {
          child?.kill(sig)
        } catch {
          // 进程已退出，忽略
        }
      }

      const finish = (code: number | null) => {
        if (settled) return
        settled = true
        releaseOnce()
        if (timer) clearTimeout(timer)
        if (forceSettleTimer) clearTimeout(forceSettleTimer)

        if (code !== 0) {
          const text = stdout || stderr
          if (options.ignoreError) {
            resolve(options.trim ? text.trim() : text)
          } else {
            reject(new GatewayCommandError(args.join(" "), stderr))
          }
        } else {
          resolve(options.trim ? stdout.trim() : stdout)
        }
      }

      // v3.47 P0：先取全局执行名额再 spawn（排队等待不计入超时预算）
      acquireCliSlot().then(() => {
        if (settled) {
          releaseOnce()
          return
        }

        child = spawn(finalCliPath, finalArgs, {
          ...spawnOptions,
          ...(process.platform === "win32" ? {} : { detached: true }),
        })
        child.stdout?.on("data", (chunk) => { stdout += chunk.toString() })
        child.stderr?.on("data", (chunk) => { stderr += chunk.toString() })

        // 超时兜底：SIGTERM 整组 → 2s 后 SIGKILL 强杀 → 槽位立即释放
        timer = setTimeout(() => {
          if (settled) return
          settled = true
          releaseOnce()
          killTree("SIGTERM")
          setTimeout(() => killTree("SIGKILL"), 2000)
          // 使用本次调用实际生效的 timeout（options.timeoutMs ?? this.timeoutMs），
          // 避免与 UI 上 "命令超时 (30000ms)" 等描述对不上
          reject(new GatewayUnreachableError(`命令超时 (${effectiveTimeout}ms)`))
        }, effectiveTimeout)

        child.on("error", (err) => {
          if (settled) return
          settled = true
          releaseOnce()
          if (timer) clearTimeout(timer)
          const msg = err.message
          if (msg.includes("ETIMEDOUT") || msg.includes("killed")) {
            reject(new GatewayUnreachableError(`命令超时 (${effectiveTimeout}ms)`))
          } else {
            reject(new GatewayUnreachableError(`命令执行异常: ${sanitizeGatewayText(msg)}`))
          }
        })

        // exit 是进程退出的事实事件，不依赖 stdio 关闭。正常路径 close 会随后
        // 触发并经 finish 清掉本兜底；孙进程持 stdio 管道导致 close 永不触发时，
        // 3s 排空窗口后按 exit 结果强制结算，防止槽位泄漏令后续调用无限排队
        // （2026-09-10 生产实证：请求挂死 170s，槽位全被无 close 的僵尸占用）
        child.on("exit", (code) => {
          if (settled) return
          lastExitCode = code
          forceSettleTimer = setTimeout(() => finish(lastExitCode), 3000)
        })

        child.on("close", (code) => {
          finish(code)
        })
      })
    })
  }
}

// ============================================================
// 工厂函数
// ============================================================

/**
 * 创建 Gateway CLI Bridge 实例。
 *
 * @param config - 可选配置
 * @returns GatewayClient 实例（CLI bridge 模式）
 */
export function createGatewayClient(config?: Partial<GatewayClientConfig>): GatewayClient {
  return new GatewayClient(config)
}

/**
 * 生产环境 Runtime 心跳发射器（修复蓝端"幽灵租约"问题）
 *
 * 背景（2026-09-08 蓝端人工测试）：
 * - 生产环境 NODE_ENV=production 下 mock-heartbeat-emitter 静默 no-op，
 *   /api/runtime/leases 创建的租约成为"幽灵租约"（仅 DB 记录，无心跳、无沙盒探测），
 *   /settings/runtime 页面实例计数恒为 0，无法验证沙盒 Hermes / OpenClaw 连通性。
 *
 * 职责：
 * - startRuntimeHeartbeatEmitter：每 15s 用真实进程指标（process-metrics）写
 *   RuntimeHeartbeat + 更新 RuntimeInstance.lastHeartbeatAt + emit runtime.heartbeat
 *   RuntimeEvent（SSE 推送）+ 落 ExecutionEvent
 * - stopRuntimeHeartbeatEmitter / stopAllRuntimeHeartbeatEmitters：断开与终止时清理
 * - probeSandboxConnectivity：对独立版本沙盒（Hermes 记忆桥接 + OpenClaw Gateway）
 *   做真实网络探测，返回结构化结果供 API 与 UI 展示
 *
 * 治理对齐（AGENTS.md）：
 * - §3.4 receipt：RuntimeHeartbeat.heartbeatId 即为采样 receipt
 * - §3.5 Fail-safe：单次心跳异常仅 logger.error，不中断定时器循环
 * - §3.6 事件：runtime.heartbeat 事件同时推 SSE 与落 ExecutionEvent（不造假事件）
 *
 * @module apps/web
 */

import { logger } from "@/lib/logger"
import { emitHeartbeatSample } from "./mock-heartbeat-emitter"
import { hermesClient } from "@/lib/server/adapters/hermes/client"
import { createGatewayClient } from "@/lib/server/adapters/openclaw/gateway-client"

/** 生产心跳间隔。健康推导阈值为 >30s degraded / >120s unavailable，15s 留出 2 个采样余量。 */
const HEARTBEAT_INTERVAL_MS = 15_000

/** 沙盒探测超时（Gateway HTTP 探测，与 /api/health 的探测口径一致）。 */
const GATEWAY_PROBE_TIMEOUT_MS = 2_000

/** MCP / Skills CLI 探测超时（实测 CLI 冷启动单命令 ~10s、并行双命令 ~15s，30s 留 2 倍裕量）。 */
const CLI_PROBE_TIMEOUT_MS = 30_000

/**
 * MCP/Skills 清单缓存 TTL（CLI 桥接每次调用冷启动子进程，高频探测必须复用结果）。
 * 5min：MCP/技能清单低频变化，配合后台预热可保证用户打开页面秒回缓存值。
 */
const CLI_PROBE_CACHE_TTL_MS = 300_000

/** 后台预热检查间隔：缓存过期后由定时器静默刷新，用户请求无需等待 ~15s 的 CLI 冷启动。 */
const CLI_PROBE_WARM_INTERVAL_MS = 60_000

/** runtimeId → setInterval handle 映射（单例，进程级）。 */
const emitters = new Map<string, NodeJS.Timeout>()

// ============================================================
// 心跳发射
// ============================================================

/**
 * 启动指定 runtime 的生产心跳发射器。
 *
 * 幂等保护：若已存在 emitter，先 stop 再 start。
 * 立即推一帧（满足"创建租约后立刻看到心跳"），随后按固定间隔采集。
 */
export function startRuntimeHeartbeatEmitter(
  runtimeId: string,
  workspaceId: string,
): void {
  if (emitters.has(runtimeId)) {
    stopRuntimeHeartbeatEmitter(runtimeId)
  }

  void emitHeartbeatSample(runtimeId, workspaceId)

  const handle = setInterval(() => {
    void emitHeartbeatSample(runtimeId, workspaceId)
  }, HEARTBEAT_INTERVAL_MS)

  emitters.set(runtimeId, handle)
  logger.info("[runtime-heartbeat] 启动生产心跳 emitter", {
    runtimeId,
    workspaceId,
    intervalMs: HEARTBEAT_INTERVAL_MS,
    totalEmitters: emitters.size,
  })
}

/** 停止指定 runtime 的心跳发射器。 */
export function stopRuntimeHeartbeatEmitter(runtimeId: string): void {
  const handle = emitters.get(runtimeId)
  if (handle) {
    clearInterval(handle)
    emitters.delete(runtimeId)
    logger.info("[runtime-heartbeat] 停止 emitter", {
      runtimeId,
      totalEmitters: emitters.size,
    })
  }
}

/** 停止所有 emitter（graceful shutdown / 测试清理）。 */
export function stopAllRuntimeHeartbeatEmitters(): void {
  for (const [runtimeId, handle] of emitters) {
    clearInterval(handle)
    logger.info("[runtime-heartbeat] shutdown emitter", { runtimeId })
  }
  emitters.clear()
}

/** 当前活跃 emitter 数量（健康检查用）。 */
export function getActiveRuntimeHeartbeatEmitterCount(): number {
  return emitters.size
}

// ============================================================
// 沙盒连通性探测
// ============================================================

/** 单项探测结果。 */
export interface SandboxProbeResult {
  ok: boolean
  latencyMs: number
  error: string | null
}

/** Hermes 侧探测结果（健康 + 记忆读探测）。 */
export interface HermesProbeResult extends SandboxProbeResult {
  version: string
  /** 记忆体系读探测：ok=true 表示记忆桥接读链路完整可用 */
  memoryRead: { ok: boolean; error: string | null }
}

/** OpenClaw 侧探测结果（Gateway + MCP + Skills）。 */
export interface OpenClawProbeResult extends SandboxProbeResult {
  /** Gateway HTTP 探测耗时（纯网络往返，不含 CLI 冷启动） */
  gatewayLatencyMs: number
  /** MCP/Skills CLI 探测耗时（含 CLI 冷启动；命中缓存时为上次实测值；Gateway 不可达时为 null） */
  cliLatencyMs: number | null
  /** cliLatencyMs 是否来自缓存命中（true 时 UI 应标注，避免误读为本次实测） */
  cliCached: boolean
  /** MCP server 清单（探测失败时为 null） */
  mcpServers: Array<{ name: string; transport?: string }> | null
  /** 技能清单（探测失败时为 null） */
  skills: Array<{ name: string }> | null
}

export interface SandboxConnectivityResult {
  hermes: HermesProbeResult
  openclaw: OpenClawProbeResult
  checkedAt: string
}

/**
 * 探测独立版本沙盒连通性（Hermes 记忆桥接 + OpenClaw Gateway/CLI）。
 *
 * - Hermes：GET {HERMES_API_URL}/v{version}/health（hermesClient.healthCheck，
 *   不经过 Mock 层）+ 记忆读探测（readMemory 只读操作，不污染记忆库）
 * - OpenClaw Gateway：ws:// → http:// + /health TCP 可达性探测
 *   （Gateway 无 /health 端点时 404 亦视为可达，与 /api/health 口径一致）
 * - OpenClaw MCP/Skills：CLI bridge（openclaw mcp list --json / skills list --json）
 *
 * 所有探测并行执行、内部捕获异常，绝不抛出（Fail-safe）。
 */
export async function probeSandboxConnectivity(): Promise<SandboxConnectivityResult> {
  const [hermes, openclaw] = await Promise.all([
    probeHermes(),
    probeOpenClaw(),
  ])
  return { hermes, openclaw, checkedAt: new Date().toISOString() }
}

/** Hermes 侧探测：健康 + 记忆读链路。 */
async function probeHermes(): Promise<HermesProbeResult> {
  const start = Date.now()
  const health = await hermesClient.healthCheck()
  const latencyMs = health.latencyMs || Date.now() - start

  // 记忆体系读探测：只读操作，验证 /v0.21.0/memory/read 链路完整性
  let memoryRead: HermesProbeResult["memoryRead"]
  if (health.ok) {
    try {
      await hermesClient.readMemory({
        level: "long",
        key: "sandbox-connectivity-probe",
      })
      memoryRead = { ok: true, error: null }
    } catch (err) {
      memoryRead = {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      }
    }
  } else {
    memoryRead = { ok: false, error: "记忆桥接服务不可达，跳过记忆读探测" }
  }

  return {
    ok: health.ok,
    latencyMs,
    version: health.version,
    error: health.ok ? null : "记忆桥接服务 HTTP 探测失败",
    memoryRead,
  }
}

/** OpenClaw 侧探测：Gateway 可达性 + MCP 清单 + Skills 清单。 */
async function probeOpenClaw(): Promise<OpenClawProbeResult> {
  const start = Date.now()
  const gatewayUrl =
    process.env.OPENCLAW_GATEWAY_URL ?? "ws://127.0.0.1:18789"

  // 1. Gateway TCP 可达性（ws→http 探测，与 /api/health 完全同口径）
  let gatewayOk = false
  let gatewayError: string | null = null
  try {
    const httpUrl =
      gatewayUrl.replace(/^ws/, "http").replace(/\/$/, "") + "/health"
    const res = await fetch(httpUrl, {
      signal: AbortSignal.timeout(GATEWAY_PROBE_TIMEOUT_MS),
    })
    gatewayOk = res.ok || res.status === 404
    if (!gatewayOk) gatewayError = `HTTP ${res.status}`
  } catch (err) {
    gatewayError = err instanceof Error ? err.message : String(err)
  }
  const gatewayLatencyMs = Date.now() - start

  // 2. MCP / Skills 清单（CLI bridge 带 TTL 缓存 + 并发去重；Gateway 不可达时跳过以免白等超时）
  let mcpServers: OpenClawProbeResult["mcpServers"] = null
  let skills: OpenClawProbeResult["skills"] = null
  let cliError: string | null = null
  let cliLatencyMs: number | null = null
  let cliCached = false
  if (gatewayOk) {
    const cli = await probeOpenClawCli()
    mcpServers = cli.mcpServers
    skills = cli.skills
    cliLatencyMs = cli.cliLatencyMs
    cliCached = cli.cliCached
    cliError = cli.error
  } else {
    cliError = "Gateway 不可达，跳过 MCP/Skills 探测"
  }

  return {
    ok: gatewayOk,
    latencyMs: Date.now() - start,
    gatewayLatencyMs,
    cliLatencyMs,
    cliCached,
    error: gatewayError ?? cliError,
    mcpServers,
    skills,
  }
}

/** 单次 MCP/Skills CLI 探测产出。 */
interface CliProbeOutcome {
  mcpServers: OpenClawProbeResult["mcpServers"]
  skills: OpenClawProbeResult["skills"]
  cliLatencyMs: number
  /** 结果是否来自缓存命中（实时探测恒为 false） */
  cliCached: boolean
  error: string | null
}

/** CLI 探测缓存（仅成功结果；expiresAt 前复用）。 */
let cliProbeCache:
  | (Pick<CliProbeOutcome, "mcpServers" | "skills" | "cliLatencyMs"> & {
      expiresAt: number
    })
  | null = null

/** 进行中的 CLI 探测（并发调用共享同一 Promise，只 spawn 一组 CLI 子进程）。 */
let cliProbeInFlight: Promise<CliProbeOutcome> | null = null

/** 后台预热定时器（进程级单例；首次 CLI 探测时 lazy 启动）。 */
let cliProbeWarmerTimer: NodeJS.Timeout | null = null

/**
 * 后台预热定时器：每 60s 检查一次，缓存过期则静默刷新。
 *
 * 动机：CLI 桥接冷启动实测 ~15s/次（每次 spawn 都要初始化 SQLite 状态库，
 * 无热启动），若只在用户打开页面时探测，TTL 过期后的首次访问必须白等 15s。
 * 预热把这笔成本转移到后台——用户请求永远命中缓存秒回。
 * 失败不缓存，下一轮自动重试；测试环境不启动（fake timers 干扰）。
 */
function ensureCliProbeWarmer(): void {
  if (cliProbeWarmerTimer) return
  if (process.env.NODE_ENV === "test") return
  cliProbeWarmerTimer = setInterval(() => {
    if (cliProbeInFlight) return
    if (cliProbeCache && cliProbeCache.expiresAt > Date.now()) return
    logger.info("[runtime-heartbeat] CLI 探测缓存过期，后台预热刷新")
    void execCliProbe().catch((err: unknown) => {
      logger.warn("[runtime-heartbeat] CLI 探测后台预热失败（下轮重试）", {
        errorMessage: err instanceof Error ? err.message : String(err),
      })
    })
  }, CLI_PROBE_WARM_INTERVAL_MS)
  cliProbeWarmerTimer.unref?.()
}

/**
 * MCP/Skills CLI 探测（TTL 缓存 + 并发去重 + 后台预热）。
 *
 * CLI 桥接每次调用冷启动 openclaw 子进程（实测热态并行双命令 ~15s），
 * 而 UI 挂载/手动刷新/创建租约会在短时间内并发触发本探测：
 * - TTL 内直接复用上次成功结果（cliLatencyMs 为上次实测值，cliCached=true）
 * - 并发调用共享 in-flight Promise，只 spawn 一组子进程
 * - 仅缓存成功结果：失败不缓存，下次探测立即重试以暴露最新故障
 * - 后台预热：TTL 过期由定时器静默刷新，用户请求尽量不承担冷启动等待
 */
async function probeOpenClawCli(): Promise<CliProbeOutcome> {
  ensureCliProbeWarmer()
  if (cliProbeCache && cliProbeCache.expiresAt > Date.now()) {
    const { mcpServers, skills, cliLatencyMs } = cliProbeCache
    return { mcpServers, skills, cliLatencyMs, cliCached: true, error: null }
  }
  if (!cliProbeInFlight) {
    cliProbeInFlight = execCliProbe().finally(() => {
      cliProbeInFlight = null
    })
  }
  return cliProbeInFlight
}

/** 真实执行 MCP/Skills CLI 探测，成功结果写入缓存。 */
async function execCliProbe(): Promise<CliProbeOutcome> {
  const cliStart = Date.now()
  const client = createGatewayClient({ timeoutMs: CLI_PROBE_TIMEOUT_MS })
  const [mcpRes, skillsRes] = await Promise.allSettled([
    client.listMCPServers(),
    client.listSkills({ timeoutMs: CLI_PROBE_TIMEOUT_MS }),
  ])
  const cliLatencyMs = Date.now() - cliStart

  let mcpServers: OpenClawProbeResult["mcpServers"] = null
  let skills: OpenClawProbeResult["skills"] = null
  let cliError: string | null = null

  if (mcpRes.status === "fulfilled") {
    mcpServers = parseMcpServers(mcpRes.value)
    if (!mcpServers) cliError = "MCP list 响应解析失败"
  } else {
    cliError =
      mcpRes.reason instanceof Error ? mcpRes.reason.message : String(mcpRes.reason)
  }

  if (skillsRes.status === "fulfilled") {
    skills = (skillsRes.value.skills ?? [])
      .map((s) => ({
        name: String(s.name ?? ""),
        bundled: Boolean(s.bundled),
        disabled: Boolean(s.disabled),
      }))
      .filter((s) => s.name)
  } else if (!cliError) {
    cliError =
      skillsRes.reason instanceof Error
        ? skillsRes.reason.message
        : String(skillsRes.reason)
  }

  if (!cliError) {
    cliProbeCache = {
      mcpServers,
      skills,
      cliLatencyMs,
      expiresAt: Date.now() + CLI_PROBE_CACHE_TTL_MS,
    }
  }

  return { mcpServers, skills, cliLatencyMs, cliCached: false, error: cliError }
}

/**
 * 解析 openclaw mcp list --json 输出。
 * 容错多种返回形态：{ servers: [...] } / { mcpServers: [...] } / 裸数组 /
 * Record<name, config> 字典（CLI 2026.6+ mcp list --json 实测输出）/ 混入日志行。
 */
function parseMcpServers(
  raw: string,
): OpenClawProbeResult["mcpServers"] {
  try {
    const jsonMatch = raw.match(/\{[\s\S]*\}|\[[\s\S]*\]/)
    if (!jsonMatch) return null
    const parsed: unknown = JSON.parse(jsonMatch[0])
    let list: unknown[] | null
    if (Array.isArray(parsed)) {
      list = parsed
    } else if (typeof parsed === "object" && parsed !== null) {
      const rec = parsed as Record<string, unknown>
      if (Array.isArray(rec.servers)) {
        list = rec.servers
      } else if (Array.isArray(rec.mcpServers)) {
        list = rec.mcpServers
      } else {
        // Record<name, config> 字典形态：值为对象的条目即 server 配置；
        // 空对象 {} 视为空清单（未接入 MCP 服务器属正常状态，不算解析失败）
        list = Object.entries(rec)
          .filter(([, v]) => v && typeof v === "object" && !Array.isArray(v))
          .map(([name, cfg]) => ({
            name,
            transport: (cfg as Record<string, unknown>).transport,
          }))
      }
    } else {
      list = null
    }
    if (!Array.isArray(list)) return null
    return list
      .map((item) => {
        if (typeof item === "string") return { name: item }
        const rec = item as Record<string, unknown>
        return {
          name: String(rec.name ?? rec.serverName ?? ""),
          transport: typeof rec.transport === "string" ? rec.transport : undefined,
        }
      })
      .filter((s) => s.name)
  } catch {
    return null
  }
}

/**
 * MCP Registry Adapter — M6b 阶段 + M11.2 #7 调用契约修正 + v3.44.03-dev Runtime Pool 重构
 *
 * 对接 OpenClaw Gateway 的 MCP Server 注册表能力，
 * 替换此前完全无实现的 MCP 状态查询。
 *
 * ## 职责
 *
 * - MCP Server 列表：查询 OpenClaw Gateway 中已注册的 MCP Server
 * - MCP Server 状态：查询单个 MCP Server 的 transport 状态
 * - MCP Server 配置：添加/删除/更新 MCP Server 配置
 * - 能力探测（probe）：连接 MCP Server 并列出其 tools/resources
 * - v3.44.03-dev stdio 进程池：基于 RuntimeInstance/RuntimeLease 持久模型
 *
 * ## v3.44.03-dev 重构（复审要求）
 *
 * 移除 globalThis.__mcpRuntimePool 进程内易失状态，改为：
 * - 治理状态持久化到 RuntimeInstance / RuntimeLease / RuntimeIncident（Prisma）
 * - 子进程句柄保留在内存 Map（OS 级操作必需，无法持久化）
 * - 服务重启后可从 Prisma 恢复实例列表，标记失联实例
 * - 所有操作产出 ExecutionEvent + ActionReceipt
 * - MCPServerSpec 必填 taskId/workflowRunId/traceId/idempotencyKey/agentId
 *
 * ## 对应 OpenClaw CLI 命令
 *
 * - openclaw mcp list → GatewayClient.listMCPServers()
 * - openclaw mcp show --name {name} → GatewayClient.showMCPServer(name)
 * - openclaw mcp status → GatewayClient.mcpStatus()
 * - openclaw mcp add → GatewayClient.addMCPServer(...)
 * - openclaw mcp unset --name {name} → GatewayClient.removeMCPServer(name)
 * - openclaw mcp probe --name {name} → GatewayClient.probeMCPServer(name)
 *
 * @module apps/web
 */

import { spawn, type ChildProcess } from "child_process"
import crypto from "crypto"
import { readFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { ApprovalTriggerReason, type TaskEnvelope } from "@orrix/agent-os/event-contracts"
import type { Prisma } from "@/generated/prisma-v3/client"
import { GatewayUnreachableError, isGatewayRpcReadsEnabled, type GatewayClient } from "./gateway-client"

// ============================================================
// 类型定义
// ============================================================

/** MCP Server 传输方式。 */
export type MCPTransport = "stdio" | "sse" | "streamableHttp"

/** MCP Server 配置。 */
export interface MCPServerConfig {
  name: string
  transport: MCPTransport
  command?: string
  args?: string[]
  url?: string
  env?: Record<string, string>
  includeTools?: string[]
  excludeTools?: string[]
  autoStart?: boolean
}

/** MCP Server 状态。 */
export interface MCPServerStatus {
  name: string
  transport: MCPTransport
  connected: boolean
  lastConnectedAt?: string
  error?: string
  toolsCount?: number
  resourcesCount?: number
}

/** MCP Server 能力清单。 */
export interface MCPServerCapabilities {
  name: string
  tools: Array<{
    name: string
    description?: string
    inputSchema?: Record<string, unknown>
  }>
  resources: Array<{
    uri: string
    name: string
    description?: string
  }>
}

// ============================================================
// v3.44.03-dev stdio 进程池类型（Runtime Pool 持久模型）
// ============================================================

/**
 * MCP Server 进程规格（注册输入契约）。
 *
 * v3.44.03-dev：taskId/workflowRunId/traceId/idempotencyKey/agentId 改为必填
 * （复审要求：所有执行操作必须绑定 workflowRunId/taskId）。
 */
export interface MCPServerSpec {
  /** Server ID（唯一标识，通常等于 Gateway 中的 name）。 */
  serverId: string
  /** 启动命令（如 "npx" / "node"）。 */
  command: string
  /** 命令参数。 */
  args: string[]
  /** 环境变量注入（凭据通过 env 传递，不出现于 argv）。 */
  env?: Record<string, string>
  /** 最大并发实例数（超过 3 需 ADMIN 审批）。 */
  maxInstances: number
  /** 工作空间 ID（RBAC 租户隔离）。 */
  workspaceId: string
  /** 发起该动作的 Agent ID（§3.3 TaskEnvelope 必备字段）。 */
  agentId: string
  /** 行业包 ID（缺省为 "default"）。 */
  industryId?: string
  /** 关联任务 ID（§3.3 必备字段）。 */
  taskId: string
  /** 关联工作流运行 ID（§v3.28 四层日志链顶层关联）。 */
  workflowRunId: string
  /** 端到端追踪 ID。 */
  traceId: string
  /** 幂等键（§3.4：所有动作必须具备）。 */
  idempotencyKey: string
  /** 请求发起人。 */
  actor?: string
}

/**
 * MCP Server 进程实例（注册输出契约）。
 */
export interface MCPServerInstance {
  /** 实例 ID（runtimeId，对应 RuntimeInstance.runtimeId）。 */
  instanceId: string
  /** 所属 Server ID。 */
  serverId: string
  /** 子进程 PID。 */
  pid: number
  /** 实例状态。 */
  status: "running" | "idle" | "error" | "stopped"
  /** 启动时刻（ISO-8601）。 */
  startedAt: string
  /** 崩溃重启次数。 */
  restartCount: number
  /** 工作空间 ID。 */
  workspaceId: string
  /** 最近错误信息（status=error 时）。 */
  lastError?: string
  /** 关联 RuntimeLease ID。 */
  leaseId?: string
  /** 关联 TaskEnvelope taskId。 */
  taskId?: string
  /** 关联 WorkflowRun ID。 */
  workflowRunId?: string
  /** 端到端追踪 ID。 */
  traceId?: string
}

/**
 * 进程句柄内存缓存条目（仅存进程句柄，治理状态全部在 Prisma）。
 *
 * 进程句柄无法持久化到数据库，但所有治理状态（status/restartCount/lastError）
 * 持久化到 RuntimeInstance 表。服务重启后：
 * - 内存 Map 清空（进程句柄丢失）
 * - Prisma 中 RuntimeInstance 仍保留
 * - listMcpInstances 查询 Prisma，检测到内存无对应句柄则标记 degraded
 */
interface ProcessHandleEntry {
  child: ChildProcess
  spec: MCPServerSpec
  restartTimer?: ReturnType<typeof setTimeout>
}

// ============================================================
// 常量
// ============================================================

/** 进程崩溃最大重启次数（超过后标记 error）。 */
const MAX_RESTART_COUNT = 3

/** 重启延迟（ms）。 */
const RESTART_DELAY_MS = process.env.NODE_ENV === "test" ? 1 : 2000

/** maxInstances > 此阈值需 ADMIN 审批。 */
const MAX_INSTANCES_APPROVAL_THRESHOLD = 3

/** 审批检查点有效期（24h，对齐 §3.5 高危动作默认 24h）。 */
const MCP_APPROVAL_EXPIRY_MS = 24 * 60 * 60 * 1000

/** Runtime Pool ID（MCP Server 进程池归属）。 */
const MCP_RUNTIME_POOL_ID = "mcp-stdio-pool"

/**
 * 收集配置对象内部所有数组路径（用于 config.patch 的 replacePaths 声明）。
 *
 * OpenClaw 契约：删除一个对象时，其内部数组（如 `args` / `toolFilter.include`）
 * 必须按精确路径在 `replacePaths` 中声明，否则网关拒绝破坏性数组变更。
 */
function collectConfigArrayPaths(value: unknown, basePath: string, depth = 0): string[] {
  if (depth > 3) return []
  if (Array.isArray(value)) return [basePath]
  if (!value || typeof value !== "object") return []
  const paths: string[] = []
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    paths.push(...collectConfigArrayPaths(child, `${basePath}.${key}`, depth + 1))
  }
  return paths
}

// ============================================================
// 查询缓存（P0-2：拆分 list/status TTL，刷新不默认触发全量 CLI 探测）
// ============================================================

/**
 * 配置列表缓存 TTL（5 分钟）：`mcp list` 返回注册表配置，变更频率极低
 * （仅 add/remove 时变化）。刷新页面不应重复 spawn CLI（冷启动 8-10s）。
 */
const MCP_LIST_CACHE_TTL_MS = 5 * 60 * 1000

/**
 * 连接状态缓存 TTL（30 秒）：`mcp status` 反映实时连接状况，TTL 宜短。
 * 「刷新」按钮在 30s 内点击时不触发全量健康探测。
 */
const MCP_STATUS_CACHE_TTL_MS = 30 * 1000

/**
 * 缓存 key：OpenClaw Gateway 为全局单实例（非 workspace 维度），固定 key。
 * 注：listMcpInstances 查询 Prisma（workspace 维度），不走此缓存。
 */
const MCP_CACHE_KEY = "default"

/**
 * vitest 环境禁用查询缓存：保证 mcp-registry-call-types 等单测
 * 每次调用都走 mock gateway 调用路径（不被模块级缓存互相污染）。
 * 懒检测（运行时读取 env），便于缓存专项测试通过 vi.stubEnv 启用。
 */
function isCacheEnabled(): boolean {
  return process.env.NODE_ENV !== "test" && !process.env.VITEST
}

interface CacheEntry<T> {
  data: T
  ts: number
}

function readCache<T>(cache: Map<string, CacheEntry<T>>, ttlMs: number): T | null {
  const entry = cache.get(MCP_CACHE_KEY)
  if (!entry) return null
  if (Date.now() - entry.ts >= ttlMs) return null
  return entry.data
}

function writeCache<T>(cache: Map<string, CacheEntry<T>>, data: T): void {
  cache.set(MCP_CACHE_KEY, { data, ts: Date.now() })
}

/** 写操作（add/remove server）后清空 list + status 缓存，保证下次查询取到新数据。 */
export function invalidateMCPCaches(): void {
  mcpListCache.delete(MCP_CACHE_KEY)
  mcpStatusCache.delete(MCP_CACHE_KEY)
}

const mcpListCache = new Map<string, CacheEntry<MCPServerConfig[]>>()
const mcpStatusCache = new Map<string, CacheEntry<MCPServerStatus[]>>()

// ============================================================
// P0 修复（v3.46）：CLI 风暴熔断器 + openclaw.json 降级直读
// ============================================================
//
// 现场复盘（2026-09-10「MCP 添加后又消失」）：CLI 并发风暴下
// listServers 超时被 catch 吞掉返回 []，前端把「网关超时」误显示为
// 「全部 MCP Server 消失」（openclaw.json 内配置实际完好无损）。
//
// 两层防御：
// 1. 连续失败熔断：熔断打开期间读操作跳过 CLI，秒级降级，不再堆排队超时
// 2. 配置文件降级：openclaw.json 是唯一事实源，CLI 不可达 ≠ 配置消失
//
// 2026-09-15 RPC 直连改造（probe12 取证）：配置直读由降级层提升为 MCP 读路径
// 主源（与 CLI 输出同构，CLI 的 ok 本就是配置合成信号，见 listServerStatus），
// CLI 降为兜底/校准路径；熔断器继续保护剩余的 CLI 兜底调用。
// OPENCLAW_RPC_READS=false/0 一键回滚为 CLI 优先的旧行为。

/** 连续 CLI 失败达到该次数后打开熔断。 */
const CLI_CIRCUIT_FAILURE_THRESHOLD = 2

/** 熔断打开时长；冷却结束后放行下一次真实 CLI 调用（半开探测）。 */
const CLI_CIRCUIT_COOLDOWN_MS = 60 * 1000

/** 模块级熔断状态（进程内共享，与 adapter 实例生命周期无关）。 */
let cliConsecutiveFailures = 0
let cliCircuitOpenUntil = 0

function isTestEnv(): boolean {
  return process.env.NODE_ENV === "test" || !!process.env.VITEST
}

function isCliCircuitOpen(): boolean {
  return Date.now() < cliCircuitOpenUntil
}

function recordCliSuccess(): void {
  cliConsecutiveFailures = 0
  cliCircuitOpenUntil = 0
}

function recordCliFailure(): void {
  cliConsecutiveFailures += 1
  if (cliConsecutiveFailures >= CLI_CIRCUIT_FAILURE_THRESHOLD) {
    cliCircuitOpenUntil = Date.now() + CLI_CIRCUIT_COOLDOWN_MS
  }
}

/**
 * 解析 openclaw.json 候选路径（按优先级）。
 * 路径语义与 openclaw-approval-gate 对齐，额外支持 OPENCLAW_STATE_DIR
 * （容器部署中 state volume 挂载点通过该变量注入）。
 */
function resolveOpenClawConfigCandidates(): string[] {
  const candidates: string[] = []
  if (process.env.OPENCLAW_CONFIG_PATH) {
    candidates.push(process.env.OPENCLAW_CONFIG_PATH)
  }
  if (process.env.OPENCLAW_STATE_DIR) {
    candidates.push(join(process.env.OPENCLAW_STATE_DIR, "openclaw.json"))
  }
  candidates.push(join(homedir(), ".openclaw", "openclaw.json"))
  return candidates
}

/** openclaw.json 原始条目：MCPServerConfig + CLI 合成状态所需的 enabled 原始值。 */
type MCPServerConfigFromFile = MCPServerConfig & { enabled?: boolean }

/**
 * 直接从 openclaw.json 读取 MCP Server 配置清单。
 *
 * 2026-09-15 RPC 直连改造：由「CLI 降级路径」提升为 MCP 读路径主源。
 * 文件内 `mcp.servers` 为「名称 → 配置」映射，与 `openclaw mcp list --json`
 * 数据同构（openclaw.json 是唯一事实源），直读省去 CLI 双进程 ~10s 冷启动税。
 * 运行时状态由 listServerStatus 按 probe12 实证的 CLI 合成语义生成。
 *
 * @returns 配置清单；所有候选路径均不可读或缺少 mcp.servers 时返回 null
 */
function readServersFromConfigFile(): MCPServerConfigFromFile[] | null {
  for (const configPath of resolveOpenClawConfigCandidates()) {
    try {
      const parsed = JSON.parse(readFileSync(configPath, "utf-8")) as {
        mcp?: { servers?: Record<string, Record<string, unknown>> }
      }
      const servers = parsed.mcp?.servers
      if (!servers || typeof servers !== "object") continue
      return Object.entries(servers)
        .filter(([, cfg]) => cfg && typeof cfg === "object")
        .map(([name, cfg]) => {
          // 官方配置使用 toolFilter.include/exclude；兼容旧字段 includeTools/excludeTools
          const toolFilter = cfg.toolFilter as { include?: string[]; exclude?: string[] } | undefined
          return {
            name,
            transport: ((cfg.transport as MCPTransport) ?? (cfg.url ? "sse" : "stdio")) as MCPTransport,
            command: cfg.command as string | undefined,
            args: cfg.args as string[] | undefined,
            url: cfg.url as string | undefined,
            env: cfg.env as Record<string, string> | undefined,
            includeTools: (cfg.includeTools as string[] | undefined) ?? toolFilter?.include,
            excludeTools: (cfg.excludeTools as string[] | undefined) ?? toolFilter?.exclude,
            enabled: cfg.enabled as boolean | undefined,
            autoStart: cfg.autoStart as boolean | undefined,
          }
        })
    } catch {
      continue
    }
  }
  return null
}

/**
 * 降级状态清单：配置真实存在，但运行时状态未知。
 * connected=false + 明确 error 文案，避免被误读为「配置错误」。
 */
function readServerStatusFromConfigFile(): MCPServerStatus[] | null {
  const servers = readServersFromConfigFile()
  if (!servers) return null
  return servers.map((s) => ({
    name: s.name,
    transport: s.transport,
    connected: false,
    error: "网关暂时不可达，连接状态未知（配置已保存，不影响已注册的 Server）",
  }))
}

// ============================================================
// 进程句柄内存缓存（仅句柄，治理状态在 Prisma）
// ============================================================

/**
 * 进程句柄内存 Map。
 *
 * key = instanceId（对应 RuntimeInstance.runtimeId）
 * value = { child, spec, restartTimer }
 *
 * 注意：此 Map 仅缓存进程句柄，不缓存治理状态。
 * 所有 status/restartCount/lastError 等字段从 Prisma RuntimeInstance 读取。
 */
const processHandleMap = new Map<string, ProcessHandleEntry>()

// ============================================================
// MCPRegistryAdapter
// ============================================================

export class MCPRegistryAdapter {
  private readonly gateway: GatewayClient

  /**
   * 最近一次 listServers 的 Gateway 错误（P1：结构化可达性上报）。
   * - null = 上次查询成功或 TTL 缓存命中（缓存新鲜度即隐含 Gateway 可达）
   * - 非 null = 上次真实查询抛错（CLI ENOENT / 超时等）
   * 供路由在 GET 响应中结构化返回 `gateway: { reachable, error }`，
   * 替代前端对错误信息的字符串嗅探。
   */
  private lastListServersError: string | null = null

  constructor(gateway: GatewayClient) {
    this.gateway = gateway
  }

  /** 返回最近一次 listServers 的 Gateway 错误（null = 可达）。 */
  getListServersError(): string | null {
    return this.lastListServersError
  }

  // ============================================================
  // 查询
  // ============================================================

  /**
   * 解析 `openclaw mcp list --json` 输出。
   *
   * CLI 2026.6+ 实测格式为「以 server 名为键的映射对象」：
   *   { "test-probe": { "command": "npx", "args": ["-y", "@x/y"], ... } }
   * 同时向后兼容 { "servers": [ { name, ... }, ... ] } 包装数组形态。
   * 注意 stdout 前可能混有 [channels] 等日志行，调用方需先 extractJson。
   */
  private parseMCPListPayload(parsed: unknown): Array<Record<string, unknown>> {
    if (!parsed || typeof parsed !== "object") return []
    // 形态 ①：{ servers: [...] }（含 status 输出的富字段数组）
    if (Array.isArray((parsed as Record<string, unknown>).servers)) {
      return (parsed as { servers: Array<Record<string, unknown>> }).servers
    }
    // 形态 ②：{ "<name>": {command, args, url, ...} } 映射对象
    const entries = Object.entries(parsed as Record<string, unknown>).filter(
      ([, v]) => v && typeof v === "object" && !Array.isArray(v)
    )
    return entries.map(([name, cfg]) => ({ name, ...(cfg as Record<string, unknown>) }))
  }

  async listServers(): Promise<MCPServerConfig[]> {
    // P0-2：TTL 缓存命中直接返回，刷新页面不重复 spawn CLI
    if (isCacheEnabled()) {
      const cached = readCache(mcpListCache, MCP_LIST_CACHE_TTL_MS)
      if (cached) return cached
    }

    // 2026-09-15 RPC 直连改造：配置直读为主源（与 CLI 输出同构，见
    // readServersFromConfigFile 注释），成功即返回，不再 spawn CLI。
    // 空清单不作为可信终态（延续 P0 事故防御语义），仍走 CLI 校准。
    // 此处成功时清除可达性错误标记：数据来自唯一事实源，前端不应误报网关故障
    if (!isTestEnv() && isGatewayRpcReadsEnabled()) {
      const fromConfig = readServersFromConfigFile()
      if (fromConfig && fromConfig.length > 0) {
        this.lastListServersError = null
        if (isCacheEnabled()) writeCache(mcpListCache, fromConfig)
        return fromConfig
      }
    }

    // P0 v3.46：熔断打开期间跳过 CLI（避免网关拥堵时叠加排队超时），
    // 直接走配置文件降级，保证刷新秒级响应
    if (!isCliCircuitOpen()) {
      try {
        const stdout = await this.gateway.listMCPServers()
        const parsed = this.parseMCPJsonResponse(stdout)
        const servers = this.parseMCPListPayload(parsed)

        const result = servers.map((s) => ({
          name: (s.name as string) ?? "unknown",
          transport: (s.transport as MCPTransport) ?? (s.url ? "sse" : "stdio"),
          command: s.command as string | undefined,
          args: s.args as string[] | undefined,
          url: s.url as string | undefined,
          env: s.env as Record<string, string> | undefined,
          includeTools: s.includeTools as string[] | undefined,
          excludeTools: s.excludeTools as string[] | undefined,
          autoStart: s.autoStart as boolean | undefined,
        }))
        recordCliSuccess()
        this.lastListServersError = null
        if (isCacheEnabled()) writeCache(mcpListCache, result)
        return result
      } catch (err) {
        recordCliFailure()
        this.lastListServersError = err instanceof Error ? err.message : String(err)
        console.error("[MCPRegistryAdapter] listServers CLI 失败，降级直读配置文件:", this.lastListServersError)
      }
    } else {
      this.lastListServersError = "网关熔断中（CLI 连续失败），已降级直读配置文件"
    }

    // P0 v3.46 降级：CLI 超时 ≠ 配置消失。openclaw.json 是唯一事实源，
    // 直读文件保证已注册的 Server 不在前端「集体消失」。
    // 测试环境禁用（避免读到开发机真实配置，保持 mock gateway 语义）。
    if (!isTestEnv()) {
      const fallback = readServersFromConfigFile()
      if (fallback && fallback.length > 0) return fallback
    }
    return []
  }

  async getServer(name: string): Promise<MCPServerConfig | null> {
    // 2026-09-15 RPC 直连改造：配置直读优先（与 listServers 同源同构）。
    // 未命中或配置不可读仍走 CLI，保留原有语义（不存在/命令失败 → null）
    if (!isTestEnv() && isGatewayRpcReadsEnabled()) {
      const fromConfig = readServersFromConfigFile()
      const hit = fromConfig?.find((s) => s.name === name)
      if (hit) return hit
    }
    try {
      const stdout = await this.gateway.showMCPServer(name)
      const result = this.parseMCPJsonResponse(stdout) as Record<string, unknown> | null
      // CLI `mcp show <name> --json` 输出不含 name 字段（仅 command/args/url 等），
      // 用入参回填；空对象（server 不存在时 CLI 可能输出 {}）仍视为未找到
      if (!result || Object.keys(result).length === 0) return null

      return {
        name,
        transport: (result.transport as MCPTransport) ?? (result.url ? "sse" : "stdio"),
        command: result.command as string | undefined,
        args: result.args as string[] | undefined,
        url: result.url as string | undefined,
        env: result.env as Record<string, string> | undefined,
        includeTools: result.includeTools as string[] | undefined,
        excludeTools: result.excludeTools as string[] | undefined,
        autoStart: result.autoStart as boolean | undefined,
      }
    } catch (err) {
      console.error(`[MCPRegistryAdapter] getServer(${name}) 失败:`, err instanceof Error ? err.message : String(err))
      return null
    }
  }

  async listServerStatus(): Promise<MCPServerStatus[]> {
    // P0-2：状态缓存 TTL 30s，「刷新」在 TTL 内不触发全量健康探测
    if (isCacheEnabled()) {
      const cached = readCache(mcpStatusCache, MCP_STATUS_CACHE_TTL_MS)
      if (cached) return cached
    }

    // 2026-09-15 RPC 直连改造（probe12 取证）：CLI `mcp status --json` 的
    // ok/configured/enabled 并非真实连接探测，而是从配置合成的展示信号
    //（实测 openclaw.json 仅存 command/args，CLI 却输出全部 ok=true）。
    // 因此按 CLI 同款公式直接从配置合成：connected = configured && enabled !== false
    //（条目存在即 configured=true；配置未存 enabled 视为 true，与 CLI 默认一致），
    // 输出语义与旧 CLI 路径完全一致，同时省去 ~10s CLI 税
    if (!isTestEnv() && isGatewayRpcReadsEnabled()) {
      const fromConfig = readServersFromConfigFile()
      if (fromConfig && fromConfig.length > 0) {
        const synthesized: MCPServerStatus[] = fromConfig.map((s) => ({
          name: s.name,
          transport: s.transport,
          connected: s.enabled !== false,
        }))
        if (isCacheEnabled()) writeCache(mcpStatusCache, synthesized)
        return synthesized
      }
    }

    // P0 v3.46：熔断打开期间跳过 CLI（与 listServers 共享同一熔断状态）
    if (!isCliCircuitOpen()) {
      try {
        const stdout = await this.gateway.mcpStatus()
        const parsed = this.parseMCPJsonResponse(stdout)
        const servers = this.parseMCPListPayload(parsed)

        const result = servers.map((s) => ({
          name: (s.name as string) ?? "unknown",
          transport: (s.transport as MCPTransport) ?? "stdio",
          // v3.47：CLI `mcp status --json` 的真实连接信号是 ok 字段
          //（实测输出 { servers: [{ name, ok, configured, enabled, transport }] }），
          // 旧字段 connected 从未出现在 CLI 输出中，连接状态恒为 false
          connected: (s.ok as boolean) ?? (s.connected as boolean) ?? false,
          lastConnectedAt: s.lastConnectedAt as string | undefined,
          error: s.error as string | undefined,
          toolsCount: s.toolsCount as number | undefined,
          resourcesCount: s.resourcesCount as number | undefined,
        }))
        recordCliSuccess()
        if (isCacheEnabled()) writeCache(mcpStatusCache, result)
        return result
      } catch (err) {
        recordCliFailure()
        console.error("[MCPRegistryAdapter] listServerStatus CLI 失败，降级直读配置文件:", err instanceof Error ? err.message : String(err))
      }
    }

    // P0 v3.46 降级：状态未知 ≠ Server 消失，返回基于配置文件的最小状态清单
    if (!isTestEnv()) {
      const fallback = readServerStatusFromConfigFile()
      if (fallback && fallback.length > 0) return fallback
    }
    return []
  }

  // ============================================================
  // 管理
  // ============================================================

  async addServer(config: MCPServerConfig, secrets?: Record<string, string>): Promise<{ ok: boolean; error?: string }> {
    let env: Record<string, string> | undefined
    if (config.env && Object.keys(config.env).length > 0) {
      env = { ...config.env }
    }
    if (secrets && Object.keys(secrets).length > 0) {
      env = { ...(env ?? {}), ...secrets }
    }

    // 2026-11-15：网关运行时优先走在线 config.patch。
    // OpenClaw 2026.11+ 的 CLI `mcp add` 在网关持有独占状态所有权时必然失败
    //（Cannot admit mcp set ... requires exclusive offline state ownership），
    // 在线写入是官方唯一可用写路径；网关未运行时再回退 CLI（离线模式 CLI 才有写权）。
    const online = await this.upsertServerOnline(config, env)
    if (online.ok) {
      // P0-2：配置变更 → 清空 list/status 缓存，保证下次查询取到新数据
      invalidateMCPCaches()
      return { ok: true }
    }

    try {
      await this.gateway.addMCPServer(
        config.name,
        config.transport,
        config.command,
        config.args,
        config.url,
        env,
        config.includeTools,
        config.excludeTools,
        config.autoStart
      )
      // P0-2：配置变更 → 清空 list/status 缓存，保证下次查询取到新数据
      invalidateMCPCaches()
      return { ok: true }
    } catch (err) {
      const cliError = err instanceof Error ? err.message : String(err)
      const onlineDetail = online.attempted && online.error ? `；在线写入同样失败：${online.error}` : ""
      return {
        ok: false,
        error: `添加 MCP Server ${config.name} 失败: ${cliError}${onlineDetail}`,
      }
    }
  }

  async removeServer(name: string): Promise<{ ok: boolean; error?: string }> {
    // 与 addServer 同理：网关运行时 CLI `mcp unset` 被独占状态所有权拒绝，优先在线写入
    const online = await this.removeServerOnline(name)
    if (online.ok) {
      // P0-2：配置变更 → 清空 list/status 缓存
      invalidateMCPCaches()
      return { ok: true }
    }

    try {
      await this.gateway.removeMCPServer(name)
      // P0-2：配置变更 → 清空 list/status 缓存
      invalidateMCPCaches()
      return { ok: true }
    } catch (err) {
      const cliError = err instanceof Error ? err.message : String(err)
      const onlineDetail = online.attempted && online.error ? `；在线写入同样失败：${online.error}` : ""
      return {
        ok: false,
        error: `删除 MCP Server ${name} 失败: ${cliError}${onlineDetail}`,
      }
    }
  }

  /**
   * 更新 MCP Server 配置（PATCH 语义）。
   * openclaw CLI 无 `mcp update` 命令：unset 旧配置 → 用新配置重新 add（name 不变）。
   * 新配置 add 失败时用旧配置回滚，避免 server 停留在"已删除"状态。
   */
  async updateServer(
    config: MCPServerConfig,
    oldConfig?: MCPServerConfig,
  ): Promise<{ ok: boolean; error?: string }> {
    const removed = await this.removeServer(config.name)
    if (!removed.ok) return { ok: false, error: removed.error }

    const added = await this.addServer(config)
    if (!added.ok) {
      if (oldConfig) {
        await this.addServer(oldConfig).catch(() => undefined)
      }
      return { ok: false, error: added.error }
    }
    return { ok: true }
  }

  // ============================================================
  // 能力探测
  // ============================================================

  async probeServer(name: string): Promise<MCPServerCapabilities | null> {
    // P0 v3.46：熔断期间跳过 probe（probe 是最重的 CLI 操作——真正拉起
    // MCP Server 子进程），避免巡检在网关拥堵时雪上加霜。
    // 注意：probe 失败不计入熔断（probe 失败多半是 MCP Server 自身问题，
    // 与网关基础设施可达性无关，不能污染熔断信号）。
    if (isCliCircuitOpen()) {
      console.warn(`[MCPRegistryAdapter] probeServer(${name}) 跳过：网关熔断中`)
      return null
    }
    try {
      // v3.47：30s→60s——npx 首拉包实测可达 48s+，30s 掐断时 ~/.npm/_npx
      // 缓存写不进去，下次 probe 再次冷启动，形成永不自愈的死循环
      const stdout = await this.gateway.probeMCPServer(name, 60000)
      const result = this.parseMCPJsonResponse(stdout) as {
        tools?: Array<{ name: string; description?: string; inputSchema?: Record<string, unknown> }>
        resources?: Array<{ uri: string; name: string; description?: string }>
      } | null

      return {
        name,
        tools: result?.tools ?? [],
        resources: result?.resources ?? [],
      }
    } catch (err) {
      console.error(`[MCPRegistryAdapter] probeServer(${name}) 失败:`, err instanceof Error ? err.message : String(err))
      return null
    }
  }

  // ============================================================
  // v3.44.03-dev stdio 进程池管理（Runtime Pool 持久模型）
  // ============================================================

  /**
   * 注册并启动一个 MCP Server stdio 进程实例。
   *
   * v3.44.03-dev 重构闭环：
   * 1. 构建 TaskEnvelope（13 必备字段）
   * 2. 创建 RuntimeLease + RuntimeInstance（Prisma 持久化）
   * 3. 执行护栏检查（§5.2）
   * 4. 若高危 → 创建 ApprovalCheckpoint（阻塞式）
   * 5. spawn 子进程 + 缓存句柄到内存 Map
   * 6. 创建 ExecutionEvent（run.started）
   * 7. 创建 ActionReceipt（成功/失败）
   * 8. 写 AuditLog mcp.server.started
   * 9. 绑定 exit 事件 → 自动重启 + 持久化 RuntimeIncident
   */
  async register(spec: MCPServerSpec): Promise<MCPServerInstance> {
    return registerMcpServerInstance(spec)
  }

  /**
   * 列出所有 MCP Server 进程实例（从 Prisma RuntimeInstance 查询）。
   *
   * P0 数据链修复：workspaceId 必填（与 listMcpInstances 签名对齐）。
   */
  async listInstances(workspaceId: string): Promise<MCPServerInstance[]> {
    return listMcpInstances(workspaceId)
  }

  /**
   * 停止一个 MCP Server 进程实例。
   */
  async stopInstance(instanceId: string, actor?: string): Promise<{ ok: boolean; error?: string }> {
    return stopMcpInstance(instanceId, actor)
  }

  // ============================================================
  // 内部辅助
  // ============================================================

  /** 在线配置写通道是否可用（网关 WS 已配置 token 且客户端支持 config.patch）。 */
  private isOnlineConfigWritable(): boolean {
    const gateway = this.gateway as GatewayClient & {
      patchGatewayConfig?: GatewayClient["patchGatewayConfig"]
      isOnlineConfigAvailable?: GatewayClient["isOnlineConfigAvailable"]
    }
    return (
      typeof gateway.patchGatewayConfig === "function" &&
      gateway.isOnlineConfigAvailable?.() === true
    )
  }

  /**
   * 在线写入/更新 `mcp.servers.<name>`（网关运行时唯一可用写路径）。
   *
   * 返回 attempted=false 表示在线通道不可用（网关未启用/未连接），调用方应回退 CLI；
   * attempted=true 且 ok=false 表示在线写入真实失败（如权限不足、网关校验拒绝）。
   */
  private async upsertServerOnline(
    config: MCPServerConfig,
    env?: Record<string, string>,
  ): Promise<{ attempted: boolean; ok: boolean; error?: string }> {
    if (!this.isOnlineConfigWritable()) {
      return { attempted: false, ok: false, error: "网关在线配置通道未启用" }
    }
    try {
      // 定义形状对齐 openclaw.json `mcp.servers.<name>`（工具过滤用官方 toolFilter 字段）
      const definition: Record<string, unknown> = { transport: config.transport }
      if (config.command) definition.command = config.command
      if (config.args && config.args.length > 0) definition.args = config.args
      if (config.url) definition.url = config.url
      if (env && Object.keys(env).length > 0) definition.env = env
      if (
        (config.includeTools && config.includeTools.length > 0) ||
        (config.excludeTools && config.excludeTools.length > 0)
      ) {
        definition.toolFilter = {
          ...(config.includeTools && config.includeTools.length > 0
            ? { include: config.includeTools }
            : {}),
          ...(config.excludeTools && config.excludeTools.length > 0
            ? { exclude: config.excludeTools }
            : {}),
        }
      }

      await this.gateway.patchGatewayConfig(
        { mcp: { servers: { [config.name]: definition } } },
        { note: `Hermes 安装 MCP Server ${config.name}` },
      )
      return { attempted: true, ok: true }
    } catch (err) {
      return this.toOnlineWriteResult(err)
    }
  }

  /** 在线删除 `mcp.servers.<name>`（null = 删除该键，JSON merge patch 语义）。 */
  private async removeServerOnline(
    name: string,
  ): Promise<{ attempted: boolean; ok: boolean; error?: string }> {
    if (!this.isOnlineConfigWritable()) {
      return { attempted: false, ok: false, error: "网关在线配置通道未启用" }
    }
    try {
      // 读取快照：既取得 baseHash（乐观锁），也据现有定义推导删除所需的 replacePaths
      const snapshot = await this.gateway.getGatewayConfig()
      const servers = (snapshot.config.mcp as { servers?: Record<string, unknown> } | undefined)
        ?.servers
      const existing = servers?.[name]
      const replacePaths = existing
        ? collectConfigArrayPaths(existing, `mcp.servers.${name}`)
        : []

      await this.gateway.patchGatewayConfig(
        { mcp: { servers: { [name]: null } } },
        { baseHash: snapshot.hash ?? undefined, replacePaths, note: `Hermes 卸载 MCP Server ${name}` },
      )
      return { attempted: true, ok: true }
    } catch (err) {
      return this.toOnlineWriteResult(err)
    }
  }

  /** 归一化在线写入错误：网关不可达/未连接 → attempted=false（交由 CLI 兜底）。 */
  private toOnlineWriteResult(err: unknown): { attempted: boolean; ok: boolean; error: string } {
    const message = err instanceof Error ? err.message : String(err)
    const unreachable =
      err instanceof GatewayUnreachableError || /not_connected|未连接|未启用|不可达/.test(message)
    return { attempted: !unreachable, ok: false, error: message }
  }

  private parseMCPJsonResponse(stdout: string): unknown {
    if (!stdout) return null
    const jsonMatch = stdout.match(/\{[\s\S]*\}/)
    if (!jsonMatch) return null
    try {
      return JSON.parse(jsonMatch[0])
    } catch {
      return null
    }
  }
}

// ============================================================
// 工厂函数
// ============================================================

export function createMCPRegistryAdapter(gateway: GatewayClient): MCPRegistryAdapter {
  return new MCPRegistryAdapter(gateway)
}

// ============================================================
// v3.44.03-dev stdio 进程池 — 独立函数（Runtime Pool 持久模型）
// ============================================================

/**
 * 注册并启动一个 MCP Server stdio 进程实例 — Hermes 闭环实现。
 *
 * 闭环流程：
 * 1. 创建 RuntimeInstance（Prisma，status=starting）
 * 2. 创建 RuntimeLease（Prisma，关联 taskId/workflowRunId）
 * 3. 执行护栏检查（validateTaskAutomationLevel）
 * 4. 若 GuardrailViolationError → 创建 ApprovalCheckpoint（阻塞式）
 * 5. spawn 子进程 + 缓存句柄
 * 6. 更新 RuntimeInstance status=healthy
 * 7. 创建 ExecutionEvent run.started
 * 8. 创建 ActionReceipt（成功/失败）
 * 9. 写 AuditLog mcp.server.started
 * 10. 绑定 exit 事件 → 自动重启 + RuntimeIncident
 */
export async function registerMcpServerInstance(spec: MCPServerSpec): Promise<MCPServerInstance> {
  const { prisma } = await import("@/lib/prisma")
  const { writeAuditLog } = await import("@/lib/server/audit")
  const { validateTaskAutomationLevel } = await import("@/lib/server/guardrail")
  const { storeReceipt } = await import("@/lib/server/receipt-store")
  const { createExecutionEvent } = await import("@orrix/agent-os/adapter")

  const instanceId = `mcp-inst-${crypto.randomUUID()}`
  const leaseId = `lease-${crypto.randomUUID()}`
  const { taskId, workflowRunId, traceId, idempotencyKey } = spec
  const actor = spec.actor ?? "system"
  const industryId = spec.industryId ?? "default"

  // 高危判定：maxInstances > 3
  const requiresApproval = spec.maxInstances > MAX_INSTANCES_APPROVAL_THRESHOLD
  const riskLevel = requiresApproval ? "high" : "medium"
  const automationLevel = requiresApproval ? "L3" : "L2"

  // ─── 1. 构建 TaskEnvelope ─────────────────────────────────────────
  const envelope: TaskEnvelope = {
    taskId,
    workflowRunId,
    workspaceId: spec.workspaceId,
    industryId,
    agentId: spec.agentId,
    actionType: "mcp.server.register",
    input: {
      serverId: spec.serverId,
      command: spec.command,
      args: spec.args,
      maxInstances: spec.maxInstances,
    } as Record<string, unknown>,
    automationLevel,
    riskLevel,
    idempotencyKey,
    callbackTarget: "workflow-callback",
    policySnapshotVersion: "1.0.0",
    version: "1.0",
  }

  // ─── 2. 创建 RuntimeInstance + RuntimeLease（Prisma 持久化） ───────
  try {
    // 确保 RuntimePool 存在（使用 Prisma schema 字段：providerType/version/maxInstances/cpuLimit/memoryLimit）
    const existingPool = await prisma.runtimePool.findUnique({
      where: { poolId: MCP_RUNTIME_POOL_ID },
    })
    if (!existingPool) {
      await prisma.runtimePool.create({
        data: {
          poolId: MCP_RUNTIME_POOL_ID,
          providerType: "process",
          version: "1.0.0",
          maxInstances: 20,
          cpuLimit: 4,
          memoryLimit: 4096,
          workspaceId: spec.workspaceId,
        },
      })
    }

    // 创建 RuntimeInstance（status=starting）
    await prisma.runtimeInstance.create({
      data: {
        runtimeId: instanceId,
        poolId: MCP_RUNTIME_POOL_ID,
        workspaceId: spec.workspaceId,
        status: "starting",
        startedAt: new Date(),
        lastHeartbeatAt: new Date(),
      },
    })

    // 创建 RuntimeLease（status=granted 对齐 Prisma schema default）
    await prisma.runtimeLease.create({
      data: {
        leaseId,
        runtimeId: instanceId,
        workspaceId: spec.workspaceId,
        taskId,
        workflowRunId,
        capabilityKey: `mcp-server:${spec.serverId}`,
        leaseMode: "sticky",
        status: "granted",
        grantedAt: new Date(),
        expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
        providerVersion: "1.0.0",
        version: "1.0.0",
      },
    })
  } catch (err) {
    const errorMessage = err instanceof Error ? err.message : String(err)
    return {
      instanceId,
      serverId: spec.serverId,
      pid: 0,
      status: "error",
      startedAt: new Date().toISOString(),
      restartCount: 0,
      workspaceId: spec.workspaceId,
      lastError: `RuntimeInstance/Lease 创建失败: ${errorMessage}`,
      leaseId,
      taskId,
      workflowRunId,
      traceId,
    }
  }

  // ─── 3. 执行护栏检查 ─────────────────────────────────────────────
  try {
    await validateTaskAutomationLevel(envelope as TaskEnvelope, actor)
  } catch (err) {
    const errMeta = err as Error
    // ─── 4. GuardrailViolationError → 创建 ApprovalCheckpoint（阻塞式） ───
    if (errMeta.name === "GuardrailViolationError" || errMeta.message?.includes("安全护栏拦截")) {
      const { createApprovalCheckpoint } = await import("@/lib/server/approval")
      let checkpointId: string
      try {
        const checkpoint = await createApprovalCheckpoint({
          workspaceId: spec.workspaceId,
          taskId,
          workflowRunId,
          triggerReason: ApprovalTriggerReason.RISK_LEVEL_HIGH,
          riskLevel,
          automationLevel,
          actionSummary: `Register MCP Server ${spec.serverId} (maxInstances=${spec.maxInstances}, 需人工审批)`,
          inputSnapshot: envelope.input,
          policySnapshotVersion: "1.0.0",
          expiresAt: new Date(Date.now() + MCP_APPROVAL_EXPIRY_MS),
          creator: actor,
        })
        checkpointId = checkpoint.checkpointId
      } catch (e) {
        // 审批点创建失败 → 更新 RuntimeInstance 为 dead
        await prisma.runtimeInstance.update({
          where: { runtimeId: instanceId },
          data: { status: "dead" },
        }).catch(() => {})
        return {
          instanceId,
          serverId: spec.serverId,
          pid: 0,
          status: "error",
          startedAt: new Date().toISOString(),
          restartCount: 0,
          workspaceId: spec.workspaceId,
          lastError: `审批点创建失败: ${e instanceof Error ? e.message : String(e)}`,
          leaseId,
          taskId,
          workflowRunId,
          traceId,
        }
      }

      // 阻塞式：返回 pending_approval，不 spawn 进程
      // 更新 RuntimeInstance status=degraded（等待审批）
      await prisma.runtimeInstance.update({
        where: { runtimeId: instanceId },
        data: { status: "degraded" },
      }).catch(() => {})

      await writeAuditLog({
        actor,
        action: "mcp.server.approval.requested",
        targetType: "mcp_server",
        targetId: spec.serverId,
        detail: `ApprovalCheckpoint ${checkpointId} created for maxInstances=${spec.maxInstances}`,
        riskLevel: "high",
        workspaceId: spec.workspaceId,
        traceId,
        workflowRunId,
      })

      return {
        instanceId,
        serverId: spec.serverId,
        pid: 0,
        status: "idle", // pending approval
        startedAt: new Date().toISOString(),
        restartCount: 0,
        workspaceId: spec.workspaceId,
        lastError: `等待审批: ${checkpointId}`,
        leaseId,
        taskId,
        workflowRunId,
        traceId,
      }
    }
    throw err
  }

  // ─── 5. spawn 子进程 + 缓存句柄 ───────────────────────────────────
  let child: ChildProcess
  try {
    child = spawn(spec.command, spec.args, {
      env: { ...process.env, ...spec.env },
      stdio: ["pipe", "pipe", "pipe"],
    })

    if (!child.pid) {
      throw new Error(`Failed to spawn process: ${spec.command} ${spec.args.join(" ")}`)
    }
  } catch (err) {
    const errorMessage = err instanceof Error ? err.message : String(err)
    // 更新 RuntimeInstance 为 dead
    await prisma.runtimeInstance.update({
      where: { runtimeId: instanceId },
      data: { status: "dead" },
    }).catch(() => {})

    // 创建 ExecutionEvent run.failed
    const failEvent = createExecutionEvent({
      taskId,
      workflowRunId,
      runtimeId: "openclaw-mcp-adapter",
      eventType: "run.failed",
      status: "failed",
      payload: { serverId: spec.serverId, error: errorMessage },
      error: errorMessage,
    })
    await prisma.executionEvent.create({
      data: {
        eventId: failEvent.eventId,
        taskId,
        workflowRunId,
        runtimeId: "openclaw-mcp-adapter",
        eventType: "run.failed",
        status: "failed",
        timestamp: new Date(),
        payload: failEvent.payload as Prisma.InputJsonValue,
        version: "1.0",
        workspaceId: spec.workspaceId,
      },
    }).catch(() => {})

    // 失败 Receipt
    await storeReceipt({
      receiptId: `rcpt-${crypto.randomUUID()}`,
      taskId,
      workflowRunId,
      connectorId: spec.serverId,
      idempotencyKey,
      outcome: "failure",
      executedAt: new Date().toISOString(),
      failureReason: errorMessage,
      retryable: true,
      compensationStrategy: "release_runtime_lease",
      workspaceId: spec.workspaceId,
      traceId,
    }).catch(() => {})

    await writeAuditLog({
      actor,
      action: "mcp.server.failed",
      targetType: "mcp_server",
      targetId: spec.serverId,
      detail: `Failed to spawn process: ${errorMessage}`,
      riskLevel: "high",
      workspaceId: spec.workspaceId,
      traceId,
      workflowRunId,
    })

    return {
      instanceId,
      serverId: spec.serverId,
      pid: 0,
      status: "error",
      startedAt: new Date().toISOString(),
      restartCount: 0,
      workspaceId: spec.workspaceId,
      lastError: errorMessage,
      leaseId,
      taskId,
      workflowRunId,
      traceId,
    }
  }

  // 缓存进程句柄到内存 Map
  processHandleMap.set(instanceId, { child, spec })

  // ─── 6. 更新 RuntimeInstance status=healthy ───────────────────────
  await prisma.runtimeInstance.update({
    where: { runtimeId: instanceId },
    data: { status: "healthy", lastHeartbeatAt: new Date() },
  }).catch(() => {})

  // ─── 7. 创建 ExecutionEvent run.started ───────────────────────────
  const startEvent = createExecutionEvent({
    taskId,
    workflowRunId,
    runtimeId: "openclaw-mcp-adapter",
    eventType: "run.started",
    status: "started",
    payload: { serverId: spec.serverId, pid: child.pid, instanceId },
  })
  await prisma.executionEvent.create({
    data: {
      eventId: startEvent.eventId,
      taskId,
      workflowRunId,
      runtimeId: "openclaw-mcp-adapter",
      eventType: "run.started",
      status: "started",
      timestamp: new Date(),
      payload: startEvent.payload as Prisma.InputJsonValue,
      version: "1.0",
      workspaceId: spec.workspaceId,
    },
  }).catch(() => {})

  // ─── 8. 创建 ActionReceipt（成功） ────────────────────────────────
  const receiptId = `rcpt-${crypto.randomUUID()}`
  await storeReceipt({
    receiptId,
    taskId,
    workflowRunId,
    connectorId: spec.serverId,
    idempotencyKey,
    outcome: "success",
    executedAt: new Date().toISOString(),
    response: { instanceId, pid: child.pid, leaseId, serverId: spec.serverId },
    compensationStrategy: "kill_process_and_release_lease",
    workspaceId: spec.workspaceId,
    traceId,
  }).catch(() => {})

  // ─── 9. 写 AuditLog mcp.server.started ────────────────────────────
  await writeAuditLog({
    actor,
    action: "mcp.server.started",
    targetType: "mcp_server",
    targetId: spec.serverId,
    detail: `MCP Server instance ${instanceId} started (pid=${child.pid}, lease=${leaseId})`,
    riskLevel,
    workspaceId: spec.workspaceId,
    traceId,
    workflowRunId,
  })

  // ─── 10. 绑定 exit 事件 → 自动重启 + RuntimeIncident ──────────────
  child.on("exit", (code, signal) => {
    handleProcessExit(instanceId, spec, code, signal)
  })
  child.on("error", (err) => {
    handleProcessError(instanceId, spec, err)
  })

  return {
    instanceId,
    serverId: spec.serverId,
    pid: child.pid,
    status: "running",
    startedAt: new Date().toISOString(),
    restartCount: 0,
    workspaceId: spec.workspaceId,
    leaseId,
    taskId,
    workflowRunId,
    traceId,
  }
}

/**
 * 列出所有 MCP Server 进程实例（从 Prisma RuntimeInstance 查询）。
 *
 * 服务重启后内存 Map 清空，但 Prisma 中 RuntimeInstance 仍保留。
 * 检测到内存无对应句柄的 healthy 实例 → 标记为 degraded。
 *
 * P0 数据链修复：workspaceId 必填，禁止 fallback 查询所有工作空间实例。
 * 调用方应先校验 ctx.workspaceId 存在，本函数作为防御性兜底。
 */
export async function listMcpInstances(workspaceId: string): Promise<MCPServerInstance[]> {
  const { prisma } = await import("@/lib/prisma")

  // 防御性兜底：workspaceId 必须存在，否则返回空数组（拒绝跨工作空间查询）
  if (!workspaceId) {
    return []
  }

  const instances = await prisma.runtimeInstance.findMany({
    where: {
      workspaceId,
      poolId: MCP_RUNTIME_POOL_ID,
    },
    orderBy: { startedAt: "desc" },
  })

  // P2：修 N+1 —— 一次 findMany 取回本 workspace 全部相关 RuntimeLease，
  // 按 runtimeId 建索引（orderBy grantedAt desc 保证 Map 首个条目即最新 lease），
  // 替代原先对每个实例逐条 findFirst（N 次查询 → 1 次）。
  const leases = await prisma.runtimeLease.findMany({
    where: {
      runtimeId: { in: instances.map((i) => i.runtimeId) },
    },
    orderBy: { grantedAt: "desc" },
  }).catch(() => [])

  const leaseByRuntimeId = new Map<string, (typeof leases)[number]>()
  for (const l of leases) {
    if (!leaseByRuntimeId.has(l.runtimeId)) {
      leaseByRuntimeId.set(l.runtimeId, l)
    }
  }

  const result: MCPServerInstance[] = []
  for (const inst of instances) {
    const handle = processHandleMap.get(inst.runtimeId)
    const isAlive = handle?.child?.pid && !handle.child.killed

    // 检测失联实例：DB 显示 healthy 但内存无句柄
    // RuntimeInstance.status 取值：starting | healthy | degraded | draining | dead
    // MCPServerInstance.status 取值：running | idle | error | stopped
    let status: MCPServerInstance["status"]
    if (inst.status === "healthy" && isAlive) {
      status = "running"
    } else if (inst.status === "healthy" && !isAlive) {
      // DB 显示 healthy 但内存无句柄 → 失联，标记 error
      status = "error"
      // 异步更新 DB（不阻塞查询）
      prisma.runtimeInstance.update({
        where: { runtimeId: inst.runtimeId },
        data: { status: "degraded" },
      }).catch(() => {})
    } else if (inst.status === "starting") {
      status = "idle"
    } else if (inst.status === "degraded") {
      status = "error"
    } else if (inst.status === "dead") {
      status = "stopped"
    } else {
      status = inst.status as MCPServerInstance["status"]
    }

    // 从 RuntimeLease 获取 taskId/workflowRunId/traceId（P2：Map 索引查找，不再逐实例查询）
    const lease = leaseByRuntimeId.get(inst.runtimeId) ?? null

    result.push({
      instanceId: inst.runtimeId,
      serverId: lease?.capabilityKey?.replace("mcp-server:", "") ?? "unknown",
      pid: handle?.child?.pid ?? 0,
      status,
      startedAt: inst.startedAt.toISOString(),
      restartCount: 0, // 从 RuntimeIncident 查询
      workspaceId: inst.workspaceId,
      lastError: undefined,
      leaseId: lease?.leaseId,
      taskId: lease?.taskId || undefined,
      workflowRunId: lease?.workflowRunId || undefined,
      traceId: undefined,
    })
  }

  return result
}

/**
 * 停止一个 MCP Server 进程实例。
 */
export async function stopMcpInstance(
  instanceId: string,
  actor: string = "system"
): Promise<{ ok: boolean; error?: string }> {
  const { prisma } = await import("@/lib/prisma")
  const { writeAuditLog } = await import("@/lib/server/audit")
  const { storeReceipt } = await import("@/lib/server/receipt-store")
  const { createExecutionEvent } = await import("@orrix/agent-os/adapter")

  const handle = processHandleMap.get(instanceId)

  // 从 Prisma 获取实例信息
  const instance = await prisma.runtimeInstance.findUnique({
    where: { runtimeId: instanceId },
  })

  if (!instance) {
    return { ok: false, error: `Instance ${instanceId} not found in RuntimeInstance` }
  }

  // 从 RuntimeLease 获取治理上下文
  const lease = await prisma.runtimeLease.findFirst({
    where: { runtimeId: instanceId },
    orderBy: { grantedAt: "desc" },
  }).catch(() => null)

  const taskId = lease?.taskId ?? ""
  const workflowRunId = lease?.workflowRunId ?? ""
  const traceId = crypto.randomUUID()
  const serverId = lease?.capabilityKey?.replace("mcp-server:", "") ?? instanceId

  try {
    // 清理重启定时器
    if (handle?.restartTimer) {
      clearTimeout(handle.restartTimer)
    }

    // 优雅停止进程
    if (handle?.child) {
      handle.child.kill("SIGTERM")
    }

    // 更新 RuntimeInstance status=draining → dead
    await prisma.runtimeInstance.update({
      where: { runtimeId: instanceId },
      data: { status: "dead" },
    })

    // 更新 RuntimeLease status=released
    if (lease) {
      await prisma.runtimeLease.update({
        where: { leaseId: lease.leaseId },
        data: { status: "released" },
      }).catch(() => {})
    }

    // 创建 ExecutionEvent run.completed
    const completeEvent = createExecutionEvent({
      taskId,
      workflowRunId,
      runtimeId: "openclaw-mcp-adapter",
      eventType: "run.completed",
      status: "completed",
      payload: { instanceId, serverId },
    })
    await prisma.executionEvent.create({
      data: {
        eventId: completeEvent.eventId,
        taskId,
        workflowRunId,
        runtimeId: "openclaw-mcp-adapter",
        eventType: "run.completed",
        status: "completed",
        timestamp: new Date(),
        payload: completeEvent.payload as Prisma.InputJsonValue,
        version: "1.0",
        workspaceId: instance.workspaceId,
      },
    }).catch(() => {})

    // 创建 ActionReceipt（成功）
    await storeReceipt({
      receiptId: `rcpt-${crypto.randomUUID()}`,
      taskId,
      workflowRunId,
      connectorId: serverId,
      idempotencyKey: `stop-${instanceId}-${Date.now()}`,
      outcome: "success",
      executedAt: new Date().toISOString(),
      response: { instanceId, action: "stopped" },
      workspaceId: instance.workspaceId,
      traceId,
    }).catch(() => {})

    // 写 AuditLog mcp.server.stopped
    await writeAuditLog({
      actor,
      action: "mcp.server.stopped",
      targetType: "mcp_server",
      targetId: serverId,
      detail: `MCP Server instance ${instanceId} stopped (pid=${handle?.child?.pid ?? "N/A"})`,
      riskLevel: "low",
      workspaceId: instance.workspaceId,
      traceId,
      workflowRunId,
    })

    // 清理内存句柄
    processHandleMap.delete(instanceId)

    return { ok: true }
  } catch (err) {
    return {
      ok: false,
      error: `Failed to stop instance ${instanceId}: ${err instanceof Error ? err.message : String(err)}`,
    }
  }
}

/**
 * 处理进程退出事件 — 自动重启（最多 3 次）+ 持久化 RuntimeIncident。
 */
function handleProcessExit(
  instanceId: string,
  spec: MCPServerSpec,
  code: number | null,
  signal: string | null,
): void {
  const handle = processHandleMap.get(instanceId)
  if (!handle) return

  const exitReason = signal ? `signal=${signal}` : `code=${code}`

  // 异步处理（不阻塞事件循环）
  ;(async () => {
    const { prisma } = await import("@/lib/prisma")
    const { writeAuditLog } = await import("@/lib/server/audit")
    const { createExecutionEvent } = await import("@orrix/agent-os/adapter")

    // 创建 RuntimeIncident（持久化故障记录）
    try {
      await prisma.runtimeIncident.create({
        data: {
          incidentId: `inc-${crypto.randomUUID()}`,
          runtimeId: instanceId,
          type: "process_crash",
          severity: "medium",
          status: "open",
          reason: `MCP Server ${spec.serverId} process exited (${exitReason})`,
          workspaceId: spec.workspaceId,
        },
      })
    } catch {
      // 持久化失败不阻断
    }

    // 重启次数超限 → 标记 dead + 写 mcp.server.failed
    // 从 RuntimeIncident 查询当前重启次数
    const incidentCount = await prisma.runtimeIncident.count({
      where: {
        runtimeId: instanceId,
        type: "process_crash",
      },
    }).catch(() => 0)

    if (incidentCount > MAX_RESTART_COUNT) {
      // 更新 RuntimeInstance 为 dead
      await prisma.runtimeInstance.update({
        where: { runtimeId: instanceId },
        data: { status: "dead" },
      }).catch(() => {})

      // 创建 ExecutionEvent run.failed
      const failEvent = createExecutionEvent({
        taskId: spec.taskId,
        workflowRunId: spec.workflowRunId,
        runtimeId: "openclaw-mcp-adapter",
        eventType: "run.failed",
        status: "failed",
        payload: { serverId: spec.serverId, instanceId, exitReason, incidentCount },
        error: `Process failed after ${MAX_RESTART_COUNT} restarts (${exitReason})`,
      })
      await prisma.executionEvent.create({
        data: {
          eventId: failEvent.eventId,
          taskId: spec.taskId,
          workflowRunId: spec.workflowRunId,
          runtimeId: "openclaw-mcp-adapter",
          eventType: "run.failed",
          status: "failed",
          timestamp: new Date(),
          payload: failEvent.payload as Prisma.InputJsonValue,
          version: "1.0",
          workspaceId: spec.workspaceId,
        },
      }).catch(() => {})

      await writeAuditLog({
        actor: "system",
        action: "mcp.server.failed",
        targetType: "mcp_server",
        targetId: spec.serverId,
        detail: `MCP Server ${spec.serverId} (instance=${instanceId}) failed after ${MAX_RESTART_COUNT} restarts (${exitReason})`,
        riskLevel: "high",
        workspaceId: spec.workspaceId,
        traceId: spec.traceId,
        workflowRunId: spec.workflowRunId,
      }).catch(() => {})

      // 清理内存句柄
      processHandleMap.delete(instanceId)
      return
    }

    // 自动重启
    handle.restartTimer = setTimeout(() => {
      try {
        const newChild = spawn(spec.command, spec.args, {
          env: { ...process.env, ...spec.env },
          stdio: ["pipe", "pipe", "pipe"],
        })

        if (!newChild.pid) {
          prisma.runtimeInstance.update({
            where: { runtimeId: instanceId },
            data: { status: "dead" },
          }).catch(() => {})
          return
        }

        handle.child = newChild

        // 更新 RuntimeInstance 心跳
        prisma.runtimeInstance.update({
          where: { runtimeId: instanceId },
          data: { status: "healthy", lastHeartbeatAt: new Date() },
        }).catch(() => {})

        // P2 修复：自动重启成功 → 关闭该实例全部 open 的 process_crash incident（半自动闭环）
        prisma.runtimeIncident.updateMany({
          where: { runtimeId: instanceId, type: "process_crash", status: "open" },
          data: {
            status: "auto_resolved",
            resolvedBy: "runtime",
            resolution: `自动重启成功 (exit=${exitReason})`,
            resolvedAt: new Date(),
          },
        }).catch(() => {})

        // 重新绑定 exit 事件
        newChild.on("exit", (c, s) => handleProcessExit(instanceId, spec, c, s))
        newChild.on("error", (err) => handleProcessError(instanceId, spec, err))
      } catch (err) {
        prisma.runtimeInstance.update({
          where: { runtimeId: instanceId },
          data: { status: "dead" },
        }).catch(() => {})
      }
    }, RESTART_DELAY_MS)
  })().catch(() => {
    // 整个异步流程失败不阻断
  })
}

/**
 * 处理进程 error 事件。
 */
function handleProcessError(
  instanceId: string,
  spec: MCPServerSpec,
  err: Error,
): void {
  // 异步更新 RuntimeInstance + 创建 RuntimeIncident
  ;(async () => {
    const { prisma } = await import("@/lib/prisma")
    await prisma.runtimeIncident.create({
      data: {
        incidentId: `inc-${crypto.randomUUID()}`,
        runtimeId: instanceId,
        type: "health_check_failed",
        severity: "medium",
        status: "open",
        reason: `MCP Server ${spec.serverId} process error: ${err.message}`,
        workspaceId: spec.workspaceId,
      },
    }).catch(() => {})
  })().catch(() => {})
}

// ============================================================
// MCP 健康巡检（2026-09-01）
// ============================================================

/** 单个 Server 巡检结果。 */
export interface McpProbeResult {
  name: string
  transport: MCPTransport
  /** true = probe 成功且工具/资源清单可解析 */
  ok: boolean
  /** Gateway 层连接状态（来自 listServerStatus） */
  connected: boolean
  toolsCount: number
  resourcesCount: number
  latencyMs: number | null
  error?: string
}

/** 全量巡检汇总。 */
export interface McpHealthSummary {
  total: number
  healthy: number
  degraded: number
  results: McpProbeResult[]
  /** 服务器时间戳（ISO-8601） */
  checkedAt: string
}

/** 全量巡检有界并发度（probe 每次独立 spawn CLI，并发过高会拖垮宿主机）。 */
const MCP_PROBE_CONCURRENCY = 3

/**
 * 对全部已注册 MCP Server 执行健康巡检（probe 能力清单 + 连接状态合并）。
 *
 * - 有界并发 MCP_PROBE_CONCURRENCY（probe 每次独立 spawn CLI 子进程）
 * - 单 Server 超时 90s（probeServer 内部 60s + CLI 冷启动与并发排队余量）
 * - status 缓存 30s TTL 内复用（与「刷新」按钮一致，不重复全量探测）
 *
 * @param opts.scheduled true 表示由 cron 触发（仅影响返回摘要语义，不改变行为）
 */
export async function probeAllMcpServers(
  opts: { scheduled?: boolean } = {},
): Promise<McpHealthSummary> {
  const gateway = createGatewayClientInstance()
  const adapter = new MCPRegistryAdapter(gateway)

  const [servers, statuses] = await Promise.all([
    adapter.listServers(),
    adapter.listServerStatus(),
  ])

  const statusMap = new Map(statuses.map((s) => [s.name, s]))

  // 有界并发：分批 probe（每批 MCP_PROBE_CONCURRENCY 个）
  const results: McpProbeResult[] = []
  for (let i = 0; i < servers.length; i += MCP_PROBE_CONCURRENCY) {
    const batch = servers.slice(i, i + MCP_PROBE_CONCURRENCY)
    const batchResults = await Promise.all(
      batch.map(async (srv): Promise<McpProbeResult> => {
        const st = statusMap.get(srv.name)
        const startedAt = Date.now()
        try {
          const capabilities = await withTimeout(
            adapter.probeServer(srv.name),
            90_000,
            `probe ${srv.name} 超时（90s）`,
          )
          const latencyMs = Date.now() - startedAt
          if (!capabilities) {
            return {
              name: srv.name,
              transport: srv.transport,
              ok: false,
              connected: st?.connected ?? false,
              toolsCount: 0,
              resourcesCount: 0,
              latencyMs,
              error: st?.error ?? "Server 未连接或探测超时",
            }
          }
          return {
            name: srv.name,
            transport: srv.transport,
            ok: true,
            // probe 成功 = MCP Server 真实完成握手并返回能力清单，必然已连接；
            // st.connected 来自 status 缓存/降级路径，不可作为连接依据
            //（2026-09-10 实证：probe 通过 11 tools 却显示「未连接」）
            connected: true,
            toolsCount: capabilities.tools.length,
            resourcesCount: capabilities.resources.length,
            latencyMs,
          }
        } catch (err) {
          return {
            name: srv.name,
            transport: srv.transport,
            ok: false,
            connected: st?.connected ?? false,
            toolsCount: 0,
            resourcesCount: 0,
            latencyMs: null,
            error: err instanceof Error ? err.message : String(err),
          }
        }
      }),
    )
    results.push(...batchResults)
  }

  const healthy = results.filter((r) => r.ok).length
  return {
    total: results.length,
    healthy,
    degraded: results.length - healthy,
    results,
    checkedAt: new Date().toISOString(),
  }
}

/** 带超时的 Promise 包装（超时抛 Error，原 promise 结果被丢弃）。 */
function withTimeout<T>(promise: Promise<T>, timeoutMs: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), timeoutMs)
    promise.then(
      (v) => {
        clearTimeout(timer)
        resolve(v)
      },
      (e) => {
        clearTimeout(timer)
        reject(e)
      },
    )
  })
}

/** mcp-registry 模块内复用的 Gateway 客户端工厂（避免路由层反向依赖）。 */
function createGatewayClientInstance(): GatewayClient {
  // gateway-client 仅被类型引用，运行时惰性 require 避免测试环境 CLI 依赖
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const mod = require("./gateway-client") as typeof import("./gateway-client")
  return mod.createGatewayClient()
}

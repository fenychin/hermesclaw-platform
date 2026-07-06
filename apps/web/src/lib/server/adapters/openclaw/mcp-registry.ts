/**
 * MCP Registry Adapter — M6b 阶段 + M11.2 #7 调用契约修正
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
 * ## M11.2 #7 调用契约修正
 *
 * 此前 6 个方法均通过 `gateway.call("mcp/xxx", params, timeout)` 双参/三参调用，
 * 但 `GatewayClient.call` 是单参签名（`call(method: string)`），导致
 * TS2554 错误（4 处：mcp/show / mcp/add / mcp/unset / mcp/probe）。
 *
 * 修复策略：复用 GatewayClient 已有的具体 CLI 桥接方法（与 M11.2 #6
 * DevicePairingAdapter 修复模式完全对齐），不扩展 GatewayClient.call 签名。
 *
 * @module apps/web
 */

import type { GatewayClient } from "./gateway-client"

// ============================================================
// 类型定义
// ============================================================

/** MCP Server 传输方式。 */
export type MCPTransport = "stdio" | "sse" | "streamableHttp"

/** MCP Server 配置。 */
export interface MCPServerConfig {
  /** Server 名称（OpenClaw mcp.servers 配置中的 key）。 */
  name: string
  /** 传输方式。 */
  transport: MCPTransport
  /** 启动命令（仅 stdio transport）。 */
  command?: string
  /** 命令参数（仅 stdio transport）。 */
  args?: string[]
  /** URL（仅 sse/streamableHttp transport）。 */
  url?: string
  /** 环境变量注入。 */
  env?: Record<string, string>
  /** 工具过滤：仅包含这些工具。 */
  includeTools?: string[]
  /** 工具过滤：排除这些工具。 */
  excludeTools?: string[]
  /** 是否自动启动。 */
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
// MCPRegistryAdapter
// ============================================================

export class MCPRegistryAdapter {
  private readonly gateway: GatewayClient

  constructor(gateway: GatewayClient) {
    this.gateway = gateway
  }

  // ============================================================
  // 查询
  // ============================================================

  /**
   * 查询所有已配置的 MCP Server 列表。
   */
  async listServers(): Promise<MCPServerConfig[]> {
    try {
      // 通过专用 CLI 桥接方法（spawnSync `openclaw mcp list`）。
      // 返回 stdout 字符串，由适配器解析为 JSON（与 mcp/unset 写入端语义对齐）。
      const stdout = await this.gateway.listMCPServers()
      const parsed = this.parseMCPJsonResponse(stdout) as { servers?: Array<Record<string, unknown>> } | null
      const servers = parsed?.servers ?? []

      return servers.map((s) => ({
        name: (s.name as string) ?? "unknown",
        transport: (s.transport as MCPTransport) ?? "stdio",
        command: s.command as string | undefined,
        args: s.args as string[] | undefined,
        url: s.url as string | undefined,
        env: s.env as Record<string, string> | undefined,
        includeTools: s.includeTools as string[] | undefined,
        excludeTools: s.excludeTools as string[] | undefined,
        autoStart: s.autoStart as boolean | undefined,
      }))
    } catch (err) {
      console.error("[MCPRegistryAdapter] listServers 失败:", err instanceof Error ? err.message : String(err))
      return []
    }
  }

  /**
   * 查询单个 MCP Server 的详细配置。
   */
  async getServer(name: string): Promise<MCPServerConfig | null> {
    try {
      // 通过专用 CLI 桥接方法（spawnSync `openclaw mcp show --name <name>`）。
      const stdout = await this.gateway.showMCPServer(name)
      const result = this.parseMCPJsonResponse(stdout) as Record<string, unknown> | null
      if (!result || !result.name) return null

      return {
        name: result.name as string,
        transport: (result.transport as MCPTransport) ?? "stdio",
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

  /**
   * 查询所有 MCP Server 的连接状态。
   *
   * 每个 Server 独立查询，一个失败不影响其他。
   * 这是"故障隔离"基本健壮性要求的实现。
   */
  async listServerStatus(): Promise<MCPServerStatus[]> {
    try {
      // 通过专用 CLI 桥接方法（spawnSync `openclaw mcp status`）。
      const stdout = await this.gateway.mcpStatus()
      const parsed = this.parseMCPJsonResponse(stdout) as { servers?: Array<Record<string, unknown>> } | null
      const servers = parsed?.servers ?? []

      return servers.map((s) => ({
        name: (s.name as string) ?? "unknown",
        transport: (s.transport as MCPTransport) ?? "stdio",
        connected: (s.connected as boolean) ?? false,
        lastConnectedAt: s.lastConnectedAt as string | undefined,
        error: s.error as string | undefined,
        toolsCount: s.toolsCount as number | undefined,
        resourcesCount: s.resourcesCount as number | undefined,
      }))
    } catch (err) {
      console.error("[MCPRegistryAdapter] listServerStatus 失败:", err instanceof Error ? err.message : String(err))
      return []
    }
  }

  // ============================================================
  // 管理
  // ============================================================

  /**
   * 添加或更新一个 MCP Server 配置。
   *
   * @param config - Server 配置
   * @param secrets - 凭据注入（来自 Prisma secrets 表）
   */
  async addServer(config: MCPServerConfig, secrets?: Record<string, string>): Promise<{ ok: boolean; error?: string }> {
    try {
      // 合并 secrets 中的环境变量。
      // 注意：仅当 config.env 或 secrets 有非空内容时才构造 env 对象，
      // 避免把空对象 {} 传给 addMCPServer 触发 env 注入逻辑。
      let env: Record<string, string> | undefined
      if (config.env && Object.keys(config.env).length > 0) {
        env = { ...config.env }
      }
      if (secrets && Object.keys(secrets).length > 0) {
        env = { ...(env ?? {}), ...secrets }
      }

      // 通过专用 CLI 桥接方法（spawnSync `openclaw mcp add ...`）。
      // env 通过 GatewayClient.addMCPServer 的 options.env 注入（OPENCLAW_MCP_SERVER_ENV），
      // 不出现在 argv 中（避免进程列表泄露）。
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
      return { ok: true }
    } catch (err) {
      return {
        ok: false,
        error: `添加 MCP Server ${config.name} 失败: ${err instanceof Error ? err.message : String(err)}`,
      }
    }
  }

  /**
   * 删除一个 MCP Server 配置。
   */
  async removeServer(name: string): Promise<{ ok: boolean; error?: string }> {
    try {
      // 通过专用 CLI 桥接方法（spawnSync `openclaw mcp unset --name <name>`）。
      await this.gateway.removeMCPServer(name)
      return { ok: true }
    } catch (err) {
      return {
        ok: false,
        error: `删除 MCP Server ${name} 失败: ${err instanceof Error ? err.message : String(err)}`,
      }
    }
  }

  // ============================================================
  // 能力探测
  // ============================================================

  /**
   * 探测 MCP Server 的连接性与能力。
   *
   * @param name - MCP Server 名称
   * @returns 能力清单（tools + resources），失败时返回空清单
   */
  async probeServer(name: string): Promise<MCPServerCapabilities | null> {
    try {
      // 通过专用 CLI 桥接方法（spawnSync `openclaw mcp probe --name <name>`），
      // 使用 30000ms 超时（M11.2 #7 保留原调用方语义）。
      const stdout = await this.gateway.probeMCPServer(name, 30000)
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
  // 内部辅助
  // ============================================================

  /**
   * 解析 GatewayClient CLI 桥接方法返回的 stdout 字符串为 JSON。
   *
   * openclaw CLI 输出包含 ANSI 颜色码和日志行，需从 stdout 中提取
   * JSON 顶层对象（与 GatewayClient.call 内部一致的正则提取策略）。
   *
   * @returns 解析后的对象；解析失败返回 null（调用方按"无数据"处理）。
   */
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

/**
 * 创建 MCP Registry Adapter 实例。
 *
 * @param gateway - Gateway 客户端（需已连接）
 */
export function createMCPRegistryAdapter(gateway: GatewayClient): MCPRegistryAdapter {
  return new MCPRegistryAdapter(gateway)
}

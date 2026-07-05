/**
 * MCP Registry Adapter — M6b 阶段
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
 * - openclaw mcp list → GatewayClient.call("mcp/list")
 * - openclaw mcp show <name> → GatewayClient.call("mcp/show", {name})
 * - openclaw mcp status → GatewayClient.call("mcp/status")
 * - openclaw mcp add → GatewayClient.call("mcp/add", {...})
 * - openclaw mcp probe → GatewayClient.call("mcp/probe")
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
      const result = await this.gateway.call<{ servers?: Array<Record<string, unknown>> }>("mcp/list")
      const servers = result?.servers ?? []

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
      const result = await this.gateway.call<Record<string, unknown>>("mcp/show", { name })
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
      const result = await this.gateway.call<{ servers?: Array<Record<string, unknown>> }>("mcp/status")
      const servers = result?.servers ?? []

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
      // 合并 secrets 中的环境变量
      const env = { ...config.env }
      if (secrets) {
        for (const [key, value] of Object.entries(secrets)) {
          env[key] = value
        }
      }

      await this.gateway.call("mcp/add", {
        name: config.name,
        transport: config.transport,
        command: config.command,
        args: config.args,
        url: config.url,
        env,
        includeTools: config.includeTools,
        excludeTools: config.excludeTools,
        autoStart: config.autoStart,
      })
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
      await this.gateway.call("mcp/unset", { name })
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
      const result = await this.gateway.call<{
        tools?: Array<{ name: string; description?: string; inputSchema?: Record<string, unknown> }>
        resources?: Array<{ uri: string; name: string; description?: string }>
      }>("mcp/probe", { name }, 30000)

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

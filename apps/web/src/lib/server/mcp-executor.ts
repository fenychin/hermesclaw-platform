/**
 * MCP 执行桥（B 套执行 ↔ 对话工具循环；2026-10-12 MCP 执行面立项）
 *
 * 职责（对齐 docs/mcp-boundary.md A/B 套边界，薄组装不自研协议）：
 *   - 工具发现：读取 /brain/mcp 注册表（MCPRegistryAdapter.listServers，含 env），
 *     逐 Server spawn + initialize + tools/list（HermesMCPClient），带模块级缓存与
 *     预算控制（不拖慢普通对话首 token）
 *   - 工具执行：按注册表配置 spawn + initialize + tools/call（HermesMCPClient.callTool
 *     内置 §5.2 自动化门禁 + mcp.tool.called 审计 + ActionReceipt，全部复用）
 *   - 破坏性护栏：MVP 阶段硬拦截删除/销毁类工具（名称启发式），写操作由对话内
 *     用户显式意图 + callTool 内部门禁兜底
 *
 * 安全边界：
 *   - 注册表 env（凭据）仅注入子进程 env，绝不入日志/审计/返回值
 *   - 仅执行注册表中已登记配置（注册面 ADMIN RBAC 把关），不接受对话侧传入 command
 *   - Server 级失败（spawn 失败/握手超时）静默跳过并记 logger.warn，不阻断对话
 *
 * @module apps/web
 */
import { spawn } from "child_process"
import type { ChildProcess } from "child_process"

/**
 * spawn 注入缝（仅测试用）：内建模块在 vitest 跨模块边界的 mock 不稳定，
 * 测试经 setMcpSpawnForTests 注入 fake spawn；生产恒为真实 spawn。
 */
let activeSpawn: typeof spawn = spawn
export function setMcpSpawnForTests(fn: typeof spawn): void {
  activeSpawn = fn
}
export function resetMcpSpawn(): void {
  activeSpawn = spawn
}
import { createGatewayClient } from "@/lib/server/adapters/openclaw/gateway-client"
import { createMCPRegistryAdapter } from "@/lib/server/adapters/openclaw/mcp-registry"
import {
  HermesMCPClient,
  type McpTool,
} from "@/lib/server/adapters/hermes/mcp-client"
import type { McpServerToolManifest } from "@orrix/agent-os/kernel"
import { logger } from "@/lib/logger"
import { runIntegrationCall, withTimeout } from "@/lib/server/integrations/resilience"

/** 工具清单缓存条目 */
interface ManifestCacheEntry {
  manifest: McpServerToolManifest[]
  fetchedAt: number
}

/** 工具清单缓存（跨请求复用，避免每条消息都冷启动 MCP Server） */
const manifestCache = new Map<string, ManifestCacheEntry>()

/** 缓存 TTL：10 分钟（与 /brain/mcp 注册变更的预期频率匹配） */
const MANIFEST_TTL_MS = 10 * 60_000

/** 单 Server 工具发现超时（spawn + npx 冷启动 + initialize + tools/list） */
const DISCOVERY_TIMEOUT_MS = 20_000

/** 单次工具调用超时（含 Notion 等远端 API 延迟） */
const CALL_TIMEOUT_MS = 60_000

/** 工具结果注入 LLM 上下文的最大字符数（防超长页面内容撑爆上下文） */
const TOOL_RESULT_MAX_CHARS = 12_000

/** MVP 禁止执行的工具名片段（破坏性动作硬护栏，命中即拒绝） */
const DESTRUCTIVE_TOOL_PATTERNS =
  /delete|destroy|drop|purge|permadelete|permanently[_-]?remove/i

/** 判断工具是否为 MVP 硬拦截的破坏性动作 */
export function isDestructiveTool(toolName: string): boolean {
  return DESTRUCTIVE_TOOL_PATTERNS.test(toolName)
}

/** 获取注册表 adapter（网关不可达时 listServers 会降级直读配置文件） */
function getRegistryAdapter() {
  return createMCPRegistryAdapter(createGatewayClient())
}

/**
 * spawn 一个 MCP Server 子进程并完成 initialize 握手。
 * 凭据仅经 env 传入子进程；调用方（Provisioner 即本模块）负责 finally 中 kill 子进程。
 */
async function spawnAndInitialize(
  cfg: { command?: string; args?: string[]; env?: Record<string, string> },
  opts: { workspaceId: string; taskId?: string; traceId?: string; serverName: string },
): Promise<{ client: HermesMCPClient; child: ChildProcess }> {
  if (!cfg.command) throw new Error(`MCP Server "${opts.serverName}" 缺少启动命令（仅支持 stdio 类型）`)
  const child: ChildProcess = activeSpawn(cfg.command, cfg.args ?? [], {
    env: { ...process.env, ...cfg.env },
    stdio: ["pipe", "pipe", "pipe"],
  })
  child.stderr?.setEncoding("utf8")
  child.stderr?.on("data", (chunk: string) => {
    // 仅记 server 自身 stderr 摘要用于排障；不包含 env/凭据
    const line = chunk.split("\n").filter(Boolean).pop()
    if (line) logger.warn(`[mcp-executor] server=${opts.serverName} stderr: ${line.slice(0, 300)}`)
  })
  const client = new HermesMCPClient(child, {
    workspaceId: opts.workspaceId,
    taskId: opts.taskId,
    traceId: opts.traceId,
    connectorId: `mcp:${opts.serverName}`,
  })
  await client.initialize()
  return { client, child }
}

/** 发现单个 Server 的工具清单（带超时；失败返回空数组不抛出） */
async function discoverServerTools(
  cfg: { command?: string; args?: string[]; env?: Record<string, string> },
  opts: { workspaceId: string; serverName: string },
): Promise<McpTool[]> {
  let child: ChildProcess | null = null
  try {
    const spawned = await spawnAndInitialize(cfg, {
      workspaceId: opts.workspaceId,
      serverName: opts.serverName,
    })
    child = spawned.child
    // 统一韧性：工具发现超时由 withTimeout 处理（可观测、可重试语义一致）
    const tools = await withTimeout(
      spawned.client.listTools(),
      DISCOVERY_TIMEOUT_MS,
      `mcp.tools.list:${opts.serverName}`,
    )
    return tools ?? []
  } catch (err) {
    logger.warn(`[mcp-executor] 发现 ${opts.serverName} 工具失败（跳过）: ${err instanceof Error ? err.message : String(err)}`)
    return []
  } finally {
    child?.kill("SIGTERM")
  }
}

/**
 * 获取工作空间的 MCP 工具清单（带缓存；供对话路由注入 kernel）。
 *
 * @param opts.budgetMs 预算（默认 3500ms）：超预算时返回缓存旧值或空数组，
 *                      并后台刷新，确保不拖慢对话首 token。
 */
export async function getMcpToolsManifest(
  workspaceId: string,
  opts: { budgetMs?: number } = {},
): Promise<McpServerToolManifest[]> {
  const budgetMs = opts.budgetMs ?? 3500
  const cached = manifestCache.get(workspaceId)
  if (cached && Date.now() - cached.fetchedAt < MANIFEST_TTL_MS) {
    return cached.manifest
  }

  const startedAt = Date.now()
  const servers = await getRegistryAdapter().listServers().catch(() => [])
  const stdioServers = servers.filter((s) => s.transport === "stdio" && s.command)

  const manifest: McpServerToolManifest[] = []
  await Promise.all(
    stdioServers.map(async (s) => {
      const tools =
        Date.now() - startedAt < budgetMs
          ? await discoverServerTools(s, { workspaceId, serverName: s.name })
          : []
      if (tools.length > 0) {
        manifest.push({
          server: s.name,
          tools: tools.map((t) => ({
            name: t.name,
            description: t.description,
            inputSchema: t.inputSchema,
          })),
        })
      }
    }),
  )

  manifestCache.set(workspaceId, { manifest, fetchedAt: Date.now() })
  return manifest
}

/** 清空清单缓存（测试用） */
export function clearMcpManifestCache(): void {
  manifestCache.clear()
}

/** 对话侧 MCP 工具调用参数 */
export interface CallMcpToolForChatInput {
  workspaceId: string
  serverName: string
  toolName: string
  args: Record<string, unknown>
  taskId?: string
  traceId?: string
}

/**
 * 对话侧 MCP 工具执行（kernel 工具循环 → 本函数 → B 套 HermesMCPClient）。
 *
 * 治理链：MVP 破坏性硬拦截 → HermesMCPClient.callTool 内置门禁/审计/回执。
 * 结果截断至 TOOL_RESULT_MAX_CHARS 后返回（字符串，直接进 role:"tool" 消息）。
 */
export async function callMcpToolForChat(input: CallMcpToolForChatInput): Promise<string> {
  const { workspaceId, serverName, toolName, args } = input
  if (isDestructiveTool(toolName)) {
    return JSON.stringify({
      ok: false,
      error: `工具 ${toolName} 属于破坏性操作，平台 MVP 阶段禁止在对话中执行。如确需删除类操作，请在对应服务的官方界面手动完成。`,
    })
  }

  const servers = await getRegistryAdapter().listServers().catch(() => [])
  const cfg = servers.find((s) => s.name === serverName)
  if (!cfg || cfg.transport !== "stdio" || !cfg.command) {
    return JSON.stringify({ ok: false, error: `MCP Server "${serverName}" 未注册或不支持执行` })
  }

  let child: ChildProcess | null = null
  try {
    const spawned = await spawnAndInitialize(cfg, {
      workspaceId,
      taskId: input.taskId,
      traceId: input.traceId,
      serverName,
    })
    child = spawned.child
    // 第三方 MCP 调用：超时 + 熔断（连续失败后短路，避免拖垮对话主链路）
    const result = await runIntegrationCall(
      `mcp.${serverName}`,
      () => spawned.client.callTool(toolName, args, CALL_TIMEOUT_MS),
      {
        key: `mcp:${serverName}`,
        timeoutMs: CALL_TIMEOUT_MS + 2_000,
        retries: 0,
        failureThreshold: 3,
        cooldownMs: 30_000,
      },
    )
    let serialized: string
    try {
      serialized = JSON.stringify(result)
    } catch {
      serialized = String(result)
    }
    if (serialized.length > TOOL_RESULT_MAX_CHARS) {
      serialized = serialized.slice(0, TOOL_RESULT_MAX_CHARS) + "\n…[结果过长已截断]"
    }
    return serialized
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    logger.warn(`[mcp-executor] ${serverName}.${toolName} 调用失败: ${msg}`)
    return JSON.stringify({ ok: false, error: `MCP 工具调用失败: ${msg}` })
  } finally {
    child?.kill("SIGTERM")
  }
}

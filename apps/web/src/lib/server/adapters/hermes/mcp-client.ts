/**
 * HermesMCPClient —— JSON-RPC 2.0 over stdio 客户端
 *
 * 通过 child_process.spawn 启动的 Hermes Agent 子进程的 stdin/stdout
 * 交换 JSON-RPC 2.0 消息，实现 MCP 协议握手与工具调用。
 *
 * ## MCP 协议版本
 *
 * 对齐 MCP 规范 2025-06-18（JSON-RPC 2.0 over stdio）。
 *
 * ## v3.44 增强：callTool 审计 + ActionReceipt
 *
 * - callTool 增加 workflowRunId/taskId/traceId 绑定
 * - 成功/失败均写 AuditLog `mcp.tool.called`
 * - 成功/失败均写 ActionReceipt（通过 storeReceipt）
 * - 符合 AGENTS.md §3.4（所有外部动作必须产生 ActionReceipt）
 *
 * ## 已知限制
 *
 * - 当前 hermes mcp serve 只暴露约 10 个"消息类"工具
 *   （conversations_list / messages_read / messages_send / events_poll /
 *   events_wait 等），面向"消息网关桥接"场景。
 *   不包含 memory 读写工具，也不包含通用 skill/tool 执行能力。
 * - 不支持 MCP 的 server→client 请求（双向通信），仅支持 client→server
 *   请求/通知 + server 响应。
 *
 * ## 设计约束
 *
 * - 此文件属于 apps/web 适配层，可 import Prisma / hermes-runtime-pool
 * - 不修改 hermes-runtime-pool 内部实现（通过 ProcessProvisioner 暴露的
 *   child_process handle 进行通信）
 * - 凭据管理由 ProcessProvisioner.secretsProvider 回调处理，此处不参与
 *
 * @module hermes-adapter
 */

import type { ChildProcess } from "child_process"
import crypto from "crypto"
import { Writable } from "stream"
import type { TaskEnvelope } from "@orrix/agent-os/event-contracts"

// ============================================================
// JSON-RPC 2.0 类型
// ============================================================

/** JSON-RPC 2.0 请求。 */
interface JsonRpcRequest {
  jsonrpc: "2.0"
  id: number | string
  method: string
  params?: Record<string, unknown>
}

/** JSON-RPC 2.0 通知（无 id）。 */
interface JsonRpcNotification {
  jsonrpc: "2.0"
  method: string
  params?: Record<string, unknown>
}

/** JSON-RPC 2.0 成功响应。 */
interface JsonRpcSuccessResponse {
  jsonrpc: "2.0"
  id: number | string
  result: unknown
}

/** JSON-RPC 2.0 错误响应。 */
interface JsonRpcErrorResponse {
  jsonrpc: "2.0"
  id: number | string
  error: {
    code: number
    message: string
    data?: unknown
  }
}

type JsonRpcResponse = JsonRpcSuccessResponse | JsonRpcErrorResponse

// ============================================================
// MCP 协议类型
// ============================================================

/** MCP Initialize 请求参数。 */
interface McpInitializeParams {
  protocolVersion: string
  capabilities: Record<string, unknown>
  clientInfo: {
    name: string
    version: string
  }
}

/** MCP Tool 定义。 */
export interface McpTool {
  name: string
  description?: string
  inputSchema: Record<string, unknown>
}

/** MCP Tools/List 响应 result。 */
interface McpToolsListResult {
  tools: McpTool[]
}

/** MCP Resources/List 响应 result。 */
interface McpResourcesListResult {
  resources: Array<{
    uri: string
    name: string
    description?: string
    mimeType?: string
  }>
}

// ============================================================
// 内部类型
// ============================================================

/** 待处理请求条目。 */
interface PendingRequest {
  resolve: (value: unknown) => void
  reject: (reason: Error) => void
  timeout: ReturnType<typeof setTimeout>
}

/** MCP Client 选项。 */
export interface McpClientOptions {
  /** 请求默认超时（毫秒）。默认 30000。 */
  defaultTimeoutMs?: number
  /** 是否在 stdout 上输出调试日志。 */
  debug?: boolean
  /** v3.44 工作空间 ID（用于 AuditLog + ActionReceipt 租户隔离）。 */
  workspaceId?: string
  /** v3.44 关联任务 ID（§3.4 所有执行操作必须绑定 taskId）。 */
  taskId?: string
  /** v3.44 关联工作流运行 ID（§v3.28 四层日志链顶层关联）。 */
  workflowRunId?: string
  /** v3.44 端到端追踪 ID。 */
  traceId?: string
  /** v3.44 连接器 ID（用于 ActionReceipt.connectorId）。 */
  connectorId?: string
}

// ============================================================
// HermesMCPClient
// ============================================================

export class HermesMCPClient {
  private readonly child: ChildProcess
  private readonly defaultTimeoutMs: number
  private readonly debug: boolean
  private readonly workspaceId?: string
  private readonly taskId?: string
  private readonly workflowRunId?: string
  private readonly traceId?: string
  private readonly connectorId?: string
  private nextId = 1
  private readonly pending = new Map<number | string, PendingRequest>()
  private buffer = ""
  private initialized = false

  /** stdout 可读流（用于直接 pipe 到 SSE 等场景）。 */
  readonly stdout: ReadableStream<Uint8Array> | null

  constructor(child: ChildProcess, options: McpClientOptions = {}) {
    this.child = child
    this.defaultTimeoutMs = options.defaultTimeoutMs ?? 30_000
    this.debug = options.debug ?? false
    this.workspaceId = options.workspaceId
    this.taskId = options.taskId
    this.workflowRunId = options.workflowRunId
    this.traceId = options.traceId
    this.connectorId = options.connectorId
    this.stdout = child.stdout
      ? new ReadableStream({
          start: (controller) => {
            child.stdout!.on("data", (chunk: Buffer) => {
              controller.enqueue(new Uint8Array(chunk))
            })
            child.on("exit", () => {
              try { controller.close() } catch { /* 可能已关闭 */ }
            })
          },
        })
      : null

    this.setupStdoutParser()
  }

  // ============================================================
  // 公开 API：initialize —— MCP 握手
  // ============================================================

  /**
   * 执行 MCP initialize 握手。
   *
   * 1. 发送 initialize 请求
   * 2. 等待 initialize 响应
   * 3. 发送 initialized 通知
   *
   * 必须在任何 tools/call 之前调用。
   */
  async initialize(): Promise<{ protocolVersion: string; serverCapabilities: Record<string, unknown> }> {
    if (this.initialized) {
      throw new Error("[HermesMCPClient] 已经初始化，不能重复调用 initialize()")
    }

    const params: McpInitializeParams = {
      protocolVersion: "2025-06-18",
      capabilities: {
        tools: {},     // 声明客户端支持 tools 能力
        resources: {}, // 声明客户端支持 resources 能力
      },
      clientInfo: {
        name: "hermesclaw",
        version: "1.0.0",
      },
    }

    const result = await this.request("initialize", params as unknown as Record<string, unknown>)
    const initResult = result as { protocolVersion: string; capabilities: Record<string, unknown> }

    // 发送 initialized 通知
    this.notify("notifications/initialized", {})

    this.initialized = true
    this.log(`MCP 握手完成: protocolVersion=${initResult.protocolVersion}`)

    return {
      protocolVersion: initResult.protocolVersion,
      serverCapabilities: initResult.capabilities,
    }
  }

  // ============================================================
  // 公开 API：listTools —— 列出可用工具
  // ============================================================

  /** 列出当前 Hermes MCP server 暴露的所有工具。 */
  async listTools(): Promise<McpTool[]> {
    const result = await this.request("tools/list", {}) as McpToolsListResult
    return result.tools ?? []
  }

  // ============================================================
  // 公开 API：callTool —— 调用 MCP 工具（v3.44 含审计 + ActionReceipt）
  // ============================================================

  /**
   * 调用一个 MCP 工具。
   *
   * v3.44 增强：
   * - 成功/失败均写 AuditLog `mcp.tool.called`
   * - 成功/失败均写 ActionReceipt（通过 storeReceipt）
   * - 绑定 workflowRunId/taskId/traceId（§3.4 + §v3.28）
   *
   * @param toolName - 工具名称（如 "messages_send"）
   * @param args - 工具参数
   * @param deadlineMs - 超时时间（ms），不传则使用 defaultTimeoutMs
   * @returns 工具返回的 result
   * @throws 若超时或 JSON-RPC 错误
   */
  async callTool(
    toolName: string,
    args: Record<string, unknown>,
    deadlineMs?: number,
  ): Promise<unknown> {
    const startMs = Date.now()
    const callTraceId = this.traceId ?? crypto.randomUUID()
    const wsId = this.workspaceId ?? "default"
    const tId = this.taskId ?? "mcp-standalone"
    const wfRunId = this.workflowRunId ?? "mcp-standalone"
    const connId = this.connectorId ?? `mcp:${toolName}`

    try {
      // ── A3 护栏：workspace 自动化等级门禁（§5.2，复用 validateTaskAutomationLevel）──
      // 对齐 action-receipt-service / registerMcpServerInstance 的治理模式：
      // - 声明 automationLevel=L2（半自动）+ riskLevel=medium（外部工具调用）
      // - workspace 允许等级 ≥ L2 → 放行（现有调用路径无 workspaceId → 默认 L2 → 零行为变化）
      // - workspace 允许等级 < L2 → GuardrailViolationError 拦截（治理缺口修复）
      // - riskLevel=high/critical 时 guardrail 内部自动创建 ApprovalCheckpoint（阻塞式）
      await this.enforceCallToolGate({ toolName, mcpArgs: args, wsId, tId, wfRunId, traceId: callTraceId })

      const result = await this.request(
        "tools/call",
        { name: toolName, arguments: args },
        deadlineMs,
      )

      const durationMs = Date.now() - startMs

      // 1. 写 AuditLog mcp.tool.called (success)
      try {
        const { writeAuditLog } = await import("@/lib/server/audit")
        await writeAuditLog({
          actor: "system",
          action: "mcp.tool.called",
          targetType: "mcp_tool",
          targetId: toolName,
          detail: `MCP tool ${toolName} called successfully (duration=${durationMs}ms)`,
          riskLevel: "low",
          workspaceId: wsId,
          traceId: callTraceId,
          workflowRunId: wfRunId,
        })
      } catch { /* 审计失败不阻断 */ }

      // 2. 写 ActionReceipt (success)
      try {
        const { storeReceipt } = await import("@/lib/server/receipt-store")
        await storeReceipt({
          receiptId: `rcpt-${crypto.randomUUID()}`,
          taskId: tId,
          workflowRunId: wfRunId,
          connectorId: connId,
          idempotencyKey: `mcp-${toolName}-${callTraceId}`,
          outcome: "success",
          executedAt: new Date().toISOString(),
          response: result as Record<string, unknown>,
          durationMs,
          workspaceId: wsId,
          traceId: callTraceId,
        })
      } catch { /* Receipt 失败不阻断 */ }

      return result
    } catch (err) {
      const durationMs = Date.now() - startMs
      const errMsg = err instanceof Error ? err.message : String(err)

      // 1. 写 AuditLog mcp.tool.called (failure)
      try {
        const { writeAuditLog } = await import("@/lib/server/audit")
        await writeAuditLog({
          actor: "system",
          action: "mcp.tool.called",
          targetType: "mcp_tool",
          targetId: toolName,
          detail: `MCP tool ${toolName} call failed: ${errMsg}`,
          riskLevel: "medium",
          workspaceId: wsId,
          traceId: callTraceId,
          workflowRunId: wfRunId,
        })
      } catch { /* 审计失败不阻断 */ }

      // 2. 写 ActionReceipt (failure)
      try {
        const { storeReceipt } = await import("@/lib/server/receipt-store")
        await storeReceipt({
          receiptId: `rcpt-${crypto.randomUUID()}`,
          taskId: tId,
          workflowRunId: wfRunId,
          connectorId: connId,
          idempotencyKey: `mcp-${toolName}-${callTraceId}`,
          outcome: "failure",
          executedAt: new Date().toISOString(),
          failureReason: errMsg,
          retryable: !errMsg.includes("超时"),
          durationMs,
          compensationStrategy: "none",
          workspaceId: wsId,
          traceId: callTraceId,
        })
      } catch { /* Receipt 失败不阻断 */ }

      throw err
    }
  }

  // ============================================================
  // 公开 API：close —— 销毁客户端
  // ============================================================

  /** 关闭 MCP 客户端（清理待处理请求，不终止子进程——由 Provisioner 负责）。 */
  close(): void {
    // 拒绝所有待处理请求
    for (const [id, entry] of this.pending.entries()) {
      clearTimeout(entry.timeout)
      entry.reject(new Error(`MCP 客户端已关闭 (request id=${id})`))
      this.pending.delete(id)
    }
    this.initialized = false
  }

  // ============================================================
  // 内部方法
  // ============================================================

  /**
   * A3（方案 A）：MCP 工具调用前置护栏 —— workspace 自动化等级门禁（§5.2）。
   *
   * 复用 guardrail.validateTaskAutomationLevel（与 action-receipt-service /
   * registerMcpServerInstance 完全同一套治理逻辑）：
   * - 该函数内部读取 workspace.automationLevel（DB），并比对任务声明的等级；
   * - 超出允许等级 → 写 guardrail.violation 审计；riskLevel=high/critical 时
   *   内部自动创建 ApprovalCheckpoint（阻塞式审批）→ 抛 GuardrailViolationError；
   * - 调用方（callTool）捕获后走失败审计 + ActionReceipt，且不发送 tools/call。
   *
   * 默认声明：automationLevel=L2（半自动，与连接器 email/api/crm/erp 类一致）、
   * riskLevel=medium（外部工具调用）。workspace 允许等级 ≥ L2 时零行为变化；
   * 无 workspaceId 的调用（wsId="default"）在 guardrail 中亦回退 L2 放行。
   */
  private async enforceCallToolGate(args: {
    toolName: string
    mcpArgs: Record<string, unknown>
    wsId: string
    tId: string
    wfRunId: string
    traceId: string
  }): Promise<void> {
    const { validateTaskAutomationLevel } = await import("@/lib/server/guardrail")
    await validateTaskAutomationLevel(
      {
        taskId: args.tId,
        workflowRunId: args.wfRunId,
        workspaceId: args.wsId,
        industryId: "default",
        agentId: "hermes",
        actionType: `mcp.call.${args.toolName}`,
        input: { toolName: args.toolName, arguments: args.mcpArgs },
        automationLevel: "L2",
        riskLevel: "medium",
        idempotencyKey: `mcp-${args.toolName}-${args.traceId}`,
        callbackTarget: "workflow-callback",
        policySnapshotVersion: "1.0.0",
        version: "1.0",
      } as TaskEnvelope,
      "system",
    )
  }

  /** 发送 JSON-RPC 请求并等待响应。 */
  private async request(
    method: string,
    params: Record<string, unknown>,
    deadlineMs?: number,
  ): Promise<unknown> {
    const id = this.nextId++
    const timeoutMs = deadlineMs ?? this.defaultTimeoutMs

    return new Promise<unknown>((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(
          `MCP 请求超时: method=${method} id=${id} timeoutMs=${timeoutMs}`
        ))
      }, timeoutMs)

      this.pending.set(id, { resolve, reject, timeout })

      const request: JsonRpcRequest = {
        jsonrpc: "2.0",
        id,
        method,
        params,
      }

      this.sendRaw(JSON.stringify(request))
      this.log(`→ [${id}] ${method}`)
    })
  }

  /** 发送 JSON-RPC 通知（不等待响应）。 */
  private notify(method: string, params: Record<string, unknown>): void {
    const notification: JsonRpcNotification = {
      jsonrpc: "2.0",
      method,
      params,
    }
    this.sendRaw(JSON.stringify(notification))
    this.log(`→ [notify] ${method}`)
  }

  /** 写入 stdin（每行一条 JSON-RPC 消息，以 \n 分隔）。 */
  private sendRaw(message: string): void {
    try {
      (this.child.stdin as Writable).write(message + "\n", "utf-8")
    } catch (err) {
      // stdin 可能已关闭（进程崩溃）
      throw new Error(
        `[HermesMCPClient] 写入 stdin 失败: ${err instanceof Error ? err.message : String(err)}`
      )
    }
  }

  /** 设置 stdout 解析器，按行拆包 JSON-RPC 消息。 */
  private setupStdoutParser(): void {
    // 注意：这里复用 child.stdout 的 'data' 事件。
    // 由于 ReadableStream 构造时注册了 data 监听器，
    // 我们需要在此也注册一个来解析 JSON-RPC 响应。
    // Node.js EventEmitter 支持多个监听器。

    this.child.stdout?.on("data", (chunk: Buffer) => {
      this.buffer += chunk.toString("utf-8")

      // 按 \n 分隔消息（MCP stdio 协议：每条 JSON-RPC 消息后跟 \n）
      let newlineIdx: number
      while ((newlineIdx = this.buffer.indexOf("\n")) !== -1) {
        const line = this.buffer.slice(0, newlineIdx).trim()
        this.buffer = this.buffer.slice(newlineIdx + 1)

        if (line.length === 0) continue

        try {
          const parsed = JSON.parse(line)
          this.handleResponse(parsed)
        } catch {
          // 非 JSON 行（如 herm 启动 banner），静默忽略
          this.log(`← [skip] ${line.slice(0, 120)}`)
        }
      }
    })
  }

  /** 处理收到的 JSON-RPC 消息。 */
  private handleResponse(msg: Record<string, unknown>): void {
    // JSON-RPC 区分 "请求/响应" 和 "通知"：
    // - 有 id → 响应
    // - 无 id → 通知（server→client 方向）
    // - 有 method 无 id → 来自 server 的请求（MCP 规范允许，但当前 hermes 未使用）

    if (msg.method !== undefined && msg.id === undefined) {
      // 通知 / 请求（server→client 方向）
      this.log(`← [notify] ${msg.method as string}`)
      return
    }

    if (msg.id !== undefined) {
      const id = msg.id as number | string
      const entry = this.pending.get(id)
      if (!entry) {
        this.log(`← [orphan] id=${id} (无对应请求)`)
        return
      }

      clearTimeout(entry.timeout)
      this.pending.delete(id)

      if (msg.error) {
        const err = msg.error as { code: number; message: string; data?: unknown }
        this.log(`← [${id}] ERROR: ${err.message}`)
        entry.reject(new Error(`MCP Error [${err.code}]: ${err.message}`))
      } else {
        this.log(`← [${id}] OK`)
        entry.resolve(msg.result)
      }
    }
  }

  private log(msg: string): void {
    if (this.debug) {
      console.log(`[HermesMCPClient] ${msg}`)
    }
  }
}

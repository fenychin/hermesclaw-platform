/**
 * Hermes Session Adapter —— M5 阶段真实接入
 *
 * 通过 Runtime Pool 获取租约 → 获取 Hermes Agent 子进程 → 通过 MCP stdio
 * 发送会话生命周期操作（open / close / messages）。
 *
 * ## 实现策略
 *
 * 当前真实 Hermes Agent（`hermes mcp serve`）只暴露消息类 MCP 工具：
 * conversations_list / messages_read / messages_send / events_poll /
 * events_wait / ...（共约 10 个）。
 *
 * Session Adapter 的映射关系：
 * - openHermesSession：通过 createLease + MCP initialize 建立连接，
 *   在 HermesCognitiveSession 表中创建对应记录。
 *   注意：hermes mcp serve 本身没有"创建会话"的 MCP 工具，
 *   因为 Hermes 的会话概念绑定在 profile + 进程生命周期上，
 *   conversation 由 MCP client 通过 messages_send 隐式创建。
 *   因此 openHermesSession 的操作语义是"建立 MCP 连接 + 写入会话记录"，
 *   不调用 conversations_create（该工具不存在）。
 * - sendMessage：调用 MCP tools/call("messages_send", { conversationId, ... })
 * - waitForResponse：调用 MCP tools/call("events_wait", {})
 * - closeHermesSession：调用 MCP tools/call → 更新会话状态 → releaseLease
 *
 * ## 能力缺口标注
 *
 * - memory 读写：hermes mcp serve 不暴露，需要额外方案
 * - 通用 skill 执行：hermes mcp serve 不暴露，需要额外方案
 * - 以上两个缺口在 awaitMemorySkillDecision() 中显式标注
 *
 * ## M4 双写
 *
 * 复用 session-migration-adapter 的 writeCognitiveSessionDual 方法。
 *
 * @module hermes-adapter
 */

import type {
  TaskEnvelope,
  RuntimeLeaseRequest,
  RuntimeLease,
} from "@orrix/agent-os/event-contracts"
import { RUNTIME_POOL_CONTRACT_VERSION } from "@orrix/agent-os/event-contracts"
import type { ChildProcess } from "child_process"
import { HermesMCPClient } from "./mcp-client"
import type { McpTool } from "./mcp-client"

// ============================================================
// 注意：以下使用 await import() 引入 Prisma / @/ 路径依赖
// ============================================================
//
// 动机澄清（M5 收尾补丁问题 4 — 2026-07-05）：
//
// 此处的 await import() 真实动机是 (a)：为了兼容 tsx 裸运行时环境
//（如 vitest 和 sandbox 验证脚本），而非出于跨域架构隔离设计。
//
// 具体原因：
// - session-adapter.ts 位于 apps/web 的集成层（非独立发布的包），
//   其调用链始终包含 Prisma 和 M4 双写逻辑（writeCognitiveSessionDual）。
//   不存在"需要在零 Prisma 依赖环境中独立运行"的架构需求。
// - hermes-runtime-pool 包（packages/hermes-runtime-pool）才是
//   真正零 Prisma 依赖的纯逻辑包，process-provisioner.ts 通过
//   SecretsProvider 回调将 Prisma 依赖完全隔离在 apps/web 集成层。
// - 此处使用 await import 而非顶层 import，唯一的实际收益是：
//   允许 tsx 运行的脚本和 vitest 测试在 @/ 别名不可用时优雅降级，
//   而不会在模块加载阶段就因 import 失败而整体崩溃。
//
// 因此：这不构成 CLAUDE.md §3.2（目录边界）的合规证据。
// 规则 7（禁止跨域 import）的合规证据是 hermes-runtime-pool 包
// 的 package.json 不声明 Prisma 依赖 + process-provisioner.ts
// 通过 SecretsProvider 回调隔离凭据获取逻辑。
//
// IMPORTANT: 以下代码在 Next.js (Turbopack) 进程中正常执行（@/ 别名可用），
// 在 tsx/vitest 中若别名不可用则降级为 console 日志。不要将这种
// "环境适配妥协"错误地归类为"架构隔离设计"。
async function safeImportPrismaDeps() {
  const { prisma } = await import("@/lib/prisma")
  const { writeAuditLog } = await import("@/lib/server/audit")
  return { prisma, writeAuditLog }
}

/** 安全 logger：在 Next.js 环境中使用 @/lib/logger，裸 tsx 中降级为 console。 */
type SafeLogger = {
  info: (msg: string, ctx?: Record<string, unknown>) => void
  warn: (msg: string, ctx?: Record<string, unknown>) => void
  error: (msg: string, ctx?: Record<string, unknown>) => void
}
let _safeLogger: SafeLogger | null = null
async function safeLogger() {
  if (_safeLogger) return _safeLogger
  try {
    const { logger } = await import("@/lib/logger")
    _safeLogger = logger
  } catch {
    _safeLogger = {
      info: (msg: string) => console.log(`[INFO] ${msg}`),
      warn: (msg: string) => console.warn(`[WARN] ${msg}`),
      error: (msg: string) => console.error(`[ERROR] ${msg}`),
    }
  }
  return _safeLogger
}

import { randomUUID } from "crypto"

// ============================================================
// 类型定义
// ============================================================

/** 已经建立好的 Hermes 会话句柄。 */
export interface HermesSessionHandle {
  /** 会话 ID（HermesClaw 内部 ID，不等同 Hermes conversation ID）。 */
  sessionId: string
  /** MCP 客户端（用于后续消息收发）。 */
  mcpClient: HermesMCPClient
  /** 可用工具清单（初始化时由 tools/list 获取）。 */
  availableTools: McpTool[]
  /** 工作区 ID。 */
  workspaceId: string
  /** 关联的租约。 */
  lease: RuntimeLease
  /** 进程句柄（仅用于健康检查，不直接操作）。 */
  childProcess: ChildProcess
}

/** 发送消息的输入。 */
export interface HermesSendMessageInput {
  session: HermesSessionHandle
  /** Hermes conversation ID（由首次 messages_send 返回）。 */
  conversationId?: string
  /** 消息内容（文本）。 */
  content: string
  /** 可选角色（默认 "user"）。 */
  role?: "user" | "assistant" | "system"
}

/** 发送消息的返回。 */
export interface HermesSendMessageResult {
  /** 消息 ID（Hermes 侧分配）。 */
  messageId: string
  /** 对话 ID（Hermes 侧分配，后续轮次复用）。 */
  conversationId: string
  /** 发送时间戳。 */
  sentAt: string
}

/** 等待响应的输入。 */
export interface HermesWaitResponseInput {
  session: HermesSessionHandle
  /** 对话 ID。 */
  conversationId: string
  /** 等待超时（ms）。默认 60000。 */
  timeoutMs?: number
}

/** 等待响应的返回。 */
export interface HermesWaitResponseResult {
  /** 事件类型。 */
  eventType: string
  /** 事件负载。 */
  payload: unknown
  /** 是否有更多事件。 */
  hasMore: boolean
}

// ============================================================
// Session Adapter
// ============================================================

/**
 * HermesSessionAdapter —— 通过 Runtime Pool + MCP stdio 管理 Hermes 会话。
 *
 * 注入依赖：
 * - createLease：RuntimePoolManager.createLease
 * - reclaimLease：RuntimePoolManager.reclaimLease
 * - getChildProcess：(runtimeId) => ChildProcess（从 ProcessProvisioner 获取）
 */
export interface SessionAdapterDeps {
  createLease: (request: RuntimeLeaseRequest) => Promise<RuntimeLease>
  reclaimLease: (leaseId: string) => Promise<void>
  getChildProcess: (runtimeId: string) => ChildProcess | undefined
}

/**
 * 打开一个 Hermes 会话。
 *
 * 全流程：
 * 1. 构造 RuntimeLeaseRequest（sticky 模式，复用 capabilityKey="hermes-agent"）
 * 2. RuntimePoolManager.createLease → 获取/创建 Hermes Agent 子进程
 * 3. 从 ProcessProvisioner 获取子进程句柄
 * 4. 创建 HermesMCPClient（建立 MCP 协议通信）
 * 5. MCP initialize 握手
 * 6. tools/list 获取可用工具清单
 * 7. HermesCognitiveSession 双写（M4 接入）
 * 8. 返回 HermesSessionHandle
 *
 * @param taskEnvelope - 任务信封（可以从 TaskEnvelope 中提取 workspaceId / taskId 等）
 * @param deps - 依赖注入
 * @returns 会话句柄
 */
export async function openHermesSession(
  taskEnvelope: TaskEnvelope,
  deps: SessionAdapterDeps,
): Promise<HermesSessionHandle> {
  const sessionId = `hermes-sess-${randomUUID().slice(0, 8)}`
  const workspaceId = taskEnvelope.workspaceId
  const capabilityKey = "hermes-agent"

  // 1. 创建 sticky 租约（复用已有 Hermes 进程以避免重复 provision）
  const leaseRequest: RuntimeLeaseRequest = {
    workspaceId,
    taskId: taskEnvelope.taskId,
    workflowRunId: taskEnvelope.workflowRunId,
    capabilityKey,
    requiredVersion: "1.0.0",
    leaseMode: "sticky",
    resourceProfile: {
      cpu: 2.0,
      memoryMb: 1024,
      timeoutSec: 1800, // 30 分钟
      maxSessions: 10,
    },
    approvalSnapshotId: undefined,
    policySnapshotVersion: taskEnvelope.policySnapshotVersion,
    traceId: taskEnvelope.idempotencyKey,
    version: RUNTIME_POOL_CONTRACT_VERSION,
  }

  const logger = await safeLogger()
  logger.info("[HermesSessionAdapter] 申请 Hermes Agent 租约", {
    service: "session-adapter",
    workspaceId,
    sessionId,
    capabilityKey,
  })

  const lease = await deps.createLease(leaseRequest)

  if (lease.status !== "granted") {
    throw new Error(
      `[HermesSessionAdapter] 无法获取 Hermes Agent 租约: ` +
      `status=${lease.status} reason=${lease.reason ?? "未知原因"}`
    )
  }

  // 2. 获取子进程句柄
  const child = deps.getChildProcess(lease.runtimeId)
  if (!child) {
    // 租约已 granted 但无子进程记录 → 异常状态，回收租约
    await deps.reclaimLease(lease.leaseId).catch(() => {})
    throw new Error(
      `[HermesSessionAdapter] 租约 ${lease.leaseId} 已授予但 ProcessProvisioner 中无子进程记录 ` +
      `(runtimeId=${lease.runtimeId})，可能 provisioner 状态不一致，已回收租约`
    )
  }

  // 3. 创建 MCP 客户端并握手
  const mcpClient = new HermesMCPClient(child, {
    workspaceId,
    defaultTimeoutMs: 60_000,
    debug: process.env.HERMES_MCP_DEBUG === "true",
  })

  try {
    await mcpClient.initialize()
  } catch (err) {
    // 握手失败 → 清理 MCP 客户端 + 回收租约
    mcpClient.close()
    await deps.reclaimLease(lease.leaseId).catch(() => {})
    throw new Error(
      `[HermesSessionAdapter] MCP 握手失败: ` +
      `${err instanceof Error ? err.message : String(err)}`
    )
  }

  // 4. 获取可用工具清单
  let availableTools: McpTool[] = []
  try {
    availableTools = await mcpClient.listTools()
    logger.info("[HermesSessionAdapter] MCP 工具清单", {
      service: "session-adapter",
      sessionId,
      toolCount: availableTools.length,
      toolNames: availableTools.map((t) => t.name),
    })
  } catch (err) {
    logger.warn("[HermesSessionAdapter] tools/list 失败（非致命）", {
      service: "session-adapter",
      sessionId,
      error: err instanceof Error ? err.message : String(err),
    })
    // tools/list 失败不阻止会话创建——可能在之后的调用中缺少工具信息
  }

  // 5. M4 双写：HermesCognitiveSession
  try {
    const { writeCognitiveSessionDual } = await import(
      "@/lib/server/session-migration-adapter"
    )
    await writeCognitiveSessionDual({
      cognitiveSessionId: sessionId,
      workspaceId,
      orchestratorAgentId: taskEnvelope.agentId,
      mode: taskEnvelope.industryId ? `industry:${taskEnvelope.industryId}` : "sequential",
      goal: `Task ${taskEnvelope.taskId} via actionType=${taskEnvelope.actionType}`,
      inputContext: taskEnvelope.input as Record<string, unknown> | undefined,
      status: "active",
      runtimeLeaseId: lease.leaseId,
      createdBy: "hermes-session-adapter",
    })
  } catch (err) {
    logger.error("[HermesSessionAdapter] M4 双写失败（新表写入失败，会话中止）", {
      service: "session-adapter",
      sessionId,
      error: err instanceof Error ? err.message : String(err),
    })
    // 新表写入失败 → 清理 MCP 客户端 + 回收租约
    mcpClient.close()
    await deps.reclaimLease(lease.leaseId).catch(() => {})
    throw new Error(
      `[HermesSessionAdapter] HermesCognitiveSession 双写失败: ` +
      `${err instanceof Error ? err.message : String(err)}`
    )
  }

  const handle: HermesSessionHandle = {
    sessionId,
    mcpClient,
    availableTools,
    workspaceId,
    lease,
    childProcess: child,
  }

  logger.info("[HermesSessionAdapter] Hermes 会话已建立", {
    service: "session-adapter",
    sessionId,
    runtimeId: lease.runtimeId,
    leaseId: lease.leaseId,
    toolCount: availableTools.length,
  })

  return handle
}

/**
 * 通过已有会话发送消息。
 *
 * 调用 Hermes MCP tools/call("messages_send", { conversationId, content, role })。
 *
 * @param input - 会话句柄 + 消息内容
 * @returns 消息 ID 和对话 ID
 */
export async function sendMessage(
  input: HermesSendMessageInput,
): Promise<HermesSendMessageResult> {
  const { session, conversationId, content, role } = input

  const args: Record<string, unknown> = {
    content,
    role: role ?? "user",
  }
  if (conversationId) {
    args.conversation_id = conversationId
  }

  const result = await session.mcpClient.callTool("messages_send", args) as {
    message_id?: string
    conversation_id?: string
    created_at?: string
  }

  return {
    messageId: result.message_id ?? `msg-${Date.now()}`,
    conversationId: result.conversation_id ?? conversationId ?? `conv-${Date.now()}`,
    sentAt: result.created_at ?? new Date().toISOString(),
  }
}

/**
 * 等待 Hermes Agent 的响应事件。
 *
 * 调用 Hermes MCP tools/call("events_wait", {}) 或 events_poll。
 *
 * 注意：events_wait 可能是长轮询（等待下一个事件），因此需要设置合适的超时。
 *
 * @param input - 会话句柄 + 对话 ID
 * @returns 事件
 */
export async function waitForResponse(
  input: HermesWaitResponseInput,
): Promise<HermesWaitResponseResult> {
  const { session, conversationId, timeoutMs } = input

  const result = await session.mcpClient.callTool(
    "events_wait",
    { conversation_id: conversationId },
    timeoutMs ?? 60_000,
  ) as {
    event_type?: string
    payload?: unknown
    has_more?: boolean
  }

  return {
    eventType: result.event_type ?? "unknown",
    payload: result.payload ?? null,
    hasMore: result.has_more ?? false,
  }
}

/**
 * 关闭 Hermes 会话。
 *
 * 全流程：
 * 1. 关闭 MCP 客户端（拒绝所有待处理请求）
 * 2. 更新 HermesCognitiveSession 状态为 closed
 * 3. 回收租约（releaseLease）
 *
 * 注意：不调用 MCP 工具关闭 conversation——hermes mcp serve 没有
 * conversations_close 工具。conversation 随着进程回收自然终止。
 *
 * @param handle - 会话句柄
 * @param deps - 依赖注入
 */
export async function closeHermesSession(
  handle: HermesSessionHandle,
  deps: Pick<SessionAdapterDeps, "reclaimLease">,
): Promise<void> {
  const { sessionId, workspaceId, lease, mcpClient } = handle

  const log = await safeLogger()
  log.info("[HermesSessionAdapter] 关闭 Hermes 会话", {
    service: "session-adapter",
    sessionId,
    leaseId: lease.leaseId,
  })

  // 1. 关闭 MCP 客户端
  mcpClient.close()

  // 2. 更新 HermesCognitiveSession 状态
  try {
    const { writeCognitiveSessionDual } = await import(
      "@/lib/server/session-migration-adapter"
    )
    await writeCognitiveSessionDual({
      cognitiveSessionId: sessionId,
      workspaceId,
      status: "completed",
    })
  } catch (err) {
    // 状态更新失败不阻止租约回收
    log.error("[HermesSessionAdapter] 会话状态更新失败（非致命）", {
      service: "session-adapter",
      sessionId,
      error: err instanceof Error ? err.message : String(err),
    })
  }

  // 3. 回收租约
  await deps.reclaimLease(lease.leaseId)

  log.info("[HermesSessionAdapter] Hermes 会话已关闭", {
    service: "session-adapter",
    sessionId,
  })
}

// ============================================================
// 能力缺口标注
// ============================================================

/**
 * 等待用户确认 memory 和 skill 方案。
 *
 * 当前真实 Hermes Agent（hermes mcp serve）不暴露 memory 读写工具和通用 skill
 * 执行能力。存在两个能力缺口：
 *
 * 1. **Memory Adapter**：无法通过 MCP stdio 调用真实 memory 操作。
 *    选项 (a) 实现为显式返回 NOT_SUPPORTED 的占位适配器，等待 Hermes 侧未来版本
 *    开放 memory MCP 接口； (b) 让 Hermes 以 MCP client 模式反向连接我们自建的
 *    memory MCP server，需额外架构设计。
 *
 * 2. **Skill Invoke Adapter**：无法通过 MCP stdio 调用通用 skill 执行。
 *    需要评估是否可以通过 Hermes 的 MCP client 配置（让 Hermes 反向连接我们
 *    暴露的 skill MCP server）来实现。
 *
 * 以上两个缺口在 callsite 调用 awaitMemorySkillDecision() 时显式标注。
 */
export function awaitMemorySkillDecision(): {
  memory: "NOT_SUPPORTED"
  skill: "NOT_SUPPORTED"
  detail: string
} {
  return {
    memory: "NOT_SUPPORTED",
    skill: "NOT_SUPPORTED",
    detail:
      `当前真实 Hermes Agent (hermes mcp serve) 只暴露消息类 MCP 工具，` +
      `不包含 memory 读写和通用 skill 执行能力。` +
      `Memory Adapter 方案 (a)：实现为显式返回 NOT_SUPPORTED 的占位适配器。` +
      `Memory Adapter 方案 (b)：让 Hermes 以 MCP client 模式反向连接 memory MCP server，需额外架构设计。` +
      `Skill Adapter 方案：同上，需要 Hermes MCP client 配置连接 skill MCP server。` +
      `等待用户确认方案后继续实现。`,
  }
}

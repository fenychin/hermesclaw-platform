/**
 * /api/openclaw/mcp
 *
 * - GET   列出所有 MCP Server 配置 + 连接状态 + 运行中实例（VIEWER）
 * - POST  添加/更新一个 MCP Server 配置，或注册 stdio 进程实例（ADMIN）
 *
 * P2-2（2026-07-07）：新增 API 路由，打通 MCPRegistryAdapter 与前端的连接。
 * v3.44：新增 stdio 进程实例注册（registerInstance）+ 实例列表查询。
 * 符合 AGENTS.md §6.1 租户边界要求，使用 withRBAC 包装。
 *
 * 三域归属：OpenClaw 执行域（MCP Server 注册表由 OpenClaw Gateway 管理）。
 *
 * P0-3 修复：addServer / registerInstance 流程补 AuditLog + ExecutionEvent，
 *           确保注册操作可追溯（无 AuditLog 的写操作禁止）。
 */

import { NextResponse } from "next/server"
import { randomUUID } from "crypto"
import { z } from "zod"
import { createGatewayClient } from "@/lib/server/adapters/openclaw/gateway-client"
import {
  createMCPRegistryAdapter,
  listMcpInstances,
  registerMcpServerInstance,
  type MCPServerConfig,
  type MCPTransport,
} from "@/lib/server/adapters/openclaw/mcp-registry"
import { withRBAC } from "@/lib/server/api-handler"
import { actorFromSession, writeAuditLog, createAuditEntry, updateAuditEntry } from "@/lib/server/audit"
import { bridgeMcpToCapability } from "@/lib/server/mcp-bridge"
import { prisma } from "@/lib/prisma"
import type { WorkspaceContext } from "@/lib/workspace"

export const dynamic = "force-dynamic"

// ------------------------------------------------------------
// Schemas
// ------------------------------------------------------------

const MCPTransportSchema = z.enum(["stdio", "sse", "streamableHttp"])

const AddMcpServerBodySchema = z.object({
  name: z.string().min(1).max(100),
  transport: MCPTransportSchema,
  command: z.string().optional(),
  args: z.array(z.string()).optional(),
  url: z.string().url().optional(),
  env: z.record(z.string(), z.string()).optional(),
  includeTools: z.array(z.string()).optional(),
  excludeTools: z.array(z.string()).optional(),
  autoStart: z.boolean().optional(),
})

/**
 * v3.44.03-dev stdio 进程实例注册 schema（Runtime Pool 重构）。
 *
 * 当 POST body 包含 `serverId` + `maxInstances` 字段时，走新的 registerInstance 流程；
 * 否则回退到旧的 addServer 配置流程（向后兼容）。
 *
 * 复审要求：taskId/workflowRunId/traceId/idempotencyKey/agentId 必填。
 * 前端未提供时由 API 层自动生成（crypto.randomUUID()）。
 */
const RegisterInstanceBodySchema = z.object({
  serverId: z.string().min(1),
  command: z.string().min(1),
  args: z.array(z.string()).default([]),
  env: z.record(z.string(), z.string()).optional(),
  maxInstances: z.number().int().min(1).max(20),
  agentId: z.string().min(1),
  industryId: z.string().optional(),
  taskId: z.string().optional(),
  workflowRunId: z.string().optional(),
  traceId: z.string().optional(),
  idempotencyKey: z.string().optional(),
})

/**
 * P0-3 修复：写入 AuditLog + ExecutionEvent 记录 MCP 操作。
 *
 * 写入失败不阻塞主流程（审计非致命原则）。
 */
async function writeMcpObservability(input: {
  workspaceId: string
  actor: string
  action: string
  targetType: string
  targetId: string
  detail: string
  riskLevel: "low" | "medium" | "high"
  status: "success" | "failed"
  taskId: string
  workflowRunId: string
  traceId: string
  connectorId: string
  eventType: string
  payloadContext?: Record<string, unknown>
}): Promise<void> {
  const eventTs = new Date()
  try {
    // P0-E.4 修复：按 status 分支 — success → writeAuditLog；failed → createAuditEntry+updateAuditEntry
    if (input.status === "success") {
      await writeAuditLog({
        workspaceId: input.workspaceId,
        actor: input.actor,
        action: input.action,
        targetType: input.targetType,
        targetId: input.targetId,
        detail: input.detail,
        riskLevel: input.riskLevel,
        triggeredBy: "system",
        traceId: input.traceId,
        workflowRunId: input.workflowRunId,
        contextSnapshot: {
          traceId: input.traceId,
          taskId: input.taskId,
          workflowRunId: input.workflowRunId,
          ...input.payloadContext,
        },
      })
    } else {
      // failed 路径：预记录模式
      const _entry = await createAuditEntry({
        workspaceId: input.workspaceId,
        actor: input.actor,
        action: input.action,
        targetType: input.targetType,
        targetId: input.targetId,
        detail: input.detail,
        riskLevel: input.riskLevel,
        triggeredBy: "system",
        traceId: input.traceId,
        workflowRunId: input.workflowRunId,
        contextSnapshot: {
          traceId: input.traceId,
          taskId: input.taskId,
          workflowRunId: input.workflowRunId,
          ...input.payloadContext,
        },
      })
      await updateAuditEntry({
        auditId: _entry.auditId,
        status: "failed",
      })
    }
  } catch {
    // 审计失败不阻塞
  }

  try {
    await prisma.executionEvent.create({
      data: {
        eventId: `evt-${randomUUID()}`,
        taskId: input.taskId,
        workflowRunId: input.workflowRunId,
        runtimeId: "openclaw-mcp",
        eventType: input.eventType,
        status: input.status === "success" ? "completed" : "failed",
        timestamp: eventTs,
        payload: {
          traceId: input.traceId,
          action: input.action,
          detail: input.detail,
          ...input.payloadContext,
        },
        workspaceId: input.workspaceId,
        connectorId: input.connectorId,
      },
    })
  } catch {
    // 事件写入失败不阻塞
  }
}

// ------------------------------------------------------------
// GET /api/openclaw/mcp
// ------------------------------------------------------------

export const GET = withRBAC(async (_req: Request, ctx: WorkspaceContext): Promise<Response> => {
  try {
    // P0 数据链修复：workspaceId 必须存在，禁止 fallback undefined（与 POST registerInstance 一致）
    // 防止 listMcpInstances(undefined) 跨工作空间查询所有实例造成数据泄漏
    if (!ctx.workspaceId) {
      return NextResponse.json(
        {
          ok: false,
          error: {
            message: "工作空间未识别，请重新登录后重试",
            reason: "missing_workspace",
            nextStep: "退出登录后重新进入工作空间",
          },
        },
        { status: 400 }
      )
    }

    const gateway = createGatewayClient()
    const adapter = createMCPRegistryAdapter(gateway)

    // 并行查询配置列表、连接状态、运行中实例
    // v3.44.03-dev: listMcpInstances 已改为 async（查询 Prisma RuntimeInstance）
    const [servers, statuses, instances] = await Promise.all([
      adapter.listServers(),
      adapter.listServerStatus(),
      listMcpInstances(ctx.workspaceId),
    ])

    // 合并配置与状态：以 name 为键 join
    const statusMap = new Map(statuses.map((s) => [s.name, s]))
    const merged = servers.map((srv) => {
      const st = statusMap.get(srv.name)
      return {
        ...srv,
        connected: st?.connected ?? false,
        lastConnectedAt: st?.lastConnectedAt,
        error: st?.error,
        toolsCount: st?.toolsCount,
        resourcesCount: st?.resourcesCount,
      }
    })

    // P1：结构化 Gateway 可达性（替代前端字符串嗅探）。
    // adapter 内部记录最近一次 listServers 的真实查询结果：
    // 成功或 TTL 缓存命中 → null（可达）；CLI 抛错 → 错误信息。
    const gatewayError = adapter.getListServersError()

    return NextResponse.json({
      ok: true,
      data: {
        servers: merged,
        count: merged.length,
        instances,
        instancesCount: instances.length,
        gateway: {
          reachable: gatewayError === null,
          error: gatewayError ?? undefined,
        },
      },
    })
  } catch (err) {
    return NextResponse.json(
      {
        ok: false,
        error: {
          message: "获取 MCP Server 列表失败",
          reason: err instanceof Error ? err.message : String(err),
          nextStep: "请稍后重试，或检查网关服务是否在线",
        },
      },
      { status: 500 }
    )
  }
}, "VIEWER")

// ------------------------------------------------------------
// POST /api/openclaw/mcp
// ------------------------------------------------------------

export const POST = withRBAC(async (req: Request, ctx: WorkspaceContext): Promise<Response> => {
  let raw: unknown
  try {
    raw = await req.json()
  } catch {
    return NextResponse.json(
      {
        ok: false,
        error: {
          message: "请求体格式错误",
          reason: "无法解析 JSON",
          nextStep: "请检查请求 Content-Type 是否为 application/json",
        },
      },
      { status: 400 }
    )
  }

  // ─── 格式分支：serverId + maxInstances 字段存在 → 新 registerInstance 流程 ───
  const isRegisterInstanceFormat =
    typeof raw === "object" && raw !== null && "serverId" in raw && "maxInstances" in raw

  if (isRegisterInstanceFormat) {
    const parsed = RegisterInstanceBodySchema.safeParse(raw)
    if (!parsed.success) {
      return NextResponse.json(
        {
          ok: false,
          error: {
            message: "注册 MCP 实例请求参数不合法",
            reason: parsed.error.issues[0]?.message ?? "字段校验失败",
            nextStep: "请确认 serverId / command / maxInstances 字段填写正确",
          },
        },
        { status: 400 }
      )
    }

    try {
      // P0 修复：workspaceId 必须存在，禁止 fallback "default"（死亡螺旋复发根因）
      if (!ctx.workspaceId || ctx.workspaceId === "default") {
        return NextResponse.json(
          {
            ok: false,
            error: {
              message: "工作空间未识别，请重新登录后重试",
              reason: "missing_workspace",
              nextStep: "退出登录后重新进入工作空间",
            },
          },
          { status: 400 }
        )
      }
      const actor = await actorFromSession()
      // v3.44.03-dev: 治理上下文字段必填，前端未提供时自动生成
      const taskId = parsed.data.taskId || `task-${randomUUID()}`
      const workflowRunId = parsed.data.workflowRunId || `run-${randomUUID()}`
      const traceId = parsed.data.traceId || randomUUID()
      const idempotencyKey = parsed.data.idempotencyKey || `idem-${randomUUID()}`

      const instance = await registerMcpServerInstance({
        serverId: parsed.data.serverId,
        command: parsed.data.command,
        args: parsed.data.args,
        env: parsed.data.env,
        maxInstances: parsed.data.maxInstances,
        workspaceId: ctx.workspaceId,
        agentId: parsed.data.agentId,
        industryId: parsed.data.industryId,
        taskId,
        workflowRunId,
        traceId,
        idempotencyKey,
        actor,
      })

      // P0-3 修复：补 ExecutionEvent（registerMcpServerInstance 内部已有自己的审计，
      // 这里补充 route 层 ExecutionEvent 作为执行证据）
      const status = instance.status === "running" ? "success" : "failed"
      await writeMcpObservability({
        workspaceId: ctx.workspaceId,
        actor,
        action: "mcp.instance.registered",
        targetType: "McpInstance",
        targetId: `${parsed.data.serverId}:${instance.instanceId ?? "unknown"}`,
        detail: `注册 MCP 实例 serverId=${parsed.data.serverId} maxInstances=${parsed.data.maxInstances} status=${instance.status}`,
        riskLevel: "medium",
        status: status as "success" | "failed",
        taskId,
        workflowRunId,
        traceId,
        connectorId: `mcp:${parsed.data.serverId}`,
        eventType: "tool.registered",
        payloadContext: {
          serverId: parsed.data.serverId,
          instanceId: instance.instanceId,
          instanceStatus: instance.status,
          maxInstances: parsed.data.maxInstances,
          agentId: parsed.data.agentId,
        },
      })

      const httpStatus = instance.status === "running" ? 200 : 202
      return NextResponse.json(
        {
          ok: true,
          data: instance,
          traceId,
        },
        { status: httpStatus }
      )
    } catch (err) {
      // P0-3 修复：失败路径补审计 + 事件
      const traceId = parsed.data.traceId || `trace-err-${randomUUID()}`
      const taskId = parsed.data.taskId || `task-err-${randomUUID()}`
      const workflowRunId = parsed.data.workflowRunId || `run-err-${randomUUID()}`
      const actor = await actorFromSession().catch(() => "system")
      await writeMcpObservability({
        workspaceId: ctx.workspaceId,
        actor,
        action: "mcp.instance.register.failed",
        targetType: "McpInstance",
        targetId: parsed.data.serverId,
        detail: `注册 MCP 实例失败: ${err instanceof Error ? err.message : String(err)}`,
        riskLevel: "high",
        status: "failed",
        taskId,
        workflowRunId,
        traceId,
        connectorId: `mcp:${parsed.data.serverId}`,
        eventType: "tool.register.failed",
        payloadContext: {
          serverId: parsed.data.serverId,
          error: err instanceof Error ? err.message : String(err),
        },
      })

      return NextResponse.json(
        {
          ok: false,
          error: {
            message: "注册 MCP 实例失败",
            reason: err instanceof Error ? err.message : String(err),
            nextStep: "请查看 AuditLog mcp.instance.register.failed 排查原因",
          },
          traceId,
        },
        { status: 500 }
      )
    }
  }

  // ─── 旧 addServer 配置流程（向后兼容）───
  const parsed = AddMcpServerBodySchema.safeParse(raw)
  if (!parsed.success) {
    return NextResponse.json(
      {
        ok: false,
        error: {
          message: "添加 MCP Server 请求参数不合法",
          reason: parsed.error.issues[0]?.message ?? "字段校验失败",
          nextStep: "请确认 name / transport / command 或 url 字段填写正确",
        },
      },
      { status: 400 }
    )
  }

  // transport 与 command 的交叉校验
  const { transport, command } = parsed.data
  // 2026-10-30 收敛：执行面（对话工具循环）仅支持 stdio，云端 SSE / Streamable HTTP
  // 属「仅注册、不能执行」的断链能力，拒绝注册（历史存量仍可 GET / DELETE）
  if (transport !== "stdio") {
    return NextResponse.json(
      {
        ok: false,
        error: {
          message: `云端 MCP 接入已停用：当前仅支持 stdio 本地 Server（${transport} 属仅注册不可执行的断链能力）`,
          reason: "cloud_transport_disabled",
          nextStep: "请改用 stdio 方式注册本地 Server",
        },
      },
      { status: 400 }
    )
  }
  if (transport === "stdio" && !command) {
    return NextResponse.json(
      {
        ok: false,
        error: {
          message: "stdio 传输方式需要 command 字段",
          reason: "transport=stdio 时必须提供 command 启动命令",
          nextStep: "请补充 command 字段",
        },
      },
      { status: 400 }
    )
  }

  // P0-3 修复：生成治理上下文用于追溯
  const traceId = `trace-mcp-${randomUUID()}`
  const taskId = `task-mcp-${randomUUID()}`
  const workflowRunId = `run-mcp-${randomUUID()}`

  try {
    const gateway = createGatewayClient()
    const adapter = createMCPRegistryAdapter(gateway)
    const config: MCPServerConfig = {
      name: parsed.data.name,
      transport: parsed.data.transport as MCPTransport,
      command: parsed.data.command,
      args: parsed.data.args,
      url: parsed.data.url,
      env: parsed.data.env,
      includeTools: parsed.data.includeTools,
      excludeTools: parsed.data.excludeTools,
      // 安装即用：注册即自动启动（未显式传 false 时默认开启）
      autoStart: parsed.data.autoStart ?? true,
    }
    const result = await adapter.addServer(config)

    if (!result.ok) {
      // P0-3 修复：失败路径补审计 + 事件
      const actor = await actorFromSession().catch(() => "system")
      await writeMcpObservability({
        workspaceId: ctx.workspaceId,
      actor,
      action: "mcp.server.add.failed",
      targetType: "McpServer",
        targetId: parsed.data.name,
        detail: `添加 MCP Server「${parsed.data.name}」失败: ${result.error ?? "未知原因"}`,
        riskLevel: "medium",
        status: "failed",
        taskId,
        workflowRunId,
        traceId,
        connectorId: `mcp:${parsed.data.name}`,
        eventType: "tool.register.failed",
        payloadContext: {
          serverName: parsed.data.name,
          transport: parsed.data.transport,
          error: result.error,
        },
      })

      return NextResponse.json(
        {
          ok: false,
          error: {
            message: `添加 MCP Server「${parsed.data.name}」失败`,
            reason: result.error ?? "未知原因",
            nextStep: "请检查配置是否正确，或查看 Gateway 日志",
          },
          traceId,
        },
        { status: 400 }
      )
    }

    // P0-3 修复：成功路径补审计 + 事件
    const actor = await actorFromSession().catch(() => "system")
    await writeMcpObservability({
      workspaceId: ctx.workspaceId,
      actor,
      action: "mcp.server.added",
      targetType: "McpServer",
      targetId: parsed.data.name,
      detail: `添加 MCP Server「${parsed.data.name}」(transport=${parsed.data.transport})`,
      riskLevel: "medium",
      status: "success",
      taskId,
      workflowRunId,
      traceId,
      connectorId: `mcp:${parsed.data.name}`,
      eventType: "tool.registered",
        payloadContext: {
          serverName: parsed.data.name,
          transport: parsed.data.transport,
          autoStart: parsed.data.autoStart ?? true,
        },
    })

    // B.2（M12）：A 套注册成功后同步桥接到 CapabilityRegistry（capabilityType=mcp）
    // 失败不阻断主链路：bridgeMcpToCapability 内部已捕获，仅返回 bridged=false
    const bridgeResult = await bridgeMcpToCapability({
      serverName: parsed.data.name,
      transport: parsed.data.transport,
      workspaceId: ctx.workspaceId,
      publishedBy: actor,
    })

    // 数据链路闭环：立即清空对话工具清单缓存（mcp-executor 默认 TTL 10 分钟），
    // 使新注册 Server 的工具在智能体下一次对话中即时可用，无需等缓存过期
    try {
      const { clearMcpManifestCache } = await import("@/lib/server/mcp-executor")
      clearMcpManifestCache()
    } catch {
      // 清缓存失败不阻断注册主链路（最多延迟至 TTL 过期）
    }

    return NextResponse.json({
      ok: true,
      data: {
        name: parsed.data.name,
        addedAt: new Date().toISOString(),
        bridged: bridgeResult.bridged,
        capabilityId: bridgeResult.capabilityId,
        bridgeReason: bridgeResult.reason,
      },
      traceId,
    })
  } catch (err) {
    // P0-3 修复：异常路径补审计 + 事件
    const actor = await actorFromSession().catch(() => "system")
    await writeMcpObservability({
      workspaceId: ctx.workspaceId,
        actor,
        action: "mcp.server.add.failed",
      targetType: "McpServer",
      targetId: parsed.data.name,
      detail: `添加 MCP Server 异常: ${err instanceof Error ? err.message : String(err)}`,
      riskLevel: "high",
      status: "failed",
      taskId,
      workflowRunId,
      traceId,
      connectorId: `mcp:${parsed.data.name}`,
      eventType: "tool.register.failed",
      payloadContext: {
        serverName: parsed.data.name,
        transport: parsed.data.transport,
        error: err instanceof Error ? err.message : String(err),
      },
    })

    return NextResponse.json(
      {
        ok: false,
        error: {
          message: "添加 MCP Server 失败",
          reason: err instanceof Error ? err.message : String(err),
          nextStep: "请稍后重试",
        },
        traceId,
      },
      { status: 500 }
    )
  }
}, "ADMIN")

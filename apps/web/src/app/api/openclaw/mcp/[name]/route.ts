/**
 * /api/openclaw/mcp/[name]
 *
 * - GET    查询单个 MCP Server 配置详情（VIEWER）
 * - PATCH  更新一个 MCP Server 配置（ADMIN，unset+add 语义）
 * - DELETE 删除一个 MCP Server 配置 + 停止关联进程实例（ADMIN）
 * - POST   探测 MCP Server 连接性与能力（VIEWER）
 *
 * P2-2（2026-07-07）：新增 API 路由，打通 MCPRegistryAdapter 与前端的连接。
 * v3.44：DELETE 增加停止 stdio 进程实例（stopMcpInstance）+ mcp.server.stopped 审计。
 * v3.45：PATCH 增加配置更新（adapter.updateServer：unset+add+失败回滚）+ mcp.server.updated 审计。
 * 符合 AGENTS.md §6.1 租户边界要求，使用 withRBAC 包装。
 *
 * 三域归属：OpenClaw 执行域（MCP Server 注册表由 OpenClaw Gateway 管理）。
 */

import { NextResponse } from "next/server"
import { z } from "zod"
import { createGatewayClient } from "@/lib/server/adapters/openclaw/gateway-client"
import {
  createMCPRegistryAdapter,
  listMcpInstances,
  stopMcpInstance,
  type MCPServerConfig,
} from "@/lib/server/adapters/openclaw/mcp-registry"
import { withRBAC } from "@/lib/server/api-handler"
import { actorFromSession, writeAuditLog } from "@/lib/server/audit"
import { unbridgeMcpCapability } from "@/lib/server/mcp-bridge"
import type { WorkspaceContext } from "@/lib/workspace"

export const dynamic = "force-dynamic"

interface Params {
  name: string
}

type RouteCtx = { params: Promise<Params> }

// ------------------------------------------------------------
// Schemas
// ------------------------------------------------------------

const MCPTransportSchema = z.enum(["stdio", "sse", "streamableHttp"])

const UpdateMcpServerBodySchema = z.object({
  transport: MCPTransportSchema,
  command: z.string().optional(),
  args: z.array(z.string()).optional(),
  url: z.string().url().optional(),
  env: z.record(z.string(), z.string()).optional(),
  includeTools: z.array(z.string()).optional(),
  excludeTools: z.array(z.string()).optional(),
  autoStart: z.boolean().optional(),
})

// ------------------------------------------------------------
// GET /api/openclaw/mcp/[name]
// ------------------------------------------------------------

export const GET = withRBAC<RouteCtx>(async (
  _req: Request,
  _ctx: WorkspaceContext,
  routeCtx: RouteCtx,
): Promise<Response> => {
  const { name } = await routeCtx.params

  if (!name) {
    return NextResponse.json(
      { ok: false, error: { message: "缺少 MCP Server 名称", reason: "name 路径参数为空", nextStep: "请提供 MCP Server 名称" } },
      { status: 400 }
    )
  }

  try {
    const gateway = createGatewayClient()
    const adapter = createMCPRegistryAdapter(gateway)
    const server = await adapter.getServer(name)

    if (!server) {
      return NextResponse.json(
        { ok: false, error: { message: `MCP Server「${name}」不存在`, reason: "未找到该 Server 配置", nextStep: "请确认名称是否正确" } },
        { status: 404 }
      )
    }

    return NextResponse.json({
      ok: true,
      data: { server },
    })
  } catch (err) {
    return NextResponse.json(
      {
        ok: false,
        error: {
          message: `查询 MCP Server「${name}」失败`,
          reason: err instanceof Error ? err.message : String(err),
          nextStep: "请稍后重试",
        },
      },
      { status: 500 }
    )
  }
}, "VIEWER")

// ------------------------------------------------------------
// PATCH /api/openclaw/mcp/[name]  （更新配置，unset+add 语义）
// ------------------------------------------------------------

export const PATCH = withRBAC<RouteCtx>(async (
  req: Request,
  ctx: WorkspaceContext,
  routeCtx: RouteCtx,
): Promise<Response> => {
  const { name } = await routeCtx.params

  if (!name) {
    return NextResponse.json(
      { ok: false, error: { message: "缺少 MCP Server 名称", reason: "name 路径参数为空", nextStep: "请提供 MCP Server 名称" } },
      { status: 400 }
    )
  }

  let body: unknown = null
  try {
    body = await req.json()
  } catch { /* 空请求体走下方校验失败 */ }
  const parsed = UpdateMcpServerBodySchema.safeParse(body)
  if (!parsed.success) {
    return NextResponse.json(
      {
        ok: false,
        error: {
          message: "请求体格式错误",
          reason: parsed.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`).join("; "),
          nextStep: "请检查 transport / command / url / env 字段",
        },
      },
      { status: 400 }
    )
  }
  const patch = parsed.data

  // transport 与连接参数一致性校验（stdio → command；sse/streamableHttp → url）
  // 2026-10-30 收敛：执行面仅支持 stdio，云端 SSE / Streamable HTTP 拒绝更新
  // （历史存量仍可 GET / DELETE），避免「仅注册、不能执行」的断链配置继续扩散
  if (patch.transport !== "stdio") {
    return NextResponse.json(
      { ok: false, error: { message: `云端 MCP 接入已停用：当前仅支持 stdio 本地 Server（${patch.transport} 属仅注册不可执行的断链能力）`, reason: "cloud_transport_disabled", nextStep: "请改用 stdio 方式配置，或删除该 Server" } },
      { status: 400 }
    )
  }
  if (patch.transport === "stdio" && !patch.command) {
    return NextResponse.json(
      { ok: false, error: { message: "stdio 传输需要提供启动命令 command", reason: "missing_command", nextStep: "请填写 command 后重试" } },
      { status: 400 }
    )
  }

  if (!ctx.workspaceId) {
    return NextResponse.json(
      { ok: false, error: { message: "工作空间未识别", reason: "missing_workspace" } },
      { status: 400 }
    )
  }

  try {
    const actor = await actorFromSession()
    const gateway = createGatewayClient()
    const adapter = createMCPRegistryAdapter(gateway)

    // 以 GET 详情为基线（server 不存在 → 404；同时保留旧 env 供回滚与回填）
    const oldConfig = await adapter.getServer(name)
    if (!oldConfig) {
      return NextResponse.json(
        { ok: false, error: { message: `MCP Server「${name}」不存在`, reason: "未找到该 Server 配置", nextStep: "请确认名称是否正确" } },
        { status: 404 }
      )
    }

    // env 更新策略：body.env 提供即整体替换（编辑弹窗始终携带完整 env，支持删除键）；
    // 未提供则保留旧值。与 DELETE 不同：server 未删除，无需停止实例 / 撤销 Capability 桥接。
    const env = patch.env ?? oldConfig.env

    const newConfig: MCPServerConfig = {
      name,
      transport: patch.transport,
      command: patch.command,
      args: patch.args,
      url: patch.url,
      env,
      includeTools: patch.includeTools,
      excludeTools: patch.excludeTools,
      autoStart: patch.autoStart,
    }

    const result = await adapter.updateServer(newConfig, oldConfig)

    if (!result.ok) {
      try {
        await writeAuditLog({
          actor: actor,
          action: "mcp.server.update_failed",
          targetType: "McpServer",
          targetId: name,
          detail: `更新 MCP Server 失败: ${result.error ?? "未知原因"}`,
          workspaceId: ctx.workspaceId,
          riskLevel: "medium",
        })
      } catch { /* 审计非致命 */ }
      return NextResponse.json(
        {
          ok: false,
          error: {
            message: `更新 MCP Server「${name}」失败`,
            reason: result.error ?? "未知原因",
            nextStep: "请检查配置后重试，或查看 Gateway 日志",
          },
        },
        { status: 400 }
      )
    }

    try {
      await writeAuditLog({
        actor: actor,
        action: "mcp.server.updated",
        targetType: "McpServer",
        targetId: name,
        detail: `更新 MCP Server「${name}」配置（transport=${newConfig.transport}）`,
        workspaceId: ctx.workspaceId,
        riskLevel: "medium",
      })
    } catch { /* 审计非致命 */ }

    // 数据链路闭环：配置变更立即清空对话工具清单缓存（mcp-executor 默认 TTL 10 分钟），
    // 使新配置在智能体下一次对话中即时生效
    try {
      const { clearMcpManifestCache } = await import("@/lib/server/mcp-executor")
      clearMcpManifestCache()
    } catch {
      // 清缓存失败不阻断更新主链路（最多延迟至 TTL 过期）
    }

    return NextResponse.json({
      ok: true,
      data: {
        name,
        updatedAt: new Date().toISOString(),
        server: newConfig,
      },
    })
  } catch (err) {
    return NextResponse.json(
      {
        ok: false,
        error: {
          message: "更新 MCP Server 失败",
          reason: err instanceof Error ? err.message : String(err),
          nextStep: "请稍后重试",
        },
      },
      { status: 500 }
    )
  }
}, "ADMIN")

// ------------------------------------------------------------
// DELETE /api/openclaw/mcp/[name]
// ------------------------------------------------------------

export const DELETE = withRBAC<RouteCtx>(async (
  _req: Request,
  ctx: WorkspaceContext,
  routeCtx: RouteCtx,
): Promise<Response> => {
  const { name } = await routeCtx.params

  if (!name) {
    return NextResponse.json(
      { ok: false, error: { message: "缺少 MCP Server 名称", reason: "name 路径参数为空", nextStep: "请提供 MCP Server 名称" } },
      { status: 400 }
    )
  }

  try {
    const actor = await actorFromSession()
    const gateway = createGatewayClient()
    const adapter = createMCPRegistryAdapter(gateway)

    // v3.44.03-dev: listMcpInstances 已改为 async（查询 Prisma RuntimeInstance）
    // P0 修复：workspaceId 必须存在，禁止 fallback undefined（防止跨工作空间查询）
    if (!ctx.workspaceId) {
      return NextResponse.json(
        { ok: false, error: { message: "工作空间未识别", reason: "missing_workspace" } },
        { status: 400 }
      )
    }
    const allInstances = await listMcpInstances(ctx.workspaceId)
    const relatedInstances = allInstances.filter(
      (inst) => inst.serverId === name && inst.status === "running"
    )
    // P2：并行停止关联实例（各 stopMcpInstance 相互独立 —— 不同 instanceId 的
    // 进程句柄 / Prisma 记录 / 审计互不冲突，串行逐个 await 无必要）
    const stopResults = await Promise.all(
      relatedInstances.map((inst) => stopMcpInstance(inst.instanceId, actor))
    )
    const stoppedInstances = stopResults
      .map((r, i) => (r.ok ? relatedInstances[i].instanceId : null))
      .filter((id): id is string => id !== null)

    // 再删除 Gateway 中的 Server 配置
    const result = await adapter.removeServer(name)

    if (!result.ok) {
      // P0 修复：删除失败也要写审计（治理留痕）
      try {
        await writeAuditLog({
          actor: actor,
          action: "mcp.server.delete_failed",
          targetType: "McpServer",
          targetId: name,
          detail: `删除 MCP Server 失败: ${result.error ?? "未知原因"}`,
          workspaceId: ctx.workspaceId,
          riskLevel: "medium",
        })
      } catch { /* 审计非致命 */ }
      return NextResponse.json(
        {
          ok: false,
          error: {
            message: `删除 MCP Server「${name}」失败`,
            reason: result.error ?? "未知原因",
            nextStep: "请稍后重试或检查 Gateway 日志",
          },
        },
        { status: 400 }
      )
    }

    // P0 修复：补 mcp.server.stopped 审计（注释声称有，代码未实现）
    // P0 数据链修复：actor 来自 actorFromSession() 返回值为 string 类型，
    // 原 actor.userId 会写入 undefined，导致审计字段缺失操作人。统一使用 actor 字符串。
    try {
      await writeAuditLog({
        actor: actor,
        action: "mcp.server.stopped",
        targetType: "McpServer",
        targetId: name,
        detail: `删除 MCP Server「${name}」并停止 ${stoppedInstances.length} 个关联实例`,
        workspaceId: ctx.workspaceId,
        riskLevel: "medium",
      })
    } catch { /* 审计非致命 */ }

    // B.2（M12）：A 套删除成功后撤销 CapabilityRegistry 桥接（active 版本→yanked）
    // 失败不阻断主链路：unbridgeMcpCapability 内部已捕获，仅返回 unbridged=false
    const unbridgeResult = await unbridgeMcpCapability(name, ctx.workspaceId, actor)

    // 数据链路闭环：删除后立即清空对话工具清单缓存，
    // 使该 Server 的工具在智能体下一次对话中即时下线
    try {
      const { clearMcpManifestCache } = await import("@/lib/server/mcp-executor")
      clearMcpManifestCache()
    } catch {
      // 清缓存失败不阻断删除主链路（最多延迟至 TTL 过期）
    }

    return NextResponse.json({
      ok: true,
      data: {
        name,
        removedAt: new Date().toISOString(),
        stoppedInstances: stoppedInstances.length > 0 ? stoppedInstances : undefined,
        unbridged: unbridgeResult.unbridged,
        revokedVersions:
          unbridgeResult.revokedVersions.length > 0 ? unbridgeResult.revokedVersions : undefined,
        unbridgeReason: unbridgeResult.reason,
      },
    })
  } catch (err) {
    return NextResponse.json(
      {
        ok: false,
        error: {
          message: "删除 MCP Server 失败",
          reason: err instanceof Error ? err.message : String(err),
          nextStep: "请稍后重试",
        },
      },
      { status: 500 }
    )
  }
}, "ADMIN")

// ------------------------------------------------------------
// POST /api/openclaw/mcp/[name]  （probe 探测能力）
// ------------------------------------------------------------

export const POST = withRBAC<RouteCtx>(async (
  _req: Request,
  _ctx: WorkspaceContext,
  routeCtx: RouteCtx,
): Promise<Response> => {
  const { name } = await routeCtx.params

  if (!name) {
    return NextResponse.json(
      { ok: false, error: { message: "缺少 MCP Server 名称", reason: "name 路径参数为空", nextStep: "请提供 MCP Server 名称" } },
      { status: 400 }
    )
  }

  try {
    const gateway = createGatewayClient()
    const adapter = createMCPRegistryAdapter(gateway)
    const capabilities = await adapter.probeServer(name)

    if (!capabilities) {
      return NextResponse.json(
        {
          ok: false,
          error: {
            message: `探测 MCP Server「${name}」失败`,
            reason: "Server 未连接或探测超时",
            nextStep: "请确认 Server 已启动并可达",
          },
        },
        { status: 502 }
      )
    }

    return NextResponse.json({
      ok: true,
      data: {
        name: capabilities.name,
        tools: capabilities.tools,
        resources: capabilities.resources,
        toolsCount: capabilities.tools.length,
        resourcesCount: capabilities.resources.length,
        probedAt: new Date().toISOString(),
      },
    })
  } catch (err) {
    return NextResponse.json(
      {
        ok: false,
        error: {
          message: "探测 MCP Server 失败",
          reason: err instanceof Error ? err.message : String(err),
          nextStep: "请稍后重试",
        },
      },
      { status: 500 }
    )
  }
}, "VIEWER")

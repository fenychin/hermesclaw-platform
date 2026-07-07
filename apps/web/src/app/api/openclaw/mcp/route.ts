/**
 * /api/openclaw/mcp
 *
 * - GET   列出所有 MCP Server 配置 + 连接状态（VIEWER）
 * - POST  添加/更新一个 MCP Server 配置（ADMIN）
 *
 * P2-2（2026-07-07）：新增 API 路由，打通 MCPRegistryAdapter 与前端的连接。
 * 符合 AGENTS.md §6.1 租户边界要求，使用 withRBAC 包装。
 *
 * 三域归属：OpenClaw 执行域（MCP Server 注册表由 OpenClaw Gateway 管理）。
 */

import { NextResponse } from "next/server"
import { z } from "zod"
import { createGatewayClient } from "@/lib/server/adapters/openclaw/gateway-client"
import {
  createMCPRegistryAdapter,
  type MCPServerConfig,
  type MCPTransport,
} from "@/lib/server/adapters/openclaw/mcp-registry"
import { withRBAC } from "@/lib/server/api-handler"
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

// ------------------------------------------------------------
// GET /api/openclaw/mcp
// ------------------------------------------------------------

export const GET = withRBAC(async (_req: Request, _ctx: WorkspaceContext): Promise<Response> => {
  try {
    const gateway = createGatewayClient()
    const adapter = createMCPRegistryAdapter(gateway)

    // 并行查询配置列表与连接状态
    const [servers, statuses] = await Promise.all([
      adapter.listServers(),
      adapter.listServerStatus(),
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

    return NextResponse.json({
      ok: true,
      data: {
        servers: merged,
        count: merged.length,
      },
    })
  } catch (err) {
    return NextResponse.json(
      {
        ok: false,
        error: {
          message: "获取 MCP Server 列表失败",
          reason: err instanceof Error ? err.message : String(err),
          nextStep: "请稍后重试，或检查 OpenClaw Gateway 是否在线",
        },
      },
      { status: 500 }
    )
  }
}, "VIEWER")

// ------------------------------------------------------------
// POST /api/openclaw/mcp
// ------------------------------------------------------------

export const POST = withRBAC(async (req: Request, _ctx: WorkspaceContext): Promise<Response> => {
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

  // transport 与 command/url 的交叉校验
  const { transport, command, url } = parsed.data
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
  if ((transport === "sse" || transport === "streamableHttp") && !url) {
    return NextResponse.json(
      {
        ok: false,
        error: {
          message: `${transport} 传输方式需要 url 字段`,
          reason: `transport=${transport} 时必须提供 url`,
          nextStep: "请补充 url 字段",
        },
      },
      { status: 400 }
    )
  }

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
      autoStart: parsed.data.autoStart,
    }
    const result = await adapter.addServer(config)

    if (!result.ok) {
      return NextResponse.json(
        {
          ok: false,
          error: {
            message: `添加 MCP Server「${parsed.data.name}」失败`,
            reason: result.error ?? "未知原因",
            nextStep: "请检查配置是否正确，或查看 Gateway 日志",
          },
        },
        { status: 400 }
      )
    }

    return NextResponse.json({
      ok: true,
      data: {
        name: parsed.data.name,
        addedAt: new Date().toISOString(),
      },
    })
  } catch (err) {
    return NextResponse.json(
      {
        ok: false,
        error: {
          message: "添加 MCP Server 失败",
          reason: err instanceof Error ? err.message : String(err),
          nextStep: "请稍后重试",
        },
      },
      { status: 500 }
    )
  }
}, "ADMIN")

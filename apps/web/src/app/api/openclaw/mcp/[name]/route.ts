/**
 * /api/openclaw/mcp/[name]
 *
 * - GET    查询单个 MCP Server 配置详情（VIEWER）
 * - DELETE 删除一个 MCP Server（ADMIN）
 * - POST   探测 MCP Server 连接性与能力（VIEWER）
 *
 * P2-2（2026-07-07）：新增 API 路由，打通 MCPRegistryAdapter 与前端的连接。
 * 符合 AGENTS.md §6.1 租户边界要求，使用 withRBAC 包装。
 *
 * 三域归属：OpenClaw 执行域（MCP Server 注册表由 OpenClaw Gateway 管理）。
 */

import { NextResponse } from "next/server"
import { createGatewayClient } from "@/lib/server/adapters/openclaw/gateway-client"
import { createMCPRegistryAdapter } from "@/lib/server/adapters/openclaw/mcp-registry"
import { withRBAC } from "@/lib/server/api-handler"
import type { WorkspaceContext } from "@/lib/workspace"

export const dynamic = "force-dynamic"

interface Params {
  name: string
}

type RouteCtx = { params: Promise<Params> }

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
// DELETE /api/openclaw/mcp/[name]
// ------------------------------------------------------------

export const DELETE = withRBAC<RouteCtx>(async (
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
    const result = await adapter.removeServer(name)

    if (!result.ok) {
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

    return NextResponse.json({
      ok: true,
      data: { name, removedAt: new Date().toISOString() },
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

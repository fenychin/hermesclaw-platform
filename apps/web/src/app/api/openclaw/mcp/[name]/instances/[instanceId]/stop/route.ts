/**
 * POST /api/openclaw/mcp/[name]/instances/[instanceId]/stop
 *
 * 仅停止单个 MCP 进程实例，不删除 Server 配置。
 *
 * P0-2 修复（2026-07-13）：
 *   原 handleStopInstance 复用 DELETE /api/openclaw/mcp/[name]，会连带删除 Server 配置，
 *   导致用户点"停止实例"却丢失整个 Server 配置。本路由提供专用停止单实例能力。
 *
 * 治理依据：
 *   - 复用 mcp-registry.ts 的 stopMcpInstance（含 mcp.server.stopped 审计 + receipt 留痕）
 *   - 强制校验 instance.serverId === name，避免跨 Server 误停
 *   - AGENTS.md §6.1 租户边界：withRBAC + workspaceId 过滤
 *
 * 三域归属：OpenClaw 执行域（MCP Server 注册表由 OpenClaw Gateway 管理）。
 */

import { NextResponse } from "next/server"
import {
  listMcpInstances,
  stopMcpInstance,
} from "@/lib/server/adapters/openclaw/mcp-registry"
import { withRBAC } from "@/lib/server/api-handler"
import { actorFromSession } from "@/lib/server/audit"
import type { WorkspaceContext } from "@/lib/workspace"

export const dynamic = "force-dynamic"

interface Params {
  name: string
  instanceId: string
}

type RouteCtx = { params: Promise<Params> }

export const POST = withRBAC<RouteCtx>(async (
  _req: Request,
  ctx: WorkspaceContext,
  routeCtx: RouteCtx,
): Promise<Response> => {
  const { name, instanceId } = await routeCtx.params

  if (!name || !instanceId) {
    return NextResponse.json(
      {
        ok: false,
        error: {
          message: "缺少 MCP Server 名称或实例 ID",
          reason: "name / instanceId 路径参数为空",
          nextStep: "请提供完整的路径参数",
        },
      },
      { status: 400 },
    )
  }

  try {
    const actor = await actorFromSession()

    // P0 数据链修复：workspaceId 必须存在，禁止 fallback undefined（与 DELETE [name] 路由一致）
    // 否则 listMcpInstances(undefined) 会跨工作空间查询所有实例，造成数据泄漏 + 误停风险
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
        { status: 400 },
      )
    }

    // 查询实例并校验归属：instance.serverId === name 且属于当前 workspace
    const allInstances = await listMcpInstances(ctx.workspaceId)
    const target = allInstances.find((inst) => inst.instanceId === instanceId)

    if (!target) {
      return NextResponse.json(
        {
          ok: false,
          error: {
            message: `实例「${instanceId}」不存在`,
            reason: "未找到该实例，可能已被停止或清理",
            nextStep: "请刷新实例列表后重试",
          },
        },
        { status: 404 },
      )
    }

    // 跨 Server 误停防御：路径参数 name 必须与 instance.serverId 一致
    if (target.serverId !== name) {
      return NextResponse.json(
        {
          ok: false,
          error: {
            message: `实例「${instanceId}」不属于 Server「${name}」`,
            reason: `instance.serverId=${target.serverId} ≠ name=${name}`,
            nextStep: "请确认路径参数正确",
          },
        },
        { status: 400 },
      )
    }

    const stopResult = await stopMcpInstance(instanceId, actor)

    if (!stopResult.ok) {
      return NextResponse.json(
        {
          ok: false,
          error: {
            message: `停止实例「${instanceId}」失败`,
            reason: stopResult.error ?? "未知原因",
            nextStep: "请稍后重试或检查实例日志",
          },
        },
        { status: 400 },
      )
    }

    return NextResponse.json({
      ok: true,
      data: {
        instanceId,
        serverId: name,
        stoppedAt: new Date().toISOString(),
      },
    })
  } catch (err) {
    return NextResponse.json(
      {
        ok: false,
        error: {
          message: "停止 MCP 实例失败",
          reason: err instanceof Error ? err.message : String(err),
          nextStep: "请稍后重试",
        },
      },
      { status: 500 },
    )
  }
}, "ADMIN")

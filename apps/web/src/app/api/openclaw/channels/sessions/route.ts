/**
 * /api/openclaw/channels/sessions
 *
 * - GET  查询 Gateway 级别的会话统计（ADMIN + 全局管理员）
 *
 * P3-2（2026-07-07）：新增渠道会话查询 API，用于前端展示总会话数与最近会话列表。
 *
 * 2026-08-28（渠道管理收敛）：加 requireGlobalAdmin，与模型管理对齐——
 * Gateway 会话属全局运维情报，per-workspace 检查可被个人 workspace OWNER 身份绕过。
 *
 * 数据源：GatewayClient.status() → GatewayStatus.sessions
 *
 * 三域归属：OpenClaw 执行域（会话状态由 OpenClaw Gateway 管理）。
 */

import { NextResponse } from "next/server"
import { createGatewayClient } from "@/lib/server/adapters/openclaw/gateway-client"
import { withRBAC } from "@/lib/server/api-handler"
import type { WorkspaceContext } from "@/lib/workspace"

export const dynamic = "force-dynamic"

/** 单条最近会话的精简形态（从 raw Record 提取安全字段，避免泄露内部细节）。 */
interface SessionBrief {
  /** 会话 ID（如可用）。 */
  id?: string
  /** 关联渠道（如可用）。 */
  channel?: string
  /** 会话状态（如 active/idle/closed）。 */
  status?: string
  /** 最近活动时间戳。 */
  lastActivityAt?: string
  /** 任务数（如可用）。 */
  taskCount?: number
}

/**
 * 从 Gateway raw session 项提取安全字段。
 * —— 仅提取白名单字段，避免把 Gateway 内部结构透出给前端。
 */
function toSessionBrief(raw: Record<string, unknown>): SessionBrief {
  return {
    id: typeof raw["id"] === "string" ? raw["id"] : undefined,
    channel: typeof raw["channel"] === "string" ? raw["channel"] : undefined,
    status: typeof raw["status"] === "string" ? raw["status"] : undefined,
    lastActivityAt:
      typeof raw["ts"] === "string" ? raw["ts"] :
      typeof raw["timestamp"] === "string" ? raw["timestamp"] :
      typeof raw["lastActivityAt"] === "string" ? raw["lastActivityAt"] : undefined,
    taskCount: typeof raw["taskCount"] === "number" ? raw["taskCount"] : undefined,
  }
}

export const GET = withRBAC(async (_req: Request, _ctx: WorkspaceContext): Promise<Response> => {
  try {
    const gateway = createGatewayClient()
    const gwStatus = await gateway.status()

    const totalSessions = gwStatus.sessions?.count ?? 0
    const recentRaw = gwStatus.sessions?.recent ?? []
    const recentSessions = recentRaw.slice(0, 20).map(toSessionBrief)

    return NextResponse.json({
      ok: true,
      data: {
        totalSessions,
        recentSessions,
        recentCount: recentSessions.length,
      },
    })
  } catch (err) {
    return NextResponse.json(
      {
        ok: false,
        error: {
          message: "获取渠道会话统计失败",
          reason: err instanceof Error ? err.message : String(err),
          nextStep: "请稍后重试，或检查 OpenClaw Gateway 是否在线",
        },
      },
      { status: 500 }
    )
  }
}, "ADMIN", { requireGlobalAdmin: true })

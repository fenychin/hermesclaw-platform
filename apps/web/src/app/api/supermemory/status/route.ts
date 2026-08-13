/**
 * GET /api/supermemory/status —— Supermemory Adapter 状态查询（§L.12 批次 C P2.3）
 *
 * 三域归属：Hermes 控制域（状态查询）
 */
import { NextResponse } from "next/server"
import { SupermemoryAdapter } from "@/lib/server/adapters/hermes/supermemory-adapter"
import { withRBAC } from "@/lib/server/api-handler"
import type { WorkspaceContext } from "@/lib/workspace"

export const dynamic = "force-dynamic"

export const GET = withRBAC(async (_req: Request, _ctx: WorkspaceContext) => {
  try {
    const status = await SupermemoryAdapter.getStatus()
    return NextResponse.json({
      ok: true,
      data: { status },
    })
  } catch (err) {
    return NextResponse.json(
      {
        ok: false,
        error: {
          message: "Supermemory 状态查询失败",
          reason: err instanceof Error ? err.message : String(err),
          nextStep: "请稍后重试",
        },
      },
      { status: 500 },
    )
  }
}, "VIEWER")

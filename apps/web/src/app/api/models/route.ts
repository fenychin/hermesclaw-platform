/**
 * /api/models —— Provider 列表元数据（M11.2 #11.2）
 *
 * GET: 返回 4 个 LlmProvider 的元数据（id, displayName, available,
 *      maxContextWindow, defaultModel, status）。不抛异常。
 *
 * 当前实现：listLlmProviders() 静态枚举。后续可与 Hermes 400+ Catalog
 * 联动（详见 M11.2 #11 修复说明，CLAUDE.md §11.4 服务端直取数据范式）。
 *
 * P0 修复：加 withRBAC("VIEWER") 包装，确保 workspace 成员身份校验（§6.1 租户边界）。
 */
import { NextResponse } from "next/server"
import { listLlmProviders } from "@/lib/server/llm-provider"
import { withRBAC } from "@/lib/server/api-handler"
import type { WorkspaceContext } from "@/lib/workspace"

export const dynamic = "force-dynamic"

export const GET = withRBAC(async (_req: Request, _ctx: WorkspaceContext): Promise<NextResponse> => {
  const providers = listLlmProviders()
  return NextResponse.json({
    success: true,
    data: {
      providers,
      contractVersion: "0.1.0",
      generatedAt: new Date().toISOString(),
    },
  })
}, "VIEWER")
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
 *
 * 2026-08-27（模型管理收敛）：requiredRole 从 VIEWER 收紧为 ADMIN。
 * - 该接口返回 Provider 环境变量名 / Key 配置状态 / stub 实施进度，属内部运维情报；
 * - 普通用户无操作价值（Key 由运维在服务端配置），仅管理员用于模型搭配管理。
 *
 * 2026-08-28（绕过修复）：加 requireGlobalAdmin。
 * - 2026-08-10 租户路由修复后，普通用户（default=MEMBER）会被路由到其个人
 *   ws-user-* workspace（OWNER），per-workspace 的 ADMIN 检查因此被绕过；
 * - 本接口属全局运维情报，须以 User.role === "admin"（全局管理员）兜底，
 *   当前仅 admin@hermesclaw.ai。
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
}, "ADMIN", { requireGlobalAdmin: true })
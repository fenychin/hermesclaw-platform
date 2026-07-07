/**
 * /api/models —— Provider 列表元数据（M11.2 #11.2）
 *
 * GET: 返回 4 个 LlmProvider 的元数据（id, displayName, available,
 *      maxContextWindow, defaultModel, status）。不抛异常。
 *
 * 当前实现：listLlmProviders() 静态枚举。后续可与 Hermes 400+ Catalog
 * 联动（详见 M11.2 #11 修复说明，CLAUDE.md §11.4 服务端直取数据范式）。
 */
import { NextResponse } from "next/server"
import { listLlmProviders } from "@/lib/server/llm-provider"

export const dynamic = "force-dynamic"

export async function GET(): Promise<NextResponse> {
  const providers = listLlmProviders()
  return NextResponse.json({
    success: true,
    data: {
      providers,
      contractVersion: "0.1.0",
      generatedAt: new Date().toISOString(),
    },
  })
}
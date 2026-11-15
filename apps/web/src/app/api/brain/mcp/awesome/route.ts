/**
 * /api/brain/mcp/awesome —— Awesome MCP Servers 目录（2026-11-05，ADMIN 指令）
 *
 * - GET  返回 github.com/punkpeye/awesome-mcp-servers 目录（6h 缓存，degraded 降级）
 * - q / category / limit 服务端过滤（q 匹配 name/description/category）
 *
 * 目录只是「浏览 + 安装命令建议」；安装仍走既有 POST /api/openclaw/mcp
 * 全链（L2 门禁 + AuditLog + ExecutionEvent），由前端把选中条目填入注册表单。
 * 三域归属：目录抓取属 OpenClaw 执行域数据面，无治理写操作。
 */

import { NextResponse } from "next/server"
import { getAwesomeMcpCatalog } from "@/lib/server/awesome-mcp-servers"
import { withRBAC } from "@/lib/server/api-handler"
import type { WorkspaceContext } from "@/lib/workspace"

export const dynamic = "force-dynamic"

export const GET = withRBAC(async (req: Request, _ctx: WorkspaceContext): Promise<Response> => {
  const url = new URL(req.url)
  const q = (url.searchParams.get("q") ?? "").trim().toLowerCase()
  const category = url.searchParams.get("category")?.trim() ?? ""
  const force = url.searchParams.get("refresh") === "1"
  const limit = Math.min(Math.max(Number(url.searchParams.get("limit") ?? "300"), 1), 1500)

  const catalog = await getAwesomeMcpCatalog(force)

  let entries = catalog.entries
  if (category) entries = entries.filter((e) => e.category === category)
  if (q) {
    entries = entries.filter(
      (e) =>
        e.name.toLowerCase().includes(q) ||
        e.description.toLowerCase().includes(q) ||
        e.category.toLowerCase().includes(q)
    )
  }

  return NextResponse.json({
    ok: true,
    data: {
      ...catalog,
      // 全量 entries 太大（1500+），截断返回给前端懒加载分页足够
      matched: entries.length,
      entries: entries.slice(0, limit),
    },
  })
}, "VIEWER")

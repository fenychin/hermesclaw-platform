/**
 * GET /api/auth/session
 *
 * P1 MVP 修复：next-auth v5 在 [...nextauth] catch-all 模式下，
 * 调用 /api/auth/session 会因 dynamic route segment 命名被 Next.js 路由
 * 跳过（next.js 只把 last segment 作为 catch-all 参数，不暴露 flat path）。
 *
 * 因此提供显式路由转发到 next-auth handlers。
 */
import { NextRequest, NextResponse } from "next/server"
import { handlers } from "@/lib/auth"

export async function GET(request: NextRequest) {
  const response = await handlers.GET(request)
  return response
}

export async function POST(request: NextRequest) {
  const response = await handlers.POST(request)
  return response
}
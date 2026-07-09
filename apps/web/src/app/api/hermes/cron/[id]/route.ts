/**
 * PATCH /api/hermes/cron/[id] —— 更新任务（§L.9 P0.4）
 *
 * 用于 /settings/cron 页面"启用/暂停 + 编辑名称"操作。
 * 当前实现：内存 Map（M12 迁移到 Prisma ScheduledTask）。
 */

import { NextResponse } from "next/server"
import { z } from "zod"
import type { ScheduledTask } from "../route"

const UpdateSchema = z.object({
  workspaceId: z.string().min(1),
  name: z.string().min(1).max(120).optional(),
  enabled: z.boolean().optional(),
  cronExpression: z
    .string()
    .regex(/^(\S+\s+){4}\S+$/, "cron 必须是 5 段表达式")
    .optional(),
  payload: z.record(z.string(), z.unknown()).optional(),
})

declare global {
  // eslint-disable-next-line no-var
  var __hermesCronStore: Map<string, ScheduledTask[]> | undefined
}

function getStore(): Map<string, ScheduledTask[]> {
  if (!globalThis.__hermesCronStore) {
    globalThis.__hermesCronStore = new Map<string, ScheduledTask[]>()
  }
  return globalThis.__hermesCronStore
}

export const dynamic = "force-dynamic"
export const runtime = "nodejs"

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const { id } = await params
  let body: unknown
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ success: false, error: "request body 必须是合法 JSON" }, { status: 400 })
  }
  const parse = UpdateSchema.safeParse(body)
  if (!parse.success) {
    return NextResponse.json(
      { success: false, error: "字段校验失败", issues: parse.error.issues },
      { status: 400 },
    )
  }
  const { workspaceId, ...patch } = parse.data
  const store = getStore()
  const list = store.get(workspaceId) ?? []
  const idx = list.findIndex((t) => t.id === id)
  if (idx === -1) {
    return NextResponse.json({ success: false, error: "未找到该任务" }, { status: 404 })
  }
  const next = { ...list[idx], ...patch, updatedAt: new Date().toISOString() }
  list[idx] = next
  store.set(workspaceId, list)
  return NextResponse.json({ success: true, data: next })
}

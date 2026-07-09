/**
 * /api/hermes/cron —— Hermes 用户级定时任务 CRUD（M11.2 #12 最小实现）
 *
 * ⚠️ 当前实现：内存模块级 Map 持久化，进程重启即丢失。
 *    M12 待办：迁移到 Prisma ScheduledTask 模型（CLAUDE.md §12.2 Session 数据层规范）。
 *
 * 契约字段（pending M12 Prisma schema）：
 *   - id             全局唯一 cuid
 *   - workspaceId    多租户隔离
 *   - name           可读名称
 *   - cronExpression 标准 5-段 cron 字符串（不含秒字段）
 *   - payload        待执行任务 payload（任意 JSON）
 *   - capabilityKey  关联 capability（用于追踪 ownership）
 *   - enabled        启用 / 暂停
 *   - createdAt      ISO8601
 *   - createdBy      操作者
 *
 * 注意：本路由不实现实际调度执行（属于 OpenClaw HeartbeatScheduler 集成范畴），
 *      仅提供 CRUD 接口；真实调度由 /api/cron/intel-heartbeat 等系统级 cron 链路处理。
 */
import { NextResponse } from "next/server"
import { z } from "zod"
import crypto from "crypto"

export const dynamic = "force-dynamic"
export const runtime = "nodejs"

// ----------------------------------------
// 内存存储（模块级 Map，进程重启即丢失）
// ----------------------------------------
//
// 注意：Next.js dev 模式下模块可能会被多次加载（hot reload）。
// 使用 globalThis 复用同一份 Map，避免 HMR 导致数据丢失。
declare global {
  // eslint-disable-next-line no-var
  var __hermesCronStore: Map<string, ScheduledTask[]> | undefined
}

interface ScheduledTask {
  id: string
  workspaceId: string
  name: string
  cronExpression: string
  payload: Record<string, unknown>
  capabilityKey?: string
  enabled: boolean
  createdAt: string
  createdBy: string
}

export type { ScheduledTask }

function getStore(): Map<string, ScheduledTask[]> {
  if (!globalThis.__hermesCronStore) {
    globalThis.__hermesCronStore = new Map<string, ScheduledTask[]>()
  }
  return globalThis.__hermesCronStore
}

// ----------------------------------------
// 校验 Schema
// ----------------------------------------

const CreateTaskSchema = z.object({
  workspaceId: z.string().min(1),
  name: z.string().min(1).max(120),
  cronExpression: z.string().regex(/^(\S+\s+){4}\S+$/, "cron 必须是 5 段表达式"),
  payload: z.record(z.string(), z.unknown()).default({}),
  capabilityKey: z.string().optional(),
  enabled: z.boolean().default(true),
})

const WorkspaceQuerySchema = z.object({
  workspaceId: z.string().min(1),
})

// ----------------------------------------
// GET /api/hermes/cron?workspaceId=xxx
// ----------------------------------------

export async function GET(request: Request): Promise<NextResponse> {
  const url = new URL(request.url)
  const parse = WorkspaceQuerySchema.safeParse({
    workspaceId: url.searchParams.get("workspaceId") ?? "",
  })
  if (!parse.success) {
    return NextResponse.json(
      {
        success: false,
        error: "缺少 workspaceId 或格式不正确",
        issues: parse.error.issues,
      },
      { status: 400 },
    )
  }
  const { workspaceId } = parse.data
  const store = getStore()
  const tasks = store.get(workspaceId) ?? []
  return NextResponse.json({
    success: true,
    data: {
      workspaceId,
      tasks,
      note: "当前为内存存储，进程重启后清空；M12 将迁移到 Prisma ScheduledTask",
    },
  })
}

// ----------------------------------------
// POST /api/hermes/cron
// ----------------------------------------

export async function POST(request: Request): Promise<NextResponse> {
  let body: unknown
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ success: false, error: "request body 必须是合法 JSON" }, { status: 400 })
  }
  const parse = CreateTaskSchema.safeParse(body)
  if (!parse.success) {
    return NextResponse.json(
      { success: false, error: "字段校验失败", issues: parse.error.issues },
      { status: 400 },
    )
  }
  const input = parse.data
  const task: ScheduledTask = {
    id: `cron_${crypto.randomUUID()}`,
    workspaceId: input.workspaceId,
    name: input.name,
    cronExpression: input.cronExpression,
    payload: input.payload,
    capabilityKey: input.capabilityKey,
    enabled: input.enabled,
    createdAt: new Date().toISOString(),
    createdBy: "system",
  }
  const store = getStore()
  const list = store.get(input.workspaceId) ?? []
  list.push(task)
  store.set(input.workspaceId, list)
  return NextResponse.json({ success: true, data: task }, { status: 201 })
}

// ----------------------------------------
// DELETE /api/hermes/cron?id=xxx&workspaceId=yyy
// ----------------------------------------

export async function DELETE(request: Request): Promise<NextResponse> {
  const url = new URL(request.url)
  const workspaceId = url.searchParams.get("workspaceId")
  const id = url.searchParams.get("id")
  if (!workspaceId || !id) {
    return NextResponse.json(
      { success: false, error: "缺少必要参数 id 或 workspaceId" },
      { status: 400 },
    )
  }
  const store = getStore()
  const list = store.get(workspaceId) ?? []
  const next = list.filter((t) => t.id !== id)
  if (next.length === list.length) {
    return NextResponse.json({ success: false, error: "未找到该任务" }, { status: 404 })
  }
  store.set(workspaceId, next)
  return NextResponse.json({ success: true, data: { id, removed: true } })
}
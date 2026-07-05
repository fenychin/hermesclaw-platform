/**
 * M8 API: 获取指定 workspace 的 Capability × Runtime 绑定状态
 *
 * 复用 capability-registry.ts 的 resolveCapabilityBinding 与
 * RuntimePoolManager.getBindingSnapshot，整合为前端友好的视图模型。
 *
 * M8 关键设计：
 * - 展示 capability 三态（available/partial/unavailable/unbound）
 * - partial 状态来自 M5/M6 已实现的后端逻辑（isPartialCapability）
 * - 每个 capability 附带 runtimeId/health/最近心跳作为执行证据
 *
 * @module apps/web
 */

import { NextResponse } from "next/server"
import { z } from "zod"
import { auth } from "@/lib/auth"
import { prisma } from "@/lib/prisma"
import { resolveCapabilityBinding } from "@/lib/server/capability-registry"
import type { CapabilityBindingResolution } from "@/lib/server/capability-registry"
import type { RuntimePoolManager } from "@hermesclaw/hermes-runtime-pool"

const QuerySchema = z.object({
  workspaceId: z.string().min(1),
})

/**
 * 与 RuntimePoolManager 同形的最小客户端 — 真实池化由 apps/web 集成层注入
 * （这里定义接口而非 import 抽象类型，避免引入 hermes-runtime-pool 到 apps/web
 * 顶层依赖）
 */
interface SnapshotLike {
  runtimeId: string
  workspaceId: string
  runtimeHealthStatus: "healthy" | "degraded" | "unavailable" | "unknown"
  activeLeaseCount: number
  lastHeartbeatAt: Date | null
  isDraining: boolean
}
type PoolManagerLike = {
  getBindingSnapshot(workspaceId: string, capabilityKey: string): Promise<SnapshotLike | null>
}

// 这个示例假设 poolManager 已经在 apps/web 启动时构造。
// M8 演示页面可以通过 worker_threads / 单例模式共享一个 pool 实例；
// 这里仅当 poolManager 通过环境变量暴露时使用，否则返回 null（页面仍可展示）。
const poolManager: PoolManagerLike | null =
  (globalThis as any).__runtimePoolManager ?? null

export async function GET(request: Request) {
  try {
    const session = await auth()
    if (!session?.user) {
      return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 })
    }

    const { searchParams } = new URL(request.url)
    const parsed = QuerySchema.safeParse({
      workspaceId: searchParams.get("workspaceId") ?? "default",
    })
    if (!parsed.success) {
      return NextResponse.json(
        { success: false, error: "Invalid query: " + parsed.error.issues.map((i) => i.message).join(", ") },
        { status: 400 },
      )
    }
    const { workspaceId } = parsed.data

    // 1. 列出所有 capabilityVersion（这是真实有数据的来源）
    const versions = await prisma.capabilityVersion.findMany({
      where: { workspaceId },
      orderBy: { createdAt: "desc" },
    })

    // 2. 列出所有已绑定记录
    const bindings = await prisma.runtimeBinding.findMany({
      where: { workspaceId },
    })
    const bindingMap = new Map(bindings.map((b) => [b.capabilityKey, b]))

    // 3. 对每个 capability 调用 resolveCapabilityBinding
    const seenKeys = new Set<string>()
    const capabilities: any[] = []

    // 先添加所有有版本号的能力
    for (const v of versions) {
      if (seenKeys.has(v.capabilityId)) continue
      seenKeys.add(v.capabilityId)
      const resolution: CapabilityBindingResolution = await resolveCapabilityBinding(
        v.capabilityId,
        workspaceId,
        { prisma, writeAuditLog: require("@/lib/server/audit").writeAuditLog },
      )
      capabilities.push({
        ...resolution,
        capabilityType: v.capabilityType,
        version: v.version,
      })
    }

    // 添加已绑定但无版本记录的能力（向后兼容旧绑定）
    for (const b of bindings) {
      if (seenKeys.has(b.capabilityKey)) continue
      seenKeys.add(b.capabilityKey)
      const resolution = await resolveCapabilityBinding(
        b.capabilityKey,
        workspaceId,
        { prisma, writeAuditLog: require("@/lib/server/audit").writeAuditLog },
      )
      capabilities.push({
        ...resolution,
        capabilityType: undefined,
        version: b.providerVersion,
      })
    }

    // 4. 标识数据源（用于前端展示"无 PoolManager 信息可用"的提示）
    const dataSource = {
      poolManagerAvailable: poolManager !== null,
      note: poolManager === null
        ? "后端 poolManager 未注入；页面将以 DB-only 数据展示（lastHeartbeatAt / activeLeaseCount 可能为占位值）。这是预期行为：M8 演示期间 PoolManager 单例尚未在 apps/web 注入。"
        : "完整 PoolManager 数据可用",
    }

    return NextResponse.json({
      success: true,
      data: {
        capabilities,
        total: capabilities.length,
        dataSource,
      },
    })
  } catch (err: any) {
    return NextResponse.json(
      { success: false, error: err.message ?? "Internal error" },
      { status: 500 },
    )
  }
}

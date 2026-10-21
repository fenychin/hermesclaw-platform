/**
 * industry-intelligence 包运行时入口（B3.3）
 *
 * 宿主调用链：
 *   /api/pack-runtime/industry-intelligence/<operation>
 *     → pack-runtime-service 校验 manifest.operations 白名单
 *     → 加载 dist/runtime.mjs（优先）或 src/runtime.ts（开发）
 *     → 注入 PackRuntimeContext（db = 包独立 Prisma Client，workspaceId 由宿主注入）
 *     → 调用 operations[<operation>](input, ctx)
 *
 * 本包只暴露只读 operation；情报 UI/SSE/沙盘属发行版层（D-B3-01）。
 */
import type { PackOperationHandler } from "@orrix/agent-os/event-contracts"

interface PackTableDelegate {
  findMany: (args: unknown) => Promise<unknown[]>
}

function intelTable(ctx: unknown): PackTableDelegate {
  const db = (ctx as { db?: { marketIntelligence?: PackTableDelegate } }).db
  const delegate = db?.marketIntelligence
  if (!delegate) throw new Error("industry-intelligence: 包表缺失 marketIntelligence")
  return delegate
}

const intelList: PackOperationHandler = async (input, ctx) => {
  const raw = (input ?? {}) as Record<string, unknown>
  const limit = Math.min(Math.max(Number(raw.limit) || 20, 1), 100)
  return intelTable(ctx).findMany({
    where: {
      workspaceId: ctx.workspaceId,
      ...(typeof raw.impactLevel === "string" && raw.impactLevel.length > 0
        ? { impactLevel: raw.impactLevel }
        : {}),
      ...(typeof raw.type === "string" && raw.type.length > 0 ? { type: raw.type } : {}),
    },
    orderBy: { publishedAt: "desc" },
    take: limit,
  })
}

/** 操作白名单（必须与 manifest.operations 声明保持一致）。 */
export const operations: Record<string, PackOperationHandler> = {
  "intel.list": intelList,
}

export default { operations }

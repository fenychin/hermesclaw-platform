/**
 * content-factory 包运行时入口（B3.2b-1）
 *
 * 宿主调用链：
 *   /api/pack-runtime/content-factory/<operation>
 *     → pack-runtime-service 校验 manifest.operations 白名单
 *     → 加载本模块 + 注入 PackRuntimeContext（db = 包独立 Prisma Client）
 *     → setPackHost（宿主适配器：db/audit/receipts/billing/logger）
 *     → 调用 operations[<operation>](input, ctx)
 *
 * 本批（B3.2b-1）先暴露 3 个只读 operation，验证迁移后的服务层可被宿主驱动；
 * 写类 operation（campaign.create / brief.generate / script.generate 等）在 B3.2b-2 接入。
 */
import type {
  PackOperationHandler,
  PackRuntimeContext,
} from "@orrix/agent-os/event-contracts"
import { prisma } from "./server/host"

interface PackTableDelegate {
  findMany: (args: unknown) => Promise<unknown[]>
  count: (args: unknown) => Promise<number>
}

function table(ctx: PackRuntimeContext, name: string): PackTableDelegate {
  void ctx
  const db = prisma as unknown as Record<string, PackTableDelegate>
  const delegate = db[name]
  if (!delegate) throw new Error(`content-factory: 包表缺失 ${name}`)
  return delegate
}

function readLimit(input: Record<string, unknown>): number {
  return Math.min(Math.max(Number(input.limit) || 20, 1), 100)
}

const campaignList: PackOperationHandler = async (input, ctx) => {
  const raw = (input ?? {}) as Record<string, unknown>
  const delegate = table(ctx, "campaign")
  return delegate.findMany({
    where: {
      workspaceId: ctx.workspaceId,
      ...(typeof raw.status === "string" && raw.status.length > 0
        ? { status: raw.status }
        : {}),
    },
    orderBy: { createdAt: "desc" },
    take: readLimit(raw),
  })
}

const briefList: PackOperationHandler = async (input, ctx) => {
  const raw = (input ?? {}) as Record<string, unknown>
  const delegate = table(ctx, "creativeBrief")
  return delegate.findMany({
    where: {
      workspaceId: ctx.workspaceId,
      ...(typeof raw.campaignId === "string" && raw.campaignId.length > 0
        ? { campaignId: raw.campaignId }
        : {}),
    },
    orderBy: { createdAt: "desc" },
    take: readLimit(raw),
  })
}

const scriptList: PackOperationHandler = async (input, ctx) => {
  const raw = (input ?? {}) as Record<string, unknown>
  const delegate = table(ctx, "videoScript")
  return delegate.findMany({
    where: {
      workspaceId: ctx.workspaceId,
      ...(typeof raw.campaignId === "string" && raw.campaignId.length > 0
        ? { campaignId: raw.campaignId }
        : {}),
    },
    orderBy: { createdAt: "desc" },
    take: readLimit(raw),
  })
}

/** 操作白名单（必须与 manifest.operations 声明保持一致）。 */
export const operations: Record<string, PackOperationHandler> = {
  "campaign.list": campaignList,
  "brief.list": briefList,
  "script.list": scriptList,
}

export default { operations }

/**
 * content-factory 包运行时入口（B3.2b）
 *
 * 宿主调用链：
 *   /api/pack-runtime/content-factory/<operation>
 *     → pack-runtime-service 校验 manifest.operations 白名单
 *     → 加载 dist/runtime.mjs（优先）或 src/runtime.ts（开发）
 *     → 注入 PackRuntimeContext（db = 包独立 Prisma Client，workspaceId/actor 由宿主注入）
 *     → 调用 operations[<operation>](input, ctx)
 *
 * 只读：campaign.list / brief.list / script.list（B3.2b-1）
 * 写入：campaign.create / campaign.transition（B3.2b-2，服务层已迁入 src/server）
 */
import type {
  PackOperationHandler,
  PackRuntimeContext,
} from "@orrix/agent-os/event-contracts"
import { prisma } from "./server/host"
import {
  createCampaign,
  createCampaignSchema,
  transitionCampaign,
  transitionCampaignSchema,
} from "./server/campaign-service"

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

/** 写：创建内容战役（服务层做 brandKit/product 校验 + 审计） */
const campaignCreate: PackOperationHandler = async (input, ctx) => {
  const parsed = createCampaignSchema.parse(input ?? {})
  return createCampaign(ctx.workspaceId, parsed)
}

/** 写：Campaign 9 态状态机流转（服务层恢复 assertTransition + 审计） */
const campaignTransition: PackOperationHandler = async (input, ctx) => {
  const raw = (input ?? {}) as Record<string, unknown>
  const id = typeof raw.id === "string" ? raw.id : ""
  if (!id) throw new Error("campaign.transition 缺少 id")
  const parsed = transitionCampaignSchema.parse(raw)
  return transitionCampaign(
    ctx.workspaceId,
    id,
    parsed.toStatus,
    ctx.actor ?? "pack-runtime",
  )
}

/** 操作白名单（必须与 manifest.operations 声明保持一致）。 */
export const operations: Record<string, PackOperationHandler> = {
  "campaign.list": campaignList,
  "campaign.create": campaignCreate,
  "campaign.transition": campaignTransition,
  "brief.list": briefList,
  "script.list": scriptList,
}

export default { operations }

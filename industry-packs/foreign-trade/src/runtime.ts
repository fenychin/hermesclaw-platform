/**
 * foreign-trade 包运行时入口（B3.1 / ADR-041）
 *
 * 宿主编排：
 *   POST|GET /api/pack-runtime/foreign-trade/<operation>
 *     → pack-runtime-service 校验 manifest.operations 白名单
 *     → 加载本模块（industry-packs/foreign-trade/src/runtime.ts）
 *     → 注入 PackRuntimeContext（workspaceId / traceId / 包独立 Prisma Client）
 *     → 调用 operations[<operation>](input, ctx)
 *
 * 约束：
 *   - 本入口只允许 import 包内模块 + 类型级 @orrix/agent-os 契约；
 *   - 不得 import 底座 apps/web / Prisma / Next.js；
 *   - workspaceId 只从 ctx 读取，禁止从 input 透传。
 */
import type {
  PackOperationHandler,
  PackRuntimeContext,
} from "@orrix/agent-os/event-contracts"
import { createInquiry, listInquiries } from "./handlers/inquiry-handler"

/** 包独立 Prisma Client 的最小面（生成客户端在 ../generated/prisma）。 */
interface ForeignTradePackDb {
  quotation: { findMany: (args: unknown) => Promise<unknown[]> }
  exchangeRate: { findMany: (args: unknown) => Promise<unknown[]> }
}

function getDb(ctx: PackRuntimeContext): ForeignTradePackDb {
  if (!ctx.db) {
    throw new Error("foreign-trade: PackRuntimeContext.db 未注入")
  }
  return ctx.db as ForeignTradePackDb
}

function readString(
  input: Record<string, unknown>,
  key: string,
): string | undefined {
  const value = input[key]
  return typeof value === "string" && value.length > 0 ? value : undefined
}

const inquiryList: PackOperationHandler = async (input, ctx) => {
  const raw = (input ?? {}) as Record<string, unknown>
  return listInquiries(
    {
      workspaceId: ctx.workspaceId,
      priority: readString(raw, "priority"),
      status: readString(raw, "status"),
      fromCountry: readString(raw, "fromCountry"),
      page: Math.max(Number(raw.page) || 1, 1),
      limit: Math.min(Number(raw.limit) || 20, 500),
    },
    {
      prisma: getDb(ctx) as unknown as Parameters<typeof listInquiries>[1]["prisma"],
    },
  )
}

const inquiryCreate: PackOperationHandler = async (input, ctx) => {
  const raw = (input ?? {}) as Record<string, unknown>
  return createInquiry(
    { ...raw, workspaceId: ctx.workspaceId },
    {
      prisma: getDb(ctx) as unknown as Parameters<typeof createInquiry>[1]["prisma"],
    },
  )
}

const quotationList: PackOperationHandler = async (input, ctx) => {
  const raw = (input ?? {}) as Record<string, unknown>
  const db = getDb(ctx)
  return db.quotation.findMany({
    where: {
      workspaceId: ctx.workspaceId,
      ...(readString(raw, "status") ? { status: readString(raw, "status") } : {}),
    },
    orderBy: { createdAt: "desc" },
  })
}

const exchangeRateList: PackOperationHandler = async (
  _input,
  ctx,
): Promise<unknown> => {
  const db = getDb(ctx)
  return db.exchangeRate.findMany({
    where: { workspaceId: ctx.workspaceId },
    orderBy: { pair: "asc" },
  })
}

/** 操作白名单（必须与 manifest.operations 声明保持一致）。 */
export const operations: Record<string, PackOperationHandler> = {
  "inquiry.list": inquiryList,
  "inquiry.create": inquiryCreate,
  "quotation.list": quotationList,
  "exchangeRate.list": exchangeRateList,
}

export default { operations }

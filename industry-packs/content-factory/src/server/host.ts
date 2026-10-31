/**
 * Pack Host Shim —— content-factory 包服务层访问宿主的唯一入口（B3.2b）
 *
 * 背景：包目录不携带 node_modules，也不得 import 底座内部实现；
 * 迁移自 apps/web 的服务层文件通过本 shim 访问：
 *   - prisma：包独立 Prisma Client（惰性 Proxy；缺失表回退基座 client，供平台级目录读取）
 *   - zod / yaml / archiver(ZipArchive)：宿主依赖转发（包目录无 node_modules）
 *   - writeAuditLog / storeReceipt / verifyReceiptHash / quoteStudioBilling / approval /
 *     notifyPublishReviewCreated / growth 模块：宿主能力适配
 *   - logger：宿主日志接口
 *
 * 宿主在 import 包 runtime 模块**之前**通过 globalThis.__ORRIX_PACK_HOST__ 注入适配器
 * （见 apps/web/src/lib/server/pack-runtime-service.ts）。
 */
import type { AuditRiskLevel, AuditTriggeredBy } from "./shared/types"

export interface PackHostAuditInput {
  actor: string
  action: string
  targetType: string
  targetId: string
  detail?: string
  riskLevel?: AuditRiskLevel | string
  workspaceId: string
  contextSnapshot?: Record<string, unknown>
  workflowRunId?: string
  traceId?: string
  automationLevel?: string
  triggeredBy?: AuditTriggeredBy | string
  inputHash?: string
}

export interface PackHostLogger {
  info: (message: string, meta?: unknown) => void
  warn: (message: string, meta?: unknown) => void
  error: (message: string, meta?: unknown) => void
  debug: (message: string, meta?: unknown) => void
}

/* eslint-disable @typescript-eslint/no-explicit-any -- 宿主依赖转发与动态模块类型在包侧不可展开 */
export interface OrrixPackHost {
  db: any
  baseDb?: any
  zod?: any
  yaml?: { parse: (text: string) => any; stringify?: (value: unknown) => string }
  ZipArchive?: any
  checkBudget?: (...args: any[]) => any
  loadGrowthContent?: () => Promise<any>
  loadGrowthLogic?: () => Promise<any>
  loadGrowthSchemas?: () => Promise<any>
  createApprovalCheckpoint?: (...args: any[]) => Promise<any>
  decideApprovalCheckpoint?: (...args: any[]) => Promise<any>
  notifyPublishReviewCreated?: (input: any) => Promise<unknown>
  audit: (input: PackHostAuditInput) => Promise<void>
  storeReceipt: (...args: any[]) => Promise<unknown>
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- verifyReceiptHash 返回形态由底座定义
  verifyReceiptHash: (...args: any[]) => any
  quoteStudioBilling: (...args: any[]) => any
  logger: PackHostLogger
}
/* eslint-enable @typescript-eslint/no-explicit-any */

declare global {
  // eslint-disable-next-line no-var
  var __ORRIX_PACK_HOST__: OrrixPackHost | undefined
}

export function setPackHost(host: OrrixPackHost): void {
  globalThis.__ORRIX_PACK_HOST__ = host
}

export function getPackHost(): OrrixPackHost {
  const host = globalThis.__ORRIX_PACK_HOST__
  if (!host) {
    throw new Error("ORRIX pack host 未注入（应在 import 包 runtime 前 setPackHost）")
  }
  return host
}

/**
 * 包独立 Prisma Client 的惰性 Proxy（调用时解析）。
 * 包内模型优先命中包 client；未在包 schema 中的平台级目录表回退到基座 client。
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- 包生成 client 随包而异
export const prisma: any = new Proxy(
  {},
  {
    get(_target, property) {
      const host = getPackHost()
      const key = String(property)
      const packDb = host.db as Record<string, unknown> | undefined
      if (packDb && key in packDb) return packDb[key]
      const baseDb = host.baseDb as Record<string, unknown> | undefined
      return baseDb?.[key]
    },
  },
)

/** zod 命名空间（宿主依赖转发）。 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- 宿主依赖
export const z: any = new Proxy(
  {},
  {
    get(_target, property) {
      const zod = getPackHost().zod
      if (!zod) throw new Error("ORRIX pack host 未提供 zod")
      return zod[property as string]
    },
  },
)

/** yaml 解析器（宿主依赖转发）。 */
export const yaml = {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- 宿主依赖
  parse: (text: string): any => {
    const adapter = getPackHost().yaml
    if (!adapter) throw new Error("ORRIX pack host 未提供 yaml")
    return adapter.parse(text)
  },
  stringify: (value: unknown): string => {
    const adapter = getPackHost().yaml
    if (!adapter?.stringify) throw new Error("ORRIX pack host 未提供 yaml.stringify")
    return adapter.stringify(value)
  },
}

/** archiver 的 ZipArchive 类（宿主依赖转发）。 */
export function getZipArchive(): unknown {
  const ZipArchive = getPackHost().ZipArchive
  if (!ZipArchive) throw new Error("ORRIX pack host 未提供 archiver.ZipArchive")
  return ZipArchive
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- 宿主适配
export function checkBudget(...args: any[]): any {
  const fn = getPackHost().checkBudget
  if (!fn) throw new Error("ORRIX pack host 未提供 checkBudget")
  return fn(...args)
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- 宿主适配
export function loadGrowthContent(): Promise<any> {
  const fn = getPackHost().loadGrowthContent
  if (!fn) throw new Error("ORRIX pack host 未提供 loadGrowthContent")
  return fn()
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- 宿主适配
export function loadGrowthLogic(): Promise<any> {
  const fn = getPackHost().loadGrowthLogic
  if (!fn) throw new Error("ORRIX pack host 未提供 loadGrowthLogic")
  return fn()
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- 宿主适配
export function loadGrowthSchemas(): Promise<any> {
  const fn = getPackHost().loadGrowthSchemas
  if (!fn) throw new Error("ORRIX pack host 未提供 loadGrowthSchemas")
  return fn()
}

/** 审批异常在包内的同构定义（宿主适配器负责按 name 映射）。 */
export class ApprovalNotFoundError extends Error {
  constructor(message = "审批点不存在") {
    super(message)
    this.name = "ApprovalNotFoundError"
  }
}

export class ApprovalAlreadyDecidedError extends Error {
  constructor(message = "审批点已裁决") {
    super(message)
    this.name = "ApprovalAlreadyDecidedError"
  }
}

export class ApprovalExpiredError extends Error {
  constructor(message = "审批点已过期") {
    super(message)
    this.name = "ApprovalExpiredError"
  }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- 宿主适配
function mapApprovalError(error: any): never {
  const name = error?.name ?? ""
  if (name === "ApprovalNotFoundError") throw new ApprovalNotFoundError(error?.message)
  if (name === "ApprovalAlreadyDecidedError") throw new ApprovalAlreadyDecidedError(error?.message)
  if (name === "ApprovalExpiredError") throw new ApprovalExpiredError(error?.message)
  throw error
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- 宿主适配
export async function createApprovalCheckpoint(...args: any[]): Promise<any> {
  const fn = getPackHost().createApprovalCheckpoint
  if (!fn) throw new Error("ORRIX pack host 未提供 createApprovalCheckpoint")
  try {
    return await fn(...args)
  } catch (error) {
    mapApprovalError(error)
  }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- 宿主适配
export async function decideApprovalCheckpoint(...args: any[]): Promise<any> {
  const fn = getPackHost().decideApprovalCheckpoint
  if (!fn) throw new Error("ORRIX pack host 未提供 decideApprovalCheckpoint")
  try {
    return await fn(...args)
  } catch (error) {
    mapApprovalError(error)
  }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- 宿主适配
export function notifyPublishReviewCreated(input: any): Promise<unknown> {
  const fn = getPackHost().notifyPublishReviewCreated
  if (!fn) throw new Error("ORRIX pack host 未提供 notifyPublishReviewCreated")
  return fn(input)
}

export function writeAuditLog(input: PackHostAuditInput): Promise<void> {
  return getPackHost().audit(input)
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- 宿主适配
export function storeReceipt(...args: any[]): Promise<unknown> {
  return getPackHost().storeReceipt(...args)
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- 宿主适配
export function verifyReceiptHash(...args: any[]): any {
  return getPackHost().verifyReceiptHash(...args)
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- 宿主适配
export function quoteStudioBilling(...args: any[]): any {
  return getPackHost().quoteStudioBilling(...args)
}

export const logger: PackHostLogger = {
  info: (message, meta) => getPackHost().logger.info(message, meta),
  warn: (message, meta) => getPackHost().logger.warn(message, meta),
  error: (message, meta) => getPackHost().logger.error(message, meta),
  debug: (message, meta) => getPackHost().logger.debug(message, meta),
}

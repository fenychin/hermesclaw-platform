/**
 * Pack Runtime 服务（B3.1 / ADR-041）
 *
 * 职责：通用路由 `/api/pack-runtime/[packId]/[operation]` 的唯一业务入口。
 *
 * 调用链：
 *   1. 读取包 manifest → 校验 operation 白名单（fail-closed）
 *   2. 校验工作区已安装该包（IndustryPackInstallation）
 *   3. 动态加载 `industry-packs/<id>/src/runtime.ts` 与 `src/db.ts`
 *   4. 注入 PackRuntimeContext（workspaceId / traceId / 包独立 Prisma Client / 平台服务）
 *   5. 调用 handler + 二阶段审计（B3.1 为单阶段 + 失败审计；二阶段在 B4 补齐）
 *
 * 边界：本文件属于控制面集成层，不包含任何行业语义（packId/operation 均来自请求与 manifest）。
 */
import { loadIndustryManifest } from "@orrix/agent-os/sdk"
import {
  API_ERROR_HTTP_STATUS,
  createApiError,
} from "@orrix/agent-os/event-contracts"
import type {
  ApiError,
  PackOperationDeclaration,
  PackRuntimeContext,
  PackRuntimeServices,
} from "@orrix/agent-os/event-contracts"
import { prisma } from "@/lib/prisma"
import { logger } from "@/lib/logger"
import type { WorkspaceContext } from "@/lib/workspace"
import { writeAuditLog } from "./audit"
import { loadPackSrcModule } from "./pack-module-loader"
import { createPackDbClient } from "./pack-db-factory"
import { storeReceipt, verifyReceiptHash } from "./receipt-store"
import { quoteStudioBilling } from "@/lib/studio-billing"
import { z as zod } from "zod"
import yaml from "yaml"
import { ZipArchive } from "archiver"
import { createApprovalCheckpoint, decideApprovalCheckpoint } from "./approval"
import { checkBudget } from "@foreign-trade/growth-content"

type ApiErrorCode = ApiError["code"]

/**
 * 平台 AuditLog 的风险等级不包含 "critical"（仅 low/medium/high），
 * 包声明的 critical 风险在平台审计中按 high 记录（治理动作仍需 L3 审批）。
 */
function toAuditRiskLevel(
  riskLevel: PackOperationDeclaration["riskLevel"] | undefined,
): "low" | "medium" | "high" {
  if (riskLevel === "critical") return "high"
  return riskLevel ?? "low"
}

/** pack-runtime 领域错误（路由据此映射为统一错误契约）。 */
export class PackRuntimeError extends Error {
  readonly code: ApiErrorCode

  constructor(code: ApiErrorCode, message: string, options?: { cause?: unknown }) {
    super(message)
    this.name = "PackRuntimeError"
    this.code = code
    if (options?.cause !== undefined) this.cause = options.cause
  }
}

interface LoadedRuntimeModule {
  operations?: Record<string, (input: unknown, ctx: PackRuntimeContext) => Promise<unknown>>
  default?: {
    operations?: Record<string, (input: unknown, ctx: PackRuntimeContext) => Promise<unknown>>
  }
}

async function loadPackOperations(
  packId: string,
): Promise<Record<string, (input: unknown, ctx: PackRuntimeContext) => Promise<unknown>>> {
  try {
    const mod = (await loadPackSrcModule(packId, "runtime")) as LoadedRuntimeModule
    const operations = mod.operations ?? mod.default?.operations
    if (!operations || Object.keys(operations).length === 0) {
      throw new PackRuntimeError(
        "pack.operation.unknown",
        `pack ${packId} runtime 未导出 operations`,
      )
    }
    return operations
  } catch (error) {
    if (error instanceof PackRuntimeError) throw error
    throw new PackRuntimeError(
      "pack.not.installed",
      `pack ${packId} runtime 模块不可用`,
      { cause: error },
    )
  }
}

async function loadPackDb(packId: string): Promise<unknown> {
  try {
    return await createPackDbClient(packId)
  } catch (error) {
    if (error instanceof PackRuntimeError) throw error
    throw new PackRuntimeError(
      "pack.not.installed",
      `pack ${packId} 数据库客户端不可用`,
      { cause: error },
    )
  }
}

/** 跨包只读模块加载（foreign-trade 包提供 growth-content/logic/schemas 运行时能力）。 */
async function loadForeignTradeModule(modulePath: string): Promise<Record<string, unknown>> {
  return (await loadPackSrcModule("foreign-trade", modulePath)) as Record<string, unknown>
}

function createRuntimeServices(params: {
  workspaceId: string
  traceId: string
  actor: string
}): PackRuntimeServices {
  const notWired = (feature: string): never => {
    throw new PackRuntimeError(
      "internal.error",
      `${feature} 尚未接入（B3.1 范围外）`,
    )
  }
  return {
    llm: {
      complete: async () =>
        notWired("LLM Gateway（B6 接入，当前请使用包数据操作）"),
    },
    audit: {
      write: async (input) => {
        await writeAuditLog({
          actor: params.actor,
          action: input.action,
          targetType: input.targetType,
          targetId: input.targetId,
          detail: input.detail,
          riskLevel: toAuditRiskLevel(input.riskLevel),
          workspaceId: params.workspaceId,
          traceId: params.traceId,
        })
      },
    },
    connectors: {
      execute: async () => notWired("连接器执行服务（B5 接入）"),
    },
    memory: {
      read: async () => notWired("记忆服务（B5 接入）"),
      write: async () => notWired("记忆服务（B5 接入）"),
    },
    artifacts: {
      put: async () => notWired("工件服务（B5 接入）"),
    },
  }
}

export interface InvokePackOperationParams {
  packId: string
  operation: string
  method: "GET" | "POST"
  input: unknown
  ctx: WorkspaceContext
  actor: string
}

/**
 * 调用一个包操作（唯一入口，宿主负责 RBAC/审计/上下文隔离）。
 */
export async function invokePackOperation(
  params: InvokePackOperationParams,
): Promise<unknown> {
  const { packId, operation, ctx } = params
  const traceId = `pack-${crypto.randomUUID()}`

  // 1. manifest + operation 白名单
  let manifest: ReturnType<typeof loadIndustryManifest>
  try {
    manifest = loadIndustryManifest(packId)
  } catch (error) {
    throw new PackRuntimeError("pack.not.installed", `能力包 ${packId} 不可用`, {
      cause: error,
    })
  }
  const declaration = manifest.operations?.find((op) => op.operation === operation)
  if (!declaration) {
    throw new PackRuntimeError(
      "pack.operation.unknown",
      `operation ${operation} 未在 ${packId} manifest 中声明`,
    )
  }
  if (declaration.method !== params.method) {
    throw new PackRuntimeError(
      "pack.operation.unknown",
      `operation ${operation} 仅支持 ${declaration.method}（收到 ${params.method}）`,
    )
  }

  // 2. 安装态校验（workspace 隔离）
  const installation = await prisma.industryPackInstallation.findFirst({
    where: {
      workspaceId: ctx.workspaceId,
      packId,
      status: { in: ["installed", "paused"] },
    },
    orderBy: { installedAt: "desc" },
  })
  if (!installation) {
    throw new PackRuntimeError(
      "pack.not.installed",
      `workspace ${ctx.workspaceId} 未安装 ${packId}`,
    )
  }

  // 3. 加载包数据库 → 注入 pack host 适配器
  //    注意：必须在 import 包 runtime 模块**之前**注入（host shim 在调用时读取；此处保证顺序语义）
  const db = await loadPackDb(packId)
  ;(globalThis as Record<string, unknown>)["__ORRIX_PACK_HOST__"] = {
    db,
    baseDb: prisma,
    zod,
    yaml,
    ZipArchive,
    checkBudget,
    loadGrowthContent: () => loadForeignTradeModule("growth-content"),
    loadGrowthLogic: () => loadForeignTradeModule("growth-logic"),
    loadGrowthSchemas: () => loadForeignTradeModule("growth-schemas"),
    createApprovalCheckpoint,
    decideApprovalCheckpoint,
    audit: (input: unknown) => writeAuditLog(input as Parameters<typeof writeAuditLog>[0]),
    storeReceipt,
    verifyReceiptHash,
    quoteStudioBilling,
    logger,
  }

  // 4. 加载包运行时并校验 operation
  const operations = await loadPackOperations(packId)
  const handler = operations[operation]
  if (!handler) {
    throw new PackRuntimeError(
      "pack.operation.unknown",
      `pack ${packId} 未实现 operation ${operation}`,
    )
  }

  const context: PackRuntimeContext = {
    packId,
    packVersion: manifest.version,
    workspaceId: ctx.workspaceId,
    traceId,
    actor: params.actor,
    db,
    services: createRuntimeServices({
      workspaceId: ctx.workspaceId,
      traceId,
      actor: params.actor,
    }),
  }

  // 4. 调用 + 审计（B3.1 单阶段；失败审计仍落库）
  const startedAt = Date.now()
  try {
    const result = await handler(params.input, context)
    await writeAuditLog({
      actor: params.actor,
      action: declaration.auditAction ?? "pack.runtime.invoke",
      targetType: "pack",
      targetId: `${packId}:${operation}`,
      detail: `pack operation ${operation} 执行成功（${Date.now() - startedAt}ms）`,
      riskLevel: toAuditRiskLevel(declaration.riskLevel),
      workspaceId: ctx.workspaceId,
      traceId,
      contextSnapshot: { packId, operation, method: params.method },
    }).catch((auditError: unknown) => {
      logger.error("[pack-runtime] 成功审计写入失败", {
        packId,
        operation,
        error: auditError instanceof Error ? auditError.message : String(auditError),
      })
    })
    return result
  } catch (error) {
    if (error instanceof PackRuntimeError) throw error
    logger.error("[pack-runtime] operation 执行失败", {
      packId,
      operation,
      traceId,
      error: error instanceof Error ? error.message : String(error),
    })
    await writeAuditLog({
      actor: params.actor,
      action: declaration.auditAction ?? "pack.runtime.invoke",
      targetType: "pack",
      targetId: `${packId}:${operation}`,
      detail: `pack operation ${operation} 执行失败（${Date.now() - startedAt}ms）`,
      riskLevel: toAuditRiskLevel(declaration.riskLevel),
      workspaceId: ctx.workspaceId,
      traceId,
      contextSnapshot: {
        packId,
        operation,
        method: params.method,
        error: error instanceof Error ? error.message : String(error),
      },
    }).catch(() => undefined)
    throw new PackRuntimeError(
      "internal.error",
      `pack operation ${operation} 执行失败`,
      { cause: error },
    )
  }
}

/** 供路由层统一映射错误响应（避免路由直接依赖错误码表细节）。 */
export function toPackRuntimeResponse(error: PackRuntimeError): Response {
  const apiError = createApiError(error.code)
  return Response.json(apiError, {
    status: API_ERROR_HTTP_STATUS[error.code],
  })
}

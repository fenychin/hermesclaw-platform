/**
 * fail-closed 审计双写封装（N1 执行条件 2：仅限 Registry 域使用）
 *
 * 与既有 fail-open 的 writeAuditLog / auditedWrite 不同：
 *   - 能力域审计（OrrixCapabilityAuditEvent）+ 平台审计（AuditLog）+ 业务写入
 *     三者置于同一 prisma.$transaction；
 *   - 任一审计写入失败即整体回滚并抛 AuditWriteFailedError，禁止继续执行注册/转换。
 *
 * ⚠️ 本文件只被 registry-service.ts 调用，禁止用于替换既有 fail-open 封装
 *    （writeAuditLog / auditedWrite）的其他调用方。
 *    平台级审计语义统一评估见 docs/verification/TECH_DEBT.md N1-F1，N3 前复审。
 *
 * 审计载荷规则（契约 §10）：payload 只存结构化元数据，payloadHash 存其 sha256
 * 前 16 位（对齐 receipt-store.ts 的 hash 惯例），不存 Prompt/知识库/客户数据原文。
 */
import { createHash } from "crypto"
import { prisma } from "@/lib/prisma"
import type { Prisma } from "@/generated/prisma-v3/client"

/** 能力域审计事件（写入 OrrixCapabilityAuditEvent）。 */
export interface RegistryAuditEvent {
  /** 审计事件类型，见契约 §10（如 capability.contract.registered）。 */
  eventType: string
  capabilityId?: string
  implementationId?: string
  /** 结构化元数据，禁止敏感原文。 */
  payload: Record<string, unknown>
}

/** 平台审计条目（写入既有 AuditLog，status 固定 success）。 */
export interface PlatformAuditEntry {
  action: string
  targetType: string
  targetId: string
  detail?: string
  riskLevel?: "low" | "medium" | "high"
  contextSnapshot?: Record<string, unknown>
}

/** 审计双写失败（业务写入已整体回滚）。 */
export class AuditWriteFailedError extends Error {
  constructor(public readonly cause: unknown) {
    super("审计双写失败，写操作已整体回滚")
    this.name = "AuditWriteFailedError"
  }
}

/**
 * 在 fail-closed 审计保护下执行一次 Registry 写操作。
 *
 * @param opts.workspaceId  服务端解析的 workspace 标识（禁止来自请求体）
 * @param opts.actorId      服务端解析的操作者标识（禁止来自请求体）
 * @param opts.audit        能力域审计事件（存 payloadHash + 结构化元数据）
 * @param opts.platform     平台审计条目（写既有 AuditLog）
 * @param run               业务写操作 thunk（在同一事务内执行）
 *
 * 失败语义：
 *   - run 抛错 → 事务回滚，原样向上抛（不伪装成审计失败）；
 *   - 审计写入抛错 → 事务回滚，抛 AuditWriteFailedError。
 */
export async function auditedRegistryWrite<T>(
  opts: {
    workspaceId: string
    actorId: string
    audit: RegistryAuditEvent
    platform: PlatformAuditEntry
  },
  run: (tx: Prisma.TransactionClient) => Promise<T>,
): Promise<T> {
  const payloadHash = createHash("sha256")
    .update(JSON.stringify(opts.audit.payload))
    .digest("hex")
    .slice(0, 16)

  return prisma.$transaction(async (tx) => {
    // 1. 业务写入（错误直接向上抛，事务自动回滚）
    const result = await run(tx)

    // 2. 审计双写（任一失败即抛 AuditWriteFailedError，触发事务回滚）
    try {
      await tx.orrixCapabilityAuditEvent.create({
        data: {
          workspaceId: opts.workspaceId || null,
          eventType: opts.audit.eventType,
          capabilityId: opts.audit.capabilityId ?? null,
          implementationId: opts.audit.implementationId ?? null,
          actorId: opts.actorId,
          payloadHash,
          payload: opts.audit.payload as Prisma.InputJsonValue,
        },
      })

      await tx.auditLog.create({
        data: {
          actor: opts.actorId,
          action: opts.platform.action,
          targetType: opts.platform.targetType,
          targetId: opts.platform.targetId,
          detail: opts.platform.detail ?? null,
          riskLevel: opts.platform.riskLevel ?? null,
          workspaceId: opts.workspaceId,
          status: "success",
          contextSnapshot: (opts.platform.contextSnapshot ?? null) as Prisma.InputJsonValue,
        },
      })
    } catch (auditError) {
      throw new AuditWriteFailedError(auditError)
    }

    return result
  })
}

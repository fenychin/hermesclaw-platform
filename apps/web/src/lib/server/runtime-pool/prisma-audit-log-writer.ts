/**
 * PrismaAuditLogWriter —— AuditLogWriter 的 Prisma 实现（M11.2 #13.1）
 *
 * runtime-pool 是零上下文依赖包（CLAUDE.md §12.1），不允许直接 import Prisma。
 * 因此本实现位于 apps/web 侧，由调用方在构造 RuntimePoolManager 时通过
 * options.auditLogWriter 注入。
 *
 * 行为：直接把 AuditEntry 写入 prisma.auditLog 表，字段对齐 schema.prisma：
 *   - actor           AuditEntry.actor
 *   - action          AuditEntry.action
 *   - targetType      AuditEntry.targetType
 *   - targetId        AuditEntry.targetId
 *   - detail          AuditEntry.detail
 *   - riskLevel       AuditEntry.riskLevel
 *   - workspaceId     AuditEntry.workspaceId
 *   - status          固定 "success"（runtime-pool 当前无失败/重试区分语义）
 *   - triggeredBy     固定 "system"
 *   - traceId         不映射（runtime-pool 暂无 traceId 概念，CLAUDE.md §11 traceId 体系之外）
 *
 * 失败策略：捕获异常并 console.error，不抛出。runtime-pool 的核心租约逻辑
 *          不应被审计写入阻塞（与 writeAuditLog 失败策略对齐）。
 */
import type { AuditEntry, AuditLogWriter } from "@hermesclaw/hermes-runtime-pool"
import { prisma } from "@/lib/prisma"

export class PrismaAuditLogWriter implements AuditLogWriter {
  async write(entry: AuditEntry): Promise<void> {
    try {
      await prisma.auditLog.create({
        data: {
          actor: entry.actor,
          action: entry.action,
          targetType: entry.targetType,
          targetId: entry.targetId,
          detail: entry.detail ?? null,
          riskLevel: entry.riskLevel ?? null,
          workspaceId: entry.workspaceId,
          status: "success",
          triggeredBy: "system",
        },
      })
    } catch (err) {
      // 不抛出；与 writeAuditLog 失败策略对齐
      console.error(
        "[PrismaAuditLogWriter] AuditLog 写入失败，已降级为日志；治理留痕已丢失",
        { entry, error: err },
      )
    }
  }
}

/**
 * 工厂：默认提供 PrismaAuditLogWriter（替代 NoopAuditLogWriter）。
 *
 * 调用示例：
 *   import { createRuntimePoolManager } from "@/lib/server/runtime-pool-factory"
 *   const manager = createRuntimePoolManager({ auditLogWriter: new PrismaAuditLogWriter() })
 */
export function createPrismaAuditLogWriter(): PrismaAuditLogWriter {
  return new PrismaAuditLogWriter()
}
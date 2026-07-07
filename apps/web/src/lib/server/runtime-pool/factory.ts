/**
 * runtime-pool 工厂（M11.2 #13.1）
 *
 * 把"PrismaAuditLogWriter 默认注入"封装在工厂里，避免每个调用方各自重复
 * options.auditLogWriter = new PrismaAuditLogWriter()。
 *
 * 落地 CLAUDE.md §3.2：apps/web 作为集成层（持有 Prisma），runtime-pool 保持零依赖。
 *
 * 使用示例：
 *   import { createRuntimePoolManager } from "@/lib/server/runtime-pool/factory"
 *   const manager = createRuntimePoolManager()
 */
import { RuntimePoolManager, type RuntimePoolManagerOptions } from "@hermesclaw/hermes-runtime-pool"
import { PrismaAuditLogWriter } from "./prisma-audit-log-writer"

export function createRuntimePoolManager(
  options?: Omit<RuntimePoolManagerOptions, "auditLogWriter"> & {
    auditLogWriter?: RuntimePoolManagerOptions["auditLogWriter"]
  }
): RuntimePoolManager {
  return new RuntimePoolManager({
    ...options,
    auditLogWriter: options?.auditLogWriter ?? new PrismaAuditLogWriter(),
  })
}

export { PrismaAuditLogWriter } from "./prisma-audit-log-writer"
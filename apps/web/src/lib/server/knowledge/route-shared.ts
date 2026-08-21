/**
 * knowledge API 层共享工具（KB-1）
 *
 * - contentDigest：本地 SHA-256 内容摘要（不调用外部服务）。
 * - auditSinkFor：把 store 的 KnowledgeAuditEvent 桥接到 createAuditEntry（生产）。
 * - 模块级单例 store（内存 + 可选 Prisma 持久化，进程重启后惰性恢复）。
 */
import { createHash } from "node:crypto"
import { createAuditEntry } from "@/lib/server/audit"
import { prisma } from "@/lib/prisma"
import { KnowledgeAssetStore } from "@/lib/server/knowledge/store"
import { KnowledgeRepository } from "@/lib/server/knowledge/repository"
import type { KnowledgeAuditSink, KnowledgeAuditEvent } from "@/lib/server/knowledge/types"

/** 生成内容摘要（SHA-256 十六进制）。 */
export function contentDigest(content: string): string {
  return createHash("sha256").update(content, "utf8").digest("hex")
}

/** 生产审计桥接：store 的审计事件 → createAuditEntry（AuditLog）。 */
export function auditSinkFor(workspaceId: string): KnowledgeAuditSink {
  return {
    write(event: KnowledgeAuditEvent) {
      void createAuditEntry({
        actor: event.actor,
        action: event.action,
        targetType: event.targetType,
        targetId: event.targetId,
        detail: event.detail,
        riskLevel: event.riskLevel,
        workspaceId,
        workflowRunId: event.workflowRunId,
        traceId: event.auditTraceId,
        contextSnapshot: {
          ...event.contextSnapshot,
          taskId: event.taskId,
          tenantId: event.tenantId,
          auditTraceId: event.auditTraceId,
        },
      })
    },
  }
}

/** 模块级单例 store（内存 + 可选 Prisma 持久化）。 */
const globalStore = new KnowledgeAssetStore({
  repository: new KnowledgeRepository({ prisma }),
})

/** 已恢复的 tenantId 集合 + 恢复进行中的 Promise 锁（防并发重复恢复）。 */
const restoredTenants = new Set<string>()
const restoreLocks = new Map<string, Promise<void>>()

/**
 * 惰性恢复：首次访问某 tenant 时从 Prisma 恢复该租户实体到内存。
 * 失败降级：repository 不可用（migration 未 apply / DB 不可达）时静默跳过，
 * 继续用内存空态，不阻断 API。
 */
function ensureRestored(tenantId: string): Promise<void> {
  if (restoredTenants.has(tenantId)) return Promise.resolve()
  const inFlight = restoreLocks.get(tenantId)
  if (inFlight) return inFlight

  const p = (async () => {
    try {
      await globalStore.restoreFromRepository(tenantId)
    } catch {
      // 恢复失败降级为内存空态（首次访问时 migration 可能尚未 apply）。
    } finally {
      restoredTenants.add(tenantId)
      restoreLocks.delete(tenantId)
    }
  })()
  restoreLocks.set(tenantId, p)
  return p
}

/**
 * 按 workspaceId 返回共享 store，并注入该 workspace 的生产审计桥接（KB-1 内存实现）。
 *
 * 注意：内部 restore 是 void 发射（不阻塞返回）。首次冷启动后立刻读写的调用方
 * 可能撞上「restore 未完成 → 内存空态」竞态。需要强一致的路由应先 await
 * ensureKnowledgeRestored(workspaceId)。
 */
export function getKnowledgeStore(workspaceId: string): KnowledgeAssetStore {
  globalStore.setAuditSink(auditSinkFor(workspaceId))
  void ensureRestored(workspaceId)
  return globalStore
}

/**
 * 等待某 workspace 的 DB 恢复完成（幂等，已恢复则立即返回）。
 * 知识域读/写路由在首个请求前调用，消除冷启动 restore 竞态。
 */
export function ensureKnowledgeRestored(workspaceId: string): Promise<void> {
  return ensureRestored(workspaceId)
}

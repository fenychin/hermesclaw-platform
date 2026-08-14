/**
 * knowledge API 层共享工具（KB-1）
 *
 * - contentDigest：本地 SHA-256 内容摘要（不调用外部服务）。
 * - auditSinkFor：把 store 的 KnowledgeAuditEvent 桥接到 createAuditEntry（生产）。
 * - 模块级单例 store（内存实现，进程内共享；KB-5 前无需持久化）。
 */
import { createHash } from "node:crypto"
import { createAuditEntry } from "@/lib/server/audit"
import { KnowledgeAssetStore } from "@/lib/server/knowledge/store"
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

/** 模块级单例 store（内存）。 */
const globalStore = new KnowledgeAssetStore()

/** 按 workspaceId 返回共享 store，并注入该 workspace 的生产审计桥接（KB-1 内存实现）。 */
export function getKnowledgeStore(workspaceId: string): KnowledgeAssetStore {
  globalStore.setAuditSink(auditSinkFor(workspaceId))
  return globalStore
}

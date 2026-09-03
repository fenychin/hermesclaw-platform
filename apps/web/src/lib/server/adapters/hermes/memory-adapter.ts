/**
 * Hermes Memory Adapter —— M11 Phase 2 B2 remote-call 翻转
 *
 * 当前实现：queryMemory / writeMemory 经 hermesClient 统一 HTTP 面调用
 *          /memory/read、/memory/write（HERMES_ADAPTER_CONTRACT 1.1.0）。
 *          调用失败时降级返回 error + degradedTo（hermes.kernel.memory），
 *          不抛出异常。
 *
 * ## 状态
 *
 * - B2（当前）：remote-call 翻转——精确 key 读写走 hermesClient（mock 面
 *   已闭环可测；生产端点未部署期间调用失败自动降级）。
 *   pattern 检索保留 partial_capability（上游记忆读 API 为精确 key 读取，
 *   属真实的"部分支持"）。
 * - capability-registry：hermes.memory 保留 partial 标记（B2 上游验证：
 *   v0.21.0 mcp_serve 仅暴露 messaging bridge 10 工具，无 memory MCP 工具）。
 * - M12 议题：
 *   1. Supermemory SDK 集成（无任何代码证据，0% 实现）
 *   2. 生产端点部署（已完成：P3-1 HEP 升位 '0.3.2'→'0.21.0' + P3-2 桥接器容器化
 *      + P3-4 上线决策 GO——见 docs/m11-phase3-staging-canary-report.md）
 *   3. MemoryAccessLog 真实写入路径（仅 recordAccess 函数定义，无 caller）
 *
 * ## 设计约束
 *
 * - 不抛出异常：调用方通过 status 字段区分"部分支持"和"系统错误"
 * - 不依赖 Prisma / Next.js（纯逻辑层）
 * - 复用与 session-adapter 相同的租约模型（共享同一次 sticky 租约）
 *
 * @module hermes-adapter
 */

import { hermesClient } from './client'

// ============================================================
// 类型定义
// ============================================================

/** Memory 查询结果。 */
export interface MemoryQueryResult {
  /** 操作状态："partial_capability" | "success" | "error" */
  status: "partial_capability" | "success" | "error"
  /** 错误码（仅 partial_capability 或 error 时有值）。 */
  errorCode?: "CAPABILITY_PARTIAL" | "MEMORY_READ_ERROR"
  /** 可读原因说明。 */
  reason: string
  /** 能力键标识。 */
  capabilityKey: "hermes.memory"
  /** 部分能力可降级到的 capabilityKey 列表（与 capability-registry.isPartialCapability 对齐）。 */
  degradedTo?: string[]
  /** 查询结果（仅 success 时有值）。 */
  entries?: Array<{
    key: string
    value: unknown
    /** 写入时间（ISO 8601，上游可选返回）。 */
    writtenAt?: string
  }>
}

/** Memory 写入结果。 */
export interface MemoryWriteResult {
  /** 操作状态："partial_capability" | "success" | "error" */
  status: "partial_capability" | "success" | "error"
  /** 错误码（仅 partial_capability 或 error 时有值）。 */
  errorCode?: "CAPABILITY_PARTIAL" | "MEMORY_WRITE_ERROR"
  /** 可读原因说明。 */
  reason: string
  /** 能力键标识。 */
  capabilityKey: "hermes.memory"
  /** 部分能力可降级到的 capabilityKey 列表（与 capability-registry.isPartialCapability 对齐）。 */
  degradedTo?: string[]
  /** 写入确认（仅 success 时有值）。 */
  writtenKey?: string
}

/** Memory 写入条目。 */
export interface MemoryEntry {
  key: string
  value: unknown
  /** 记忆层级：short / mid / long */
  level?: "short" | "mid" | "long"
  /** TTL（秒），仅 short/mid 有效 */
  ttl?: number
}

// ============================================================
// 常量
// ============================================================

/** 部分能力可降级到的 capabilityKey（与 capability-registry.PARTIAL_CAPABILITIES 对齐）。 */
const DEGRADED_TO = ["hermes.kernel.memory"]

/** remote-call 成功原因说明。 */
const REMOTE_OK_REASON = "hermes memory remote-call 成功。"

/** pattern 检索不支持的部分支持原因说明。 */
const PATTERN_REASON =
  `上游 Hermes 记忆读 API 仅支持精确 key 读取，pattern 检索暂不支持，` +
  `本适配器与 capability-registry.isPartialCapability 对齐为 partial_capability，` +
  `调用方应降级至 hermes.kernel.memory（Prisma MemoryService 兜底）。`

/** remote-call 失败的降级原因说明。 */
function remoteErrorReason(err: unknown): string {
  const detail = err instanceof Error ? err.message : String(err)
  return `hermes memory remote-call 失败，已降级：${detail}`
}

// ============================================================
// queryMemory
// ============================================================

/**
 * 查询 Hermes 记忆。
 *
 * **B2 翻转后**：精确 key 读取经 hermesClient 调用 /memory/read
 * （mock 模式走 mock handler，生产模式走真实 HTTP 端点）。
 * pattern 检索上游不支持，返回 partial_capability。
 * remote-call 失败时降级返回 error + degradedTo，不抛出异常。
 *
 * @param _sessionId - Hermes 会话 ID（租约模型预留，M12 接线）
 * @param query - 查询参数（键名或模式；level 缺省 long）
 * @returns MemoryQueryResult
 */
export async function queryMemory(
  _sessionId: string,
  query: { key?: string; pattern?: string; level?: "short" | "mid" | "long" },
): Promise<MemoryQueryResult> {
  if (!query.key) {
    return {
      status: "partial_capability",
      errorCode: "CAPABILITY_PARTIAL",
      reason: PATTERN_REASON,
      capabilityKey: "hermes.memory",
      degradedTo: DEGRADED_TO,
    }
  }

  try {
    const resp = await hermesClient.readMemory({
      level: query.level ?? "long",
      key: query.key,
    })
    const hit = resp.value !== null && resp.value !== undefined
    return {
      status: "success",
      reason: REMOTE_OK_REASON,
      capabilityKey: "hermes.memory",
      entries: hit
        ? [
            {
              key: resp.key,
              value: resp.value,
              writtenAt: resp.writtenAt,
            },
          ]
        : [],
    }
  } catch (err) {
    return {
      status: "error",
      errorCode: "MEMORY_READ_ERROR",
      reason: remoteErrorReason(err),
      capabilityKey: "hermes.memory",
      degradedTo: DEGRADED_TO,
    }
  }
}

// ============================================================
// writeMemory
// ============================================================

/**
 * 写入 Hermes 记忆。
 *
 * **B2 翻转后**：经 hermesClient 调用 /memory/write
 * （mock 模式走 mock handler，生产模式走真实 HTTP 端点）。
 * remote-call 失败或返回 success=false 时降级返回 error + degradedTo，
 * 不抛出异常。
 *
 * @param _sessionId - Hermes 会话 ID（租约模型预留，M12 接线）
 * @param entry - 要写入的记忆条目（level 缺省 long）
 * @returns MemoryWriteResult
 */
export async function writeMemory(
  _sessionId: string,
  entry: MemoryEntry,
): Promise<MemoryWriteResult> {
  try {
    const resp = await hermesClient.writeMemory({
      level: entry.level ?? "long",
      key: entry.key,
      value: entry.value,
      ttl: entry.ttl,
    })
    if (!resp.success) {
      return {
        status: "error",
        errorCode: "MEMORY_WRITE_ERROR",
        reason: "hermes memory remote-call 返回 success=false，已降级。",
        capabilityKey: "hermes.memory",
        degradedTo: DEGRADED_TO,
      }
    }
    return {
      status: "success",
      reason: REMOTE_OK_REASON,
      capabilityKey: "hermes.memory",
      writtenKey: entry.key,
    }
  } catch (err) {
    return {
      status: "error",
      errorCode: "MEMORY_WRITE_ERROR",
      reason: remoteErrorReason(err),
      capabilityKey: "hermes.memory",
      degradedTo: DEGRADED_TO,
    }
  }
}

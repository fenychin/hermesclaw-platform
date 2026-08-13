/**
 * PR-2 UI 类型 —— ResearchReportCardV2 专用
 *
 * 定义边界：
 * - 这个文件**只在 UI Projection 域**(apps/web/src/types/),不污染 Hermes / OpenClaw / Industry Pack
 * - 与 event-contracts 中的 `ResearchReportBodyV2` 类型组合使用
 * - `ExistingExecutionTrace` 字段全部 optional — 用于"信任/治理"条 + Governance Drawer
 *   缺失值由 UI 层显示"未提供",**绝不**硬编码成功状态
 * - `mapMessageToTrace()` 仅做"已存在字段的扁平化搬运",不做语义推断
 */

import type { Message } from "@/hooks/useChat"

/**
 * 现有 execution trace 概要（轻量投影）。
 *
 * 来源:`Message.taskId / workflowRunId / traceId / trace` + 包外 metadata。
 * 不主动 fetch / 不发起 connector 调用 —— 严格只读取。
 */
export interface ExistingExecutionTrace {
  taskId?: string | null
  workflowRunId?: string | null
  traceId?: string | null
  /** "L1_low" / "L2_medium" / "L3_high" / "L4_critical" 等枚举字符串 */
  automationLevel?: string | null
  /** "low" / "medium" / "high" / "critical" */
  riskLevel?: string | null
  /** "not_required" / "pending" / "approved" / "rejected" / "expired" */
  approvalStatus?: string | null
  /** "idle" / "running" / "completed" / "partial" / "failed" / "degraded" */
  eventStreamStatus?: string | null
  /** "complete" / "partial" / "not_applicable" / "missing" */
  receiptCompleteness?: string | null
  /** AuditTrace.id（顶层审计追溯 ID，与 traceId 区分） */
  auditTraceId?: string | null
  /**
   * PR-4：profile metadata
   * 任务清单§7 要求 UI 展示 industry pack / profile / prompt / evaluator version / canary status
   * 缺失值显示"未提供"，绝不伪造；**不**展示 raw prompt 原文
   */
  profileId?: string | null
  profileVersion?: string | null
  packId?: string | null
  packVersion?: string | null
  promptVersion?: string | null
  evaluatorVersion?: string | null
  profileResolutionReason?: string | null
  canaryStatus?: string | null
}

const NULLISH = new Set<string | null | undefined>([null, undefined, ""])

/** isPlaceholder —— 判定字段是否真的缺失（避免把 "" 当作有效值） */
function isProvided(value: unknown): value is string {
  return !NULLISH.has(value as never)
}

/**
 * mapMessageToTrace —— 把 message 字段扁平化到 ExistingExecutionTrace。
 *
 * 只搬运已存在的命名字段(已知 `Message` 字段是有限集),不做语义推断。
 *   - msg.trace 可能是 unknown,这里不展开,直接忽略(避免运行时 panic)
 *   - P2-2.4 修复(2026-07-17):补读 Message.automationLevel / riskLevel / actionType
 *     (由 useChat deliverable 分支写入),供 ResearchReportCardV2 GovernanceStrip 消费。
 *     缺失值显示"未提供",绝不伪造。
 */
export function mapMessageToTrace(msg: Message | undefined | null): ExistingExecutionTrace {
  if (!msg || typeof msg !== "object") return {}

  const trace: ExistingExecutionTrace = {
    taskId: msg.taskId ?? undefined,
    workflowRunId: msg.workflowRunId ?? undefined,
    traceId: msg.traceId ?? undefined,
    // P2-2.4: 补读 governance metadata 平面字段
    automationLevel: msg.automationLevel ?? undefined,
    riskLevel: msg.riskLevel ?? undefined,
  }

  // 仅在确实有值时填充（防御性 NULL → undefined）
  for (const k of Object.keys(trace) as (keyof typeof trace)[]) {
    if (!isProvided(trace[k])) {
      trace[k] = undefined
    }
  }

  return trace
}

/**
 * 是否有任何 governance 字段被提供 —— 用于 placeholder vs full display 判断。
 */
export function hasAnyTraceField(trace: ExistingExecutionTrace | undefined | null): boolean {
  if (!trace) return false
  return Boolean(
    trace.taskId ||
      trace.workflowRunId ||
      trace.traceId ||
      trace.automationLevel ||
      trace.riskLevel ||
      trace.approvalStatus ||
      trace.eventStreamStatus ||
      trace.receiptCompleteness ||
      trace.auditTraceId,
  )
}

/**
 * SafeAccess —— 把可能缺失的 governance 字段规范成"未提供"展示字符串。
 *
 * 永远**不**伪造"passed" / "未启用审批",**不**返回 undefined。
 */
export function safeTraceField(value: string | null | undefined): string {
  return isProvided(value) ? String(value) : "未提供"
}

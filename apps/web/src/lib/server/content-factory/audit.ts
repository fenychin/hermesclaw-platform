/**
 * 内容工厂审计模块（Prompt 0 — AuditEvent 最小接口落地）
 *
 * AuditEvent 最小接口 → AuditLog 字段映射：
 *   workspaceId → workspaceId
 *   actorId     → actor
 *   action      → action（仅允许 growth.* 域枚举，R3：禁止万能审计枚举）
 *   entityType  → targetType
 *   entityId    → targetId
 *   metadata    → contextSnapshot（落库前由 audit.ts 统一脱敏）
 *   keyInput    → inputHash（sha256，同输入重放/篡改可追溯；不落原始输入）
 *
 * ⚠️ 仅在服务端调用；审计失败由 writeAuditLog 内部兜底（不阻断主流程）。
 */
import { createHash } from "node:crypto"
import { writeAuditLog } from "@/lib/server/audit"
import type { AuditAction as AuditActionType } from "@orrix/agent-os/event-contracts"
import type { AuditRiskLevel } from "@/types"

/** 内容工厂审计动作：收窄到 growth.* 域（随枚举单源自动演进） */
export type GrowthAuditAction = Extract<AuditActionType, `growth.${string}`>

/** AuditEvent 最小接口（内容工厂专用） */
export interface ContentFactoryAuditEvent {
  workspaceId: string
  actorId: string
  action: GrowthAuditAction
  entityType: string
  entityId: string
  /** 关键输入（计算 inputHash 用；敏感字段不应放入，原始输入不落库） */
  keyInput?: unknown
  /** 审计元数据 → contextSnapshot（受 redactContext 脱敏） */
  metadata?: Record<string, unknown>
  riskLevel?: AuditRiskLevel
  detail?: string
  workflowRunId?: string
}

/** 稳定序列化：键排序、跳过 undefined、Date → ISO，保证同语义输入同字符串 */
function stableStringify(value: unknown, seen?: WeakSet<object>): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value) ?? "undefined"
  }
  if (value instanceof Date) return JSON.stringify(value.toISOString())
  const obj = value as object
  if (seen?.has(obj)) throw new Error("computeInputHash：循环引用不支持作为审计 keyInput")
  const nextSeen = seen ?? new WeakSet<object>()
  nextSeen.add(obj)
  if (Array.isArray(value)) return `[${value.map((v) => stableStringify(v, nextSeen)).join(",")}]`
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v, nextSeen)}`).join(",")}}`
}

/**
 * 计算关键输入的 sha256 摘要（inputHash）。
 * 规范化规则：对象键按字典序排序、跳过 undefined 值、Date 转 ISO 字符串——
 * 键序不同但语义相同的输入产出相同 hash（幂等审计的前提）。
 */
export function computeInputHash(input: unknown): string {
  return createHash("sha256").update(stableStringify(input)).digest("hex")
}

/**
 * 记录一条内容工厂审计事件（AuditEvent 最小接口 → AuditLog 映射）。
 * keyInput 存在时自动计算 inputHash 一并透传；否则保持可空语义。
 */
export async function recordContentFactoryAudit(event: ContentFactoryAuditEvent): Promise<void> {
  await writeAuditLog({
    actor: event.actorId,
    action: event.action,
    targetType: event.entityType,
    targetId: event.entityId,
    detail: event.detail,
    riskLevel: event.riskLevel ?? "low",
    workspaceId: event.workspaceId,
    contextSnapshot: event.metadata,
    workflowRunId: event.workflowRunId,
    inputHash: event.keyInput !== undefined ? computeInputHash(event.keyInput) : undefined,
  })
}

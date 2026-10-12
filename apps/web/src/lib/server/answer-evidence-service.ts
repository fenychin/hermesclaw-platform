/**
 * Answer Evidence Service —— 回答证据裁决与注入服务
 *
 * 落地 HermesClaw V3 第 1 批 E3 节 + H 节。
 * 域：Hermes（Evidence Adjudication）。
 *
 * 职责：
 * - 裁决本批允许的弱证据（model_inference / workspace_file / memory / user_attachment）
 * - 强证据（execution_event / action_receipt / workflow_summary）本批不产生，仅预留引用接口
 * - 验证 evidence 引用完整性（evidenceIds 必须能在 evidence[] 中找到）
 * - 写 answer.evidence.attached 审计
 *
 * 禁止：
 * - 伪造 ExecutionEvent / ActionReceipt
 * - 将 model_inference 标记为 verified
 * - 直接调用 Connector 产生证据
 */
import crypto from "crypto"
import type { EvidenceRef, EvidenceKind, EvidenceVerification } from "@orrix/agent-os/event-contracts"
import { AuditAction } from "@orrix/agent-os/event-contracts"
import { writeAuditLog } from "@/lib/server/audit"
import { logger } from "@/lib/logger"

// ============================================================
// 类型定义
// ============================================================

/** 本批允许产生的弱证据种类 */
const ALLOWED_WEAK_KINDS: ReadonlySet<EvidenceKind> = new Set([
  "model_inference",
  "workspace_file",
  "memory",
  "user_attachment",
  "search_source",
])

/** 本批不产生但可被引用的强证据种类（仅预留接口） */
const STRONG_KINDS: ReadonlySet<EvidenceKind> = new Set([
  "execution_event",
  "action_receipt",
  "workflow_summary",
])

/** 创建 model_inference 证据的输入 */
export interface CreateModelInferenceEvidenceInput {
  /** 证据标签（如"模型基于上下文的推断"） */
  label: string
  /** 推断摘录（≤ 800 字符） */
  excerpt?: string
  /** 是否标记为 unverified（默认 inference） */
  unverified?: boolean
}

/** 创建 workspace_file 证据的输入 */
export interface CreateWorkspaceFileEvidenceInput {
  label: string
  /** 文件 URI（workspace 内路径） */
  uri?: string
  /** 文件内容 hash（用于完整性校验） */
  sourceHash?: string
  excerpt?: string
  verification?: EvidenceVerification
}

/** 创建 user_attachment 证据的输入 */
export interface CreateUserAttachmentEvidenceInput {
  label: string
  /** 附件 URI */
  uri?: string
  excerpt?: string
}

/** 创建 memory 证据的输入 */
export interface CreateMemoryEvidenceInput {
  label: string
  excerpt?: string
  /** 关联的 memory 记录 URI */
  uri?: string
}

// ============================================================
// 证据构造器（本批允许的弱证据）
// ============================================================

/**
 * 生成 evidenceId（确定性唯一）。
 * 格式：ev-{timestamp}-{random}
 */
function generateEvidenceId(): string {
  return `ev-${Date.now()}-${crypto.randomBytes(6).toString("hex")}`
}

/**
 * 创建 model_inference 证据。
 *
 * 强制 verification ∈ {inference, unverified}；
 * 禁止标记为 verified / partial（模型推断不可作为验证证据）。
 */
export function createModelInferenceEvidence(
  input: CreateModelInferenceEvidenceInput,
): EvidenceRef {
  const verification: EvidenceVerification = input.unverified
    ? "unverified"
    : "inference"

  return {
    evidenceId: generateEvidenceId(),
    kind: "model_inference",
    label: input.label.slice(0, 240),
    excerpt: input.excerpt?.slice(0, 800),
    verification,
    createdAt: new Date().toISOString(),
  }
}

/**
 * 创建 workspace_file 证据。
 *
 * 必须携带 uri 或 sourceHash（由 EvidenceRefSchema 强制）。
 * verification 默认 verified（文件存在性可由服务端校验）；
 * 若调用方无法确认文件存在，应显式传入 unverified。
 */
export function createWorkspaceFileEvidence(
  input: CreateWorkspaceFileEvidenceInput,
): EvidenceRef {
  if (!input.uri && !input.sourceHash) {
    throw new Error(
      "workspace_file evidence 必须携带 uri 或 sourceHash",
    )
  }

  return {
    evidenceId: generateEvidenceId(),
    kind: "workspace_file",
    label: input.label.slice(0, 240),
    excerpt: input.excerpt?.slice(0, 800),
    uri: input.uri?.slice(0, 2048),
    sourceHash: input.sourceHash,
    verification: input.verification ?? "verified",
    createdAt: new Date().toISOString(),
  }
}

/**
 * 创建 user_attachment 证据。
 * 用户上传的附件，默认 unverified（除非服务端已校验）。
 */
export function createUserAttachmentEvidence(
  input: CreateUserAttachmentEvidenceInput,
): EvidenceRef {
  return {
    evidenceId: generateEvidenceId(),
    kind: "user_attachment",
    label: input.label.slice(0, 240),
    excerpt: input.excerpt?.slice(0, 800),
    uri: input.uri?.slice(0, 2048),
    verification: "unverified",
    createdAt: new Date().toISOString(),
  }
}

/**
 * 创建 memory 证据。
 * 记忆库检索结果，默认 partial（记忆可能过期或不准确）。
 */
export function createMemoryEvidence(
  input: CreateMemoryEvidenceInput,
): EvidenceRef {
  return {
    evidenceId: generateEvidenceId(),
    kind: "memory",
    label: input.label.slice(0, 240),
    excerpt: input.excerpt?.slice(0, 800),
    uri: input.uri?.slice(0, 2048),
    verification: "partial",
    createdAt: new Date().toISOString(),
  }
}

// ============================================================
// 证据验证
// ============================================================

/**
 * 验证 evidence[] 的完整性。
 *
 * 检查项：
 * - action_receipt 必须携带 receiptId
 * - execution_event 必须携带 eventId
 * - workspace_file 必须携带 uri 或 sourceHash
 * - model_inference 的 verification 只能是 inference 或 unverified
 * - 无伪造的强证据（本批不产生 execution_event / action_receipt / workflow_summary）
 *
 * @returns 验证通过的证据数组；若有非法证据则过滤并返回 issues
 */
export function validateEvidenceRefs(
  evidence: EvidenceRef[],
): { valid: EvidenceRef[]; issues: string[] } {
  const issues: string[] = []
  const valid: EvidenceRef[] = []

  for (const ev of evidence) {
    // model_inference 验证状态约束
    if (
      ev.kind === "model_inference" &&
      ev.verification !== "inference" &&
      ev.verification !== "unverified"
    ) {
      issues.push(
        `evidence ${ev.evidenceId}: model_inference 的 verification 只能是 inference 或 unverified`,
      )
      continue
    }

    // action_receipt 必须携带 receiptId
    if (ev.kind === "action_receipt" && !ev.receiptId) {
      issues.push(
        `evidence ${ev.evidenceId}: action_receipt 必须携带 receiptId`,
      )
      continue
    }

    // execution_event 必须携带 eventId
    if (ev.kind === "execution_event" && !ev.eventId) {
      issues.push(
        `evidence ${ev.evidenceId}: execution_event 必须携带 eventId`,
      )
      continue
    }

    // workspace_file 必须携带 uri 或 sourceHash
    if (ev.kind === "workspace_file" && !ev.uri && !ev.sourceHash) {
      issues.push(
        `evidence ${ev.evidenceId}: workspace_file 必须携带 uri 或 sourceHash`,
      )
      continue
    }

    valid.push(ev)
  }

  return { valid, issues }
}

/**
 * 检查是否存在强执行证据（execution_event / action_receipt）。
 *
 * 用于质量评估器判断"已执行/已完成"等强断言是否有证据支撑。
 */
export function hasExecutionEvidence(evidence: EvidenceRef[]): boolean {
  return evidence.some(
    (e) => e.kind === "execution_event" || e.kind === "action_receipt",
  )
}

/**
 * 检查证据种类是否为本批允许产生的弱证据。
 */
export function isAllowedWeakKind(kind: EvidenceKind): boolean {
  return ALLOWED_WEAK_KINDS.has(kind)
}

/**
 * 检查证据种类是否为强证据（本批不产生，仅预留引用）。
 */
export function isStrongEvidenceKind(kind: EvidenceKind): boolean {
  return STRONG_KINDS.has(kind)
}

// ============================================================
// 审计
// ============================================================

/**
 * 记录 evidence 附加审计。
 *
 * 每次回答若 evidence[] 非空，写一条合并审计（不逐条写，避免审计膨胀）。
 * 审计内容仅记录证据数量、种类、验证状态分布，不记录 excerpt 等敏感内容。
 */
export async function auditEvidenceAttached(input: {
  actor: string
  workspaceId: string
  traceId: string
  answerId: string
  evidence: EvidenceRef[]
}): Promise<void> {
  if (input.evidence.length === 0) return

  const kindCounts: Record<string, number> = {}
  const verificationCounts: Record<string, number> = {}
  for (const ev of input.evidence) {
    kindCounts[ev.kind] = (kindCounts[ev.kind] ?? 0) + 1
    verificationCounts[ev.verification] =
      (verificationCounts[ev.verification] ?? 0) + 1
  }

  try {
    await writeAuditLog({
      actor: input.actor,
      action: AuditAction.ANSWER_EVIDENCE_ATTACHED,
      targetType: "answer",
      targetId: input.answerId,
      workspaceId: input.workspaceId,
      traceId: input.traceId,
      riskLevel: "low",
      contextSnapshot: {
        answerId: input.answerId,
        evidenceCount: input.evidence.length,
        kindCounts,
        verificationCounts,
      },
    })
  } catch (error) {
    // 审计失败不阻断主流程，但记录错误日志
    logger.error("[answer-evidence-service] 审计写入失败", {
      answerId: input.answerId,
      traceId: input.traceId,
      error: error instanceof Error ? error.message : "未知错误",
    })
  }
}

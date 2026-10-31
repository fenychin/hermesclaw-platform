import { z } from "zod"
import {
  IdSchema,
  PayloadSchema,
  TimestampSchema,
  VersionSchema,
} from "./shared"

/**
 * ActionReceipt 契约 —— v0.2（M11.2 治理升级）
 *
 * 当前实现（写入侧完整性）：
 *   - 写入时 receiptHash 自动生成（receipt-store.ts:38-50，SHA-256 前 16 字符）
 *   - findMissingReceipts 检测（仅测试使用）
 *
 * 读后核验路径（防止 receipt 篡改后被重哈希对齐）—— M12 议题。
 */

/** ActionReceipt 独立契约版本。 */
export const ACTION_RECEIPT_VERSION = "1.0.0"

/** 回执结果（外部动作是否成功）。 */
export const ReceiptOutcomeSchema = z.enum(["success", "failure"])
export type ReceiptOutcome = z.infer<typeof ReceiptOutcomeSchema>

/**
 * LLM 响应载体 —— 收窄 ActionReceipt.response 的类型，
 * 使 skill-executor 等消费方可直接读取 confidence / _meta 而无需 as any。
 *
 * 与 PayloadSchema 兼容：保留 z.record(z.string(), z.unknown()) 的宽容性，
 * 不会因额外字段拒绝旧 payload。
 */
export const LlmResponseSchema = PayloadSchema.and(
  z.object({
    /** LLM 输出置信度（0-1），由执行器校验阈值 */
    confidence: z.number().min(0).max(1).optional(),
    /** 嵌套响应（某些 provider 将置信度包在 result 内） */
    result: z.record(z.string(), z.unknown()).optional(),
    /** 执行追踪元数据（provider / model / duration 等） */
    _meta: z
      .object({
        provider: z.string().optional(),
        model: z.string().optional(),
        skillId: z.string().optional(),
        skillName: z.string().optional(),
        duration: z.string().optional(),
        automationLevel: z.string().optional(),
      })
      .passthrough()
      .optional(),
  })
)

export type LlmResponse = z.infer<typeof LlmResponseSchema>

/**
 * ActionReceipt —— 动作回执（连接器对外写操作的执行回执）。
 *
 * 依据 AGENTS §3.4：所有对外写操作的连接器必须返回清晰的 receipt 或错误码；
 * 不可逆写操作必须声明 compensationStrategy；无回执的写操作默认视为高风险。
 *
 * M11.2 治理字段（v0.2 契约，与 ConnectorLease.traceId 对齐）：
 *   - traceId：端到端追踪 ID（路由层生成；贯穿 ConnectorLease → connector.execute → ActionReceipt → AuditLog）
 *     当前实现：写入时 receiptHash 自动生成（receipt-store.ts:38-50 SHA-256 前 16 字符）+
 *     findMissingReceipts 检测（仅测试使用）。读后核验路径（防止 receipt 篡改后被重哈希对齐）M12 议题。
 */
export const ActionReceiptSchema = z.object({
  /** 回执唯一 ID。 */
  receiptId: IdSchema,
  /** SHA-256 证据哈希，用于不可篡改验证。 */
  receiptHash: z.string().optional(),
  /** 关联任务 ID。 */
  taskId: IdSchema,
  /** 关联工作流运行 ID。 */
  workflowRunId: IdSchema,
  /** 执行该动作的连接器 ID。 */
  connectorId: IdSchema,
  /** 幂等键（与 TaskEnvelope.idempotencyKey 对应，用于去重/重放保护）。 */
  idempotencyKey: IdSchema,
  /** 回执结果。 */
  outcome: ReceiptOutcomeSchema,
  /** 动作执行时刻（ISO-8601）。 */
  executedAt: TimestampSchema,
  /** 外部系统返回的结构化数据。 */
  response: PayloadSchema,
  /** 错误码（outcome=failure 时应提供）。 */
  errorCode: z.string().optional(),
  /** 人类可读的失败原因（非"执行失败"这类无信息文字）。 */
  failureReason: z.string().optional(),
  /** 是否可重试。 */
  retryable: z.boolean().optional(),
  /** 执行耗时（毫秒）。 */
  durationMs: z.number().int().nonnegative().optional(),
  /** 补偿策略（不可逆写操作必须声明，AGENTS §3.4）。 */
  compensationStrategy: z.string().optional(),
  /** M11.2 治理字段：端到端追踪 ID（与 ConnectorLease.traceId / AuditLog.traceId 对齐；optional 与 Prisma schema 一致）。 */
  traceId: z.string().optional(),
  /** 契约版本。 */
  version: VersionSchema,
})

export type ActionReceipt = z.infer<typeof ActionReceiptSchema>

// 无回执的写操作默认视为高风险（AGENTS.md §3.4）
export function isHighRiskWithoutReceipt(receipt: ActionReceipt | null | undefined): boolean {
  return receipt === null || receipt === undefined;
}

// 辅助函数：计算 receiptHash

export function generateReceiptHash(receipt: {
  receiptId: string;
  taskId: string;
  status: any;
  executedAt: Date;
}): string {
  const dateStr = receipt.executedAt instanceof Date ? receipt.executedAt.toISOString() : String(receipt.executedAt);
  const inputStr = `${receipt.receiptId}${receipt.taskId}${receipt.status}${dateStr}`;
  try {
    const cryptoModule = require("crypto");
    return cryptoModule.createHash("sha256").update(inputStr).digest("hex");
  } catch (e) {
    let hash = 0;
    for (let i = 0; i < inputStr.length; i++) {
      hash = (hash << 5) - hash + inputStr.charCodeAt(i);
      hash |= 0;
    }
    return Math.abs(hash).toString(16);
  }
}

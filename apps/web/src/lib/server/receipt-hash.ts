/**
 * Receipt Hash — ActionReceipt 证据哈希纯函数（单一真相源）
 *
 * 2026-10-06 从 receipt-store.ts 抽出：本模块零副作用依赖（仅 node:crypto），
 * 供独立运维脚本（apps/web/scripts/backfill-receipt-hash.ts 等）直接复用，
 * 避免 receipt-store 的 prisma / audit（next-auth）导入链拖垮脚本进程。
 *
 * receipt-store.ts 通过 re-export 保持既有导入路径兼容。
 *
 * 算法说明：
 *   - canonical：递归按键名排序后序列化（jsonb 键序重排免疫），SHA-256 前 16 字符
 *   - legacy v1：直序 JSON.stringify（仅保留用于存量回执核验兼容）
 *   - 双算法核验：新回执 canonical / 存量回执 legacy 依次尝试，保证存量核验结果
 *     不因算法轮换而回退（true→false）
 */
import { createHash } from "crypto"

/**
 * Canonical JSON：递归按键名排序后序列化。
 *
 * 背景：response 存 PG jsonb，读取时键序被按（key 长度, 字节序）重排，与写入时
 * 的对象构造序不同；直序 JSON.stringify 键序敏感，导致写读两侧 hash 不一致
 * （M3-B E2E 场景 2 hashValid=false 实证）。键序稳定化后 hash 只依赖键值集合，
 * 与 jsonb 重排彻底解耦。
 */
function canonicalStringify(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value) ?? "null"
  }
  if (value instanceof Date) return JSON.stringify(value.toISOString())
  if (Array.isArray(value)) return `[${value.map(canonicalStringify).join(",")}]`
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalStringify(v)}`).join(",")}}`
}

/** 构造 hash 输入的规范形态（executedAt 统一 ISO 字符串，undefined 键省略，与 legacy 行为一致） */
export function receiptHashPayload(input: {
  receiptId: string
  taskId: string
  workflowRunId: string
  connectorId: string
  outcome: string
  executedAt: string | Date
  response?: Record<string, unknown>
  errorCode?: string
}): Record<string, unknown> {
  return {
    receiptId: input.receiptId,
    taskId: input.taskId,
    workflowRunId: input.workflowRunId,
    connectorId: input.connectorId,
    outcome: input.outcome,
    executedAt:
      input.executedAt instanceof Date
        ? input.executedAt.toISOString()
        : input.executedAt,
    response: input.response,
    errorCode: input.errorCode,
  }
}

/** legacy v1：直序 JSON.stringify（PG jsonb 键序重排下写读不对称，仅保留用于存量回执核验兼容） */
export function legacyReceiptHash(input: {
  receiptId: string
  taskId: string
  workflowRunId: string
  connectorId: string
  outcome: string
  executedAt: string | Date
  response?: Record<string, unknown>
  errorCode?: string
}): string {
  const payload = JSON.stringify(receiptHashPayload(input))
  return createHash("sha256").update(payload).digest("hex").slice(0, 16)
}

/** 生成回执哈希（SHA-256 canonical 前 16 字符），用于不可篡改验证 */
export function generateReceiptHash(input: {
  receiptId: string
  taskId: string
  workflowRunId: string
  connectorId: string
  outcome: string
  executedAt: string | Date
  response?: Record<string, unknown>
  errorCode?: string
  // traceId 不进哈希：trace 是追溯 ID，本身可在审计体系内独立校验
}): string {
  const payload = canonicalStringify(receiptHashPayload(input))
  return createHash("sha256").update(payload).digest("hex").slice(0, 16)
}

/**
 * §5.4 P2：读后核验 — 校验 receiptHash 与 payload 重算一致
 *
 * 用于防止：DB 内部攻击者篡改 receipt 后重哈希对齐
 *   攻击面：response / failureReason / errorCode / outcome 修改后
 *   防御：每次 getReceiptById / mapEnrichedRow 调用方显式调用本函数
 *
 * @returns {{ valid: true } | { valid: false; reason: string; computed: string; stored: string | null }}
 */
export function verifyReceiptHash(row: {
  receiptId: string
  taskId: string
  workflowRunId: string
  connectorId: string
  outcome: string
  executedAt: Date | string
  response?: Record<string, unknown> | null
  errorCode?: string | null
  receiptHash: string | null | undefined
}):
  | { valid: true }
  | { valid: false; reason: string; computed: string; stored: string | null } {
  if (!row.receiptHash) {
    return { valid: false, reason: "receiptHash 缺失", computed: "", stored: null };
  }
  const hashInput = {
    receiptId: row.receiptId,
    taskId: row.taskId,
    workflowRunId: row.workflowRunId,
    connectorId: row.connectorId,
    outcome: row.outcome,
    executedAt: row.executedAt,
    response: row.response ?? undefined,
    errorCode: row.errorCode ?? undefined,
  };
  const computed = generateReceiptHash(hashInput);
  const computedLegacy = legacyReceiptHash(hashInput);
  if (computed !== row.receiptHash && computedLegacy !== row.receiptHash) {
    return {
      valid: false,
      reason: "receiptHash 与 payload 不一致（疑似篡改）",
      computed,
      stored: row.receiptHash,
    };
  }
  return { valid: true };
}

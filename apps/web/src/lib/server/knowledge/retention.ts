/**
 * Knowledge Retention —— 知识保留期策略（P4 合规核查）
 *
 * - retentionPolicyId → 保留天数的静态注册表（新增策略在此登记，禁止散落硬编码）；
 * - Cron 巡检（/api/cron/knowledge-retention）：active 资产超期 → status=deprecated
 *   （软治理，不物理删除，审计 maintenance.knowledge-retention.completed）；
 * - 同步进程内 store 内存态（同进程部署，消除 DB 与内存分叉）。
 */

/** 保留策略注册表（天）。retentionPolicyId 未登记时用 FALLBACK。 */
export const KNOWLEDGE_RETENTION_POLICIES: Record<string, number> = {
  "default-retention": 365,
  "contract-retention": 1095, // 合同类 3 年
  "short-retention": 90, // 临时资料 90 天
  "long-retention": 1825, // 长期档案 5 年
}

/** 未登记策略的兜底保留天数。 */
export const KNOWLEDGE_RETENTION_FALLBACK_DAYS = 730

/** 单次巡检最大弃用数（护栏，防止单次 cron 大规模改状态）。 */
export const KNOWLEDGE_RETENTION_MAX_DEPRECATE_PER_RUN = 200

/** 按策略 ID 解析保留天数。 */
export function resolveRetentionDays(retentionPolicyId: string): number {
  return KNOWLEDGE_RETENTION_POLICIES[retentionPolicyId] ?? KNOWLEDGE_RETENTION_FALLBACK_DAYS
}

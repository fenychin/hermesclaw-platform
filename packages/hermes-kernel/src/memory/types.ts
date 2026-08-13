/**
 * @hermesclaw/hermes-kernel — Memory 类型定义
 *
 * 三域归属：Hermes Control Kernel
 *
 * 设计说明：
 *   - 与 apps/web MemoryService 类型保持同构，便于 wrapper 层无差异透传
 *   - kernel 不持有 Prisma 类型（依赖注入），所有返回值使用 any/结构化对象
 *   - 不包含 audit / trace 相关类型（属 apps/web 编排层职责）
 */

export interface CreateMemoryInput {
  type: string
  content: string
  summary: string
  source: string
  relatedProject?: string | null
  relatedAgent?: string | null
  confidence?: number
  frozen?: boolean
  tags?: string[]
  projectId?: string | null
  /** 关联升级提案 ID */
  proposalId?: string | null
}

export interface UpdateMemoryInput {
  type?: string
  content?: string
  summary?: string
  source?: string
  relatedProject?: string | null
  relatedAgent?: string | null
  confidence?: number
  frozen?: boolean
  tags?: string[]
  projectId?: string | null
  /** 变更原因 (KCL) */
  reason?: string
  /** 关联升级提案 ID */
  proposalId?: string | null
}

export interface SearchMemoryOpts {
  /**
   * 返回上限，默认 20，合法范围 1-50（对齐 Supermemory 契约）。
   * topK=0 或非有限数视为非法，回退到 20。
   */
  topK?: number
  /** 来源任务 ID（仅透传给 recordAccess，kernel search 本身不消费） */
  sourceTaskId?: string
  /** 来源步骤（仅透传给 recordAccess，kernel search 本身不消费） */
  sourceStep?: string
}

export interface RecordAccessInput {
  query: string
  hit: boolean
  recalledCount: number
  memoryId?: string
  sourceTaskId?: string
  sourceStep?: string
}

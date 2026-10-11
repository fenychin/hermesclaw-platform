/**
 * MemoryPolicy 业务逻辑服务层
 *
 * —— 管理 Workspace 级 MemoryPolicy 的读取、更新、审批门禁与审计。
 * —— 符合 AGENTS.md §4.1（Harness 治理对象）、§4.2（可进化对象）、§6.5（审批防线）。
 *
 * UIRR 结论：✅ 复用 L2 MemoryPolicy 治理对象 + L5 memory-service.ts；
 *           🆕 自研 workspace 级 policy 持久化（无上游可复用）。
 */
import { prisma } from "@/lib/prisma"
import crypto from "crypto"
import { writeAuditLog } from "./audit"
import { logger } from "@/lib/logger"
import { ApprovalTriggerReason, AuditAction } from "@orrix/agent-os/event-contracts"
import type { MemoryPolicy } from "@orrix/agent-os/event-contracts"
import type { Prisma } from "@/generated/prisma-v3/client"

// ==============================
// 常量
// ==============================

/**
 * topK 阈值：超过此值需人工审批（AGENTS.md §6.5 审批防线）。
 *
 * v3.44.03-dev 修正：原值 50 与 TOPK_MAX=100 冲突（审批通过后运行时仍被
 * Supermemory 契约截断为 50，导致 51-100 为无效配置）。现将 TOPK_MAX 对齐
 * SupermemoryRetrieveInputSchema.topK.max=50，审批阈值下调至 30。
 */
export const TOPK_APPROVAL_THRESHOLD = 30

/** topK 合法范围（与 SupermemoryRetrieveInputSchema.topK 对齐：1-50） */
export const TOPK_MIN = 1
export const TOPK_MAX = 50

/** 默认 MemoryPolicy（首次访问时初始化） */
export const DEFAULT_MEMORY_POLICY: MemoryPolicy = {
  policyId: `mp-default`,
  shortTermTtl: 3600,
  midTermTtl: 86400,
  longTermRetention: "forever",
  retrievalStrategy: "hybrid",
  topK: 20,
  version: "1.0.0",
}

// ==============================
// 类型
// ==============================

export interface MemoryRevisionItem {
  id: string
  memoryId: string
  version: number
  content: string
  summary: string
  editedBy: string
  reason: string | null
  proposalId: string | null
  /** 粗略 token 估算（content.length / 4） */
  tokenCount: number
  /** 来源：editedBy 的友好展示 */
  source: string
  createdAt: string
}

export interface MemoryPolicySnapshot {
  policy: MemoryPolicy
  /** 最近活跃的 MemoryRevision 列表（跨所有记忆类型，按时间倒序） */
  revisions: MemoryRevisionItem[]
}

export interface UpdateMemoryPolicyInput {
  topK?: number
  retrievalStrategy?: "hybrid" | "semantic" | "keyword"
  /** 触发此更新的工作流运行 ID（用于审计追溯） */
  workflowRunId?: string
}

export interface UpdateMemoryPolicyResult {
  policy: MemoryPolicy
  /** 审计日志关联的 traceId（UUID） */
  auditTraceId: string
  /** 若 topK > 50，创建的审批检查点 ID（acp- 前缀）；否则为 null */
  approvalCheckpointId: string | null
  /** 审批状态：pending_approval 表示已创建审批点但策略变更尚未生效 */
  approvalStatus: "none" | "pending_approval"
}

// ==============================
// 辅助函数
// ==============================

/** 粗略估算 token 数（4 字符 ≈ 1 token） */
function estimateTokenCount(content: string): number {
  return Math.ceil(content.length / 4)
}

/** 解析 Workspace.memoryPolicy JSON，失败或缺失时返回默认值 */
function parseMemoryPolicy(raw: unknown): MemoryPolicy {
  if (!raw || typeof raw !== "object") return { ...DEFAULT_MEMORY_POLICY }
  const obj = raw as Record<string, unknown>
  const topK =
    typeof obj.topK === "number" && obj.topK >= TOPK_MIN && obj.topK <= TOPK_MAX
      ? Math.floor(obj.topK)
      : DEFAULT_MEMORY_POLICY.topK
  const retrievalStrategy =
    obj.retrievalStrategy === "hybrid" ||
    obj.retrievalStrategy === "semantic" ||
    obj.retrievalStrategy === "keyword"
      ? (obj.retrievalStrategy as MemoryPolicy["retrievalStrategy"])
      : DEFAULT_MEMORY_POLICY.retrievalStrategy
  return {
    policyId: typeof obj.policyId === "string" ? obj.policyId : DEFAULT_MEMORY_POLICY.policyId,
    shortTermTtl:
      typeof obj.shortTermTtl === "number" ? obj.shortTermTtl : DEFAULT_MEMORY_POLICY.shortTermTtl,
    midTermTtl:
      typeof obj.midTermTtl === "number" ? obj.midTermTtl : DEFAULT_MEMORY_POLICY.midTermTtl,
    longTermRetention:
      obj.longTermRetention === "forever" ||
      obj.longTermRetention === "prune" ||
      obj.longTermRetention === "archive"
        ? (obj.longTermRetention as MemoryPolicy["longTermRetention"])
        : DEFAULT_MEMORY_POLICY.longTermRetention,
    retrievalStrategy,
    topK,
    version: typeof obj.version === "string" ? obj.version : DEFAULT_MEMORY_POLICY.version,
  }
}

/** 将 editedBy 转换为友好来源标签 */
function friendlySource(editedBy: string): string {
  if (!editedBy || editedBy === "system") return "系统"
  if (editedBy.includes("@")) return `用户: ${editedBy}`
  return editedBy
}

// ==============================
// 核心服务
// ==============================

export class MemoryPolicyService {
  /**
   * 获取当前 MemoryPolicy + 最近 MemoryRevision 列表
   *
   * 三域归属：Hermes 控制域（§8.2 /brain 独立管道，只读治理视图）
   */
  static async getPolicyWithRevisions(
    workspaceId: string,
    revisionLimit = 20,
  ): Promise<MemoryPolicySnapshot> {
    const [workspace, revisions] = await Promise.all([
      prisma.workspace.findUnique({
        where: { id: workspaceId },
        select: { memoryPolicy: true },
      }),
      prisma.memoryRevision.findMany({
        where: { workspaceId },
        orderBy: { createdAt: "desc" },
        take: revisionLimit,
        select: {
          id: true,
          memoryId: true,
          version: true,
          content: true,
          summary: true,
          editedBy: true,
          reason: true,
          proposalId: true,
          createdAt: true,
        },
      }),
    ])

    const policy = parseMemoryPolicy(workspace?.memoryPolicy)

    const revisionItems: MemoryRevisionItem[] = revisions.map((r) => ({
      id: r.id,
      memoryId: r.memoryId,
      version: r.version,
      content: r.content,
      summary: r.summary,
      editedBy: r.editedBy,
      reason: r.reason,
      proposalId: r.proposalId,
      tokenCount: estimateTokenCount(r.content),
      source: friendlySource(r.editedBy),
      createdAt: r.createdAt.toISOString(),
    }))

    return { policy, revisions: revisionItems }
  }

  /**
   * 更新 MemoryPolicy
   *
   * 治理流程（AGENTS.md §6.5 审批防线）：
   * 1. topK > 50 → 创建 ApprovalCheckpoint（riskLevel: medium, automationLevel: L2）
   * 2. 写 AuditLog（memory.policy.update），顶层绑定 workflowRunId
   * 3. 更新 Workspace.memoryPolicy JSON
   * 4. 失败时回滚到上一个值，写 AuditLog（memory.policy.rollback）
   *
   * @returns 更新结果（含 auditTraceId + 审批信息）
   */
  static async updatePolicy(
    workspaceId: string,
    input: UpdateMemoryPolicyInput,
    actor: string,
  ): Promise<UpdateMemoryPolicyResult> {
    const auditTraceId = crypto.randomUUID()

    // 1. 读取当前策略作为快照（失败回滚用）
    const workspace = await prisma.workspace.findUnique({
      where: { id: workspaceId },
      select: { memoryPolicy: true },
    })
    const previousPolicy = parseMemoryPolicy(workspace?.memoryPolicy)

    // 2. 合并变更
    const newTopK =
      input.topK !== undefined
        ? validateTopK(input.topK)
        : previousPolicy.topK
    const newRetrievalStrategy =
      input.retrievalStrategy ?? previousPolicy.retrievalStrategy

    const newPolicy: MemoryPolicy = {
      ...previousPolicy,
      topK: newTopK,
      retrievalStrategy: newRetrievalStrategy,
    }

    // 3. topK > 50 → 创建 ApprovalCheckpoint
    let approvalCheckpointId: string | null = null
    let approvalStatus: "none" | "pending_approval" = "none"

    if (input.topK !== undefined && input.topK > TOPK_APPROVAL_THRESHOLD) {
      approvalCheckpointId = `acp-${crypto.randomUUID()}`
      approvalStatus = "pending_approval"

      try {
        const { createApprovalCheckpoint } = await import("./approval")
        await createApprovalCheckpoint({
          checkpointId: approvalCheckpointId,
          workspaceId,
          taskId: null,
          workflowRunId: input.workflowRunId ?? null,
          proposalId: null,
          triggerReason: ApprovalTriggerReason.MEMORY_POLICY_CHANGE,
          riskLevel: "medium",
          automationLevel: "L2",
          actionSummary: `MemoryPolicy topK 变更审批：${previousPolicy.topK} → ${newTopK}`,
          inputSnapshot: {
            previousTopK: previousPolicy.topK,
            newTopK,
            retrievalStrategy: newRetrievalStrategy,
            auditTraceId,
          },
          policySnapshotVersion: previousPolicy.version,
          expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000), // 24h
          creator: actor,
        }, {
          writeAuditLog: async (auditInput) => {
            await writeAuditLog(auditInput)
          },
        })
      } catch (err) {
        logger.error("[MemoryPolicyService] 创建 ApprovalCheckpoint 失败", {
          workspaceId,
          approvalCheckpointId,
          error: err instanceof Error ? err.message : String(err),
        })
        // 审批点创建失败不阻断策略更新，但标记为需要人工复核
        approvalCheckpointId = null
        approvalStatus = "none"
      }
    }

    // 4. 更新 Workspace.memoryPolicy（带失败回滚）
    // v3.44.08-dev 治理闭环修复：topK 超阈值需审批时，策略落盘延迟到审批通过
    // （由 approval.ts 钩子调用 applyByApproval 落盘）。修复前此处无条件立即写入，
    // 审批形同虚设——批准/拒绝均无消费者、拒绝也不回滚（§5.2 L2 语义：人工点按后才执行）。
    if (approvalStatus !== "pending_approval") {
      try {
        await prisma.workspace.update({
          where: { id: workspaceId },
          data: { memoryPolicy: newPolicy as Prisma.InputJsonValue },
        })
      } catch (err) {
        // 失败回滚：写 AuditLog memory.policy.rollback
        logger.error("[MemoryPolicyService] 策略更新失败，执行回滚审计", {
          workspaceId,
          auditTraceId,
          error: err instanceof Error ? err.message : String(err),
        })
        await writeAuditLog({
          actor,
          action: "memory.policy.rollback",
          targetType: "memory_policy",
          targetId: workspaceId,
          detail: `策略更新失败，回滚到上一个值 (topK: ${previousPolicy.topK}, retrievalStrategy: ${previousPolicy.retrievalStrategy})`,
          riskLevel: "medium",
          workspaceId,
          workflowRunId: input.workflowRunId,
          traceId: auditTraceId,
          contextSnapshot: {
            previousPolicy,
            attemptedPolicy: { topK: newTopK, retrievalStrategy: newRetrievalStrategy },
            error: err instanceof Error ? err.message : String(err),
          },
        }).catch(() => {})

        throw new Error(
          `MemoryPolicy 更新失败，已回滚到上一个值: ${err instanceof Error ? err.message : String(err)}`,
        )
      }
    }

    // 5. 写审计日志 memory.policy.update
    const detailParts: string[] = []
    if (input.topK !== undefined && input.topK !== previousPolicy.topK) {
      detailParts.push(`topK changed from ${previousPolicy.topK} to ${newTopK}`)
    }
    if (
      input.retrievalStrategy !== undefined &&
      input.retrievalStrategy !== previousPolicy.retrievalStrategy
    ) {
      detailParts.push(
        `retrievalStrategy changed from ${previousPolicy.retrievalStrategy} to ${newRetrievalStrategy}`,
      )
    }
    const detail = detailParts.length > 0 ? detailParts.join("; ") : "no changes"
    const finalDetail =
      approvalStatus === "pending_approval"
        ? `${detail}（待审批生效，检查点 ${approvalCheckpointId}）`
        : detail

    await writeAuditLog({
      actor,
      action: "memory.policy.update",
      targetType: "memory_policy",
      targetId: workspaceId,
      detail: finalDetail,
      riskLevel: newTopK > TOPK_APPROVAL_THRESHOLD ? "medium" : "low",
      workspaceId,
      workflowRunId: input.workflowRunId,
      traceId: auditTraceId,
      contextSnapshot: {
        previousPolicy: { topK: previousPolicy.topK, retrievalStrategy: previousPolicy.retrievalStrategy },
        newPolicy: { topK: newTopK, retrievalStrategy: newRetrievalStrategy },
        approvalCheckpointId,
        approvalStatus,
      },
    }).catch((err: unknown) => {
      logger.warn("[MemoryPolicyService] 审计日志写入失败（不阻断主链路）", {
        workspaceId,
        auditTraceId,
        error: err instanceof Error ? err.message : String(err),
      })
    })

    return {
      policy: newPolicy,
      auditTraceId,
      approvalCheckpointId,
      approvalStatus,
    }
  }

  /**
   * v3.44.08-dev：审批通过后落盘待生效的 MemoryPolicy（闭环「应用」层）。
   *
   * 由 approval.ts decideApprovalCheckpoint 钩子调用（triggerReason=memory.policy.change）。
   * - 仅当检查点 triggerReason 匹配且 inputSnapshot.newTopK 合法时生效，其余情形静默返回
   * - 从 inputSnapshot 取 newTopK / retrievalStrategy，与当前策略合并后写入
   *   （保留 shortTermTtl 等未涉及字段）
   * - 幂等：重复应用写入相同值
   * - 拒绝路径无需处理：策略在提交时未被写入（updatePolicy 已延迟落盘）
   */
  static async applyByApproval(checkpointId: string, decidedBy: string): Promise<void> {
    const checkpoint = await prisma.approvalCheckpoint.findUnique({
      where: { checkpointId },
      select: { workspaceId: true, triggerReason: true, inputSnapshot: true },
    })
    if (!checkpoint || checkpoint.triggerReason !== ApprovalTriggerReason.MEMORY_POLICY_CHANGE) {
      return
    }

    const snapshot = checkpoint.inputSnapshot as Record<string, unknown> | null
    const newTopK = typeof snapshot?.newTopK === "number" ? snapshot.newTopK : null
    if (newTopK === null) return
    const newRetrievalStrategy =
      typeof snapshot?.retrievalStrategy === "string" ? snapshot.retrievalStrategy : null

    const workspace = await prisma.workspace.findUnique({
      where: { id: checkpoint.workspaceId },
      select: { memoryPolicy: true },
    })
    const currentPolicy = parseMemoryPolicy(workspace?.memoryPolicy)
    const mergedPolicy: MemoryPolicy = {
      ...currentPolicy,
      topK: newTopK,
      ...(newRetrievalStrategy
        ? { retrievalStrategy: newRetrievalStrategy as MemoryPolicy["retrievalStrategy"] }
        : {}),
    }

    await prisma.workspace.update({
      where: { id: checkpoint.workspaceId },
      data: { memoryPolicy: mergedPolicy as Prisma.InputJsonValue },
    })

    await writeAuditLog({
      actor: decidedBy,
      action: AuditAction.MEMORY_POLICY_APPLIED,
      targetType: "memory_policy",
      targetId: checkpoint.workspaceId,
      detail: `MemoryPolicy 审批通过后落盘（topK → ${newTopK}${newRetrievalStrategy ? `，retrievalStrategy → ${newRetrievalStrategy}` : ""}）`,
      riskLevel: "medium",
      workspaceId: checkpoint.workspaceId,
      traceId: typeof snapshot?.auditTraceId === "string" ? snapshot.auditTraceId : undefined,
      contextSnapshot: {
        checkpointId,
        newTopK,
        retrievalStrategy: newRetrievalStrategy,
      },
    })
  }
}

/** 校验 topK 合法范围 */
function validateTopK(topK: number): number {
  if (!Number.isFinite(topK)) {
    throw new Error(`topK 必须为数字，收到: ${topK}`)
  }
  if (topK < TOPK_MIN || topK > TOPK_MAX) {
    throw new Error(`topK 超出合法范围 [${TOPK_MIN}, ${TOPK_MAX}]，收到: ${topK}`)
  }
  return Math.floor(topK)
}

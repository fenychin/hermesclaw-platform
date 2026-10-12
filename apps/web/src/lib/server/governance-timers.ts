/**
 * 治理定时器服务 — canary 健康评估 + 审批 Checkpoint 过期清理
 *
 * 三域归属：Hermes Control Kernel（治理层）
 *
 * P2 治理闭环：将 evaluateCanaryHealth() 和 expireStaleCheckpoints() 的对 API 调用的
 * 被动触发改为独立定时器驱动，避免无 metrics 提供者时 canary 永远 stuck 在 running 状态。
 *
 * 在进程启动时调用 startGovernanceTimers() 即可开始周期评估。
 *
 * P1-002 修复：添加 maintenance.governance-timers.*.completed/failed 审计日志（AGENTS.md §3.5）
 * P1-006 修复：添加 canaryEvalRunning 互斥锁，防止与 /api/cron/canary-eval 并行调度重复评估
 */
import { evaluateCanaryHealth } from "@/lib/server/canary"
import { expireStaleCheckpoints } from "@/lib/server/approval"
import { logger } from "@/lib/logger"
import { writeAuditLog } from "@/lib/server/audit"
import { SYSTEM_WORKSPACE_ID } from "@/lib/server/system-workspace"

const CANARY_EVAL_INTERVAL_MS = 60_000   // 每 60s 评估一次
const STALE_CHECKPOINT_INTERVAL_MS = 120_000 // 每 2 分钟清理一次

let canaryTimer: ReturnType<typeof setInterval> | null = null
let staleCheckpointTimer: ReturnType<typeof setInterval> | null = null

// P1-006 修复：互斥锁，防止与 /api/cron/canary-eval 并行调度重复评估
let canaryEvalRunning = false

/**
 * 启动治理定时器（幂等——重复调用不会创建重复定时器）。
 * 应在进程启动时（如 instrumentation.ts 或 sandbox server 入口）调用。
 */
export function startGovernanceTimers(): void {
  if (canaryTimer) {
    logger.info("[GovernanceTimers] canary 定时器已运行，跳过重复启动")
  } else {
    canaryTimer = setInterval(async () => {
      // P1-006 修复：互斥锁防止与 cron canary-eval 并行重复评估
      if (canaryEvalRunning) {
        logger.debug("[GovernanceTimers] canary 评估正在运行，跳过本次调度")
        return
      }
      canaryEvalRunning = true
      try {
        const result = await evaluateCanaryHealth()
        if (result.promoted > 0 || result.rolledBack > 0 || result.ambiguous > 0 || result.earlyAborted > 0) {
          logger.info("[GovernanceTimers] canary 评估完成", result)
        }

        // P1-002 修复：写入审计日志（AGENTS.md §3.5）
        void writeAuditLog({
          actor: "system",
          action: "maintenance.governance-timers.canary-eval.completed",
          targetType: "system",
          targetId: "canary-eval",
          detail: `Canary eval completed: promoted=${result.promoted}, rolledBack=${result.rolledBack}, ambiguous=${result.ambiguous}, earlyAborted=${result.earlyAborted}`,
          riskLevel: "low",
          workspaceId: SYSTEM_WORKSPACE_ID, // 平台级定时器审计，不进任何个人沙箱
          contextSnapshot: result,
        }).catch(() => {})
      } catch (err) {
        logger.error("[GovernanceTimers] canary 评估异常", {
          error: err instanceof Error ? err.message : String(err),
        })

        // P1-002 修复：写入失败审计日志
        void writeAuditLog({
          actor: "system",
          action: "maintenance.governance-timers.canary-eval.failed",
          targetType: "system",
          targetId: "canary-eval",
          detail: `Canary eval failed: ${err instanceof Error ? err.message : String(err)}`,
          riskLevel: "medium",
          workspaceId: SYSTEM_WORKSPACE_ID,
          contextSnapshot: {
            error: err instanceof Error ? err.message : String(err),
          },
        }).catch(() => {})
      } finally {
        canaryEvalRunning = false
      }
    }, CANARY_EVAL_INTERVAL_MS)
    logger.info("[GovernanceTimers] canary 健康评估定时器已启动", { intervalMs: CANARY_EVAL_INTERVAL_MS })
  }

  if (staleCheckpointTimer) {
    logger.info("[GovernanceTimers] stale-checkpoint 定时器已运行，跳过重复启动")
  } else {
    staleCheckpointTimer = setInterval(async () => {
      try {
        const { expired } = await expireStaleCheckpoints()
        if (expired > 0) {
          logger.info("[GovernanceTimers] 审批超时清理完成", { expired })
        }

        // P1-002 修复：写入审计日志（AGENTS.md §3.5）
        void writeAuditLog({
          actor: "system",
          action: "maintenance.governance-timers.expire-checkpoints.completed",
          targetType: "system",
          targetId: "expire-checkpoints",
          detail: `Expired stale checkpoints: ${expired}`,
          riskLevel: "low",
          workspaceId: SYSTEM_WORKSPACE_ID,
          contextSnapshot: { expired },
        }).catch(() => {})
      } catch (err) {
        logger.error("[GovernanceTimers] stale-checkpoint 清理异常", {
          error: err instanceof Error ? err.message : String(err),
        })

        // P1-002 修复：写入失败审计日志
        void writeAuditLog({
          actor: "system",
          action: "maintenance.governance-timers.expire-checkpoints.failed",
          targetType: "system",
          targetId: "expire-checkpoints",
          detail: `Expire stale checkpoints failed: ${err instanceof Error ? err.message : String(err)}`,
          riskLevel: "medium",
          workspaceId: SYSTEM_WORKSPACE_ID,
          contextSnapshot: {
            error: err instanceof Error ? err.message : String(err),
          },
        }).catch(() => {})
      }
    }, STALE_CHECKPOINT_INTERVAL_MS)
    logger.info("[GovernanceTimers] stale-checkpoint 清理定时器已启动", { intervalMs: STALE_CHECKPOINT_INTERVAL_MS })
  }
}

/**
 * 停止治理定时器（用于测试清理或进程退出）。
 */
export function stopGovernanceTimers(): void {
  if (canaryTimer) { clearInterval(canaryTimer); canaryTimer = null }
  if (staleCheckpointTimer) { clearInterval(staleCheckpointTimer); staleCheckpointTimer = null }
  canaryEvalRunning = false
  logger.info("[GovernanceTimers] 所有治理定时器已停止")
}

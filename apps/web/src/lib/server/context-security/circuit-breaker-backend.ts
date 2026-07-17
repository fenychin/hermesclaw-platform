/**
 * Prisma 熔断器后端实现（P0 上线前动作 1：多实例一致性）
 *
 * 将熔断器状态持久化到 DB（CircuitBreakerState 表），
 * 多实例通过 DB 共享状态，任一实例触发熔断后，其他实例在 TTL 缓存过期后读取到新状态。
 *
 * 设计：
 *  - singleton 行：breakerKey="global"，整个系统只有一条记录
 *  - 条件 UPDATE：trip 仅在 tripped=false 时写入，reset 仅在 tripped=true 时写入
 *  - 使用 Prisma upsert 保证 singleton 行存在
 *
 * 三域归属：Hermes Control Kernel（策略与治理层）
 */
import { PrismaClient } from "@/generated/prisma-v3/client";
import { logger } from "@/lib/logger";
import type {
  CircuitBreakerBackend,
  CircuitBreakerReason,
} from "./emergency-circuit-breaker";

/** singleton 行的 breakerKey */
const BREAKER_KEY = "global";

/**
 * Prisma 熔断器后端实现。
 *
 * 由 apps/web 启动时注入到 registerCircuitBreakerBackend()。
 */
export function createPrismaCircuitBreakerBackend(
  prisma: PrismaClient,
): CircuitBreakerBackend {
  return {
    /**
     * 读取熔断状态（从 DB）。
     * 若 singleton 行不存在，返回未熔断状态（兼容首次启动）。
     */
    async readState() {
      try {
        const row = await prisma.circuitBreakerState.findUnique({
          where: { breakerKey: BREAKER_KEY },
        });
        if (!row) {
          return { tripped: false };
        }
        return {
          tripped: row.tripped,
          reason: row.reason as CircuitBreakerReason | undefined,
          trippedAt: row.trippedAt?.toISOString() ?? undefined,
          trippedBy: row.trippedBy ?? undefined,
          incidentId: row.incidentId ?? undefined,
          resetApprovalCheckpointId: row.resetApprovalCheckpointId ?? undefined,
          resetBy: row.resetBy ?? undefined,
        };
      } catch (err) {
        logger.error("[PrismaCircuitBreakerBackend] 读取状态失败", {
          error: err instanceof Error ? err.message : String(err),
        });
        throw err;
      }
    },

    /**
     * 触发熔断（条件 UPDATE：仅在未熔断时写入）。
     * 使用 upsert 保证 singleton 行存在。
     */
    async trip(
      reason: CircuitBreakerReason,
      actor: string,
      incidentId?: string,
    ): Promise<{ ok: boolean; alreadyTripped?: boolean }> {
      try {
        const now = new Date();
        // 条件 UPDATE：仅在 tripped=false 时写入
        const result = await prisma.circuitBreakerState.updateMany({
          where: { breakerKey: BREAKER_KEY, tripped: false },
          data: {
            tripped: true,
            reason,
            trippedAt: now,
            trippedBy: actor,
            incidentId,
            // 清除上次解除记录
            resetApprovalCheckpointId: null,
            resetBy: null,
            resetAt: null,
          },
        });

        if (result.count > 0) {
          return { ok: true };
        }

        // count=0 可能是行不存在或已被其他实例熔断
        const existing = await prisma.circuitBreakerState.findUnique({
          where: { breakerKey: BREAKER_KEY },
        });

        if (!existing) {
          // 行不存在，创建并立即设置熔断
          await prisma.circuitBreakerState.create({
            data: {
              breakerKey: BREAKER_KEY,
              tripped: true,
              reason,
              trippedAt: now,
              trippedBy: actor,
              incidentId,
            },
          });
          return { ok: true };
        }

        // 行存在但已熔断（其他实例先触发）
        return { ok: true, alreadyTripped: true };
      } catch (err) {
        logger.error("[PrismaCircuitBreakerBackend] 触发熔断写入失败", {
          error: err instanceof Error ? err.message : String(err),
        });
        throw err;
      }
    },

    /**
     * 解除熔断（条件 UPDATE：仅在已熔断时写入）。
     * 调用方应先通过 verifyApprovalCheckpoint 验证审批已通过。
     */
    async reset(
      approvalCheckpointId: string,
      actor: string,
    ): Promise<{ ok: boolean; reason?: string }> {
      try {
        const now = new Date();
        const result = await prisma.circuitBreakerState.updateMany({
          where: { breakerKey: BREAKER_KEY, tripped: true },
          data: {
            tripped: false,
            reason: null,
            trippedAt: null,
            trippedBy: null,
            incidentId: null,
            resetApprovalCheckpointId: approvalCheckpointId,
            resetBy: actor,
            resetAt: now,
          },
        });

        if (result.count > 0) {
          return { ok: true };
        }

        // count=0 可能是行不存在或未熔断
        const existing = await prisma.circuitBreakerState.findUnique({
          where: { breakerKey: BREAKER_KEY },
        });

        if (!existing || !existing.tripped) {
          return { ok: true, reason: "未处于熔断状态" };
        }

        return { ok: false, reason: "DB_UPDATE_FAILED" };
      } catch (err) {
        logger.error("[PrismaCircuitBreakerBackend] 解除熔断写入失败", {
          error: err instanceof Error ? err.message : String(err),
        });
        throw err;
      }
    },
  };
}

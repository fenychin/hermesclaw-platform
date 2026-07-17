/**
 * Prisma 熔断器后端实现（P0 上线前动作 1：多实例一致性）
 *
 * 将熔断器状态持久化到 DB（CircuitBreakerState 表），
 * 多实例通过 DB 共享状态，任一实例触发熔断后，其他实例在 TTL 缓存过期后读取到新状态。
 *
 * 设计：
 *  - singleton 行：breakerKey="global"，整个系统只有一条记录
 *  - 条件 UPDATE：trip 仅在 tripped=false 时写入，reset 仅在 tripped=true 时写入
 *  - 使用 Prisma upsert 保证 singleton 行存在（R6 修复：消除 create 竞态）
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
 * R10 修复：CircuitBreakerReason 合法值集合（用于校验 DB 读出的 enum）。
 *
 * 原实现 `row.reason as CircuitBreakerReason` 静默强转，
 * 若 DB 中存了非法字符串（脏数据 / 手动修改），会被传到 tripCircuitBreaker(reason)，
 * 后续基于 reason 的分支逻辑可能进入未定义路径。
 */
const VALID_CIRCUIT_BREAKER_REASONS: readonly CircuitBreakerReason[] = [
  "DLP_HIGH_CONFIDENCE_LEAK",
  "CAPULE_SIGNATURE_INVALID",
  "MISSING_GOVERNANCE_FIELDS",
  "OUTPUT_FILTER_UNAVAILABLE",
  "POLICY_ENGINE_UNAVAILABLE",
  "AUDIT_WRITE_FAILED",
  "ZERO_RETENTION_UNVERIFIABLE",
  "MANUAL_P0_DRILL",
  "RESTRICTED_DATA_DETECTED",
] as const;

/**
 * R10 修复：校验 DB 读出的 reason 是否为合法 enum 值。
 * 非法值返回 undefined（视为"未知原因"，不传入后续逻辑）。
 */
function safeParseReason(
  raw: string | null | undefined,
): CircuitBreakerReason | undefined {
  if (!raw) return undefined;
  return (VALID_CIRCUIT_BREAKER_REASONS as readonly string[]).includes(raw)
    ? (raw as CircuitBreakerReason)
    : undefined;
}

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
        // R10 修复：校验 reason enum，非法值不向下传递
        const validatedReason = safeParseReason(row.reason);
        if (row.reason && !validatedReason) {
          logger.error(
            "[PrismaCircuitBreakerBackend] DB 中存在非法 CircuitBreakerReason，已忽略",
            {
              rawReason: row.reason,
              validReasons: VALID_CIRCUIT_BREAKER_REASONS,
            },
          );
        }
        return {
          tripped: row.tripped,
          reason: validatedReason,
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
     *
     * R6 修复：改用 upsert 消除 "updateMany count=0 → create" 之间的竞态。
     * 原实现：实例 A 与实例 B 同时 trip，A 的 updateMany count=0（行不存在），
     * A 调用 create()；B 也 updateMany count=0 并 create() → unique constraint 错误未捕获。
     * 新实现：upsert 是原子操作，DB 层保证只有一个 create 成功。
     *
     * 策略：先 updateMany（条件 tripped=false），count>0 表示本实例赢得 trip；
     * count=0 时 upsert 创建（若已存在则不更新，仅返回 alreadyTripped=true）。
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

        // R6 修复：count=0 时用 upsert 原子创建（若已存在则不修改，仅返回 alreadyTripped）
        // 这消除了原 create() 与并发实例的 unique constraint 竞态
        await prisma.circuitBreakerState.upsert({
          where: { breakerKey: BREAKER_KEY },
          // 行不存在 → 创建并立即 tripped=true
          create: {
            breakerKey: BREAKER_KEY,
            tripped: true,
            reason,
            trippedAt: now,
            trippedBy: actor,
            incidentId,
          },
          // 行已存在（tripped=true，其他实例先 trip）→ 不修改
          update: {},
        });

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

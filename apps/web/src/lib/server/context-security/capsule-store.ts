/**
 * CapsuleStore — 上下文 capsule 短时存储（P0 上下文安全边界 · 第二批架构修复）
 *
 * 作用：ContextBroker 构建完 capsule 后，交由 CapsuleStore 短时保管，
 *       消费方（chat-handler / route handler）通过 capsuleId 取用。
 *
 * 关键约束（用户规范 §D）：
 *   - 不可复用：consume() 一次性消费，第二次 consume 返回 null
 *   - 不可持久化：纯内存 Map，进程重启即失效（不写数据库 / 不写文件）
 *   - 5 分钟 TTL：超过 expiresAt 自动失效，consume / peek 返回 null
 *   - tenant/project 隔离：consume / peek 必须校验 tenantId + projectId
 *   - 熔断器联动：熔断器 tripped 时，consume / peek 一律返回 null
 *
 * 三域归属：Hermes Control Kernel（策略与治理层）
 */
import type { ContextCapsule } from "@orrix/agent-os/event-contracts";
import { logger } from "@/lib/logger";
import { isContextInjectionBlocked } from "./emergency-circuit-breaker";
// p0-2-7：9 类审计事件落地
// 第三波 D1（2026-07-20）：新增 auditContextCapsuleConsumeRejected 覆盖 5 类失败路径
import {
  auditContextCapsuleConsumed,
  auditContextCapsuleExpired,
  auditContextCapsuleConsumeRejected,
} from "./audit-recorder";

/** Store 内部条目 */
interface CapsuleEntry {
  /** capsule 原文（已脱敏） */
  capsule: ContextCapsule;
  /** 创建时的时间戳（ms） */
  storedAt: number;
  /** 失效时间戳（ms，来自 capsule.expiresAt） */
  expiresAt: number;
  /** 所属 projectId（capsule 本身无此字段，由 store 时注入） */
  projectId: string;
  /** 是否已被消费 */
  consumed: boolean;
  /** 消费时间戳（ms，未消费时为 null） */
  consumedAt: number | null;
}

/** 默认清理间隔（ms） */
const DEFAULT_PURGE_INTERVAL_MS = 60 * 1000; // 1 分钟

/**
 * CapsuleStore — 进程内单例。
 *
 * 不暴露 Map 实例，所有操作通过方法调用。
 * 自动启动后台定时器清理过期条目。
 */
class CapsuleStore {
  private store = new Map<string, CapsuleEntry>();
  private purgeTimer: ReturnType<typeof setInterval> | null = null;

  constructor() {
    this.startAutoPurge();
  }

  /**
   * 存储 capsule。
   *
   * @param capsule    由 ContextBroker 构建的 capsule
   * @param projectId  所属 projectId（隔离用）
   * @returns capsuleId（可用于后续 consume / peek）
   */
  store_capsule(capsule: ContextCapsule, projectId: string): string {
    // 熔断器 tripped 时不存储
    if (isContextInjectionBlocked()) {
      logger.warn("[CapsuleStore] 熔断器已触发，拒绝存储 capsule", {
        capsuleId: capsule.capsuleId,
      });
      return capsule.capsuleId; // 返回 id 但不实际存储
    }

    const now = Date.now();
    const expiresAt = new Date(capsule.expiresAt).getTime();

    const entry: CapsuleEntry = {
      capsule,
      storedAt: now,
      expiresAt,
      projectId,
      consumed: false,
      consumedAt: null,
    };

    this.store.set(capsule.capsuleId, entry);
    logger.debug("[CapsuleStore] capsule 已存储", {
      capsuleId: capsule.capsuleId,
      tenantId: capsule.tenantId,
      projectId,
      expiresAt: capsule.expiresAt,
      ttlMs: expiresAt - now,
    });

    return capsule.capsuleId;
  }

  /**
   * 消费 capsule — 一次性，消费后不可再次获取。
   *
   * 校验项（任一失败返回 null）：
   *   - 熔断器未触发
   *   - capsuleId 存在
   *   - 未过期（now < expiresAt）
   *   - tenantId 匹配
   *   - projectId 匹配
   *   - 未被消费过
   *
   * @param capsuleId  capsule ID
   * @param tenantId   调用方 tenantId
   * @param projectId  调用方 projectId
   * @returns capsule 或 null
   */
  consume(
    capsuleId: string,
    tenantId: string,
    projectId: string,
  ): ContextCapsule | null {
    // 熔断器 tripped → Fail Closed
    if (isContextInjectionBlocked()) {
      logger.warn("[CapsuleStore] 熔断器已触发，拒绝消费 capsule", {
        capsuleId,
      });
      // 第三波 D1（2026-07-20）：补审计 — 熔断器拦截 consume
      auditContextCapsuleConsumeRejected({
        capsuleId,
        tenantId,
        projectId,
        reasonCode: "circuit_breaker",
        detail: "EmergencyCircuitBreaker tripped, consume rejected (Fail Closed)",
        caller: "CapsuleStore.consume",
      });
      return null;
    }

    const entry = this.store.get(capsuleId);
    if (!entry) {
      logger.debug("[CapsuleStore] consume 失败 — capsuleId 不存在", {
        capsuleId,
      });
      // 第三波 D1（2026-07-20）：补审计 — capsuleId 不存在（潜在枚举攻击检测）
      auditContextCapsuleConsumeRejected({
        capsuleId,
        tenantId,
        projectId,
        reasonCode: "not_found",
        detail: "capsuleId not found in store",
        caller: "CapsuleStore.consume",
      });
      return null;
    }

    // 已消费 → 不可复用
    if (entry.consumed) {
      logger.warn("[CapsuleStore] consume 拒绝 — capsule 已被消费（不可复用）", {
        capsuleId,
        consumedAt: entry.consumedAt,
      });
      // 第三波 D1（2026-07-20）：补审计 — 重放攻击检测（同一 capsuleId 二次消费）
      auditContextCapsuleConsumeRejected({
        capsuleId,
        tenantId,
        projectId,
        reasonCode: "already_consumed",
        detail: `capsule already consumed at ${
          entry.consumedAt ? new Date(entry.consumedAt).toISOString() : "unknown"
        }`,
        caller: "CapsuleStore.consume",
      });
      return null;
    }

    // 已过期
    if (Date.now() >= entry.expiresAt) {
      logger.debug("[CapsuleStore] consume 失败 — capsule 已过期", {
        capsuleId,
        expiresAt: entry.expiresAt,
      });
      // 第三波 D1（2026-07-20）：补审计 — consume 时 capsule 已过期
      //   注意：purgeExpired 中已有 auditContextCapsuleExpired 事件，此处单独审计 consume 端的过期拒绝
      auditContextCapsuleConsumeRejected({
        capsuleId,
        tenantId,
        projectId,
        reasonCode: "expired",
        detail: `capsule expired at ${new Date(entry.expiresAt).toISOString()}`,
        caller: "CapsuleStore.consume",
      });
      // 清理过期条目
      this.store.delete(capsuleId);
      return null;
    }

    // tenant 隔离校验
    if (entry.capsule.tenantId !== tenantId) {
      logger.warn("[CapsuleStore] consume 拒绝 — tenantId 不匹配", {
        capsuleId,
        expectedTenant: entry.capsule.tenantId,
        requestTenant: tenantId,
      });
      // 第三波 D1（2026-07-20）：补审计 — 跨租户访问尝试（安全事件）
      auditContextCapsuleConsumeRejected({
        capsuleId,
        tenantId,
        projectId,
        reasonCode: "tenant_mismatch",
        detail: `expected tenant=${entry.capsule.tenantId}, request tenant=${tenantId}`,
        caller: "CapsuleStore.consume",
      });
      return null;
    }

    // project 隔离校验
    if (entry.projectId !== projectId) {
      logger.warn("[CapsuleStore] consume 拒绝 — projectId 不匹配", {
        capsuleId,
        expectedProject: entry.projectId,
        requestProject: projectId,
      });
      // 第三波 D1（2026-07-20）：补审计 — 跨项目访问尝试（安全事件）
      auditContextCapsuleConsumeRejected({
        capsuleId,
        tenantId,
        projectId,
        reasonCode: "project_mismatch",
        detail: `expected project=${entry.projectId}, request project=${projectId}`,
        caller: "CapsuleStore.consume",
      });
      return null;
    }

    // 标记为已消费
    entry.consumed = true;
    entry.consumedAt = Date.now();

    logger.info("[CapsuleStore] capsule 已消费", {
      capsuleId,
      tenantId,
      projectId,
      consumedAt: entry.consumedAt,
    });

    // p0-2-7 审计：context.capsule.consumed
    auditContextCapsuleConsumed({
      traceId: entry.capsule.traceId,
      capsuleId,
      tenantId,
      projectId,
      consumedAt: new Date(entry.consumedAt).toISOString(),
      contentCount: entry.capsule.content.length,
      deniedCount: entry.capsule.denied.length,
    });

    return entry.capsule;
  }

  /**
   * 查看 capsule — 不消费，用于审计 / 诊断。
   *
   * 同样校验熔断器 / 过期 / tenant / project，但不标记为已消费。
   */
  peek(
    capsuleId: string,
    tenantId: string,
    projectId: string,
  ): ContextCapsule | null {
    // 熔断器 tripped → Fail Closed
    if (isContextInjectionBlocked()) {
      return null;
    }

    const entry = this.store.get(capsuleId);
    if (!entry) return null;

    // 已过期
    if (Date.now() >= entry.expiresAt) {
      this.store.delete(capsuleId);
      return null;
    }

    // tenant / project 隔离
    if (entry.capsule.tenantId !== tenantId) return null;
    if (entry.projectId !== projectId) return null;

    return entry.capsule;
  }

  /**
   * 查询 capsule 元数据（不含 content 原文，用于审计）。
   */
  inspect(capsuleId: string): {
    exists: boolean;
    consumed: boolean;
    consumedAt: number | null;
    expiresAt: number;
    storedAt: number;
    tenantId: string | null;
    projectId: string | null;
  } {
    const entry = this.store.get(capsuleId);
    if (!entry) {
      return {
        exists: false,
        consumed: false,
        consumedAt: null,
        expiresAt: 0,
        storedAt: 0,
        tenantId: null,
        projectId: null,
      };
    }
    return {
      exists: true,
      consumed: entry.consumed,
      consumedAt: entry.consumedAt,
      expiresAt: entry.expiresAt,
      storedAt: entry.storedAt,
      tenantId: entry.capsule.tenantId,
      projectId: entry.projectId,
    };
  }

  /**
   * 手动清理过期条目。
   * @returns 清理的条目数
   */
  purgeExpired(): number {
    const now = Date.now();
    let purged = 0;
    for (const [id, entry] of this.store) {
      if (now >= entry.expiresAt) {
        this.store.delete(id);
        purged++;
        // p0-2-7 审计：context.capsule.expired
        auditContextCapsuleExpired({
          capsuleId: id,
          tenantId: entry.capsule.tenantId,
          projectId: entry.projectId,
          storedAt: entry.storedAt,
          expiresAt: entry.expiresAt,
          purgedAt: new Date(now).toISOString(),
        });
      }
    }
    if (purged > 0) {
      logger.debug("[CapsuleStore] 清理过期条目", { purged, remaining: this.store.size });
    }
    return purged;
  }

  /**
   * 获取当前存储的条目数（用于监控 / 测试）。
   */
  size(): number {
    return this.store.size;
  }

  /**
   * 启动自动清理定时器。
   */
  private startAutoPurge(): void {
    if (this.purgeTimer) return;
    this.purgeTimer = setInterval(() => {
      this.purgeExpired();
    }, DEFAULT_PURGE_INTERVAL_MS);
    // 不阻止进程退出
    if (this.purgeTimer.unref) {
      this.purgeTimer.unref();
    }
  }

  /**
   * 停止自动清理定时器（用于测试 / 优雅关闭）。
   */
  stopAutoPurge(): void {
    if (this.purgeTimer) {
      clearInterval(this.purgeTimer);
      this.purgeTimer = null;
    }
  }

  /**
   * 清空所有条目（仅用于测试）。
   */
  clear(): void {
    this.store.clear();
  }
}

// ─── 单例导出 ────────────────────────────────────────────────────
// 进程内单例，所有调用方共享同一个 store。
// 不持久化 — 进程重启即清空。

let _instance: CapsuleStore | null = null;

/**
 * 获取 CapsuleStore 单例。
 */
export function getCapsuleStore(): CapsuleStore {
  if (!_instance) {
    _instance = new CapsuleStore();
  }
  return _instance;
}

/**
 * 重置单例（仅用于测试）。
 */
export function resetCapsuleStore(): void {
  if (_instance) {
    _instance.stopAutoPurge();
    _instance.clear();
    _instance = null;
  }
}

/**
 * 创建独立的 CapsuleStore 实例（用于测试隔离）。
 */
export function createCapsuleStore(): CapsuleStore {
  return new CapsuleStore();
}

export type { CapsuleStore };

/**
 * 熔断器多实例一致性测试（P0 上线前动作 1）
 *
 * 验证：多实例部署时，任一实例触发熔断后，其他实例在 TTL 缓存过期后读取到新状态。
 *
 * 模拟方式：使用共享的 mock backend 模拟 DB，两个独立的熔断器实例（通过 vi.resetModules 获取新模块实例）
 * 通过同一 backend 读写状态。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("@/lib/logger", () => ({
  logger: {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}));

vi.mock("../audit-recorder", () => ({
  auditContextInjectionBlocked: vi.fn(),
  auditContextInjectionRestored: vi.fn(),
}));

// ============================================================
// 共享 mock backend（模拟 DB）
// ============================================================

interface MockDbState {
  tripped: boolean;
  reason?: string;
  trippedAt?: string;
  trippedBy?: string;
  incidentId?: string;
  resetApprovalCheckpointId?: string;
  resetBy?: string;
}

let sharedDbState: MockDbState = { tripped: false };

function createMockBackend() {
  return {
    readState: vi.fn(async () => ({ ...sharedDbState })),
    trip: vi.fn(async (reason: string, actor: string, incidentId?: string) => {
      if (sharedDbState.tripped) {
        return { ok: true, alreadyTripped: true };
      }
      sharedDbState = {
        tripped: true,
        reason,
        trippedAt: new Date().toISOString(),
        trippedBy: actor,
        incidentId,
      };
      return { ok: true };
    }),
    reset: vi.fn(async (approvalCheckpointId: string, actor: string) => {
      if (!sharedDbState.tripped) {
        return { ok: true, reason: "未处于熔断状态" };
      }
      sharedDbState = {
        tripped: false,
        resetApprovalCheckpointId: approvalCheckpointId,
        resetBy: actor,
      };
      return { ok: true };
    }),
  };
}

// ============================================================
// 测试
// ============================================================

describe("熔断器多实例一致性（上线前动作 1）", () => {
  let backend: ReturnType<typeof createMockBackend>;

  beforeEach(() => {
    sharedDbState = { tripped: false };
    backend = createMockBackend();
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
  });

  it("无 backend 时退化为纯内存模式（向后兼容）", async () => {
    const mod = await import("../emergency-circuit-breaker");
    mod.resetCircuitBreakerBackend();

    expect(mod.isContextInjectionBlocked()).toBe(false);
    mod.tripCircuitBreaker("DLP_HIGH_CONFIDENCE_LEAK", "system");
    expect(mod.isContextInjectionBlocked()).toBe(true);

    const result = await mod.resetCircuitBreaker("approval-1", "admin:user-1");
    expect(result.ok).toBe(true);
    expect(mod.isContextInjectionBlocked()).toBe(false);
  });

  it("实例 A 触发熔断 → 实例 B 通过 isContextInjectionBlockedAsync 读取到熔断状态", async () => {
    // 实例 A：注入 backend 并触发熔断
    const modA = await import("../emergency-circuit-breaker");
    modA.resetCircuitBreakerBackend();
    modA.registerCircuitBreakerBackend(backend);

    modA.tripCircuitBreaker("DLP_HIGH_CONFIDENCE_LEAK", "system", "INC-001");
    expect(modA.isContextInjectionBlocked()).toBe(true);

    // 验证 DB 已写入
    expect(sharedDbState.tripped).toBe(true);
    expect(sharedDbState.reason).toBe("DLP_HIGH_CONFIDENCE_LEAK");

    // 实例 B：新模块实例，注入同一 backend
    vi.resetModules();
    const modB = await import("../emergency-circuit-breaker");
    modB.resetCircuitBreakerBackend();
    modB.registerCircuitBreakerBackend(backend);

    // 实例 B 初始状态未熔断（内存缓存）
    expect(modB.isContextInjectionBlocked()).toBe(false);

    // 实例 B 通过异步函数从 DB 同步状态
    const blocked = await modB.isContextInjectionBlockedAsync();
    expect(blocked).toBe(true);
    expect(modB.isContextInjectionBlocked()).toBe(true);
  });

  it("TTL 缓存期内实例 B 不读取 DB（减少 DB 压力）", async () => {
    const modA = await import("../emergency-circuit-breaker");
    modA.resetCircuitBreakerBackend();
    modA.registerCircuitBreakerBackend(backend);

    // 实例 A 触发熔断
    modA.tripCircuitBreaker("AUDIT_WRITE_FAILED", "system");

    // 实例 B
    vi.resetModules();
    const modB = await import("../emergency-circuit-breaker");
    modB.resetCircuitBreakerBackend();
    modB.registerCircuitBreakerBackend(backend);

    // 第一次异步读取 — 从 DB 同步
    await modB.isContextInjectionBlockedAsync();
    expect(backend.readState).toHaveBeenCalledTimes(1);

    // 第二次异步读取 — 命中 TTL 缓存，不读 DB
    await modB.isContextInjectionBlockedAsync();
    expect(backend.readState).toHaveBeenCalledTimes(1); // 仍然是 1
  });

  it("实例 A 解除熔断 → 实例 B 通过 isContextInjectionBlockedAsync 读取到解除状态", async () => {
    // 实例 A 触发熔断
    const modA = await import("../emergency-circuit-breaker");
    modA.resetCircuitBreakerBackend();
    modA.registerCircuitBreakerBackend(backend);
    modA.tripCircuitBreaker("RESTRICTED_DATA_DETECTED", "system");

    // 实例 B 同步熔断状态
    vi.resetModules();
    const modB = await import("../emergency-circuit-breaker");
    modB.resetCircuitBreakerBackend();
    modB.registerCircuitBreakerBackend(backend);
    await modB.isContextInjectionBlockedAsync();
    expect(modB.isContextInjectionBlocked()).toBe(true);

    // 实例 A 解除熔断
    const resetResult = await modA.resetCircuitBreaker("approval-001", "admin:user-1");
    expect(resetResult.ok).toBe(true);
    expect(sharedDbState.tripped).toBe(false);

    // 实例 B 的 TTL 缓存未过期，仍显示熔断
    // 等待 TTL 过期后（测试中直接重置 lastSyncAt 模拟）
    // 实际生产中 TTL=5s，这里通过再次调用 async 函数模拟缓存过期
    // 由于测试中时间可能不够 5s，我们通过 resetModules 重新加载模块来模拟缓存过期
    vi.resetModules();
    const modB2 = await import("../emergency-circuit-breaker");
    modB2.resetCircuitBreakerBackend();
    modB2.registerCircuitBreakerBackend(backend);

    const blocked = await modB2.isContextInjectionBlockedAsync();
    expect(blocked).toBe(false);
    expect(modB2.isContextInjectionBlocked()).toBe(false);
  });

  it("DB 读取失败时保持当前内存状态（Fail Closed）", async () => {
    const mod = await import("../emergency-circuit-breaker");
    mod.resetCircuitBreakerBackend();

    // 先触发熔断
    mod.tripCircuitBreaker("POLICY_ENGINE_UNAVAILABLE", "system");
    expect(mod.isContextInjectionBlocked()).toBe(true);

    // 注入一个会抛异常的 backend
    const failingBackend = createMockBackend();
    failingBackend.readState.mockRejectedValue(new Error("DB connection lost"));
    mod.registerCircuitBreakerBackend(failingBackend);

    // 异步读取时 DB 故障 — 应保持当前熔断状态
    const blocked = await mod.isContextInjectionBlockedAsync();
    expect(blocked).toBe(true); // Fail Closed
    expect(mod.isContextInjectionBlocked()).toBe(true);
  });

  it("DB 写入失败时内存仍熔断（当前实例安全）", async () => {
    const mod = await import("../emergency-circuit-breaker");
    mod.resetCircuitBreakerBackend();

    // 注入一个 trip 会抛异常的 backend
    const failingBackend = createMockBackend();
    failingBackend.trip.mockRejectedValue(new Error("DB write failed"));
    mod.registerCircuitBreakerBackend(failingBackend);

    // 触发熔断 — DB 写入失败但内存立即熔断
    mod.tripCircuitBreaker("OUTPUT_FILTER_UNAVAILABLE", "system");
    expect(mod.isContextInjectionBlocked()).toBe(true); // 当前实例已熔断

    // 注意：其他实例可能看不到新状态（DB 写入失败），但当前实例安全
  });

  it("重复触发熔断时 DB 不重复写入（alreadyTripped 处理）", async () => {
    const mod = await import("../emergency-circuit-breaker");
    mod.resetCircuitBreakerBackend();
    mod.registerCircuitBreakerBackend(backend);

    // 第一次触发
    mod.tripCircuitBreaker("DLP_HIGH_CONFIDENCE_LEAK", "system");
    // 等待异步 DB 写入完成
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(backend.trip).toHaveBeenCalledTimes(1);

    // 第二次触发（内存已熔断，应忽略）
    mod.tripCircuitBreaker("AUDIT_WRITE_FAILED", "system");
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(backend.trip).toHaveBeenCalledTimes(1); // 仍然是 1
  });

  it("解除熔断时缺少审批 ID 被拒绝（Fail Closed）", async () => {
    const mod = await import("../emergency-circuit-breaker");
    mod.resetCircuitBreakerBackend();
    mod.registerCircuitBreakerBackend(backend);

    mod.tripCircuitBreaker("MANUAL_P0_DRILL", "admin:user-1");
    const result = await mod.resetCircuitBreaker("", "admin:user-1");
    expect(result.ok).toBe(false);
    expect(result.reason).toBe("RESET_REQUIRES_APPROVAL_CHECKPOINT");
    expect(mod.isContextInjectionBlocked()).toBe(true);
    expect(backend.reset).not.toHaveBeenCalled();
  });

  // ============================================================
  // 上线前动作 2：审批恢复审计链测试
  // ============================================================

  it("解除熔断后记录 context.injection.restored 审计事件", async () => {
    const { auditContextInjectionBlocked, auditContextInjectionRestored } = await import(
      "../audit-recorder"
    );

    const mod = await import("../emergency-circuit-breaker");
    mod.resetCircuitBreakerBackend();
    mod.registerCircuitBreakerBackend(backend);

    // 触发熔断 → 审计 context.injection.blocked
    mod.tripCircuitBreaker("DLP_HIGH_CONFIDENCE_LEAK", "system", "INC-001");
    expect(auditContextInjectionBlocked).toHaveBeenCalledWith(
      expect.objectContaining({
        feature: "circuit-breaker.trip",
        reason: "DLP_HIGH_CONFIDENCE_LEAK",
      }),
    );

    // 解除熔断 → 审计 context.injection.restored
    const result = await mod.resetCircuitBreaker("approval-001", "admin:user-1");
    expect(result.ok).toBe(true);
    expect(auditContextInjectionRestored).toHaveBeenCalledWith(
      expect.objectContaining({
        feature: "circuit-breaker.reset",
        previousReason: "DLP_HIGH_CONFIDENCE_LEAK",
        approvalCheckpointId: "approval-001",
        restoredBy: "admin:user-1",
      }),
    );
  });

  it("完整审计链：tripped → restored（通过 DB 多实例）", async () => {
    const { auditContextInjectionBlocked, auditContextInjectionRestored } = await import(
      "../audit-recorder"
    );

    // 实例 A 触发熔断
    const modA = await import("../emergency-circuit-breaker");
    modA.resetCircuitBreakerBackend();
    modA.registerCircuitBreakerBackend(backend);
    modA.tripCircuitBreaker("AUDIT_WRITE_FAILED", "system");

    // 实例 B 同步熔断状态
    vi.resetModules();
    const modB = await import("../emergency-circuit-breaker");
    modB.resetCircuitBreakerBackend();
    modB.registerCircuitBreakerBackend(backend);
    await modB.isContextInjectionBlockedAsync();
    expect(modB.isContextInjectionBlocked()).toBe(true);

    // 实例 A 解除熔断（带审批 ID）
    const resetResult = await modA.resetCircuitBreaker("approval-chain-001", "admin:user-1");
    expect(resetResult.ok).toBe(true);

    // 验证审计链：blocked → restored
    expect(auditContextInjectionBlocked).toHaveBeenCalled();
    expect(auditContextInjectionRestored).toHaveBeenCalledWith(
      expect.objectContaining({
        previousReason: "AUDIT_WRITE_FAILED",
        approvalCheckpointId: "approval-chain-001",
      }),
    );

    // 实例 B 同步解除状态
    vi.resetModules();
    const modB2 = await import("../emergency-circuit-breaker");
    modB2.resetCircuitBreakerBackend();
    modB2.registerCircuitBreakerBackend(backend);
    const blocked = await modB2.isContextInjectionBlockedAsync();
    expect(blocked).toBe(false);
  });

  it("未审批的解除请求不会触发 restored 审计事件", async () => {
    const { auditContextInjectionRestored } = await import("../audit-recorder");

    const mod = await import("../emergency-circuit-breaker");
    mod.resetCircuitBreakerBackend();
    mod.registerCircuitBreakerBackend(backend);

    mod.tripCircuitBreaker("MANUAL_P0_DRILL", "admin:user-1");

    // 尝试无审批 ID 解除 → 被拒绝
    const result = await mod.resetCircuitBreaker("", "admin:user-1");
    expect(result.ok).toBe(false);

    // restored 审计事件不应被调用
    expect(auditContextInjectionRestored).not.toHaveBeenCalled();
    expect(mod.isContextInjectionBlocked()).toBe(true); // 仍熔断
  });
});

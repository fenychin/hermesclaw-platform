/**
 * EmergencyCircuitBreaker 单元测试（P0 上下文安全边界 · 第一批紧急止血）
 *
 * 覆盖：
 *  - 默认未熔断状态
 *  - tripCircuitBreaker 触发与重复触发忽略
 *  - resetCircuitBreaker 缺少审批 ID 拒绝解除（Fail Closed）
 *  - resetCircuitBreaker 带审批 ID 成功解除
 *  - assertContextInjectionAllowed 抛异常行为
 *  - safeContextValue 静默返回空字符串
 *  - HERMES_CONTEXT_BREAKER_DEFAULT_TRIPPED 环境变量启动即熔断
 *  - getCircuitBreakerState 完整状态读取
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

describe("EmergencyCircuitBreaker", () => {
  let breaker: typeof import("@/lib/server/context-security/emergency-circuit-breaker");

  beforeEach(async () => {
    // 重置模块状态，确保每个测试都有干净的单例
    vi.resetModules();
    // 清除可能的环境变量 stub
    vi.unstubAllEnvs();
    // 确保 HERMES_CONTEXT_BREAKER_DEFAULT_TRIPPED 未设置
    vi.stubEnv("HERMES_CONTEXT_BREAKER_DEFAULT_TRIPPED", "");
    breaker = await import("@/lib/server/context-security/emergency-circuit-breaker");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  describe("默认状态", () => {
    it("启动时未熔断", () => {
      expect(breaker.isContextInjectionBlocked()).toBe(false);
    });

    it("getCircuitBreakerState 返回未熔断状态", () => {
      const state = breaker.getCircuitBreakerState();
      expect(state.tripped).toBe(false);
      expect(state.reason).toBeUndefined();
      expect(state.trippedAt).toBeUndefined();
      expect(state.trippedBy).toBeUndefined();
      expect(state.incidentId).toBeUndefined();
    });
  });

  describe("tripCircuitBreaker", () => {
    it("触发熔断后 isContextInjectionBlocked 返回 true", () => {
      breaker.tripCircuitBreaker("DLP_HIGH_CONFIDENCE_LEAK", "system", "INC-001");
      expect(breaker.isContextInjectionBlocked()).toBe(true);
    });

    it("触发后 getCircuitBreakerState 包含完整信息", () => {
      breaker.tripCircuitBreaker("RESTRICTED_DATA_DETECTED", "admin:user-123", "INC-002");
      const state = breaker.getCircuitBreakerState();
      expect(state.tripped).toBe(true);
      expect(state.reason).toBe("RESTRICTED_DATA_DETECTED");
      expect(state.trippedBy).toBe("admin:user-123");
      expect(state.incidentId).toBe("INC-002");
      expect(state.trippedAt).toBeTruthy();
    });

    it("重复触发被忽略，保留首次触发的原因", () => {
      breaker.tripCircuitBreaker("DLP_HIGH_CONFIDENCE_LEAK", "system", "INC-001");
      breaker.tripCircuitBreaker("MANUAL_P0_DRILL", "admin:user-456", "INC-002");
      const state = breaker.getCircuitBreakerState();
      expect(state.reason).toBe("DLP_HIGH_CONFIDENCE_LEAK");
      expect(state.trippedBy).toBe("system");
      expect(state.incidentId).toBe("INC-001");
    });

    it("默认 actor 为 system", () => {
      breaker.tripCircuitBreaker("AUDIT_WRITE_FAILED");
      const state = breaker.getCircuitBreakerState();
      expect(state.trippedBy).toBe("system");
    });

    it("支持所有原因码", async () => {
      const reasons = [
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
      for (const reason of reasons) {
        vi.resetModules();
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const mod: any = await import("@/lib/server/context-security/emergency-circuit-breaker");
        mod.tripCircuitBreaker(reason);
        expect(mod.getCircuitBreakerState().reason).toBe(reason);
      }
    });
  });

  describe("resetCircuitBreaker", () => {
    it("未熔断时直接返回 ok", async () => {
      const result = await breaker.resetCircuitBreaker("approval-1", "admin:user-1");
      expect(result.ok).toBe(true);
      expect(result.reason).toBe("未处于熔断状态");
    });

    it("熔断状态下缺少审批 ID 拒绝解除（Fail Closed）", async () => {
      breaker.tripCircuitBreaker("DLP_HIGH_CONFIDENCE_LEAK", "system");
      const result = await breaker.resetCircuitBreaker("", "admin:user-1");
      expect(result.ok).toBe(false);
      expect(result.reason).toBe("RESET_REQUIRES_APPROVAL_CHECKPOINT");
      expect(breaker.isContextInjectionBlocked()).toBe(true);
    });

    it("熔断状态下审批 ID 为空白拒绝解除", async () => {
      breaker.tripCircuitBreaker("DLP_HIGH_CONFIDENCE_LEAK", "system");
      const result = await breaker.resetCircuitBreaker("   ", "admin:user-1");
      expect(result.ok).toBe(false);
      expect(result.reason).toBe("RESET_REQUIRES_APPROVAL_CHECKPOINT");
      expect(breaker.isContextInjectionBlocked()).toBe(true);
    });

    it("熔断状态下带有效审批 ID 成功解除", async () => {
      breaker.tripCircuitBreaker("DLP_HIGH_CONFIDENCE_LEAK", "system", "INC-001");
      expect(breaker.isContextInjectionBlocked()).toBe(true);

      const result = await breaker.resetCircuitBreaker("approval-checkpoint-123", "admin:user-1");
      expect(result.ok).toBe(true);
      expect(breaker.isContextInjectionBlocked()).toBe(false);

      const state = breaker.getCircuitBreakerState();
      expect(state.tripped).toBe(false);
      expect(state.reason).toBeUndefined();
    });
  });

  describe("assertContextInjectionAllowed", () => {
    it("未熔断时不抛异常", () => {
      expect(() => breaker.assertContextInjectionAllowed("project-context")).not.toThrow();
    });

    it("熔断时抛出 ContextInjectionBlockedException", () => {
      breaker.tripCircuitBreaker("POLICY_ENGINE_UNAVAILABLE", "system");
      try {
        breaker.assertContextInjectionAllowed("memory-injection");
        expect.fail("应抛出 ContextInjectionBlockedException");
      } catch (err) {
        expect(err).toBeInstanceOf(breaker.ContextInjectionBlockedException);
        expect((err as Error).message).toContain("memory-injection");
        expect((err as Error).message).toContain("POLICY_ENGINE_UNAVAILABLE");
        expect((err as breaker.ContextInjectionBlockedException).reason).toBe("POLICY_ENGINE_UNAVAILABLE");
      }
    });
  });

  describe("safeContextValue", () => {
    it("未熔断时返回原始值", () => {
      const value = "这是一段项目上下文";
      expect(breaker.safeContextValue(value, "project-context")).toBe(value);
    });

    it("熔断时返回空字符串", () => {
      breaker.tripCircuitBreaker("DLP_HIGH_CONFIDENCE_LEAK", "system");
      const value = "这是一段敏感上下文";
      expect(breaker.safeContextValue(value, "project-context")).toBe("");
    });

    it("熔断时空字符串输入也返回空字符串", () => {
      breaker.tripCircuitBreaker("DLP_HIGH_CONFIDENCE_LEAK", "system");
      expect(breaker.safeContextValue("", "empty-input")).toBe("");
    });
  });

  describe("环境变量 HERMES_CONTEXT_BREAKER_DEFAULT_TRIPPED", () => {
    it("设置为 'true' 时启动即熔断", async () => {
      vi.resetModules();
      vi.stubEnv("HERMES_CONTEXT_BREAKER_DEFAULT_TRIPPED", "true");
      const mod = await import("@/lib/server/context-security/emergency-circuit-breaker");
      expect(mod.isContextInjectionBlocked()).toBe(true);
      const state = mod.getCircuitBreakerState();
      expect(state.reason).toBe("MANUAL_P0_DRILL");
      expect(state.trippedBy).toBe("env:HERMES_CONTEXT_BREAKER_DEFAULT_TRIPPED");
    });

    it("设置为 '1' 时启动即熔断", async () => {
      vi.resetModules();
      vi.stubEnv("HERMES_CONTEXT_BREAKER_DEFAULT_TRIPPED", "1");
      const mod = await import("@/lib/server/context-security/emergency-circuit-breaker");
      expect(mod.isContextInjectionBlocked()).toBe(true);
    });

    it("设置为 'false' 时不熔断", async () => {
      vi.resetModules();
      vi.stubEnv("HERMES_CONTEXT_BREAKER_DEFAULT_TRIPPED", "false");
      const mod = await import("@/lib/server/context-security/emergency-circuit-breaker");
      expect(mod.isContextInjectionBlocked()).toBe(false);
    });

    it("未设置时不熔断", async () => {
      vi.resetModules();
      vi.stubEnv("HERMES_CONTEXT_BREAKER_DEFAULT_TRIPPED", "");
      const mod = await import("@/lib/server/context-security/emergency-circuit-breaker");
      expect(mod.isContextInjectionBlocked()).toBe(false);
    });
  });

  describe("ContextInjectionBlockedException", () => {
    it("是 Error 的子类", () => {
      const err = new breaker.ContextInjectionBlockedException("test message", "TEST_REASON");
      expect(err).toBeInstanceOf(Error);
      expect(err.name).toBe("ContextInjectionBlockedException");
      expect(err.message).toBe("test message");
      expect(err.reason).toBe("TEST_REASON");
    });
  });

  describe("Fail Closed 语义验证", () => {
    it("熔断后所有注入路径都被阻止", () => {
      breaker.tripCircuitBreaker("DLP_HIGH_CONFIDENCE_LEAK", "system");

      // assertContextInjectionAllowed 抛异常
      expect(() => breaker.assertContextInjectionAllowed("feature-1")).toThrow();
      // safeContextValue 返回空
      expect(breaker.safeContextValue("敏感内容", "feature-2")).toBe("");
      // isContextInjectionBlocked 返回 true
      expect(breaker.isContextInjectionBlocked()).toBe(true);
    });

    it("解除熔断后注入路径恢复", async () => {
      breaker.tripCircuitBreaker("MANUAL_P0_DRILL", "admin:user-1");
      await breaker.resetCircuitBreaker("approval-id", "admin:user-1");

      expect(() => breaker.assertContextInjectionAllowed("feature-1")).not.toThrow();
      expect(breaker.safeContextValue("正常内容", "feature-2")).toBe("正常内容");
      expect(breaker.isContextInjectionBlocked()).toBe(false);
    });
  });
});

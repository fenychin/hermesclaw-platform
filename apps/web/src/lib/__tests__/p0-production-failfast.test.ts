/**
 * P0-001/002/003/005 生产环境 fail-fast 负向测试
 *
 * 验证以下生产配置场景下应用启动必须失败：
 * - DEV_BYPASS_AUTH=true
 * - HERMES_USE_MOCK=true / OPENCLAW_USE_MOCK=true
 * - 缺失 DATABASE_URL
 * - 缺失/弱 AUTH_SECRET
 * - seed 缺失 ADMIN_PASSWORD
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { verifyRequiredEnv } from "@/lib/env";
import { resolveAuthSecret } from "@/lib/auth-secret";

describe("P0 生产环境 fail-fast 负向测试", () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    // 提供合法基础值
    process.env.ANTHROPIC_API_KEY = "sk-ant-test";
    process.env.DEEPSEEK_API_KEY = "sk-ds-test";
    process.env.DATABASE_URL = "postgresql://test";
    process.env.NODE_ENV = "production";
    process.env.AUTH_SECRET = "a".repeat(32);
    process.env.GOOGLE_CLIENT_ID = "g-id";
    process.env.GOOGLE_CLIENT_SECRET = "g-secret";
    process.env.TURNSTILE_SECRET_KEY = "ts-secret";
    delete process.env.DEV_BYPASS_AUTH;
    delete process.env.HERMES_USE_MOCK;
    delete process.env.OPENCLAW_USE_MOCK;
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  // ── P0-001: DEV_BYPASS_AUTH ──────────────────────────────────────

  it("P0-001: production + DEV_BYPASS_AUTH=true → verifyRequiredEnv 返回错误", () => {
    process.env.DEV_BYPASS_AUTH = "true";
    const errors = verifyRequiredEnv();
    expect(errors).toContain("DEV_BYPASS_AUTH must not be enabled in production");
  });

  it("P0-001: production + DEV_BYPASS_AUTH 未设置 → 无错误", () => {
    const errors = verifyRequiredEnv();
    expect(errors).not.toContain("DEV_BYPASS_AUTH must not be enabled in production");
  });

  it("P0-001: development + DEV_BYPASS_AUTH=true → 无错误（开发允许）", () => {
    process.env.NODE_ENV = "development";
    process.env.DEV_BYPASS_AUTH = "true";
    const errors = verifyRequiredEnv();
    expect(errors).not.toContain("DEV_BYPASS_AUTH must not be enabled in production");
  });

  // ── P0-002: Hermes/OpenClaw Mock ─────────────────────────────────

  it("P0-002: production + HERMES_USE_MOCK=true → 返回错误", () => {
    process.env.HERMES_USE_MOCK = "true";
    const errors = verifyRequiredEnv();
    expect(errors).toContain("HERMES_USE_MOCK must not be enabled in production");
  });

  it("P0-002: production + OPENCLAW_USE_MOCK=true → 返回错误", () => {
    process.env.OPENCLAW_USE_MOCK = "true";
    const errors = verifyRequiredEnv();
    expect(errors).toContain("OPENCLAW_USE_MOCK must not be enabled in production");
  });

  it("P0-002: production + Mock 均未设置 → 无错误", () => {
    const errors = verifyRequiredEnv();
    expect(errors).not.toContain("HERMES_USE_MOCK must not be enabled in production");
    expect(errors).not.toContain("OPENCLAW_USE_MOCK must not be enabled in production");
  });

  // ── P0-003: DATABASE_URL ─────────────────────────────────────────

  it("P0-003: production + 缺失 DATABASE_URL → 返回错误", () => {
    delete process.env.DATABASE_URL;
    const errors = verifyRequiredEnv();
    expect(errors).toContain("DATABASE_URL is required");
  });

  it("P0-003: production + DATABASE_URL 为空 → 返回错误", () => {
    process.env.DATABASE_URL = "";
    const errors = verifyRequiredEnv();
    expect(errors).toContain("DATABASE_URL is required");
  });

  // ── P0-005: AUTH_SECRET ──────────────────────────────────────────

  it("P0-005: production + 缺失 AUTH_SECRET → verifyRequiredEnv 返回错误", () => {
    delete process.env.AUTH_SECRET;
    const errors = verifyRequiredEnv();
    expect(errors).toContain("AUTH_SECRET is required");
  });

  it("P0-005: production + 缺失 AUTH_SECRET → resolveAuthSecret 抛错", () => {
    delete process.env.AUTH_SECRET;
    expect(() => resolveAuthSecret()).toThrow("AUTH_SECRET is required in production");
  });

  it("P0-005: production + AUTH_SECRET < 32 字符 → verifyRequiredEnv 返回强度错误", () => {
    process.env.AUTH_SECRET = "short-secret";
    const errors = verifyRequiredEnv();
    expect(errors.some((e) => e.includes("AUTH_SECRET must be at least 32 characters"))).toBe(true);
  });

  it("P0-005: production + AUTH_SECRET < 32 字符 → resolveAuthSecret 抛错", () => {
    process.env.AUTH_SECRET = "short-secret";
    expect(() => resolveAuthSecret()).toThrow(/at least 32 characters/);
  });

  it("P0-005: production + AUTH_SECRET >= 32 字符 → 无错误", () => {
    process.env.AUTH_SECRET = "a".repeat(32);
    const errors = verifyRequiredEnv();
    expect(errors.some((e) => e.includes("AUTH_SECRET"))).toBe(false);
  });

  it("P0-005: development + 缺失 AUTH_SECRET → resolveAuthSecret 返回临时随机密钥（非硬编码 fallback）", () => {
    process.env.NODE_ENV = "development";
    delete process.env.AUTH_SECRET;
    const secret = resolveAuthSecret();
    expect(typeof secret).toBe("string");
    expect(secret.length).toBeGreaterThanOrEqual(32);
    expect(secret).not.toBe("hermesclaw-dev-secret-do-not-use-in-production");
  });

  // ── 综合场景：instrumentation.ts register() 行为模拟 ──────────────

  it("综合: production 全部安全开关为 true → verifyRequiredEnv 返回所有错误", () => {
    process.env.DEV_BYPASS_AUTH = "true";
    process.env.HERMES_USE_MOCK = "true";
    process.env.OPENCLAW_USE_MOCK = "true";
    process.env.AUTH_SECRET = "short";
    delete process.env.DATABASE_URL;
    const errors = verifyRequiredEnv();
    expect(errors.length).toBeGreaterThanOrEqual(5);
    expect(errors).toContain("DEV_BYPASS_AUTH must not be enabled in production");
    expect(errors).toContain("HERMES_USE_MOCK must not be enabled in production");
    expect(errors).toContain("OPENCLAW_USE_MOCK must not be enabled in production");
    expect(errors).toContain("DATABASE_URL is required");
    expect(errors.some((e) => e.includes("AUTH_SECRET must be at least 32 characters"))).toBe(true);
  });

  it("综合: production 全部 P0 配置合法 → 无 P0 关键错误", () => {
    const errors = verifyRequiredEnv();
    // 验证无 P0 关键安全错误（其他非 P0 必需变量缺失不在此测试范围）
    const p0Errors = errors.filter((e) =>
      e.includes("DEV_BYPASS_AUTH") ||
      e.includes("HERMES_USE_MOCK") ||
      e.includes("OPENCLAW_USE_MOCK") ||
      e.includes("DATABASE_URL") ||
      e.includes("AUTH_SECRET")
    );
    expect(p0Errors).toEqual([]);
  });
});

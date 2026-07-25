import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { verifyRequiredEnv } from "@/lib/env";

describe("verifyRequiredEnv", () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    // 提供基础合法值，避免缺失必需变量干扰当前测试点
    process.env.ANTHROPIC_API_KEY = "sk-ant-test";
    process.env.DEEPSEEK_API_KEY = "sk-ds-test";
    process.env.DATABASE_URL = "postgresql://test";
    process.env.NODE_ENV = "production";
    process.env.AUTH_SECRET = "secret";
    process.env.GOOGLE_CLIENT_ID = "g-id";
    process.env.GOOGLE_CLIENT_SECRET = "g-secret";
    process.env.TURNSTILE_SECRET_KEY = "ts-secret";
    delete process.env.DEV_BYPASS_AUTH;
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it("生产环境 DEV_BYPASS_AUTH=true 应返回安全错误", () => {
    process.env.DEV_BYPASS_AUTH = "true";
    const errors = verifyRequiredEnv();
    expect(errors).toContain("DEV_BYPASS_AUTH must not be enabled in production");
  });

  it("生产环境 DEV_BYPASS_AUTH 未设置时应通过", () => {
    delete process.env.DEV_BYPASS_AUTH;
    const errors = verifyRequiredEnv();
    expect(errors).not.toContain("DEV_BYPASS_AUTH must not be enabled in production");
  });

  it("开发环境 DEV_BYPASS_AUTH=true 不应视为错误", () => {
    process.env.NODE_ENV = "development";
    process.env.DEV_BYPASS_AUTH = "true";
    const errors = verifyRequiredEnv();
    expect(errors).not.toContain("DEV_BYPASS_AUTH must not be enabled in production");
  });

  it("生产环境 HERMES_USE_MOCK=true 应返回安全错误", () => {
    process.env.HERMES_USE_MOCK = "true";
    const errors = verifyRequiredEnv();
    expect(errors).toContain("HERMES_USE_MOCK must not be enabled in production");
  });

  it("生产环境 OPENCLAW_USE_MOCK=true 应返回安全错误", () => {
    process.env.OPENCLAW_USE_MOCK = "true";
    const errors = verifyRequiredEnv();
    expect(errors).toContain("OPENCLAW_USE_MOCK must not be enabled in production");
  });

  it("开发环境 Mock 开关启用不应视为错误", () => {
    process.env.NODE_ENV = "development";
    process.env.HERMES_USE_MOCK = "true";
    process.env.OPENCLAW_USE_MOCK = "true";
    const errors = verifyRequiredEnv();
    expect(errors).not.toContain("HERMES_USE_MOCK must not be enabled in production");
    expect(errors).not.toContain("OPENCLAW_USE_MOCK must not be enabled in production");
  });

  it("生产环境缺少 AUTH_SECRET 应报告错误", () => {
    delete process.env.AUTH_SECRET;
    const errors = verifyRequiredEnv();
    expect(errors).toContain("AUTH_SECRET is required");
  });

  it("P0-005: 生产环境 AUTH_SECRET 少于 32 字符应报告强度错误", () => {
    process.env.AUTH_SECRET = "short";
    const errors = verifyRequiredEnv();
    expect(errors.some((e) => e.includes("AUTH_SECRET must be at least 32 characters"))).toBe(true);
  });

  it("P0-005: 生产环境 AUTH_SECRET >= 32 字符不应报告强度错误", () => {
    process.env.AUTH_SECRET = "a".repeat(32);
    const errors = verifyRequiredEnv();
    expect(errors.some((e) => e.includes("AUTH_SECRET must be at least 32 characters"))).toBe(false);
  });

  it("生产环境缺少 DATABASE_URL 应报告错误", () => {
    delete process.env.DATABASE_URL;
    const errors = verifyRequiredEnv();
    expect(errors).toContain("DATABASE_URL is required");
  });

  it("生产环境 DISABLE_TURNSTILE=true 应返回安全错误", () => {
    process.env.DISABLE_TURNSTILE = "true";
    const errors = verifyRequiredEnv();
    expect(errors).toContain("DISABLE_TURNSTILE must not be enabled in production");
  });

  it("开发环境 DISABLE_TURNSTILE=true 不应视为错误", () => {
    process.env.NODE_ENV = "development";
    process.env.DISABLE_TURNSTILE = "true";
    const errors = verifyRequiredEnv();
    expect(errors).not.toContain("DISABLE_TURNSTILE must not be enabled in production");
  });
});

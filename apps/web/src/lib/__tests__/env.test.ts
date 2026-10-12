import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import os from "node:os";
import path from "node:path";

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

  // ===== FIND-05（2026-09-07）：布尔开关严格语义校验 =====

  it("FIND-05: 布尔开关设为 \"1\" 应报告严格语义错误", () => {
    process.env.HTML_PROMPT_ALWAYS_ON = "1";
    const errors = verifyRequiredEnv();
    expect(
      errors.some((e) => e.includes('HTML_PROMPT_ALWAYS_ON must be "true" or "false"')),
    ).toBe(true);
  });

  it("FIND-05: 布尔开关设为 \"yes\"（大小写变体）应报告错误", () => {
    process.env.SMTP_TLS = "yes";
    process.env.VENDORED_SKILL_SYNC_ENABLED = "True";
    const errors = verifyRequiredEnv();
    expect(errors.some((e) => e.includes('SMTP_TLS must be "true" or "false"'))).toBe(true);
    expect(
      errors.some((e) => e.includes('VENDORED_SKILL_SYNC_ENABLED must be "true" or "false"')),
    ).toBe(true);
  });

  it("FIND-05: 全部 5 个布尔开关逐个设置非法值均应报告错误", () => {
    const flags = [
      "HTML_PROMPT_ALWAYS_ON",
      "VENDORED_SKILL_SYNC_ENABLED",
      "SMTP_TLS",
      "SMTP_SSL",
      "SMTP_ALLOW_INSECURE_TLS",
    ];
    for (const flag of flags) {
      process.env[flag] = "on"; // 非法值
      const errors = verifyRequiredEnv();
      expect(
        errors.some((e) => e.includes(`${flag} must be "true" or "false"`)),
        `${flag} = "on" 应被拒绝`,
      ).toBe(true);
      delete process.env[flag];
    }
  });

  it("FIND-05: 布尔开关合法值 true/false 及未设置均不应报错", () => {
    process.env.HTML_PROMPT_ALWAYS_ON = "true";
    process.env.SMTP_TLS = "false";
    // SMTP_SSL / SMTP_ALLOW_INSECURE_TLS / VENDORED_SKILL_SYNC_ENABLED 保持未设置
    const errors = verifyRequiredEnv();
    expect(errors.some((e) => e.includes('must be "true" or "false"'))).toBe(false);
  });

  // ===== FIND-05（2026-09-07）：SKILLS_ROOT 存在性校验 =====

  it("FIND-05: SKILLS_ROOT 指向不存在的路径应报告不可访问错误", () => {
    process.env.SKILLS_ROOT = path.join(os.tmpdir(), "hermesclaw-env-test-not-exist-xyz");
    const errors = verifyRequiredEnv();
    expect(errors.some((e) => e.includes("SKILLS_ROOT is set but not accessible"))).toBe(true);
  });

  it("FIND-05: SKILLS_ROOT 指向文件而非目录应报告错误", () => {
    // process.execPath 为 node 可执行文件本身，保证存在且是文件
    process.env.SKILLS_ROOT = process.execPath;
    const errors = verifyRequiredEnv();
    expect(errors.some((e) => e.includes("SKILLS_ROOT is set but is not a directory"))).toBe(true);
  });

  it("FIND-05: SKILLS_ROOT 指向真实目录不应报错", () => {
    process.env.SKILLS_ROOT = os.tmpdir();
    const errors = verifyRequiredEnv();
    expect(errors.some((e) => e.includes("SKILLS_ROOT"))).toBe(false);
  });

  it("FIND-05: SKILLS_ROOT 未设置或空白字符串不应报错", () => {
    delete process.env.SKILLS_ROOT;
    const errors = verifyRequiredEnv();
    expect(errors.some((e) => e.includes("SKILLS_ROOT"))).toBe(false);

    process.env.SKILLS_ROOT = "   ";
    const errors2 = verifyRequiredEnv();
    expect(errors2.some((e) => e.includes("SKILLS_ROOT"))).toBe(false);
  });
});

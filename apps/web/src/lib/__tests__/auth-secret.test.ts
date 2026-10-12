import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { resolveAuthSecret } from "@/lib/auth-secret";

describe("resolveAuthSecret", () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    delete process.env.AUTH_SECRET;
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it("生产环境缺失 AUTH_SECRET 时应抛错", () => {
    process.env.NODE_ENV = "production";
    expect(() => resolveAuthSecret()).toThrow("AUTH_SECRET is required in production");
  });

  it("生产环境 AUTH_SECRET 少于 32 字符时应抛错", () => {
    process.env.NODE_ENV = "production";
    process.env.AUTH_SECRET = "short-secret";
    expect(() => resolveAuthSecret()).toThrow(/at least 32 characters/);
  });

  it("生产环境 AUTH_SECRET >= 32 字符时应返回该值", () => {
    process.env.NODE_ENV = "production";
    process.env.AUTH_SECRET = "a".repeat(32);
    expect(resolveAuthSecret()).toBe("a".repeat(32));
  });

  it("非生产环境缺失 AUTH_SECRET 时应返回临时随机密钥（P0 安全边界：硬编码 fallback 已移除）", () => {
    process.env.NODE_ENV = "development";
    const secret = resolveAuthSecret();
    // P0 安全边界：不再使用硬编码 dev fallback，改为生成临时随机密钥
    expect(typeof secret).toBe("string");
    expect(secret.length).toBeGreaterThanOrEqual(32);
    expect(secret).not.toBe("hermesclaw-dev-secret-do-not-use-in-production");
  });

  it("非生产环境短 AUTH_SECRET 不应抛错（仅生产校验强度）", () => {
    process.env.NODE_ENV = "development";
    process.env.AUTH_SECRET = "short";
    expect(resolveAuthSecret()).toBe("short");
  });
});

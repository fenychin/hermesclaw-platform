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

  it("生产环境已设置 AUTH_SECRET 时应返回该值", () => {
    process.env.NODE_ENV = "production";
    process.env.AUTH_SECRET = "prod-secret";
    expect(resolveAuthSecret()).toBe("prod-secret");
  });

  it("非生产环境缺失 AUTH_SECRET 时应返回开发 fallback", () => {
    process.env.NODE_ENV = "development";
    expect(resolveAuthSecret()).toBe("hermesclaw-dev-secret-do-not-use-in-production");
  });
});

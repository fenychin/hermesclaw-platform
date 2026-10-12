import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

describe("ADAPTER_CONFIG useMock", () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    vi.resetModules();
    delete process.env.HERMES_USE_MOCK;
    delete process.env.OPENCLAW_USE_MOCK;
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  async function loadConfig(): Promise<typeof import("../adapter-config").ADAPTER_CONFIG> {
    const mod = await import("../adapter-config");
    return mod.ADAPTER_CONFIG;
  }

  it("生产环境 HERMES_USE_MOCK=true 不应启用 Mock", async () => {
    process.env.NODE_ENV = "production";
    process.env.HERMES_USE_MOCK = "true";
    const config = await loadConfig();
    expect(config.hermes.useMock).toBe(false);
    expect(config.openclaw.useMock).toBe(false);
  });

  it("开发环境默认不启用 Mock（P0-002：需显式 HERMES_USE_MOCK=true）", async () => {
    process.env.NODE_ENV = "development";
    delete process.env.HERMES_USE_MOCK;
    delete process.env.OPENCLAW_USE_MOCK;
    const config = await loadConfig();
    // P0-002: 非生产环境默认 false，需显式设置 'true' 才启用
    expect(config.hermes.useMock).toBe(false);
    expect(config.openclaw.useMock).toBe(false);
  });

  it("开发环境显式关闭 Mock 应生效", async () => {
    process.env.NODE_ENV = "development";
    process.env.HERMES_USE_MOCK = "false";
    process.env.OPENCLAW_USE_MOCK = "false";
    const config = await loadConfig();
    expect(config.hermes.useMock).toBe(false);
    expect(config.openclaw.useMock).toBe(false);
  });

  it("测试环境显式开启 Mock 应生效", async () => {
    process.env.NODE_ENV = "test";
    process.env.HERMES_USE_MOCK = "true";
    process.env.OPENCLAW_USE_MOCK = "true";
    const config = await loadConfig();
    expect(config.hermes.useMock).toBe(true);
    expect(config.openclaw.useMock).toBe(true);
  });
});

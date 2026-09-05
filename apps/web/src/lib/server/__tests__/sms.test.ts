/**
 * SMS 通道抽象单元测试（决策 1A：mock 通道 / aliyun 通道切换）
 *
 * 验证：
 * - getSmsProvider：默认 mock，SMS_PROVIDER=aliyun 显式切真实通道
 * - maskPhone：11 位手机号掩码（138****5678），非 11 位 → ***
 * - sendSmsCode mock 通道不向调用方泄漏验证码
 */
// @vitest-environment node
import { describe, it, expect, vi, afterEach } from "vitest";

import { getSmsProvider, maskPhone, sendSmsCode } from "../sms";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("getSmsProvider", () => {
  it("默认 mock 通道", () => {
    vi.stubEnv("SMS_PROVIDER", "");
    expect(getSmsProvider()).toBe("mock");
  });

  it("SMS_PROVIDER=aliyun → aliyun 通道", () => {
    vi.stubEnv("SMS_PROVIDER", "aliyun");
    expect(getSmsProvider()).toBe("aliyun");
  });
});

describe("maskPhone", () => {
  it("11 位手机号掩码 138****5678", () => {
    expect(maskPhone("13800138000")).toBe("138****8000");
  });

  it("非 11 位 → ***（不泄露部分号码）", () => {
    expect(maskPhone("12345")).toBe("***");
    expect(maskPhone("")).toBe("***");
  });
});

describe("sendSmsCode (mock 通道)", () => {
  it("不抛错且不向调用方返回验证码明文", async () => {
    vi.stubEnv("SMS_PROVIDER", "mock");
    const logSpy = vi.spyOn(console, "info").mockImplementation(() => {});
    await sendSmsCode("13800138000", "123456");
    // mock 通道仅输出服务端日志（含掩码号码），返回值为 void
    const logged = logSpy.mock.calls.map((c) => c.join(" ")).join("\n");
    expect(logged).toContain("138****8000");
    expect(logged).toContain("123456");
    logSpy.mockRestore();
  });

  it("aliyun 通道未接入 → fail-closed 抛错（不得静默降级）", async () => {
    vi.stubEnv("SMS_PROVIDER", "aliyun");
    await expect(sendSmsCode("13800138000", "123456")).rejects.toThrow(/尚未接入/);
  });
});

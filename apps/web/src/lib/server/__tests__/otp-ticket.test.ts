/**
 * OTP 一次性登录票据单元测试
 *
 * 验证：
 * - 合法票据通过（HMAC 签名 + 有效期 + userId 绑定）
 * - 篡改 userId / 过期时间 / 签名 → 拒绝（防伪造）
 * - 过期票据 → 拒绝
 * - 错误格式 / 空串 → 拒绝
 * - 不同 userId 校验 → 拒绝（票据绑定账户，不可跨账户复用）
 */
// @vitest-environment node
import { describe, it, expect, vi, afterEach } from "vitest";

import { createOtpTicket, verifyOtpTicket } from "../otp-ticket";

// 固定密钥保证签名可复现（非生产环境 resolveAuthSecret 会用临时随机密钥）
const FIXED_SECRET = "test-auth-secret-0123456789abcdef";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("createOtpTicket / verifyOtpTicket", () => {
  it("合法票据 → 校验通过", () => {
    vi.stubEnv("AUTH_SECRET", FIXED_SECRET);
    const ticket = createOtpTicket("user-1");
    expect(verifyOtpTicket("user-1", ticket)).toBe(true);
  });

  it("错误 userId 校验 → 拒绝（票据绑定账户）", () => {
    vi.stubEnv("AUTH_SECRET", FIXED_SECRET);
    const ticket = createOtpTicket("user-1");
    expect(verifyOtpTicket("user-2", ticket)).toBe(false);
  });

  it("篡改签名 → 拒绝", () => {
    vi.stubEnv("AUTH_SECRET", FIXED_SECRET);
    const ticket = createOtpTicket("user-1");
    const tampered = ticket.slice(0, -2) + (ticket.endsWith("a") ? "b" : "a");
    expect(verifyOtpTicket("user-1", tampered)).toBe(false);
  });

  it("篡改过期时间 → 拒绝", () => {
    vi.stubEnv("AUTH_SECRET", FIXED_SECRET);
    const ticket = createOtpTicket("user-1");
    const future = String(Date.now() + 999_999_999);
    const tampered = `${future}${ticket.slice(ticket.indexOf("."))}`;
    expect(verifyOtpTicket("user-1", tampered)).toBe(false);
  });

  it("过期票据 → 拒绝（60s TTL）", () => {
    vi.stubEnv("AUTH_SECRET", FIXED_SECRET);
    const ticket = createOtpTicket("user-1");
    const dotIndex = ticket.indexOf(".");
    const expiredAt = Date.now() - 1000;
    const expired = `${expiredAt}${ticket.slice(dotIndex)}`;
    expect(verifyOtpTicket("user-1", expired)).toBe(false);
  });

  it("错误格式 / 空串 / 无分隔符 → 拒绝", () => {
    vi.stubEnv("AUTH_SECRET", FIXED_SECRET);
    expect(verifyOtpTicket("user-1", "")).toBe(false);
    expect(verifyOtpTicket("user-1", "not-a-ticket")).toBe(false);
    expect(verifyOtpTicket("user-1", "abc.def.ghi")).toBe(false);
  });

  it("不同 AUTH_SECRET 签名 → 拒绝（跨进程不可伪造）", () => {
    vi.stubEnv("AUTH_SECRET", FIXED_SECRET);
    const ticket = createOtpTicket("user-1");
    vi.stubEnv("AUTH_SECRET", "another-secret-9876543210xyz");
    expect(verifyOtpTicket("user-1", ticket)).toBe(false);
  });
});

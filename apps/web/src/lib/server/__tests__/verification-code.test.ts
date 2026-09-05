/**
 * 手机验证码签发 / 校验单元测试（mock prisma）
 *
 * 验证：
 * - generateSmsCode 产出 6 位数字（crypto 随机）
 * - sha256Hex 确定性、不可逆
 * - issueSmsCode 落库哈希，DB 不存明文验证码
 * - verifyAndConsumeSmsCode 状态机：ok / not_found / expired /
 *   max_attempts / mismatch（错误码自增尝试计数）
 */
// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/lib/prisma", () => ({
  prisma: {
    verificationCode: {
      create: vi.fn(),
      findFirst: vi.fn(),
      update: vi.fn(),
    },
  },
}));

import { prisma } from "@/lib/prisma";
import {
  generateSmsCode,
  sha256Hex,
  issueSmsCode,
  verifyAndConsumeSmsCode,
  MAX_VERIFY_ATTEMPTS,
} from "../verification-code";

const makeRecord = (overrides: Record<string, unknown> = {}) => ({
  id: "vc-1",
  target: "13800138000",
  targetHash: sha256Hex("13800138000"),
  codeHash: sha256Hex("13800138000:123456"),
  purpose: "login",
  attemptCount: 0,
  consumedAt: null,
  createdAt: new Date(Date.now() - 60_000),
  expiresAt: new Date(Date.now() + 60_000),
  ...overrides,
});

describe("generateSmsCode", () => {
  it("产出 6 位数字验证码", () => {
    for (let i = 0; i < 100; i++) {
      const code = generateSmsCode();
      expect(code).toMatch(/^\d{6}$/);
    }
  });
});

describe("sha256Hex", () => {
  it("同一输入结果确定且为 64 位 hex", () => {
    const a = sha256Hex("13800138000:123456");
    const b = sha256Hex("13800138000:123456");
    expect(a).toBe(b);
    expect(a).toMatch(/^[a-f0-9]{64}$/);
  });

  it("不同输入产生不同摘要", () => {
    expect(sha256Hex("13800138000:123456")).not.toBe(sha256Hex("13800138000:654321"));
  });
});

describe("issueSmsCode", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(prisma.verificationCode.create).mockResolvedValue({ id: "vc-1" } as any);
  });

  it("落库哈希并返回明文（DB 不存明文）", async () => {
    const code = await issueSmsCode("13800138000");
    expect(code).toMatch(/^\d{6}$/);
    const createCall = vi.mocked(prisma.verificationCode.create).mock.calls[0][0] as any;
    expect(createCall.data.target).toBe("13800138000");
    expect(createCall.data.codeHash).toBe(sha256Hex(`13800138000:${code}`));
    // DB 记录不得包含明文验证码
    expect(JSON.stringify(createCall.data)).not.toContain(`"${code}"`);
    expect(createCall.data.purpose).toBe("login");
  });
});

describe("verifyAndConsumeSmsCode", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("无有效记录 → not_found", async () => {
    vi.mocked(prisma.verificationCode.findFirst).mockResolvedValue(null);
    const result = await verifyAndConsumeSmsCode("13800138000", "123456");
    expect(result).toBe("not_found");
    expect(prisma.verificationCode.update).not.toHaveBeenCalled();
  });

  it("已过期 → expired（不消费）", async () => {
    vi.mocked(prisma.verificationCode.findFirst).mockResolvedValue(
      makeRecord({ expiresAt: new Date(Date.now() - 1000) }) as any,
    );
    const result = await verifyAndConsumeSmsCode("13800138000", "123456");
    expect(result).toBe("expired");
    expect(prisma.verificationCode.update).not.toHaveBeenCalled();
  });

  it("尝试次数达上限 → max_attempts（不消费）", async () => {
    vi.mocked(prisma.verificationCode.findFirst).mockResolvedValue(
      makeRecord({ attemptCount: MAX_VERIFY_ATTEMPTS }) as any,
    );
    const result = await verifyAndConsumeSmsCode("13800138000", "123456");
    expect(result).toBe("max_attempts");
    expect(prisma.verificationCode.update).not.toHaveBeenCalled();
  });

  it("验证码错误 → mismatch，且尝试计数自增", async () => {
    vi.mocked(prisma.verificationCode.findFirst).mockResolvedValue(
      makeRecord() as any, // 正确码为 123456
    );
    const result = await verifyAndConsumeSmsCode("13800138000", "999999");
    expect(result).toBe("mismatch");
    const calls = vi.mocked(prisma.verificationCode.update).mock.calls;
    expect(calls).toHaveLength(1);
    expect(calls[0][0].where).toEqual({ id: "vc-1" });
    expect(calls[0][0].data.attemptCount).toEqual({ increment: 1 });
  });

  it("验证码正确 → ok，置 consumedAt 单次消费", async () => {
    vi.mocked(prisma.verificationCode.findFirst).mockResolvedValue(makeRecord() as any);
    const result = await verifyAndConsumeSmsCode("13800138000", "123456");
    expect(result).toBe("ok");
    const calls = vi.mocked(prisma.verificationCode.update).mock.calls;
    // 第一次 attemptCount 自增，第二次 consumedAt 置位（单次消费）
    expect(calls).toHaveLength(2);
    expect(calls[1][0].data.consumedAt).toBeInstanceOf(Date);
  });
});

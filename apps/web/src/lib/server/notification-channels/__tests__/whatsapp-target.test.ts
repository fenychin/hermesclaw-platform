/**
 * normalizeWhatsappTarget 单元测试（v3.00.27 WhatsApp 投递闭环修复）
 *
 * 背景：OpenClaw WhatsApp 网关按纯数字构建 JID（<digits>@s.whatsapp.net），
 * 缺国家区号的目标会被拼成错误号码且 WS 发送仍返回成功（静默丢失）。
 * 归一化规则：
 *   - 带 + 的 E.164 → 原样通过
 *   - 纯数字且是已接入账号自身号码（缺 + / 缺区号）→ 归一化为账号 E.164
 *   - 其余纯数字 → null（调用方明确拒绝）
 */
import { describe, it, expect, vi } from "vitest";

// store.ts 顶层 import prisma（客户端创建）与 logger，测试环境 mock 掉
vi.mock("@/lib/prisma", () => ({ prisma: {} }));
vi.mock("@/lib/logger", () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() },
}));

import { normalizeWhatsappTarget } from "../store";

describe("normalizeWhatsappTarget — WhatsApp 投递目标 E.164 归一化", () => {
  it("已带 + 的 E.164 → 原样通过", () => {
    expect(normalizeWhatsappTarget("+14155238886", "+8618578793222")).toBe("+14155238886");
  });

  it("已带 + 但格式非法 → null", () => {
    expect(normalizeWhatsappTarget("+0123", "+8618578793222")).toBeNull();
    expect(normalizeWhatsappTarget("+", null)).toBeNull();
  });

  it("[长期红线] 本机号缺区号（用户投诉场景 18578793222）→ 归一化为账号 E.164", () => {
    expect(normalizeWhatsappTarget("18578793222", "+8618578793222")).toBe("+8618578793222");
  });

  it("完整国际数字缺 + → 归一化补 +", () => {
    expect(normalizeWhatsappTarget("8618578793222", "+8618578793222")).toBe("+8618578793222");
  });

  it("含空格/横线/括号的本机号 → 清洗后归一化", () => {
    expect(normalizeWhatsappTarget("185 7879-3222", "+8618578793222")).toBe("+8618578793222");
    expect(normalizeWhatsappTarget("(185) 7879-3222", "+8618578793222")).toBe("+8618578793222");
  });

  it("第三方号码缺区号且无法推断 → null（不猜测）", () => {
    expect(normalizeWhatsappTarget("14155238886", "+8618578793222")).toBeNull();
  });

  it("无已接入账号（phone=null）时纯数字目标 → null", () => {
    expect(normalizeWhatsappTarget("18578793222", null)).toBeNull();
    expect(normalizeWhatsappTarget("18578793222", undefined)).toBeNull();
    expect(normalizeWhatsappTarget("18578793222", "")).toBeNull();
  });

  it("非手机号输入 → null", () => {
    expect(normalizeWhatsappTarget("abc", "+8618578793222")).toBeNull();
    expect(normalizeWhatsappTarget("12345", "+8618578793222")).toBeNull();
  });
});

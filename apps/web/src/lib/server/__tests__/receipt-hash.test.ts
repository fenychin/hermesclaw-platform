/**
 * receipt-hash 纯函数算法红线测试
 * ========================================================================
 *
 * 2026-10-06：哈希函数从 receipt-store.ts 抽出至本模块（零副作用依赖），
 * storeReceipt / verifyReceiptHash / openclaw-chat-executor / 存量回填脚本
 * 全部依赖此算法 —— 任何漂移都会导致写读两侧核验失败。以下用例锁定算法行为。
 *
 * 标记 [长期红线] 的用例禁止删除或弱化断言。
 */
import { describe, it, expect } from "vitest";
import { createHash } from "node:crypto";
import {
  generateReceiptHash,
  legacyReceiptHash,
  verifyReceiptHash,
} from "@/lib/server/receipt-hash";

const BASE = {
  receiptId: "rcpt-001",
  taskId: "task-001",
  workflowRunId: "run-001",
  connectorId: "conn-zoho-mail",
  outcome: "success" as const,
  executedAt: new Date("2026-10-06T08:00:00.000Z"),
  response: { status: "active", healthCheckPassed: true, connectorId: "conn-zoho-mail" },
  errorCode: undefined,
};

describe("receipt-hash — canonical 哈希算法", () => {
  it("[长期红线] canonical 哈希对 response 键序重排免疫（jsonb 语义）", () => {
    const reordered = {
      ...BASE,
      response: {
        connectorId: "conn-zoho-mail",
        healthCheckPassed: true,
        status: "active",
      },
    };
    expect(generateReceiptHash(reordered)).toBe(generateReceiptHash(BASE));
  });

  it("[长期红线] Date 与 ISO 字符串的 executedAt 哈希一致（写读两侧形态解耦）", () => {
    const asString = { ...BASE, executedAt: "2026-10-06T08:00:00.000Z" };
    expect(generateReceiptHash(asString)).toBe(generateReceiptHash(BASE));
  });

  it("[长期红线] 任一 payload 字段变化 → 哈希变化（防篡改敏感性）", () => {
    const tampered = { ...BASE, outcome: "failure" as const };
    expect(generateReceiptHash(tampered)).not.toBe(generateReceiptHash(BASE));

    const tamperedResponse = {
      ...BASE,
      response: { ...BASE.response, status: "failed" },
    };
    expect(generateReceiptHash(tamperedResponse)).not.toBe(generateReceiptHash(BASE));
  });

  it("canonical 哈希为 SHA-256 前 16 字符（16 位 hex）", () => {
    expect(generateReceiptHash(BASE)).toMatch(/^[0-9a-f]{16}$/);
  });

  it("errorCode undefined 与 null 归一化后语义一致（verify 侧 ?? undefined）", () => {
    const withNull = { ...BASE, errorCode: null };
    const v = verifyReceiptHash({
      ...withNull,
      receiptHash: generateReceiptHash(BASE),
    });
    expect(v.valid).toBe(true);
  });
});

describe("receipt-hash — verifyReceiptHash 双算法核验", () => {
  it("[长期红线] canonical 生成的哈希核验通过", () => {
    const v = verifyReceiptHash({ ...BASE, receiptHash: generateReceiptHash(BASE) });
    expect(v.valid).toBe(true);
  });

  it("[长期红线] legacy 直序哈希的存量回执仍可核验通过（算法轮换不回退）", () => {
    const v = verifyReceiptHash({ ...BASE, receiptHash: legacyReceiptHash(BASE) });
    expect(v.valid).toBe(true);
  });

  it("[长期红线] receiptHash 为 null → 核验失败并给出「receiptHash 缺失」", () => {
    const v = verifyReceiptHash({ ...BASE, receiptHash: null });
    expect(v.valid).toBe(false);
    if (!v.valid) expect(v.reason).toContain("receiptHash 缺失");
  });

  it("[长期红线] 篡改后的哈希不一致 → 核验失败（疑似篡改）", () => {
    const v = verifyReceiptHash({ ...BASE, receiptHash: "deadbeefdeadbeef" });
    expect(v.valid).toBe(false);
    if (!v.valid) expect(v.reason).toContain("不一致");
  });

  it("[长期红线] openclaw-chat-executor 旧版自造拼接算法不再匹配（修复回归锚点）", () => {
    // 旧实现：sha256(`${receiptId}${taskId}${outcome}${iso}`).digest("hex") 全量 64 位
    const legacyChatHash = createHash("sha256")
      .update(
        `${BASE.receiptId}${BASE.taskId}${BASE.outcome}${BASE.executedAt.toISOString()}`,
      )
      .digest("hex");
    const v = verifyReceiptHash({ ...BASE, receiptHash: legacyChatHash });
    expect(v.valid).toBe(false);
  });
});

// @vitest-environment node
// chat 输出预算决策（2026-11-03 复盘回归）
//
// 防回归背景：kernel chat-handler 主循环 openStream 恒传 maxTokens: 8192，
// 包装层曾误用 `o.maxTokens ?? 16384`（空值合并），交付意图抬额永远不生效，
// 但全部测试仍然通过——「看似修复、实际无效」。本测试锁定正确行为。
import { describe, it, expect } from "vitest";
import {
  resolveChatMaxTokens,
  DELIVERABLE_MAX_OUTPUT_TOKENS,
  DEFAULT_CHAT_MAX_OUTPUT_TOKENS,
} from "../chat/chat-output-budget";

describe("resolveChatMaxTokens", () => {
  it("交付意图 + kernel 恒传 8192：必须抬额到 DELIVERABLE_MAX_OUTPUT_TOKENS（复盘失效点回归）", () => {
    expect(resolveChatMaxTokens(8192, true)).toBe(DELIVERABLE_MAX_OUTPUT_TOKENS);
    expect(DELIVERABLE_MAX_OUTPUT_TOKENS).toBe(32768); // 2026-11-03：glm-5.3 常思考模型 reasoning 占预算，32k 防截断
  });

  it("交付意图 + kernel 未传：默认基础上抬额", () => {
    expect(resolveChatMaxTokens(undefined, true)).toBe(32768);
  });

  it("交付意图 + kernel 已给更大值：只升不降", () => {
    expect(resolveChatMaxTokens(65536, true)).toBe(65536);
  });

  it("非交付意图：尊重 kernel 值，未传时默认 8192", () => {
    expect(resolveChatMaxTokens(8192, false)).toBe(8192);
    expect(resolveChatMaxTokens(4096, false)).toBe(4096);
    expect(resolveChatMaxTokens(undefined, false)).toBe(DEFAULT_CHAT_MAX_OUTPUT_TOKENS);
  });
});

// @vitest-environment node
// openChatStream 的 provider 级 max_tokens 钳制 —— 纯函数单测（2026-11-03）
//
// 背景：chat-route-service 在交付型意图（PPT/HTML 演示文稿等）下把输出预算抬到 16384，
// 但 OpenAI 兼容端点对 max_tokens 超过模型上限会直接 400（如 deepseek-chat 上限 8192），
// 导致整次对话失败。钳制必须只降不升。
import { describe, it, expect } from "vitest";
import { clampMaxTokensForProvider } from "../llm-provider";

describe("clampMaxTokensForProvider", () => {
  it("deepseek 钳到 8192（API 硬上限，超出即 400）", () => {
    expect(clampMaxTokensForProvider("deepseek", 16384)).toBe(8192);
    expect(clampMaxTokensForProvider("deepseek", 8192)).toBe(8192);
  });

  it("anthropic / minimax / moonshot 钳到 16384", () => {
    for (const p of ["anthropic", "minimax", "moonshot"]) {
      expect(clampMaxTokensForProvider(p, 32768)).toBe(16384);
    }
  });

  it("zai 钳到 32768（2026-11-03：glm-5.3 常思考模型交付型长文档需 32k）", () => {
    expect(clampMaxTokensForProvider("zai", 65536)).toBe(32768);
    expect(clampMaxTokensForProvider("zai", 32768)).toBe(32768);
  });

  it("未超限的调用只降不升（8192 请求原样通过）", () => {
    expect(clampMaxTokensForProvider("zai", 8192)).toBe(8192);
    expect(clampMaxTokensForProvider("anthropic", 2048)).toBe(2048);
  });

  it("未知 provider 不钳制（原样返回）", () => {
    expect(clampMaxTokensForProvider("unknown-provider", 99999)).toBe(99999);
  });
});

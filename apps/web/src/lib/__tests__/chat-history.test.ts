// @vitest-environment node
// 会话历史 → LLM 上下文卫生裁剪单元测试（2026-11-05）
// 背景：PPT 生成轮落库的完整 HTML 交付物（105-120K 字符）作为历史整段回传
// /api/chat，实测撑爆输入校验（messages.3.content 超限 400）且白烧输入 token。
import { describe, it, expect } from "vitest";
import {
  pruneHistoryForLlmContext,
  HISTORY_CONTENT_MAX_CHARS,
  HISTORY_TRUNCATION_MARKER,
  shouldHandleLoadParam,
} from "../chat-history";

describe("pruneHistoryForLlmContext", () => {
  it("超长历史消息被截断并追加标记，本轮用户消息不裁", () => {
    const deck = "x".repeat(120000);
    const out = pruneHistoryForLlmContext([
      { role: "assistant", content: deck },
      { role: "user", content: "把第 3 页的 KPI 换一下" },
    ]);
    // 历史 assistant 截断
    expect(out[0].content.length).toBe(HISTORY_CONTENT_MAX_CHARS + HISTORY_TRUNCATION_MARKER.length);
    expect(out[0].content).toContain("已截断供上下文参照");
    // 本轮用户消息原样
    expect(out[1].content).toBe("把第 3 页的 KPI 换一下");
  });

  it("短消息原样保留（不追加标记）", () => {
    const out = pruneHistoryForLlmContext([
      { role: "user", content: "你好" },
      { role: "assistant", content: "你好，有什么可以帮你？" },
      { role: "user", content: "介绍一下" },
    ]);
    expect(out.map((m) => m.content)).toEqual(["你好", "你好，有什么可以帮你？", "介绍一下"]);
  });

  it("恰好等于上限的消息不截断（幂等边界）", () => {
    const exact = "y".repeat(HISTORY_CONTENT_MAX_CHARS);
    const out = pruneHistoryForLlmContext([
      { role: "assistant", content: exact },
      { role: "user", content: "ok" },
    ]);
    expect(out[0].content).toBe(exact);
  });

  it("超长历史被截断后再次裁剪保持稳定（幂等）", () => {
    const first = pruneHistoryForLlmContext([
      { role: "assistant", content: "z".repeat(120000) },
      { role: "user", content: "q" },
    ]);
    const second = pruneHistoryForLlmContext(first);
    expect(second[0].content).toBe(first[0].content);
  });
});

// ============================================================
// 2026-11-10 P0 修复回归：多话题常驻挂载下 '?load=' 历史加载门禁
// 事故：点击最近历史对话时，所有常驻话题同时执行 loadConversation，
//   旧话题 messages/conversationId 被同一条历史覆盖 → 对话上下文严重丢失。
// ============================================================
describe("shouldHandleLoadParam（活跃话题独占 ?load=）", () => {
  it("活跃话题 + 新 loadId → 处理", () => {
    expect(shouldHandleLoadParam({ loadId: "c1", active: true, handledLoadId: null })).toBe(true);
  });

  it("非活跃话题 → 一律不处理（防止覆盖其他话题上下文）", () => {
    expect(shouldHandleLoadParam({ loadId: "c1", active: false, handledLoadId: null })).toBe(false);
  });

  it("同一 loadId 已处理过 → 不重复处理（effect 重入保护）", () => {
    expect(shouldHandleLoadParam({ loadId: "c1", active: true, handledLoadId: "c1" })).toBe(false);
  });

  it("loadId 为空 → 不处理", () => {
    expect(shouldHandleLoadParam({ loadId: null, active: true, handledLoadId: null })).toBe(false);
  });
});

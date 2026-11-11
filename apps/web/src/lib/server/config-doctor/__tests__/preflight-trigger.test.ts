/**
 * 配置医生触发词与快路径边界（PR-1）
 *
 * 关键回归：`disableTools = preflight.simple` 会让「连不上」这类最短、最真实的
 * 求助完全拿不到工具。因此故障词表命中必须强制 simple=false，同时不能把
 * 日常闲聊误判进工具路径（保护既有 TTFT 优化收益）。
 */
import { describe, it, expect } from "vitest";
import { buildChatPreflight } from "@/lib/server/chat/dual-speed-router";

describe("[PR-1] preflight 故障词表", () => {
  it.each([
    "连接器连不上",
    "这个技能调不出来",
    "行业包装不上",
    "记忆不生效",
    "帮我诊断一下配置",
    "检查配置",
  ])("「%s」触发配置体检且不走简单快路径", (query) => {
    const signal = buildChatPreflight(query);
    expect(signal.needsConfigDoctor).toBe(true);
    expect(signal.simple).toBe(false);
  });

  it.each(["你好", "什么是 MOE 架构", "讲个笑话"])(
    "「%s」不触发体检，保持简单快路径",
    (query) => {
      const signal = buildChatPreflight(query);
      expect(signal.needsConfigDoctor).toBe(false);
      expect(signal.simple).toBe(true);
    },
  );

  it("时效类提问由联网检索触发，不应被误判为配置问题", () => {
    const signal = buildChatPreflight("今天天气怎么样");
    expect(signal.needsConfigDoctor).toBe(false);
    // 仍走原有「时效话题 + 时间词」的检索路径
    expect(signal.needsWebSearch).toBe(true);
  });

  it("reason 中标注触发原因，便于回查为什么没走快路径", () => {
    const signal = buildChatPreflight("连接器连不上");
    expect(signal.reason).toContain("配置体检");
  });
});

/**
 * 对话预检（buildChatPreflight）单测（2026-11-08）
 *
 * 覆盖「简单问题快路径」的两条红线：
 * 1. 日常问答不得触发联网检索 / MCP 现场发现 / 能力目录装配；
 * 2. 显式搜索、时效话题、任务型意图必须保留对应能力，不能误伤。
 */
import { describe, it, expect } from "vitest";
import { buildChatPreflight } from "../dual-speed-router";

describe("buildChatPreflight — 简单问答快路径", () => {
  it("问候语：simple=true，不检索、不装配能力目录、不发现 MCP", () => {
    const result = buildChatPreflight("你好");
    expect(result.simple).toBe(true);
    expect(result.needsWebSearch).toBe(false);
    expect(result.needsCapabilityCatalog).toBe(false);
    expect(result.needsMcp).toBe(false);
  });

  it("常识问答：simple=true，保持零外部 IO", () => {
    const result = buildChatPreflight("什么是 MOE 架构？");
    expect(result.simple).toBe(true);
    expect(result.needsWebSearch).toBe(false);
    expect(result.needsCapabilityCatalog).toBe(false);
  });

  it("业务名词（报价）不再单独触发联网", () => {
    const result = buildChatPreflight("报价单一般包含哪些字段");
    expect(result.needsWebSearch).toBe(false);
  });

  it("英文单词中的 rate 不应误触发联网", () => {
    const result = buildChatPreflight("Please generate an accurate corporate summary");
    expect(result.needsWebSearch).toBe(false);
  });

  it("时间词 + 时效话题：触发联网", () => {
    const result = buildChatPreflight("今天美元汇率是多少");
    expect(result.needsWebSearch).toBe(true);
  });

  it("显式搜索动词：触发联网", () => {
    const result = buildChatPreflight("帮我查一下最新的关税政策");
    expect(result.needsWebSearch).toBe(true);
  });

  it("消息含 URL：触发外部抓取", () => {
    const result = buildChatPreflight("https://example.com 帮我总结一下");
    expect(result.needsWebSearch).toBe(true);
  });

  it("任务型意图：保留能力目录（技能/连接器可被调用）", () => {
    const result = buildChatPreflight("帮我写一封报价邮件");
    expect(result.simple).toBe(false);
    expect(result.needsCapabilityCatalog).toBe(true);
    expect(result.needsWebSearch).toBe(false);
  });

  it("斜杠命令：保留能力目录", () => {
    const result = buildChatPreflight("/ft-quote-generator 生成报价");
    expect(result.needsCapabilityCatalog).toBe(true);
    expect(result.simple).toBe(false);
  });

  it("显式 MCP 意图：才现场发现 MCP 工具", () => {
    expect(buildChatPreflight("列出 MCP 服务器工具").needsMcp).toBe(true);
    expect(buildChatPreflight("帮我写一段自我介绍").needsMcp).toBe(false);
  });

  it("深度研究：进入慢道并触发检索", () => {
    const result = buildChatPreflight("深度研究 跨境电商选品趋势");
    expect(result.needsDeepResearch).toBe(true);
    expect(result.needsWebSearch).toBe(true);
    expect(result.simple).toBe(false);
  });
});

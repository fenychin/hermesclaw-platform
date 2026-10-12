import { describe, it, expect } from "vitest";
import { detectSearchIntent } from "../search-detect";

describe("detectSearchIntent", () => {
  it("URL 嗅探命中", () => {
    const r = detectSearchIntent("帮我看 https://github.com/anthropics/anthropic-sdk-python 这个仓库");
    expect(r).toEqual({
      kind: "url",
      url: "https://github.com/anthropics/anthropic-sdk-python",
    });
  });

  it("URL 末尾标点自动剥离", () => {
    const r = detectSearchIntent("Tesla 中国 https://tesla.com/zh-CN。");
    expect(r).toEqual({ kind: "url", url: "https://tesla.com/zh-CN" });
  });

  it("关键词嗅探命中并剥离触发词", () => {
    const r = detectSearchIntent("查一下 Tesla 2025 销量");
    expect(r).toEqual({ kind: "keyword", query: "Tesla 2025 销量" });
  });

  it("URL 优先于关键词（混合输入返回 url）", () => {
    const r = detectSearchIntent("搜索一下 https://anthropic.com 的最新动态");
    expect(r).toEqual({ kind: "url", url: "https://anthropic.com" });
  });

  it("空字符串返回 none", () => {
    expect(detectSearchIntent("")).toEqual({ kind: "none" });
  });

  it("无 URL 无关键词返回 none", () => {
    expect(detectSearchIntent("今天天气真好")).toEqual({ kind: "none" });
  });

  it("仅触发词无实体查询返回 none（防误触）", () => {
    // chat/route.ts:131 要求 searchQuery.length > 1；这里同样保守
    expect(detectSearchIntent("查一下")).toEqual({ kind: "none" });
  });

  it("长文本中关键词后的内容过短时仍返回 none（防误判）", () => {
    // 触发词后剩余字符串长度 > 1 才会判定为命中。
    // 此处剩余仅为「一」单字，应返回 none（与 chat/route.ts:131 行为一致）
    expect(detectSearchIntent("搜索一")).toEqual({ kind: "none" });
  });

  // ── 深度研究门槛放宽（2026-09-02 UX 修复）──
  // 旧实现：剥离关键词后剩余 ≤1 字不返回 deep_research，落到普通关键词分支——
  // 而 KEYWORD_REGEX 同样含「深度研究」且其剥离列表没有它，于是被误判为
  // kind:"keyword" 普通搜索（图标亮成普通搜索态，发送后走普通搜索路径）。
  it("仅输入「深度研究」四字即刻命中 deep_research（旧实现误判 keyword 的核心回归）", () => {
    expect(detectSearchIntent("深度研究")).toEqual({ kind: "deep_research", query: "" });
  });

  it("「深度研究」后仅跟标点也即刻命中", () => {
    expect(detectSearchIntent("深度研究：")).toEqual({ kind: "deep_research", query: "：" });
  });

  it("「深度研究 + 主题」命中并剥离触发词", () => {
    expect(detectSearchIntent("深度研究 特斯拉 2026 销量")).toEqual({
      kind: "deep_research",
      query: "特斯拉 2026 销量",
    });
  });

  it("「研究一下」单独输入即刻命中 deep_research（同为旧门槛受害者）", () => {
    expect(detectSearchIntent("研究一下")).toEqual({ kind: "deep_research", query: "" });
  });

  it("主题词出现在触发词之前的混合句式仍命中 deep_research", () => {
    expect(detectSearchIntent("帮我深度研究一下欧盟碳关税对中国出口的影响")).toEqual({
      kind: "deep_research",
      query: "帮我一下欧盟碳关税对中国出口的影响",
    });
  });
});

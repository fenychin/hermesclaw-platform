import { describe, it, expect } from "vitest";
import {
  detectAgentMention,
  applyAgentMention,
  AGENT_MENTION_QUERY_MAX_LENGTH,
} from "../agent-mention";

describe("detectAgentMention", () => {
  it("文本开头输入 @ 触发（空过滤词 = 展示全部）", () => {
    expect(detectAgentMention("@", 1)).toEqual({ start: 0, end: 1, query: "" });
  });

  it("开头 @ 后跟过滤词正常提取", () => {
    expect(detectAgentMention("@销", 2)).toEqual({ start: 0, end: 2, query: "销" });
  });

  it("空白字符后的 @ 触发（Slack 式约定）", () => {
    expect(detectAgentMention("帮我让 @销售", 7)).toEqual({
      start: 4,
      end: 7,
      query: "销售",
    });
  });

  it("文字中间的 @ 不触发（邮箱 / 代码场景防误触）", () => {
    expect(detectAgentMention("联系 someone@example.com", 16)).toBeNull();
  });

  it("过滤词含空白视为 token 已结束，返回 null", () => {
    expect(detectAgentMention("@销售 助手", 6)).toBeNull();
  });

  it("光标移回 @ 之前（token 失活）返回 null", () => {
    // "@销售" 光标在开头 → caret=0
    expect(detectAgentMention("@销售", 0)).toBeNull();
    // caret 位于 @ 后仍是活跃 token
    expect(detectAgentMention("@销售", 1)).toEqual({ start: 0, end: 1, query: "" });
  });

  it("光标之前无 @（纯文本）返回 null", () => {
    expect(detectAgentMention("普通文本", 4)).toBeNull();
  });

  it("空字符串 / caret 越界安全返回 null", () => {
    expect(detectAgentMention("", 0)).toBeNull();
    expect(detectAgentMention("@", 5)).toBeNull();
  });

  it("多个 @ 时取光标前最近的一个", () => {
    // "@a @b" caret 在末尾 → 最近 token 为 "@b"
    expect(detectAgentMention("@a @b", 5)).toEqual({ start: 3, end: 5, query: "b" });
    // caret 在 "@a" 内 → 仍是第一个 token
    expect(detectAgentMention("@a @b", 2)).toEqual({ start: 0, end: 2, query: "a" });
  });

  it("过滤词超过最大长度判为误触返回 null", () => {
    const longQuery = "x".repeat(AGENT_MENTION_QUERY_MAX_LENGTH + 1);
    expect(detectAgentMention(`@${longQuery}`, longQuery.length + 1)).toBeNull();
    // 恰好等于上限时仍触发
    const okQuery = "x".repeat(AGENT_MENTION_QUERY_MAX_LENGTH);
    expect(detectAgentMention(`@${okQuery}`, okQuery.length + 1)).toEqual({
      start: 0,
      end: okQuery.length + 1,
      query: okQuery,
    });
  });

  it("全角空格后的 @ 同样触发（\\s 覆盖 U+3000）", () => {
    expect(detectAgentMention("你好　@销售", 6)).toEqual({
      start: 3,
      end: 6,
      query: "销售",
    });
  });
});

describe("applyAgentMention", () => {
  it("替换 @token 为 @名称 并返回新光标位置（token 在开头）", () => {
    const mention = detectAgentMention("@销", 2)!;
    const r = applyAgentMention("@销", mention, "销售达人");
    expect(r.value).toBe("@销售达人 ");
    // caret = start(0) + len("@销售达人 ") = 6
    expect(r.caret).toBe("@销售达人 ".length);
  });

  it("保留 @token 之后的原文（中段触发）", () => {
    const text = "帮我让 @销 处理";
    const mention = detectAgentMention(text, 6)!;
    const r = applyAgentMention(text, mention, "销售助手");
    expect(r.value).toBe("帮我让 @销售助手  处理");
    expect(r.caret).toBe("帮我让 @销售助手 ".length);
  });

  it("替换后文本不再命中 mention（尾部空格终止 token，防循环触发）", () => {
    const text = "@销";
    const mention = detectAgentMention(text, 2)!;
    const { value, caret } = applyAgentMention(text, mention, "销售助手");
    expect(detectAgentMention(value, caret)).toBeNull();
  });

  it("替换后在新 token 内继续输入仍可触发（幂等连续调用）", () => {
    const { value } = applyAgentMention("@销", detectAgentMention("@销", 2)!, "销售助手");
    // 用户接着输入 @ 再次调用
    const next = `${value}@`;
    expect(detectAgentMention(next, next.length)).toEqual({
      start: value.length,
      end: next.length,
      query: "",
    });
  });
});

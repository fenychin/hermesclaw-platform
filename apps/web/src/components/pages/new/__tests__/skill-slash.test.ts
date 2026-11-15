import { describe, it, expect } from "vitest";
import {
  detectSkillSlash,
  applySkillSlash,
  SKILL_SLASH_QUERY_MAX_LENGTH,
} from "../skill-slash";

describe("detectSkillSlash", () => {
  it("文本开头输入 / 触发（空过滤词 = 展示全部）", () => {
    expect(detectSkillSlash("/", 1)).toEqual({ start: 0, end: 1, query: "" });
  });

  it("开头 / 后跟过滤词正常提取", () => {
    expect(detectSkillSlash("/翻译", 3)).toEqual({ start: 0, end: 3, query: "翻译" });
  });

  it("空白字符后的 / 触发（Slack 式约定）", () => {
    expect(detectSkillSlash("帮我 /翻译", 6)).toEqual({
      start: 3,
      end: 6,
      query: "翻译",
    });
  });

  it("支持全角斜杠 ／ 触发", () => {
    expect(detectSkillSlash("／翻译", 3)).toEqual({ start: 0, end: 3, query: "翻译" });
  });

  it("文字中间的 / 不触发（URL / 路径场景防误触）", () => {
    expect(detectSkillSlash("参考 https://github.com/owner/repo 安装", 28)).toBeNull();
  });

  it("过滤词含空白视为 token 已结束，返回 null", () => {
    expect(detectSkillSlash("/翻译 这句话", 6)).toBeNull();
  });

  it("光标移回 / 之前（token 失活）返回 null", () => {
    expect(detectSkillSlash("/翻译", 0)).toBeNull();
    expect(detectSkillSlash("/翻译", 1)).toEqual({ start: 0, end: 1, query: "" });
  });

  it("光标之前无 /（纯文本）返回 null", () => {
    expect(detectSkillSlash("翻译这句话", 5)).toBeNull();
  });

  it("空文本返回 null", () => {
    expect(detectSkillSlash("", 0)).toBeNull();
  });

  it("过滤词超长判为误触", () => {
    const long = "/".concat("x".repeat(SKILL_SLASH_QUERY_MAX_LENGTH + 1));
    expect(detectSkillSlash(long, long.length)).toBeNull();
  });
});

describe("applySkillSlash", () => {
  it("token 替换为 /技能名 并保留尾部空格，光标紧跟其后", () => {
    // "帮我 /翻译" 光标在 6，选中「多语种翻译」
    const state = detectSkillSlash("帮我 /翻译", 6)!;
    expect(state).not.toBeNull();
    const applied = applySkillSlash("帮我 /翻译", state, "多语种翻译");
    expect(applied.value).toBe("帮我 /多语种翻译 ");
    expect(applied.caret).toBe("帮我 /多语种翻译 ".length);
  });

  it("开头 token 替换", () => {
    const state = detectSkillSlash("/", 1)!;
    const applied = applySkillSlash("/", state, "inquiry-grading");
    expect(applied.value).toBe("/inquiry-grading ");
    expect(applied.caret).toBe(17);
  });
});

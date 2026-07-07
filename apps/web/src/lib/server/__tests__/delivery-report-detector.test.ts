// @vitest-environment jsdom
import { describe, it, expect } from "vitest";
import {
  isDeliveryReportContent,
  extractDiffStats,
  extractDuration,
} from "../delivery-report-detector";

describe("isDeliveryReportContent", () => {
  it("符合 A/B/C 连续字母编号分节特征的 Markdown 判定为 true", () => {
    const markdown = `
# 交付报告

## A. 本次变更目标
优化消息渲染层级。

## B. 涉及文件
- conversation-area.tsx
- reasoning-trace-panel.tsx

## C. 与后端契约的关系
未修改任何 API/Schema。
`;
    expect(isDeliveryReportContent(markdown)).toBe(true);
  });

  it("普通问答 Markdown 判定为 false", () => {
    const markdown = `
这是一段普通回答。

HermesClaw 是一个 AI 数字员工操作系统。

- 特点一
- 特点二
- 特点三

\`\`\`python
print("hello")
\`\`\`
`;
    expect(isDeliveryReportContent(markdown)).toBe(false);
  });

  it("只有 2 个字母编号标题（不足 3 个）判定为 false", () => {
    const markdown = `
## A. 第一个分节
内容

## B. 第二个分节
内容
`;
    expect(isDeliveryReportContent(markdown)).toBe(false);
  });

  it("字母非连续（A, B, D）判定为 false", () => {
    const markdown = `
## A. 分节一
## B. 分节二
## D. 分节四
`;
    expect(isDeliveryReportContent(markdown)).toBe(false);
  });

  it("空字符串或非字符串判定为 false", () => {
    expect(isDeliveryReportContent("")).toBe(false);
    // @ts-expect-error 测试非字符串输入
    expect(isDeliveryReportContent(null)).toBe(false);
    // @ts-expect-error 测试非字符串输入
    expect(isDeliveryReportContent(undefined)).toBe(false);
  });

  it("支持三级标题 ### A. 形式", () => {
    const markdown = `
### A. 分节一
### B. 分节二
### C. 分节三
`;
    expect(isDeliveryReportContent(markdown)).toBe(true);
  });

  it("B/C/D 连续字母（非 A 起）也判定为 true", () => {
    const markdown = `
## B. 分节二
## C. 分节三
## D. 分节四
`;
    expect(isDeliveryReportContent(markdown)).toBe(true);
  });
});

describe("extractDiffStats", () => {
  it("正确提取 +494 -52 格式", () => {
    const md = `本次变更 +494 -52 行`;
    const stats = extractDiffStats(md);
    expect(stats).toEqual({ additions: 494, deletions: 52 });
  });

  it("无 diff 统计信息返回 null", () => {
    const md = `这是一段普通文本，没有 diff 统计。`;
    expect(extractDiffStats(md)).toBeNull();
  });

  it("支持全角减号 −", () => {
    const md = `变更统计：+100 −30`;
    const stats = extractDiffStats(md);
    expect(stats).toEqual({ additions: 100, deletions: 30 });
  });
});

describe("extractDuration", () => {
  it("正确提取 '耗时 Xm Ys' 格式", () => {
    expect(extractDuration("任务耗时 3m 25s")).toBe("3m 25s");
  });

  it("正确提取 '耗时 X 分 Y 秒' 中文格式", () => {
    expect(extractDuration("任务耗时 3 分 25 秒")).toBe("3m 25s");
  });

  it("正确提取 '耗时 Xs' 单秒格式", () => {
    expect(extractDuration("耗时 45s")).toBe("45s");
  });

  it("无耗时信息返回 null", () => {
    expect(extractDuration("普通文本")).toBeNull();
  });
});

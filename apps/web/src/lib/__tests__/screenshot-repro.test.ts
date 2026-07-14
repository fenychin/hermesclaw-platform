import { describe, it, expect } from "vitest";
import { normalizeMarkdown } from "../normalize-markdown";
import { reconstructCompressedTable } from "../reconstruct-compressed-table";
import { splitMarkdownIntoBlocks } from "../markdown/split-markdown-into-blocks";

// 截图主样本：4 列 3 行（1 表头 + 2 数据行），整个表格压缩成单行
const SCREENSHOT_NO_SEPARATOR =
  "| 平台 | 变现方式 | 特色模式 | 品牌合作倾向 | 抖音 | 电商、信息流广告、本地生活服务、直播带货、品牌自播、达人分销 | 品牌挑战赛、探店、IP联名、TikTok Shop | 全景视频广告、品牌效果广告、直播打赏、磁力引擎广告、快品牌、源头好货、私域复购、产业带商家、社区团购 | YouTube Shorts | 贴片广告分成、超级留言、频道会员、引流购物 | Shorts 广告收入共享基金、品牌整合营销、长视频承接深度转化 | 品牌内容合作、Reels 广告、购物标签、创作者市场 |";

const SCREENSHOT_WITH_SEPARATOR =
  "| 平台 | 变现方式 | 特色模式 | 品牌合作倾向 |----|----|----|----| 抖音 | ... | ... | ... | YouTube Shorts | ... | ... | ... |";

const SCREENSHOT_WITH_HEADINGS = `## 幻灯片 7：商业化模式全景

| 平台 | 变现方式 | 特色模式 | 品牌合作倾向 |
| --- | --- | --- | --- |
| 抖音 | 电商、信息流广告、本地生活服务、直播带货、品牌自播、达人分销 | 品牌挑战赛、探店、IP联名、TikTok Shop | 全景视频广告、品牌效果广告、直播打赏、磁力引擎广告、快品牌、源头好货、私域复购、产业带商家、社区团购 |
| YouTube Shorts | 贴片广告分成、超级留言、频道会员、引流购物 | Shorts 广告收入共享基金、品牌整合营销、长视频承接深度转化 | 品牌内容合作、Reels 广告、购物标签、创作者市场 |

## 幻灯片 8：策略与代表性案例`;

describe("修复：截图所示压缩表格", () => {
  it("截图样本 1：纯无分隔行单行压缩应被重建", () => {
    const result = reconstructCompressedTable(SCREENSHOT_NO_SEPARATOR);
    const lines = result.split("\n");
    expect(lines.length).toBeGreaterThanOrEqual(3);
    expect(lines[0]).toContain("平台");
    expect(lines[0]).toContain("变现方式");
    expect(lines[0]).toContain("特色模式");
    expect(lines[0]).toContain("品牌合作倾向");
    const allText = lines.join("\n");
    expect(allText).toContain("抖音");
    expect(allText).toContain("YouTube Shorts");
    expect(allText).toContain("TikTok Shop");
  });

  it("截图样本 2：含 |---| 分隔行的单行压缩应被重建", () => {
    const result = reconstructCompressedTable(SCREENSHOT_WITH_SEPARATOR);
    const lines = result.split("\n");
    expect(lines.length).toBeGreaterThanOrEqual(3);
    const allText = lines.join("\n");
    expect(allText).toContain("抖音");
    expect(allText).toContain("YouTube Shorts");
  });

  it("截图样本 3：含双标题 + 表格应被切为独立 block", () => {
    const blocks = splitMarkdownIntoBlocks(SCREENSHOT_WITH_HEADINGS);
    expect(blocks.length).toBeGreaterThanOrEqual(3);
    const tableBlock = blocks.find((b) => b.raw.includes("|"));
    expect(tableBlock).toBeDefined();
  });

  it("截图样本 4：全链路渲染后必须输出标准多行表格", () => {
    const final = normalizeMarkdown(SCREENSHOT_NO_SEPARATOR);
    const lines = final.split("\n");
    expect(lines.length).toBeGreaterThanOrEqual(3);
    expect(lines.some((l) => /^\|[\s:|-]+-/.test(l.trim()))).toBe(true);
  });

  it("负向：自然语言中的 A | B | C（少于 9 个 |）不应被误判为表格", () => {
    const input = "这是一个关于 A | B | C 的演示文本";
    expect(reconstructCompressedTable(input)).toBe(input);
  });

  it("负向：代码块内的 | 符号不应触发重建", () => {
    const input = "```js\nconst a = b | c;\nconst d = e | f;\n```";
    const result = normalizeMarkdown(input);
    expect(result).toContain("const a = b | c;");
    expect(result).toContain("const d = e | f;");
  });

  it("负向：过短的纯管道不应被误判", () => {
    const input = "| a | b | c | d | e |";
    expect(reconstructCompressedTable(input)).toBe(input);
  });

  it("边界：含中文标点、括号、数字的纯管道表格应正确拆分", () => {
    const input =
      "| 阶段 | 操作 | 备注 | | 3 轮提问交互 | AI 解析（含 GPT-4 调用） | 70% | | 智能体组装 | 语义生成配置（含 MCP 列表） | 100% |";
    const result = reconstructCompressedTable(input);
    const lines = result.split("\n");
    expect(lines.length).toBeGreaterThanOrEqual(3);
    const allText = lines.join("\n");
    expect(allText).toContain("GPT-4");
    expect(allText).toContain("MCP");
    expect(allText).toContain("智能体组装");
  });

  it("幂等：标准多行表格经 normalizeMarkdown 不应被破坏（结构保持）", () => {
    const input = `| 列1 | 列2 |
| ------ | ------ |
| a | b |
| c | d |`;
    const result = normalizeMarkdown(input);
    // 表格行数不变（说明列数对齐保持），关键字不丢
    const resultLines = result.split("\n");
    expect(resultLines.length).toBe(4);
    expect(result).toContain("a");
    expect(result).toContain("c");
  });

  it("流式：半截纯管道表格经 normalize 应重建", () => {
    const input =
      "| 平台 | 变现方式 | 特色模式 | 品牌合作倾向 | 抖音 | ... | ... | ... |";
    const result = normalizeMarkdown(input);
    const lines = result.split("\n");
    expect(lines.length).toBeGreaterThanOrEqual(3);
  });
});
/**
 * splitMarkdownIntoBlocks 回归测试
 *
 * 核心红线（AGENTS.md §11.4）：
 *   1. 流式 append-only 场景下，已完成块的 raw 切片必须字节稳定（使 per-block memo 生效）
 *   2. reference/footnote definition 必须整段渲染（不拆分）
 *   3. html 块必须整段渲染（不拆分）
 *   4. 对正常 Markdown 内容保持幂等（多次调用结果一致）
 */

import { describe, it, expect } from "vitest";
import { splitMarkdownIntoBlocks } from "@/lib/markdown/split-markdown-into-blocks";

describe("splitMarkdownIntoBlocks", () => {
  describe("基本分块", () => {
    it("空内容返回空数组", () => {
      expect(splitMarkdownIntoBlocks("")).toEqual([]);
    });

    it("单段落返回单块", () => {
      const content = "这是一个段落。";
      const blocks = splitMarkdownIntoBlocks(content);
      expect(blocks).toHaveLength(1);
      expect(blocks[0].raw).toBe("这是一个段落。");
    });

    it("多段落拆分为多块", () => {
      const content = "第一段。\n\n第二段。\n\n第三段。";
      const blocks = splitMarkdownIntoBlocks(content);
      expect(blocks).toHaveLength(3);
      expect(blocks[0].raw).toBe("第一段。");
      expect(blocks[1].raw).toBe("第二段。");
      expect(blocks[2].raw).toBe("第三段。");
    });

    it("标题、段落、列表独立分块", () => {
      const content = "# 标题\n\n这是段落。\n\n- 列表项1\n- 列表项2";
      const blocks = splitMarkdownIntoBlocks(content);
      expect(blocks).toHaveLength(3);
      expect(blocks[0].raw).toContain("# 标题");
      expect(blocks[1].raw).toBe("这是段落。");
      expect(blocks[2].raw).toContain("- 列表项1");
    });
  });

  describe("[长期红线] 流式 append-only 稳定性", () => {
    it("追加新块时，已完成块的 raw 切片字节稳定", () => {
      // 模拟流式输出：先有表格，后追加段落
      const tableBlock = "| 列1 | 列2 |\n| --- | --- |\n| 数据1 | 数据2 |";
      const paragraphBlock = "后续段落。";

      // 流式第 1 阶段：只有表格
      const stage1 = splitMarkdownIntoBlocks(tableBlock);
      expect(stage1).toHaveLength(1);

      // 流式第 2 阶段：表格 + 段落
      const stage2 = splitMarkdownIntoBlocks(`${tableBlock}\n\n${paragraphBlock}`);
      expect(stage2).toHaveLength(2);

      // 红线断言：第 0 块（表格）在两个阶段的 raw 必须完全相同
      // 这是 per-block memo 生效的前提：只有最后一块变化，已完成块不重渲染
      expect(stage2[0].raw).toBe(stage1[0].raw);
    });

    it("表格块在追加代码块后保持稳定", () => {
      const table = "| 名称 | 值 |\n| --- | --- |\n| A | 100 |\n| B | 200 |";
      const codeBlock = "```python\nprint('hello')\n```";

      const stage1 = splitMarkdownIntoBlocks(table);
      const stage2 = splitMarkdownIntoBlocks(`${table}\n\n${codeBlock}`);

      expect(stage2).toHaveLength(2);
      expect(stage2[0].raw).toBe(stage1[0].raw);
      expect(stage2[1].raw).toBe(codeBlock);
    });

    it("代码块在追加段落后保持稳定", () => {
      const code = "```js\nconst x = 1;\n```";
      const paragraph = "解释文本。";

      const stage1 = splitMarkdownIntoBlocks(code);
      const stage2 = splitMarkdownIntoBlocks(`${code}\n\n${paragraph}`);

      expect(stage2).toHaveLength(2);
      expect(stage2[0].raw).toBe(stage1[0].raw);
    });

    it("长内容多块追加时前序块全部稳定", () => {
      const block1 = "# 第一章";
      const block2 = "段落内容。";
      const block3 = "| a | b |\n| --- | --- |\n| 1 | 2 |";
      const block4 = "- 列表项";

      const full = [block1, block2, block3, block4].join("\n\n");
      const blocks = splitMarkdownIntoBlocks(full);

      expect(blocks).toHaveLength(4);

      // 每个块独立拆分时与组合拆分时的 raw 必须一致
      expect(blocks[0].raw).toBe(splitMarkdownIntoBlocks(block1)[0].raw);
      expect(blocks[1].raw).toBe(splitMarkdownIntoBlocks(block2)[0].raw);
      expect(blocks[2].raw).toBe(splitMarkdownIntoBlocks(block3)[0].raw);
      expect(blocks[3].raw).toBe(splitMarkdownIntoBlocks(block4)[0].raw);
    });
  });

  describe("[长期红线] 整段渲染回退", () => {
    it("包含 reference definition 时整段渲染", () => {
      // [ref]: https://example.com 是 reference definition
      const content = "段落。\n\n[ref]: https://example.com\n\n[ref] 链接。";
      const blocks = splitMarkdownIntoBlocks(content);
      // 必须回退为单块，否则 [ref] 链接会失去定义变成字面文本
      expect(blocks).toHaveLength(1);
      expect(blocks[0].raw).toBe(content);
    });

    it("包含 footnote definition 时整段渲染", () => {
      const content = "段落[^1]。\n\n[^1]: 脚注内容。";
      const blocks = splitMarkdownIntoBlocks(content);
      expect(blocks).toHaveLength(1);
    });

    it("顶层 html 块时整段渲染", () => {
      const content = "<div>\n  <p>HTML 块</p>\n</div>";
      const blocks = splitMarkdownIntoBlocks(content);
      expect(blocks).toHaveLength(1);
    });
  });

  describe("幂等性", () => {
    it("多次调用结果一致", () => {
      const content = "# 标题\n\n段落。\n\n| a | b |\n| --- | --- |\n| 1 | 2 |";
      const result1 = splitMarkdownIntoBlocks(content);
      const result2 = splitMarkdownIntoBlocks(content);
      expect(result1).toEqual(result2);
    });

    it("复杂内容多次调用稳定", () => {
      const content = [
        "# 标题",
        "",
        "段落文本。",
        "",
        "```python",
        "def hello():",
        "    print('hi')",
        "```",
        "",
        "- 列表1",
        "- 列表2",
        "",
        "| 列1 | 列2 |",
        "| --- | --- |",
        "| 数据 | 值 |",
      ].join("\n");

      const result1 = splitMarkdownIntoBlocks(content);
      const result2 = splitMarkdownIntoBlocks(content);
      expect(result1).toEqual(result2);
      expect(result1.length).toBeGreaterThan(1);
    });
  });

  describe("GFM 结构", () => {
    it("表格作为单块完整保留", () => {
      const content = "| 名称 | 值 |\n| --- | --- |\n| A | 100 |";
      const blocks = splitMarkdownIntoBlocks(content);
      expect(blocks).toHaveLength(1);
      expect(blocks[0].raw).toBe(content);
    });

    it("任务列表作为单块完整保留", () => {
      const content = "- [x] 完成\n- [ ] 未完成";
      const blocks = splitMarkdownIntoBlocks(content);
      expect(blocks).toHaveLength(1);
      expect(blocks[0].raw).toBe(content);
    });

    it("引用块作为单块完整保留", () => {
      const content = "> 引用行1\n> 引用行2";
      const blocks = splitMarkdownIntoBlocks(content);
      expect(blocks).toHaveLength(1);
      expect(blocks[0].raw).toBe(content);
    });
  });
});

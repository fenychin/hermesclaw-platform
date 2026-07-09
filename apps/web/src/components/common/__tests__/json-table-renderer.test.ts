import { describe, it, expect } from "vitest";
import { extractJsonTable, removeJsonTableBlocks } from "../json-table-renderer";

describe("JsonTableRenderer", () => {
  describe("extractJsonTable", () => {
    it("应正确提取标准 JSON 表格", () => {
      const input = `
一些前置文本

\`\`\`json
{
  "type": "table",
  "title": "谈判让步节奏",
  "columns": ["轮次", "客户要求", "回应价格"],
  "rows": [
    ["第1轮", "太贵了", "$215"],
    ["第2轮", "再降一点", "$208"]
  ]
}
\`\`\`

一些后置文本
`;

      const result = extractJsonTable(input);

      expect(result).not.toBeNull();
      expect(result!.type).toBe("table");
      expect(result!.title).toBe("谈判让步节奏");
      expect(result!.columns).toEqual(["轮次", "客户要求", "回应价格"]);
      expect(result!.rows).toHaveLength(2);
      expect(result!.rows[0]).toEqual(["第1轮", "太贵了", "$215"]);
    });

    it("应正确提取无标题的 JSON 表格", () => {
      const input = `
\`\`\`json
{
  "type": "table",
  "columns": ["A", "B"],
  "rows": [["1", "2"]]
}
\`\`\`
`;

      const result = extractJsonTable(input);

      expect(result).not.toBeNull();
      expect(result!.title).toBeUndefined();
      expect(result!.columns).toEqual(["A", "B"]);
    });

    it("应忽略非表格类型的 JSON 代码块", () => {
      const input = `
\`\`\`json
{
  "type": "chart",
  "data": [1, 2, 3]
}
\`\`\`
`;

      const result = extractJsonTable(input);
      expect(result).toBeNull();
    });

    it("应忽略无效 JSON", () => {
      const input = `
\`\`\`json
{ invalid json }
\`\`\`
`;

      const result = extractJsonTable(input);
      expect(result).toBeNull();
    });

    it("应忽略非 JSON 代码块", () => {
      const input = `
\`\`\`python
print("hello")
\`\`\`
`;

      const result = extractJsonTable(input);
      expect(result).toBeNull();
    });

    it("应处理多个 JSON 代码块（取第一个表格）", () => {
      const input = `
\`\`\`json
{
  "type": "table",
  "columns": ["X"],
  "rows": [["1"]]
}
\`\`\`

\`\`\`json
{
  "type": "table",
  "columns": ["Y"],
  "rows": [["2"]]
}
\`\`\`
`;

      const result = extractJsonTable(input);

      expect(result).not.toBeNull();
      expect(result!.columns).toEqual(["X"]);
    });

    it("应处理无代码块围栏的纯 JSON（降级兼容）", () => {
      const input = `
{
  "type": "table",
  "columns": ["A"],
  "rows": [["1"]]
}
`;

      // 当前实现只匹配 ```json 代码块，纯 JSON 不应被提取
      const result = extractJsonTable(input);
      expect(result).toBeNull();
    });
  });

  describe("removeJsonTableBlocks", () => {
    it("应移除 JSON 表格代码块", () => {
      const input = `
前置文本

\`\`\`json
{
  "type": "table",
  "columns": ["A"],
  "rows": [["1"]]
}
\`\`\`

后置文本
`;

      const result = removeJsonTableBlocks(input);

      expect(result).not.toContain("type");
      expect(result).not.toContain("columns");
      expect(result).toContain("前置文本");
      expect(result).toContain("后置文本");
    });

    it("应保留非 JSON 代码块", () => {
      const input = `
\`\`\`python
print("hello")
\`\`\`

\`\`\`json
{
  "type": "table",
  "columns": ["A"],
  "rows": [["1"]]
}
\`\`\`
`;

      const result = removeJsonTableBlocks(input);

      expect(result).toContain("python");
      expect(result).toContain("print");
      expect(result).not.toContain("columns");
    });

    it("应处理无 JSON 代码块的文本", () => {
      const input = "普通文本，无代码块";
      const result = removeJsonTableBlocks(input);
      expect(result).toBe(input);
    });
  });
});

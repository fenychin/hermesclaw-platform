/**
 * 无分隔行压缩表格回归测试
 *
 * 某些 LLM 输出表格时会省略分隔行，仅用 || 分隔各行：
 *   | 文件 | 说明 || .env | 敏感信息... || docker-compose.yml | ... |
 * 这类输入会被 remark-gfm 部分解析成乱码表格。
 *
 * 红线：必须重建为标准多行表格（自动补分隔行）。
 */

import { describe, it, expect } from "vitest";
import { reconstructCompressedTable } from "@/lib/reconstruct-compressed-table";

describe("reconstructCompressedTable - no-separator compressed table", () => {
  describe("[长期红线] 无分隔行压缩表格重建", () => {
    it("重建两列文件说明表（截图场景）", () => {
      const input =
        "| 文件 | 说明 || .env | 敏感信息：数据库连接、服务端口、API 密钥等。 || librechat.yaml | 核心功能配置：AI 提供商凭证、模型列表、用户权限、RAG 设置、插件开关。 || docker-compose.yml | 默认多容器编排，包含 librechat，mongodb，redis。 || .devcontainer/ | VSCode 远程容器开发环境配置。 |";

      const output = reconstructCompressedTable(input);

      expect(output).toContain("| 文件 | 说明 |");
      expect(output).toContain("| .env | 敏感信息：数据库连接、服务端口、API 密钥等。 |");
      expect(output).toContain("| librechat.yaml | 核心功能配置：AI 提供商凭证、模型列表、用户权限、RAG 设置、插件开关。 |");
      expect(output).toContain("| docker-compose.yml | 默认多容器编排，包含 librechat，mongodb，redis。 |");
      expect(output).toContain("| .devcontainer/ | VSCode 远程容器开发环境配置。 |");
      expect(output).toContain("| ------ | ------ |");
      // 重建后不应再包含 ||
      expect(output).not.toContain("||");
    });

    it("重建简单的 2 行无分隔行表格", () => {
      const input = "| 名称 | 值 || A | 100 |";
      const output = reconstructCompressedTable(input);
      expect(output).toContain("| 名称 | 值 |");
      expect(output).toContain("| A | 100 |");
      expect(output).toContain("| ------ | ------ |");
    });

    it("重建 3 列表格", () => {
      const input = "| A | B | C || 1 | 2 | 3 || 4 | 5 | 6 |";
      const output = reconstructCompressedTable(input);
      expect(output).toContain("| A | B | C |");
      expect(output).toContain("| 1 | 2 | 3 |");
      expect(output).toContain("| 4 | 5 | 6 |");
      expect(output).toContain("| ------ | ------ | ------ |");
      expect(output).not.toContain("||");
    });

    it("列数不足时补齐空格", () => {
      const input = "| 名称 | 值 || A |";
      const output = reconstructCompressedTable(input);
      // 补齐后第二列留空；空格数与 normalizeSeparatorRow 的 "------" 对齐，使用 flexible 断言
      expect(output).toMatch(/\| A \| *\|/);
    });

    it("普通文本中的 || 不误判", () => {
      const input = "代码示例：const x = a || b;";
      const output = reconstructCompressedTable(input);
      expect(output).toBe(input);
    });

    it("不以 | 开头的 || 文本不误判", () => {
      const input = "A || B || C";
      const output = reconstructCompressedTable(input);
      expect(output).toBe(input);
    });

    it("有分隔行的压缩表格仍走主分支", () => {
      const input = "| 文件 | 说明 || .env | 敏感信息。 |";
      // 这个输入没有分隔行，但让我测试一个明确有分隔行的
      const withSep = "| 名称 | 值 ||------|------|| A | 100 |";
      const output = reconstructCompressedTable(withSep);
      expect(output).toContain("| 名称 | 值 |");
      expect(output).toContain("| A | 100 |");
      expect(output).not.toContain("||");
    });
  });
});

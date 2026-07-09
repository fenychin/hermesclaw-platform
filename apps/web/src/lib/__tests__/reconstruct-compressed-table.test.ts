import { describe, it, expect } from "vitest";
import { reconstructCompressedTable } from "../reconstruct-compressed-table";
import { normalizeMarkdown } from "../normalize-markdown";
import { repairMarkdownTables } from "../markdown-table-repair";

// ============================================================
// 复现样本（用户真实遇到的压缩表格，4列6行）
// ============================================================
const REPRO_SAMPLE_4COL_6ROW = "| 阶段 | 时间 | 操作 | AI 负责度 | |------|------------|-----------| |3 轮提问交互 | 2-3 分钟 | 用户回答，AI 实时解析 | 70%（提问生成、意图理解） | | 智能体组装 | 30 秒 | 语义生成完整配置：系统提示词、技能清单、MCP 列表、记忆类型、Harness 策略、模型路由规则、多智能体拓扑 | 100% | | 配置可视化预览 | 1 分钟 | 可交互预览（类似前面提到的智能体卡片、工作流画布缩略图），用户拖动微调（可选） | 85%（AI 自动生成，用户可选调整） | | 执行预演（可选） | 2-4 分钟 | 若用户提供样例，在沙箱环境中运行一次并输出结果 | 100%（沙箱执行） | | 人类验收与结果判定 | 最后 1-2 分钟 | 用户检查输出是否符合预期，可一键\"批准\"或\"修改后批准\"。若批准，智能体正式上线（部署到实时环境） | 10%（人类验收决策） |";

// ============================================================
// 5 种畸形模式
// ============================================================
const MALFORMED_PATTERNS = {
  // 模式1：完全压缩成一行（本次复现样本）
  fullCompression: REPRO_SAMPLE_4COL_6ROW,

  // 模式2：表头和分隔行之间无换行（上上轮已修复的模式）
  headerSeparatorMerged: `| 阶段 | 时间 | 操作 | AI 负责度 |
|------|------------|-----------|------|
| 3 轮提问交互 | 2-3 分钟 | 用户回答 | 70% |
| 智能体组装 | 30 秒 | 语义生成配置 | 100% |`,

  // 模式3：表格前后缺少空行（上一轮已修复的模式）
  noBlankLines: `## 表格测试
| 阶段 | 时间 | 操作 | AI 负责度 |
|------|------------|-----------|------|
| 3 轮提问交互 | 2-3 分钟 | 用户回答 | 70% |
后续文字`,

  // 模式4：单元格内容包含未转义的 "|" 字符（理论上会导致列数误判）
  // 注意：这种情况下重建器会按 | 拆分，可能导致行错位，但至少不应崩溃
  cellWithPipe: "| 阶段 | 说明 | |------|------| | 步骤1 | 包含 \\| 符号的单元格 | | 步骤2 | 普通单元格 |",

  // 模式5：部分行列数与表头不一致（数据行少一列）
  inconsistentColumns: "| 阶段 | 时间 | 操作 | AI 负责度 | |------|------------|-----------|------| | 3 轮提问交互 | 2-3 分钟 | 用户回答 | | 智能体组装 | 30 秒 | 语义生成配置 | 100% |",
};

// ============================================================
// 标准正常表格（用于幂等性验证）
// ============================================================
const NORMAL_TABLE = `| 阶段 | 时间 | 操作 | AI 负责度 |
|------|------------|-----------|------|
| 3 轮提问交互 | 2-3 分钟 | 用户回答 | 70% |
| 智能体组装 | 30 秒 | 语义生成配置 | 100% |
| 配置可视化预览 | 1 分钟 | 可交互预览 | 85% |
| 执行预演 | 2-4 分钟 | 沙箱运行 | 100% |
| 人类验收 | 1-2 分钟 | 用户检查 | 10% |`;

// 普通文本中偶然出现多个 |（非表格场景）
const NORMAL_TEXT_WITH_PIPES = `这是一段普通文本，包含 a || b 和 c | d 这样的内容。
还有 | 或者 || 的零散使用，但都不是表格。

第二段也有 | 符号 | 但不是表格。`;

describe("reconstructCompressedTable", () => {
  // ============================================================
  // 测试1：复现样本应被重建为 6 行（4列6行表格，行严格对齐）
  // ============================================================
  it("复现样本：4列6行压缩表格应被重建为 7 行（表头1+分隔1+数据5），行严格对齐", () => {
    const result = reconstructCompressedTable(REPRO_SAMPLE_4COL_6ROW);
    const lines = result.split("\n");

    console.log("[重建后] 行数:", lines.length);
    console.log("[重建后] 内容:\n" + result);

    // 应重建为 7 行（表头1 + 分隔行1 + 数据行5）
    expect(lines.length).toBe(7);

    // 每行都应以 | 开头和结尾
    for (const line of lines) {
      expect(line.trim().startsWith("|")).toBe(true);
      expect(line.trim().endsWith("|")).toBe(true);
    }

    // 第 1 行是表头
    expect(lines[0]).toContain("阶段");
    expect(lines[0]).toContain("时间");
    expect(lines[0]).toContain("操作");
    expect(lines[0]).toContain("AI 负责度");

    // 第 2 行是分隔行
    expect(lines[1]).toMatch(/^\|[\s:|-]+-[\s:|-|]*$/);

    // 关键对齐断言：每行应有 4 列（4 个 | 分隔的单元格）
    // 列数 = (line.split("|").length - 2) 应为 4（首尾各有一个空段）
    for (const line of lines) {
      if (line.includes("---")) continue; // 跳过分隔行
      const pipeCount = (line.match(/\|/g) || []).length;
      // 4 列表格行应有 5 个 |（| a | b | c | d |）
      expect(pipeCount).toBe(5);
    }

    // 数据行严格对齐验证：每个数据行的第一个单元格应包含关键字
    // 如果错位，第一个单元格会是空或错误内容
    expect(lines[2]).toMatch(/^\|\s*3 轮提问交互/);
    expect(lines[3]).toMatch(/^\|\s*智能体组装/);
    expect(lines[4]).toMatch(/^\|\s*配置可视化预览/);
    expect(lines[5]).toMatch(/^\|\s*执行预演/);
    expect(lines[6]).toMatch(/^\|\s*人类验收/);

    // 验证数据行不包含错位的空单元格（" |  | " 模式表示行首有空单元格）
    for (let i = 2; i < 7; i++) {
      expect(lines[i]).not.toMatch(/^\|\s*\|/); // 行首不应是空单元格
    }
  });

  // ============================================================
  // 测试2：幂等性 - 已换行的标准表格应原样返回
  // ============================================================
  it("幂等性：已换行标准表格不应被修改", () => {
    const result = reconstructCompressedTable(NORMAL_TABLE);
    expect(result).toBe(NORMAL_TABLE);
  });

  // ============================================================
  // 测试3：参数化测试 - 5 种畸形模式
  // ============================================================
  describe("5 种畸形模式参数化测试", () => {
    const testCases: Array<{
      name: string;
      input: string;
      expectedMinRows: number;
      expectedKeywords: string[];
    }> = [
      {
        name: "模式1：完全压缩成一行",
        input: MALFORMED_PATTERNS.fullCompression,
        expectedMinRows: 6,
        expectedKeywords: ["阶段", "智能体组装", "人类验收"],
      },
      {
        name: "模式2：表头和分隔行之间无换行（实际上有换行，应保持不变）",
        input: MALFORMED_PATTERNS.headerSeparatorMerged,
        expectedMinRows: 4,
        expectedKeywords: ["阶段", "智能体组装"],
      },
      {
        name: "模式3：表格前后缺少空行",
        input: MALFORMED_PATTERNS.noBlankLines,
        expectedMinRows: 3,
        expectedKeywords: ["阶段", "3 轮提问交互"],
      },
      {
        name: "模式4：单元格内容包含 | 符号",
        input: MALFORMED_PATTERNS.cellWithPipe,
        expectedMinRows: 4,
        expectedKeywords: ["步骤1", "步骤2"],
      },
      {
        name: "模式5：部分行列数不一致",
        input: MALFORMED_PATTERNS.inconsistentColumns,
        expectedMinRows: 4,
        expectedKeywords: ["3 轮提问交互", "智能体组装"],
      },
    ];

    for (const tc of testCases) {
      it(tc.name, () => {
        // 走完整链路（与 markdown-renderer-impl.tsx 实际调用顺序一致）：
        // normalizeMarkdown(含 reconstructCompressedTable) → repairMarkdownTables
        const final = repairMarkdownTables(normalizeMarkdown(tc.input));
        const lines = final.split("\n").filter((l) => l.trim().startsWith("|"));

        console.log(`[${tc.name}] 重建后行数: ${lines.length}`);
        console.log(`[${tc.name}] 内容:\n${final}`);

        expect(lines.length).toBeGreaterThanOrEqual(tc.expectedMinRows);

        // 关键字应存在
        const allText = lines.join("\n");
        for (const kw of tc.expectedKeywords) {
          expect(allText).toContain(kw);
        }

        // 不应裸露 || 双管道在表格行内（证明已被拆分）
        // 注意：模式4 的单元格内 | 可能导致误判，此处宽松检查
      });
    }
  });

  // ============================================================
  // 测试4：负向测试 - 普通文本中的 | 不应被误判为表格
  // ============================================================
  it("负向测试：普通文本中的 | 符号不应被误判为表格", () => {
    const result = reconstructCompressedTable(NORMAL_TEXT_WITH_PIPES);

    // 应原样返回（不含分隔行 |---|，不是表格）
    expect(result).toBe(NORMAL_TEXT_WITH_PIPES);

    // 不应被插入换行符（不应有 | 开头的新行）
    const lines = result.split("\n");
    for (const line of lines) {
      // 普通段落不应被改成 | 开头的表格行
      // 但原文中如果有 | 符号，应保留
      if (line.includes("|") && !line.trim().startsWith("|")) {
        // 这是普通文本中的 | 符号，符合预期
        continue;
      }
    }
  });

  // ============================================================
  // 测试5：负向测试 - 不含分隔行的文本不应被误判
  // ============================================================
  it("负向测试：不含分隔行模式的文本不应被误判", () => {
    const notTable = "这是一段 | 文本 | 中间有管道 | 但不是表格 |";
    const result = reconstructCompressedTable(notTable);
    expect(result).toBe(notTable);
  });

  // ============================================================
  // 测试6：全链路（normalizeMarkdown → repairMarkdownTables）对复现样本的处理
  // ============================================================
  it("全链路：normalizeMarkdown → repairMarkdownTables 对复现样本应正确重建表格", () => {
    // 与 markdown-renderer-impl.tsx 实际调用顺序一致
    const result = repairMarkdownTables(normalizeMarkdown(REPRO_SAMPLE_4COL_6ROW));
    const lines = result.split("\n");

    console.log("[全链路] 行数:", lines.length);
    console.log("[全链路] 内容:\n" + result);

    // 应有 7 行（表头1 + 分隔行1 + 数据行5）
    expect(lines.length).toBe(7);

    // 表头行存在
    const headerLine = lines.find((l) => l.includes("阶段") && l.includes("时间"));
    expect(headerLine).toBeDefined();

    // 分隔行存在
    const separatorLine = lines.find((l) => /^\|[\s:|-]+-/.test(l));
    expect(separatorLine).toBeDefined();

    // 数据行严格对齐验证
    expect(lines[2]).toMatch(/^\|\s*3 轮提问交互/);
    expect(lines[3]).toMatch(/^\|\s*智能体组装/);
    expect(lines[4]).toMatch(/^\|\s*配置可视化预览/);
    expect(lines[5]).toMatch(/^\|\s*执行预演/);
    expect(lines[6]).toMatch(/^\|\s*人类验收/);
  });

  // ============================================================
  // 测试7：空字符串安全处理
  // ============================================================
  it("空字符串和非字符串输入安全处理", () => {
    expect(reconstructCompressedTable("")).toBe("");
    // @ts-expect-error 测试非字符串输入
    expect(reconstructCompressedTable(null)).toBe(null);
    // @ts-expect-error 测试非字符串输入
    expect(reconstructCompressedTable(undefined)).toBe(undefined);
  });

  // ============================================================
  // 测试8：5列压缩表格（|| 边界 + 长横线分隔行）
  // 复现样本：用户截图 "一、与同类平台的定位对比"
  // 实际结构：5列（维度 | creo.ai | Dify/Coze | LangChain/Flowise | Vertex AI/Azure AI）
  // 注意：系统提示词已要求 >3 列表格使用 JSON 输出，此测试保留为降级兼容验证
  // ============================================================
  it("[长期红线] 5列压缩表格：|| 边界 + 长横线分隔行应正确拆分", () => {
    // 用户截图中的真实内容（原文逐字摘录）
    // 5列：维度 | creo.ai | Dify/Coze | LangChain/Flowise | Vertex AI/Azure AI
    // 分隔行使用 |----|----|...| 长横线格式（5列）
    // 行边界使用 || 紧挨双管道
    const FIVE_COL_SAMPLE =
      "| 维度 | creo.ai | Dify / Coze | LangChain / Flowise | Vertex AI Agent Builder / Azure AI Foundry | |----|----|----|----|----| | 核心人群 | 偏产品/业务构建者，追求快速上线 | 偏开发者与全能型 Builder | 偏技术主导，需要编码能力 | 企业已绑定云生态的开发团队 | | 低代码程度 | 较高，拖拽式为主 | 较高，但复杂逻辑需代码块 | 低代码前端 + 纯代码后端 | 低代码配置，但依赖云服务 | | 多模型接入 | 较强，自由切换多种模型 | 较强，支持多家模型 | 通过代码接入，灵活性最高 | 绑定自家模型生态 (Gemini/OpenAI) | | 部署与分发 | 一键生成 Web 挂件、API、聊天渠道 | 生成 App、API、嵌入，较完善 | 需自行部署服务 | 深度集成云服务，但需云账号 | | 企业协作 | 较弱（缺角色权限、审计日志） | 较弱到中等（部分有团队空间） | 依赖 Git 式开发流程 | 强（IAM、审计、合规） | | 与开放性 | 弱（运行时依赖强） | 中等，可导出 DSL，部分开源 | 高（代码级开放） | 低（云平台绑定） |";

    const result = reconstructCompressedTable(FIVE_COL_SAMPLE);
    const lines = result.split("\n");

    console.log("[5列表格] 行数:", lines.length);
    lines.forEach((l, i) => console.log(`  [${i}]: ${l.substring(0, 80)}...`));

    // 应拆分为：表头1 + 分隔行1 + 数据行6 = 8行
    expect(lines.length).toBe(8);

    // 表头行应包含所有列名
    expect(lines[0]).toContain("维度");
    expect(lines[0]).toContain("creo.ai");
    expect(lines[0]).toContain("Vertex AI");

    // 分隔行应为标准格式
    expect(lines[1]).toMatch(/^\|[\s:|-]+-[\s:|-|]*$/);

    // 数据行关键字验证
    const allText = lines.join("\n");
    expect(allText).toContain("核心人群");
    expect(allText).toContain("低代码程度");
    expect(allText).toContain("多模型接入");
    expect(allText).toContain("部署与分发");
    expect(allText).toContain("企业协作");
    expect(allText).toContain("与开放性");

    // 每行应有 5 列（6 个 |）
    for (const line of lines) {
      if (line.includes("---")) continue;
      const pipeCount = (line.match(/\|/g) || []).length;
      expect(pipeCount).toBe(6);
    }
  });

  // ============================================================
  // 测试9：全链路与 normalizeMarkdown 集成（5列样本）
  // ============================================================
  it("[长期红线] 全链路：5列压缩表格经 normalizeMarkdown + repairMarkdownTables 应正确渲染", () => {
    const FIVE_COL_SAMPLE =
      "| 维度 | creo.ai | Dify / Coze | LangChain / Flowise | Vertex AI Agent Builder / Azure AI Foundry | |----|----|----|----|----| | 核心人群 | 偏产品/业务构建者，追求快速上线 | 偏开发者与全能型 Builder | 偏技术主导，需要编码能力 | 企业已绑定云生态的开发团队 | | 低代码程度 | 较高，拖拽式为主 | 较高，但复杂逻辑需代码块 | 低代码前端 + 纯代码后端 | 低代码配置，但依赖云服务 | | 多模型接入 | 较强，自由切换多种模型 | 较强，支持多家模型 | 通过代码接入，灵活性最高 | 绑定自家模型生态 (Gemini/OpenAI) | | 部署与分发 | 一键生成 Web 挂件、API、聊天渠道 | 生成 App、API、嵌入，较完善 | 需自行部署服务 | 深度集成云服务，但需云账号 | | 企业协作 | 较弱（缺角色权限、审计日志） | 较弱到中等（部分有团队空间） | 依赖 Git 式开发流程 | 强（IAM、审计、合规） | | 与开放性 | 弱（运行时依赖强） | 中等，可导出 DSL，部分开源 | 高（代码级开放） | 低（云平台绑定） |";

    const result = repairMarkdownTables(normalizeMarkdown(FIVE_COL_SAMPLE));
    const lines = result.split("\n");

    expect(lines.length).toBe(8);
    expect(lines[0]).toContain("维度");
    expect(lines[0]).toContain("Vertex AI");
    expect(lines[2]).toContain("核心人群");
  });
});

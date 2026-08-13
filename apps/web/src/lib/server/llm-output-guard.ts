/**
 * LLM 输出格式门禁
 *
 * 职责：检测 LLM 回复中违反 Markdown 格式协议的常见问题，
 * 不自动修改内容（避免篡改 AI 原意），只返回问题清单供审计/告警。
 *
 * 与系统提示词规则 F 配套使用：
 * - hermes.md 规则 F
 * - deep-research.md Markdown 格式约束
 */

export interface LlmOutputIssue {
  type:
    | "unclosed-code-fence"
    | "markdown-title-in-code-block"
    | "markdown-table-in-code-block"
    | "markdown-list-in-code-block"
    | "compressed-table-no-separator"
    | "table-missing-separator"
    | "unclosed-bold"
    | "unclosed-inline-code";
  message: string;
  snippet: string;
}

export interface LlmOutputValidationResult {
  ok: boolean;
  issues: LlmOutputIssue[];
}

/**
 * 校验 LLM 生成的 Markdown 输出是否符合系统提示词格式约束
 */
export function validateLlmMarkdownOutput(content: string): LlmOutputValidationResult {
  const issues: LlmOutputIssue[] = [];

  issues.push(...detectUnclosedCodeFences(content));
  issues.push(...detectMarkdownInsideCodeBlocks(content));
  issues.push(...detectMalformedTables(content));
  issues.push(...detectUnclosedInlineMarkers(content));

  return { ok: issues.length === 0, issues };
}

/**
 * 检测未闭合的 ``` 代码块围栏
 */
function detectUnclosedCodeFences(content: string): LlmOutputIssue[] {
  const fenceRegex = /^```\s*\S*/gm;
  const matches = content.match(fenceRegex);
  if (!matches) return [];

  // 只统计 ``` 围栏数量；~``` 不算
  const count = matches.length;
  if (count % 2 === 0) return [];

  return [
    {
      type: "unclosed-code-fence",
      message: `检测到 ${count} 个未配对的 \`\`\` 代码块围栏（奇数），可能导致后续正文被吞入代码块`,
      snippet: matches[matches.length - 1],
    },
  ];
}

/**
 * 检测代码块内是否错误地包含了 Markdown 标题/表格/列表
 */
function detectMarkdownInsideCodeBlocks(content: string): LlmOutputIssue[] {
  const issues: LlmOutputIssue[] = [];
  const codeBlockRegex = /^```[\s\S]*?^```/gm;

  for (const block of content.match(codeBlockRegex) ?? []) {
    const inner = block
      .split("\n")
      .slice(1, -1)
      .map((line) => line.trimEnd());

    for (const line of inner) {
      const trimmed = line.trim();
      if (/^#{1,6}\s+/.test(trimmed)) {
        issues.push({
          type: "markdown-title-in-code-block",
          message: "代码块内出现 Markdown 标题，违反代码块纯净性约束",
          snippet: line.substring(0, 80),
        });
      }
      if (/^\|.*\|$/.test(trimmed)) {
        issues.push({
          type: "markdown-table-in-code-block",
          message: "代码块内出现 Markdown 表格行，违反代码块纯净性约束",
          snippet: line.substring(0, 80),
        });
      }
      if (/^[-*+]\s+/.test(trimmed)) {
        issues.push({
          type: "markdown-list-in-code-block",
          message: "代码块内出现 Markdown 列表项，违反代码块纯净性约束",
          snippet: line.substring(0, 80),
        });
      }
    }
  }

  return issues;
}

/**
 * 检测畸形 Markdown 表格
 */
function detectMalformedTables(content: string): LlmOutputIssue[] {
  const issues: LlmOutputIssue[] = [];

  // 提取所有看起来像表格的连续行
  const lines = content.split("\n");
  const tableBlocks: { start: number; lines: string[] }[] = [];
  let current: { start: number; lines: string[] } | null = null;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    const looksLikeTable = /^\|.*\|$/.test(line) || /^\|.*\|\|.*\|$/.test(line);

    if (looksLikeTable) {
      if (!current) {
        current = { start: i, lines: [] };
      }
      current.lines.push(line);
    } else if (current) {
      tableBlocks.push(current);
      current = null;
    }
  }
  if (current) tableBlocks.push(current);

  for (const block of tableBlocks) {
    const hasSeparator = block.lines.some((line) => /^\|[\s:|-]+\|/.test(line));
    const hasDoublePipe = block.lines.some((line) => line.includes("||"));

    if (hasDoublePipe && !hasSeparator) {
      issues.push({
        type: "compressed-table-no-separator",
        message: "检测到无分隔行的压缩表格（使用 || 分隔行），违反 Markdown 表格标准格式",
        snippet: block.lines[0].substring(0, 80),
      });
    } else if (!hasSeparator && block.lines.length > 1) {
      issues.push({
        type: "table-missing-separator",
        message: "检测到 Markdown 表格缺少分隔行（| --- |），可能导致渲染异常",
        snippet: block.lines[0].substring(0, 80),
      });
    }
  }

  return issues;
}

/**
 * 检测未闭合的行内标记（加粗 / 行内代码）
 */
function detectUnclosedInlineMarkers(content: string): LlmOutputIssue[] {
  const issues: LlmOutputIssue[] = [];

  // 排除代码块后再检测
  const codeBlockRegex = /^```[\s\S]*?^```/gm;
  const cleanContent = content.replace(codeBlockRegex, "");

  const boldCount = (cleanContent.match(/\*\*/g) ?? []).length;
  if (boldCount % 2 !== 0) {
    issues.push({
      type: "unclosed-bold",
      message: "检测到未闭合的 ** 加粗标记（奇数个），可能导致后续文本被错误加粗",
      snippet: "**",
    });
  }

  const inlineCodeCount = (cleanContent.match(/`/g) ?? []).length;
  if (inlineCodeCount % 2 !== 0) {
    issues.push({
      type: "unclosed-inline-code",
      message: "检测到未闭合的 ` 行内代码标记（奇数个），可能导致后续文本被错误渲染",
      snippet: "`",
    });
  }

  return issues;
}

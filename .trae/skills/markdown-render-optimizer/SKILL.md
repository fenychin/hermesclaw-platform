---
name: "markdown-render-optimizer"
description: "Optimizes the frontend Markdown rendering pipeline for LLM-generated malformed content (compressed tables, unclosed fences, streaming flicker). Invoke when Markdown output has layout corruption, table garbling, or streaming instability."
---

# Markdown Render Optimizer

HermesClaw 前端 Markdown 渲染优化 skill。参考 ClawHub `@crispyangles/markdown-toolkit` 的 "broken formatting fixer" 思路，但针对 React + react-markdown 流式渲染场景进行定制。

## 1. 何时调用

- 用户反馈 Markdown 输出格式混乱、表格乱码、代码块/加粗未闭合
- 流式输出时内容闪烁、表格抖动、长内容卡顿
- 需要新增 LLM 模型适配或新的畸形输出模式
- 修改任何 `normalize-markdown.ts` / `markdown-table-repair.ts` / `reconstruct-compressed-table.ts` / `markdown-renderer-impl.tsx` / `markdown-blocks.tsx` 前

## 2. 项目渲染管线（v3.44.03-dev）

```
LLM 输出
  → normalizeMarkdown()           [apps/web/src/lib/normalize-markdown.ts]
    → reconstructCompressedTable  [apps/web/src/lib/reconstruct-compressed-table.ts]
    → fixAtxHeadingSpacing
    → fixListItemSpacing
    → wrapAsciiArt
    → closeUnclosedCodeFences
    → closeUnclosedBold
    → ensureTableBlankLines
  → repairMarkdownTables()        [apps/web/src/lib/markdown-table-repair.ts]
    → validateTableIntegrity
  → MarkdownBlocks (memoized)     [apps/web/src/components/common/markdown/markdown-blocks.tsx]
    → splitMarkdownIntoBlocks
    → MarkdownBlock (React.memo, per-block)
      → ReactMarkdown + remark-gfm + remark-math + rehype-katex + rehype-highlight
        → custom components
  → MarkdownErrorBoundary         [apps/web/src/components/common/markdown-renderer.tsx]
  → DOM
```

**调用顺序不可变**：`repairMarkdownTables(normalizeMarkdown(content))`。`reconstructCompressedTable` 必须在 `repairMarkdownTables` 之前，因为压缩表格需要先被拆成多行。

## 3. 已知 LLM 错误模式与修复函数

| 模式 | 描述 | 修复函数 | 典型模型 |
|------|------|----------|----------|
| A | 多行表格压缩成单行（含分隔行） | `reconstructCompressedTable` | GPT |
| B | 分隔行带冒号对齐符 `\|:---:\|` | `locateSeparator` | Claude |
| C | 行边界用 `\|\|` 紧挨双管道 | `splitDataRows` 规范化 `\|\|` → `\| \|` | 多模型 |
| D | 表格紧邻标题无空行 | `ensureTableBlankLines` | DeepSeek |
| E | 列表项 `-` 后缺空格 | `fixListItemSpacing` | Qwen |
| F | 标题 `##` 后缺空格 | `fixAtxHeadingSpacing` | 多模型 |
| G | 代码块围栏未闭合 | `closeUnclosedCodeFences` | 流式输出 |
| H | 加粗 `**` 计数为奇数 | `closeUnclosedBold` | 流式输出 |
| I | 无分隔行的单行压缩表格 `\| 文件 \| 说明 \|\| .env \| ... \|` | `isCompressedTableWithoutSeparator` + `reconstructNoSeparatorTable` | 多模型 |

新增模型适配时，必须先在该表中补充一行，并补充对应 `[长期红线]` 测试用例。

## 4. 分块 memo 架构（LibreChat 借鉴）

LibreChat 的核心优势是**分块 memo 化渲染**，解决流式抖动：
- `splitMarkdownIntoBlocks()` 使用 `mdast-util-from-markdown` 将完整文本解析为语法树，按顶层节点切片
- `MarkdownBlock` 使用 `React.memo` + 自定义比较函数，仅 `content` / `codeBaseIndex` / `artifactBaseIndex` 变化时重渲染
- 流式输出中，只有最后一块重新解析，已完成的表格/代码块保持 memoized

**禁止**直接全量克隆 LibreChat：依赖版本（react-markdown v9 vs v10、React 18 vs 19）、数据模型（content parts 数组 vs 单一字符串）、状态管理（recoil/jotai vs zustand）均不兼容。

## 5. 修改约束

1. **先跑基线测试**：修改 `normalize-markdown.ts` / `markdown-table-repair.ts` / `reconstruct-compressed-table.ts` 前，必须先运行全部测试确认绿色
2. **新增规则必须配测试**：每个新修复规则必须补充 `[长期红线]` 测试用例
3. **幂等性**：所有修复函数对正常 Markdown 内容保持幂等
4. **禁止破坏语义**：不能删除或修改已有闭合语法的语义
5. **顶层字段**：`MarkdownRenderer` 组件接口 `{ content: string }` 为公共契约，禁止破坏性变更
6. **AGENTS.md 同步**：新增错误模式后，同步更新 AGENTS.md §11.3 和 §11.4 的用例数

## 6. 调试清单

遇到新乱码时按以下顺序排查：

- [ ] 获取原始 Markdown 文本（不是截图）
- [ ] 在 `normalize-markdown.test.ts` 用该文本跑 `normalizeMarkdown()`，确认预处理输出
- [ ] 检查 `repairMarkdownTables()` 后输出
- [ ] 检查是否是**代码块内包含 Markdown**——若是，属于 LLM 输出质量问题，不能由渲染器自动"解救"
- [ ] 检查是否命中 9 种已知模式之一
- [ ] 若未命中，按模式 I 的思路新增预处理步骤

## 7. 上游参考

- ClawHub `@crispyangles/markdown-toolkit`：提供 "broken formatting fixer" 思路，即把 Markdown 修复视为独立的格式修复阶段。HermesClaw 的实现更聚焦：修复阶段前置到预处理层，与 react-markdown 渲染管线紧密集合并保证流式性能。
- LibreChat `splitMarkdownIntoBlocks`：分块 memo 化渲染方案来源，用于替代全量重渲染。

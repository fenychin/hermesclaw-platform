/**
 * Markdown 顶层分块器（Block Splitter）
 *
 * 核心思路（移植自 LibreChat splitMarkdown.ts，MIT 协议）：
 *   用 mdast 语法树解析（非正则），按顶层节点 position.offset 切片，
 *   使每块成为独立的渲染单元，配合 React.memo 实现「流式输出时只有最后一块重渲染」。
 *
 * 适配点（相对 LibreChat 原版）：
 *   - 仅保留 GFM 扩展（项目当前无 directive/math 需求由 split 层处理；math 由 remark-math 插件层处理）
 *   - 移除 artifact / codeBlockIndex 计数（当前项目无 Artifact / 可执行 CodeBlock 概念）
 *   - 保留 reference/footnote definition 与 html 块的「整段渲染」回退
 *
 * 三域归属：前端渲染层（纯函数，无副作用）
 */

import { gfm } from "micromark-extension-gfm";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { fromMarkdown } from "mdast-util-from-markdown";

export type MarkdownBlock = {
  /** 顶层块的精确源切片 */
  raw: string;
};

type MdastNode = {
  type: string;
  children?: MdastNode[];
  position?: { start?: { offset?: number }; end?: { offset?: number } };
};

/**
 * 判断节点子树是否包含 reference / footnoteDefinition
 * 这类定义是文档级作用域，分块后会失去上下文，必须整段渲染
 */
const containsDefinition = (node: MdastNode): boolean => {
  if (node.type === "definition" || node.type === "footnoteDefinition") {
    return true;
  }
  return (node.children ?? []).some(containsDefinition);
};

/**
 * 用与渲染管线一致的结构化构造解析 markdown 为 mdast 树
 * 仅启用 GFM（表格/删除线/任务列表/autolink），与 react-markdown 的 remark-gfm 对齐
 */
const parseToMdast = (content: string): MdastNode =>
  fromMarkdown(content, {
    extensions: [gfm()],
    mdastExtensions: [gfmFromMarkdown()],
  }) as unknown as MdastNode;

/**
 * 将 markdown 字符串拆分为顶层块，返回每块的精确源切片。
 *
 * 完成的块在流式更新中产生字节相同的切片，使 per-block memoization 有效：
 * 从一个 token 到下一个 token，只有最后一块（仍在增长）会变化。
 *
 * 块间空白（空行）不属于任何节点的 span，会被丢弃；
 * 块级元素自带 margin，独立渲染每块在视觉上等价于渲染整段。
 */
export function splitMarkdownIntoBlocks(content: string): MarkdownBlock[] {
  if (!content) {
    return [];
  }

  const tree = parseToMdast(content);
  const children = tree.children ?? [];

  if (children.length === 0) {
    return [{ raw: content }];
  }

  // per-block 渲染丢失文档全局上下文，以下情况必须整段渲染：
  //  - reference / footnoteDefinition 是文档级作用域，分块后会渲染为字面文本
  //  - 顶层 raw HTML 块（未启用 rehypeRaw），相邻 HTML 块间的分隔会被丢弃
  const requiresWholeMessage = children.some(
    (node) => node.type === "html" || containsDefinition(node),
  );

  if (requiresWholeMessage) {
    return [{ raw: content }];
  }

  const blocks: MarkdownBlock[] = [];
  for (const node of children) {
    const start = node.position?.start?.offset;
    const end = node.position?.end?.offset;
    // position 缺失时无法精确切片，回退为整段渲染
    if (start == null || end == null) {
      return [{ raw: content }];
    }
    blocks.push({ raw: content.slice(start, end) });
  }

  return blocks;
}

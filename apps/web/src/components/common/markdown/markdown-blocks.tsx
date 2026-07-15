"use client";

/**
 * Markdown 分块 memo 化渲染器
 *
 * 核心思路（移植自 LibreChat MarkdownBlocks.tsx，MIT 协议）：
 *   将消息拆分为顶层块，每块独立渲染并 memo 化。
 *   流式输出时，只有最后一块（仍在增长的块）会重新解析，已完成的表格/代码块保持 memoized 不抖动。
 *
 * 适配点（相对 LibreChat 原版）：
 *   - 移除 CodeBlockProvider / ArtifactProvider（当前项目无此概念）
 *   - 移除 codeBlockIndex / artifactBaseIndex 索引传递
 *   - 简化比较函数为 content 单字段比较
 *
 * 三域归属：前端渲染层
 */

import { memo, useMemo, type ElementType } from "react";
import ReactMarkdown from "react-markdown";
import type { PluggableList } from "unified";
import { splitMarkdownIntoBlocks } from "@/lib/markdown/split-markdown-into-blocks";

type SharedProps = {
  remarkPlugins: PluggableList;
  rehypePlugins: PluggableList;
  components: { [nodeType: string]: ElementType };
  tableColumnCounts?: number[];
  tableIndexRef?: { current: number };
};

type MarkdownBlockProps = SharedProps & {
  content: string;
};

/**
 * 渲染单个顶层 markdown 块。
 * memo 化：content 不变时跳过重新解析与渲染。
 * 流式追加场景下，已完成块的 content 字节相同，仅最后一块变化。
 */
const MarkdownBlock = memo(
  function MarkdownBlock({
    content,
    remarkPlugins,
    rehypePlugins,
    components,
  }: MarkdownBlockProps) {
    return (
      <ReactMarkdown
        remarkPlugins={remarkPlugins}
        rehypePlugins={rehypePlugins}
        components={components}
      >
        {content}
      </ReactMarkdown>
    );
  },
  (prev, next) => prev.content === next.content,
);

MarkdownBlock.displayName = "MarkdownBlock";

type MarkdownBlocksProps = SharedProps & {
  content: string;
};

/**
 * 拆分消息为顶层块并独立渲染每块。
 * 流式输出时只有最后一块重新解析，其余块保持 memoized。
 */
const MarkdownBlocks = memo(function MarkdownBlocks({
  content,
  remarkPlugins,
  rehypePlugins,
  components,
}: MarkdownBlocksProps) {
  const blocks = useMemo(() => splitMarkdownIntoBlocks(content), [content]);

  return (
    <>
      {blocks.map((block, index) => (
        // key 仅用 index：append-only 流式下已完成块的 index 稳定，memo 生效；
        // 块内容插入（非追加）会 shift index 触发 remount，但流式输出是 append-only 场景
        <MarkdownBlock
          key={index}
          content={block.raw}
          remarkPlugins={remarkPlugins}
          rehypePlugins={rehypePlugins}
          components={components}
        />
      ))}
    </>
  );
});

MarkdownBlocks.displayName = "MarkdownBlocks";

export default MarkdownBlocks;

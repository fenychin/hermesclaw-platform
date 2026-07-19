"use client";

import { memo, useMemo } from "react";
import { Streamdown } from "streamdown";
import { code as codePlugin } from "@streamdown/code";
import { cjk as cjkPlugin } from "@streamdown/cjk";
import { stripInternalReasoningHeaders } from "@/lib/normalize-markdown";
import { ExternalLinkGuardModal } from "@/components/common/external-link-guard";

// 加载 Streamdown 样式
import "streamdown/styles.css";

/**
 * StreamdownRenderer —— 基于 Vercel Streamdown 的流式 Markdown 渲染器
 *
 * 方案 B 止血：Streamdown 作为唯一渲染器。
 *
 * Streamdown 内置（不再自研）：
 * - remend：未闭合 Markdown 语法自动修复（流式中不崩溃）
 * - Shiki：代码语法高亮
 * - GFM 表格解析（不需要自研列数推断/补位）
 * - KaTeX 数学公式
 * - 表格/代码块复制、下载控件
 * - CJK 中日韩文本优化
 *
 * 保留的内容安全预处理（非格式猜测，属于内容可见性分级）：
 * - stripInternalReasoningHeaders：截断 LLM 泄露的内部推理标题
 *   （防止 reasoning 当作用户内容显示，属于日志隔离职责）
 *
 * 已移除的自研 guess 逻辑（交给 Streamdown/remend 处理）：
 * - reconstructCompressedTable：压缩表格列数猜测
 * - fixHeadingBoldSpacing / fixOrphanedBold / closeUnclosedBold：加粗闭合猜测
 * - fixSeparatorRowSpacing / fixMalformedSeparator：分隔行格式猜测
 * - reconstructCompressedAsciiArt / wrapAsciiArt：ASCII art 行边界猜测
 * - fixQuadAsterisk / ensureTableBlankLines：格式修补猜测
 */
function StreamdownRendererImpl({ content, isStreaming = false }: { content: string; isStreaming?: boolean }) {
  // 仅做内容安全预处理（截断内部推理泄露），不做格式猜测
  const safeContent = useMemo(() => stripInternalReasoningHeaders(content), [content]);

  return (
    <div className="text-sm leading-7 text-foreground/90 min-w-0 max-w-full">
      <Streamdown
        mode={isStreaming ? "streaming" : "static"}
        isAnimating={isStreaming}
        animated={isStreaming ? { animation: "fadeIn", duration: 200 } : false}
        parseIncompleteMarkdown={isStreaming}
        plugins={{
          code: codePlugin,
          cjk: cjkPlugin,
        }}
        // 启用 mermaid 架构图/流程图/时序图渲染（依赖 mermaid@^11.12.2，Streamdown 2.5.0 内置支持）
        mermaid={{
          config: {
            theme: "dark",
            themeVariables: {
              background: "#18181b",
              primaryColor: "#7c5cff",
              primaryTextColor: "#c4c4c6",
              primaryBorderColor: "#2a2a31",
              lineColor: "#52525b",
              secondaryColor: "#202024",
              tertiaryColor: "#18181b",
            },
          },
        }}
        controls={{
          table: { copy: true, download: true, fullscreen: true },
          code: { copy: true, download: true },
          mermaid: { copy: true, download: true, fullscreen: true, panZoom: true },
        }}
        lineNumbers={false}
        // UX-4：启用 Streamdown 内置外链安全弹窗（方案 A：前端轻量验证）
        // onLinkCheck 恒 true，由 renderModal 内部统一判断是否拦截并提示，避免误伤。
        linkSafety={{
          enabled: true,
          onLinkCheck: () => true,
          renderModal: (props) => <ExternalLinkGuardModal {...props} />,
        }}
      >
        {safeContent}
      </Streamdown>
    </div>
  );
}

export const StreamdownRenderer = memo(StreamdownRendererImpl);

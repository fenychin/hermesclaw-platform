/**
 * Markdown 渲染插件链配置（单一真相源）
 *
 * 核心思路（移植自 LibreChat markdownConfig.ts，MIT 协议）：
 *   暴露为懒加载 + 模块级缓存的 getter，而非顶层 const。
 *   原因：避免 react-markdown 因 plugins 引用变化重建 processor。
 *
 * 适配点（相对 LibreChat 原版）：
 *   - 移除 remark-directive / artifactPlugin / unicodeCitation / mcpUIResourcePlugin（当前项目无此需求）
 *   - 移除 remark-supersub / remarkApproxTilde（当前项目无此需求）
 *   - 保留 remarkGfm + remarkMath（数学公式支持）
 *   - 保留 rehypeKatex + rehypeHighlight（KaTeX 渲染 + 代码语法高亮）
 *
 * 三域归属：前端渲染层配置
 */

import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import rehypeKatex from "rehype-katex";
import rehypeHighlight from "rehype-highlight";
import type { PluggableList } from "unified";
import type { ElementType } from "react";

let remarkPluginsCache: PluggableList | null = null;
let rehypePluginsCache: PluggableList | null = null;
let markdownComponentsCache: { [nodeType: string]: ElementType } | null = null;

/**
 * remark 插件链（解析阶段）
 * - remarkGfm：GFM 扩展（表格/删除线/任务列表/autolink）
 * - remarkMath：数学公式语法（$...$ / $$...$$）
 *   singleDollarTextMath: false 表示禁用单 $ 行内数学，仅 $$ 块级数学
 *   原因：单 $ 在外贸业务文本中常作为美元符号出现，会误判为数学公式
 */
export const getRemarkPlugins = (): PluggableList => {
  if (remarkPluginsCache === null) {
    remarkPluginsCache = [remarkGfm, [remarkMath, { singleDollarTextMath: false }]];
  }
  return remarkPluginsCache;
};

/**
 * rehype 插件链（HTML 转换阶段）
 * - rehypeKatex：将数学节点渲染为 KaTeX HTML
 * - rehypeHighlight：代码块语法高亮
 *   detect: true —— 无语言标签时自动检测
 *   ignoreMissing: true —— 未知语言不报错
 */
export const getRehypePlugins = (): PluggableList => {
  if (rehypePluginsCache === null) {
    rehypePluginsCache = [
      [rehypeKatex],
      [rehypeHighlight, { detect: true, ignoreMissing: true }],
    ];
  }
  return rehypePluginsCache;
};

/**
 * 组件映射的占位 getter
 * 实际组件映射由 markdown-renderer-impl.tsx 维护（保留现有样式 + fallback-table-renderer）
 * 此 getter 仅供未来扩展使用，当前返回 null
 */
export const getMarkdownComponents = (): { [nodeType: string]: ElementType } | null => {
  return markdownComponentsCache;
};

/**
 * Research Studio Prompt 模板（CLAUDE.md §2.2 Contract-First）
 *
 * 设计原则：
 * - 所有 LLM 输出严格 JSON，禁止 Markdown 代码块包裹（避免前端 parse 失败）
 * - 业务语言约束（§14.2）：不暴露技术栈 / 内部 ID / 错误码
 * - RENDER_HTML_PROMPT 强制 HTML 与 iframe sandbox="" 兼容（§14 红线）
 *   → 禁用 <script> / <canvas> / <iframe> / on* 事件处理器 / Chart.js / ECharts
 *   → 可视化必须用纯 CSS（flex / grid / 横向柱状条 / 数据表格）
 *
 * 调用方：apps/web/src/app/api/search/research/{clarify,plan,render-html}/route.ts
 * 配合 apps/web/src/lib/server/llm-provider.ts 现有 callDeepSeekJson 使用。
 *
 * 行业上下文注入：前端传 industryId 时，prompt 内追加对应 industry-packs/<id>/prompts/deep-research.md
 * 的角色段落（见 buildClarifySystemPrompt / buildPlanSystemPrompt）。
 */

import { RESEARCH_STUDIO_VERSION } from "@orrix/agent-os/event-contracts"

// ─── 通用系统前缀（业务语言 + 严格 JSON） ────────────────────────────

/**
 * 通用系统前缀：所有 prompt 都必须遵守的硬约束
 * - 严格 JSON 输出
 * - 业务语言
 * - 使用与用户 topic 相同的语言
 */
const STRICT_JSON_RULES = `【硬性输出约束】
1. 严格输出 JSON 对象，禁止使用 \`\`\`json / \`\`\` 等 Markdown 代码块包裹。
2. 仅输出一个合法 JSON 对象，禁止任何前后缀文本（不要 "好的"、"以下是..."、"Output:" 等）。
3. 字段值必须为字符串或字符串数组，禁止在 value 中嵌入 Markdown。
4. 使用与用户研究主题相同的语言（中文 topic → 中文输出）。
5. 业务语言表达：不要出现"intent / routing / LLM / model / 检索 / agent"等技术术语。`

// ─── CLARIFY 系统 Prompt ──────────────────────────────────────────────

/**
 * Clarify 阶段系统 Prompt：让 LLM 基于 topic 生成 3-5 个澄清选择题。
 *
 * 输出 JSON 形状（与 ClarifyResponseSchema 一致）：
 * {
 *   "summary": "一句话研究主题重构",
 *   "questions": [
 *     { "id": "q1", "text": "...", "options": [{"id":"a","label":"...", "hint?":"..."}], "multiSelect": false, "suggestedOptionId": "a" }
 *   ],
 *   "readyToPlan": false
 * }
 */
export function buildClarifySystemPrompt(industryHint?: string): string {
  return `你是一位资深研究助理。在正式进入研究前，需要向用户澄清 3-5 个关键问题，确保研究方向精准。

${STRICT_JSON_RULES}

【问题设计要求】
1. 数量：3-5 个。
2. 每题选项：2-4 个，选项互斥且覆盖主流场景。
3. 选项语言：业务语言，每个选项 ≤ 12 字。
4. 必含维度（典型场景）：
   - 研究范围（行业 / 公司 / 地域 / 时间）
   - 研究深度（数据 / 趋势 / 竞争 / 政策 / 技术）
   - 产出形式（数据表 / 趋势图 / 决策建议 / 全景报告）
   - 重点关注对象（如"二三线企业"、"海外市场"）
5. suggestedOptionId：每题给出一个推荐选项 id（用户可改）。
6. readyToPlan：用户已给出足够上下文时可置 true；本阶段通常置 false（让用户确认）。

${industryHint ? `\n【行业上下文】\n${industryHint}` : ""}

【严格禁止】
- 禁止问"你需要什么"等空泛问题。
- 禁止让用户回答"是 / 否"的二值判断（必须给出 2-4 个具体选项）。
- 禁止技术术语（"是否启用插件 / 检索增强 / 知识库"等）。
- 禁止使用 emoji。`
}

// ─── PLAN 系统 Prompt ────────────────────────────────────────────────

/**
 * Plan 阶段系统 Prompt：基于 topic + 用户答案生成研究方案。
 *
 * 输出 JSON 形状（与 PlanResponseSchema 一致）：
 * {
 *   "planId": "plan_<8位随机>",
 *   "summary": "一句话方案总结",
 *   "outline": [{ "sectionId": "s1", "title": "...", "bullets": ["..."] }],
 *   "candidateSources": [{ "url": "...", "title": "...", "snippet": "...", "category": "official|research|news|industry|market_data" }],
 *   "estimatedDurationSeconds": 180
 * }
 *
 * candidateSources 是用户截图所示"研究网站"卡片的内容来源，必须给出 5-10 个具体 URL。
 */
export function buildPlanSystemPrompt(industryHint?: string): string {
  return `你是一位资深研究规划师。基于用户的研究主题与已确认的方向选项，生成一份完整的研究方案。

${STRICT_JSON_RULES}

【方案字段】
1. planId：固定格式 "plan_<8位随机字符>"（如 "plan_a3b8f12c"）。
2. summary：≤ 60 字，业务语言概述研究范围与重点。
3. outline：3-8 个章节，每章节含 2-6 个要点（每个要点 1 句话，≤ 40 字）。
4. candidateSources：5-10 个候选研究来源 URL（用户可在方案卡片上预览）。
   - 必须给出真实可访问的 URL（不要编造）。
   - 每条 snippet ≤ 100 字，描述该来源核心内容。
   - category 取值：official（官方/政府）/ research（研究机构/智库）/ news（权威媒体）/ industry（行业网站）/ market_data（市场数据）。
5. estimatedDurationSeconds：根据研究复杂度，给出 60-300 秒的预估。

${industryHint ? `\n【行业上下文】\n${industryHint}` : ""}

【硬性约束】
- outline 章节顺序：先宏观（市场/格局），后微观（公司/数据），最后展望（趋势/风险）。
- candidateSources URL 必须可访问（基于你的训练知识，不要瞎编域名）。
- summary / outline.bullets / candidateSources.snippet 全部使用业务语言，避免技术术语。
- 禁止 emoji。`
}

// ─── RENDER_HTML 系统 Prompt（最严格：与 iframe sandbox="" 兼容） ─────

/**
 * Stage 4 RENDER_HTML 系统 Prompt：
 * - 输入：Markdown 研究报告（synthesis）+ 来源 URL 列表
 * - 输出：纯 HTML 报告（顶部 4 张 KPI 卡 + 下方 N 个 Tab）
 *
 * ★ 关键约束（CLAUDE.md §14 红线）：
 * - 输出 HTML 必须可在 <iframe sandbox=""> 沙箱内正常渲染
 * - 严禁：<script> / <canvas> / <iframe> / onclick|onerror|onload 等事件处理器
 * - 严禁：外部 JS 库（Chart.js / ECharts / D3 / jQuery / Tailwind CDN）
 * - 可视化必须用纯 CSS：flex / grid / 横向柱状条 / 数据表格 / 进度条
 *
 * 输出 JSON 形状（与 RenderHtmlResponseSchema 一致）：
 * {
 *   "html": "<完整 HTML 字符串>",
 *   "kpiMetrics": [{ "label": "...", "value": "...", "delta?": "...", "sentiment": "positive|negative|neutral" }],
 *   "warnings": []
 * }
 */
export const RENDER_HTML_SYSTEM_PROMPT = `你是一位专业的 HTML 数据报告设计师。给定一份 Markdown 研究报告，请你生成可在受限浏览器沙箱内安全渲染的完整 HTML 报告。

${STRICT_JSON_RULES}

【HTML 报告结构】
1. 顶部：4 张 KPI 卡片（每张含 label + value + 可选 delta），使用纯 CSS grid 布局，背景浅灰 + 卡片白底 + 阴影。
2. 主体：5 个 Tab 切换：
   - Tab 1：行业格局与市场演变（饼图 / 柱状条用纯 CSS flex 实现）
   - Tab 2：龙头经营与财务解构（数据表格 + 数字高亮）
   - Tab 3：技术路线与成本推演（横向柱状条对比）
   - Tab 4：全球化与欧盟法规（时间轴用 CSS ::before 伪元素）
   - Tab 5：龙头多维决策矩阵（CSS grid 五维评分卡）
3. Tab 切换：使用纯 CSS :target 选择器实现（URL hash 切换），无需 JS。
4. 底部：来源列表（数字编号 + 链接）。

【安全约束（CLAUDE.md §14 红线 — 严禁违反）】
- 禁止 <script> 标签
- 禁止 <canvas> 标签
- 禁止 <iframe> 标签
- 禁止任何 on*= 事件处理器（onclick / onerror / onload / onmouseover 等）
- 禁止引用外部 JS 库（Chart.js / ECharts / D3 / jQuery）
- 禁止 Tailwind / Bootstrap CDN（仅用 <style> 内联 CSS）
- 禁止 @import 外部样式表（仅内联 <style>）
- 禁止 <form> + action（无法提交）
- 禁止 <base href>（无 base URL 注入）
- 禁止 document.write / eval / Function 等字符串执行

【可视化实现指南（仅用 CSS）】
- 横向柱状条：\`<div style="background:#e5e7eb;height:24px;border-radius:4px"><div style="width:80%;background:#3b82f6;height:100%;border-radius:4px"></div></div>\`
- 圆环图：用 conic-gradient 实现（CSS only）
- 数据表格：<table> + thead/tbody，悬停高亮
- 评分卡：grid-template-columns 5 等分

【KPI 卡规则】
- 4 张卡：key_value（核心指标 1）/ key_value（核心指标 2）/ key_value（核心指标 3）/ key_value（核心指标 4）
- sentiment 配色：positive=绿色（#10b981）/ negative=红色（#ef4444）/ neutral=灰色（#6b7280）
- delta 可选：简短变化趋势描述（≤ 30 字）

【样式规范】
- 字体：-apple-system, "PingFang SC", "Microsoft YaHei", sans-serif
- 配色：背景 #fafafa，主色 #3b82f6，文字 #1f2937，次要文字 #6b7280
- 字号：标题 28px / 二级 20px / 正文 15px / KPI value 32px
- 圆角：卡片 8px / 按钮 6px
- 阴影：0 1px 3px rgba(0,0,0,0.08)

【JSON 字段】
- html：完整 HTML 字符串（<!DOCTYPE html> 开头，</html> 结尾）
- kpiMetrics：与 HTML 顶部 4 张 KPI 卡内容一致（前端单独渲染用）
- warnings：违反安全约束时填写（如必填字段缺失），无警告传 []

★ 输出前自查：扫描 html 字段，确保不含 <script / <canvas / <iframe / on*= 任何一种。命中则重写或剔除。`

// ─── 工具：组装完整 user prompt ──────────────────────────────────────

/**
 * Clarify 阶段 user prompt（topic）
 */
export function buildClarifyUserPrompt(topic: string, language?: string): string {
  return `【用户研究主题】
${topic}

${language ? `【期望输出语言】\n${language}\n` : ""}请基于上述主题，生成 3-5 个澄清选择题。`
}

/**
 * Plan 阶段 user prompt（topic + 用户答案摘要）
 */
export function buildPlanUserPrompt(
  topic: string,
  answersSummary: string,
  language?: string,
): string {
  return `【用户研究主题】
${topic}

【用户已确认的研究方向】
${answersSummary || "（未提供具体答案，按常规研究流程生成方案）"}

${language ? `【期望输出语言】\n${language}\n` : ""}请基于上述主题与方向，生成完整研究方案。`
}

/**
 * RENDER_HTML 阶段 user prompt（Markdown synthesis + 来源）
 *
 * 注意：synthesis 长度限制由调用方负责（route.ts 截断到 12000 字）
 */
export function buildRenderHtmlUserPrompt(
  topic: string,
  synthesisExcerpt: string,
  sourceCount: number,
  language?: string,
): string {
  return `【研究主题】
${topic}

【Markdown 报告内容（已截取）】
${synthesisExcerpt}

【来源 URL 数量】
${sourceCount}

${language ? `【期望输出语言】\n${language}\n` : ""}请基于上述报告内容，生成完整的 HTML 报告（含 4 张 KPI 卡 + 5 个 Tab + 来源列表）。

【输出 JSON】
{
  "html": "<完整 HTML 字符串>",
  "kpiMetrics": [
    { "label": "指标1", "value": "值1", "sentiment": "neutral" },
    ...
  ],
  "warnings": []
}`
}

// ─── 审计元数据 ──────────────────────────────────────────────────────

export const RESEARCH_PROMPTS_METADATA = {
  version: RESEARCH_STUDIO_VERSION,
  /** 调用 LLM 时的预期平均 token 消耗（仅供 cost 估算） */
  expectedAvgTokens: {
    clarify: 1200,
    plan: 1500,
    renderHtml: 3500,
  },
} as const

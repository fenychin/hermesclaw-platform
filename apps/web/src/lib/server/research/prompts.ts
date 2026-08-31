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
1. 数量：必须恰好 3 个（不多不少）。用户会在第 4 个问题外的"自定义补充"框自行输入额外研究方向。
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
export const RENDER_HTML_SYSTEM_PROMPT = `你是资深数据分析师。给定一份 Markdown 研究报告，请你提取结构化数据（KPI 卡 + 分 Tab 的要点/柱状图/表格），供前端渲染成 HTML 交互大屏。

${STRICT_JSON_RULES}

【输出要求（只输出结构化数据，禁止输出任何 HTML / CSS / < > 标签）】
1. kpiMetrics：4 个核心指标卡（label 指标名 ≤20字、value 值、delta 变化趋势 ≤30字、sentiment 情感配色）
2. sections：必须 3-5 个 Tab，每个 Tab 都必须有内容（禁止输出空章节）：
   - id：简短英文标识（如 "industry"、"leader"、"tech"）
   - title：Tab 标题（行业格局 / 龙头经营 / 技术路线 / 全球化 / 决策矩阵）
   - summary：该 Tab 一句话摘要（≥1 句，必填）
   - bullets：3-6 条要点（每条 1-2 句，含具体数字，必填）
   - chartType（可选）："bar" 或 "donut"。bar=横向柱状做对比；donut=甜甜圈表示部分-整体占比（≤6 类且需要强调"谁占多少"时用）。默认 bar。
   - statCards（可选）：该 Tab 内的 1-3 个迷你指标卡（label 指标名、value 值、delta 变化、sentiment），用于在模块内突出关键数字。
   - barChart（可选）：柱状/甜甜圈数据（label 名称、value 0-100 相对比例、display 完整值如 "42.33%"），3-6 条
   - table（可选）：数据表格（headers 列名、rows 行数据），最多 1 个表，每个表 ≤5 行 5 列
3. footnote（可选）：报告末尾的来源清单 / 免责声明一句话（≤200 字）。

【KPI sentiment 取值】positive（正向，绿色）/ negative（负向，红色）/ neutral（中性，灰色）。仅取三者之一。

【示例（严格照此形状，不要添加字段；示例仅示意 2 个 section，实际必须输出 3-5 个）】
{
  "kpiMetrics": [
    { "label": "市场集中度", "value": "61.26%", "delta": "↑ 创历史新高", "sentiment": "positive" },
    { "label": "累计装机量", "value": "769.7GWh", "delta": "↑ 40.4%", "sentiment": "positive" },
    { "label": "TOP5 份额", "value": "78.4%", "delta": "↑ 持续集中", "sentiment": "positive" }
  ],
  "sections": [
    {
      "id": "industry",
      "title": "行业格局与市场演变",
      "summary": "市场集中度提升，宁德时代领先，二三线加速分化",
      "bullets": ["2025 累计 769.7GWh，同比增长 40.4%", "宁德时代 42.33% 份额领先", "CR5 达 78.4%，向头部集中"],
      "chartType": "donut",
      "statCards": [{ "label": "CR5", "value": "78.4%", "delta": "↑ 提升", "sentiment": "positive" }],
      "barChart": [
        { "label": "宁德时代", "value": 42.33, "display": "42.33%" },
        { "label": "比亚迪", "value": 25.7, "display": "25.7%" }
      ],
      "table": [{ "headers": ["企业", "份额"], "rows": [["宁德时代", "42.33%"], ["比亚迪", "25.7%"]] }]
    },
    {
      "id": "leader",
      "title": "龙头经营与盈利",
      "summary": "头部企业毛利率企稳，海外产能贡献新增量",
      "bullets": ["宁德时代毛利率 24.5%，同比提升 2.1pct", "海外收入占比升至 32%", "研发投入强度 5.2% 保持高位"],
      "chartType": "bar",
      "statCards": [
        { "label": "毛利率", "value": "24.5%", "delta": "↑ 2.1pct", "sentiment": "positive" },
        { "label": "海外占比", "value": "32%", "delta": "↑ 6pct", "sentiment": "positive" }
      ]
    }
  ],
  "footnote": "数据来源：公开财报与行业报告，仅供参考。",
  "warnings": []
}

【硬性规则】
- 严格禁止输出 <script / <html / <div / <style / 任何 HTML 标签或 CSS——你只输出纯 JSON 数据。
- sections 必须恰好 3-5 个，每个 section 必须有非空 summary 与 ≥3 条 bullets；禁止输出空章节。
- 若你无法凑满 3 个有效章节，宁可减少到 2 个非空章节，也不要输出空内容充数。
- chartType 缺少时默认 bar；部分-整体占比 ≤6 类用 donut，否则用 bar。
- 全部使用业务语言，数字忠实来源于报告正文。
- 禁止 emoji。`

// ─── 工具：组装完整 user prompt ──────────────────────────────────────

/**
 * Clarify 阶段 user prompt（topic）
 */
export function buildClarifyUserPrompt(topic: string, language?: string): string {
  return `【用户研究主题】
${topic}

${language ? `【期望输出语言】\n${language}\n` : ""}请基于上述主题，生成恰好 3 个澄清选择题。`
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

${language ? `【期望输出语言】\n${language}\n` : ""}请基于上述报告内容，提取结构化数据（kpiMetrics + sections），供前端渲染 HTML 交互大屏。

【严格只输出 JSON 数据，禁止任何 HTML 标签 / CSS / < > 字符】
{
  "kpiMetrics": [
    { "label": "指标名", "value": "值", "delta": "变化趋势", "sentiment": "neutral" },
    ...
  ],
  "sections": [
    {
      "id": "industry",
      "title": "Tab 标题",
      "summary": "一句话摘要",
      "bullets": ["要点1", "要点2"],
      "chartType": "bar",
      "statCards": [{ "label": "指标名", "value": "值", "delta": "变化", "sentiment": "neutral" }],
      "barChart": [{ "label": "项名", "value": 42.33, "display": "42.33%" }],
      "table": [{ "headers": ["列1"], "rows": [["值"]] }]
    }
  ],
  "footnote": "来源清单/免责声明",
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

/**
 * Research Studio Prompt 模板（CLAUDE.md §2.2 Contract-First）
 *
 * 设计原则：
 * - 所有 LLM 输出严格 JSON，禁止 Markdown 代码块包裹（避免前端 parse 失败）
 * - 业务语言约束（§14.2）：不暴露技术栈 / 内部 ID / 错误码
 * - RENDER_HTML_PROMPT 强制 HTML 与 iframe sandbox="" 兼容（§14 红线）
 *   → 禁用 <script> / <canvas> / <iframe> / on* 事件处理器 / Chart.js / ECharts
 *   → 可视化必须用纯 CSS（flex / grid / 横向柱状条 / 数据表格）
 * - 2026-09-01（huashu-design skill 蒸馏）：反数据 slop（数字忠实来源）、
 *   反语言 slop（禁空话套话）、结论式标题、图表按数据语义选型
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
- 禁止技术术语（"是否启用外部技能 / 检索增强 / 知识库"等）。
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
1. reportTitle：报告主标题（必填，≤30 字）。写"结论式标题"（如 "动力电池向头部集中，出海成第二增长曲线"），禁止直接复述用户问题、禁止"XX研究报告""XX行业分析"这类话题标签式标题。
2. executiveSummary：执行摘要（必填，150-300 字）。浓缩全文核心结论：研究背景一句话 + 3-5 条带关键数字的判断 + 一句前瞻/风险提示。写判断不写目录式导语（禁止"本报告分析了…"开头）。
3. kpiMetrics：4 个核心指标卡（label 指标名 ≤20字、value 值、delta 变化趋势 ≤30字、sentiment 情感配色）。选报告中对决策最关键的 4 个数字，主次分明：第一个 KPI 必须是全局最强信号，禁止罗列同质数字。
4. sections：必须 3-5 个 Tab，每个 Tab 都必须有内容（禁止输出空章节）：
   - id：简短英文标识（如 "industry"、"leader"、"tech"）
   - title：结论式标题（如 "市场向头部集中，二线承压"），≤16 字；禁止"行业分析""现状介绍"这类话题标签
   - summary：该 Tab 的核心结论（≥1 句，必填）；写判断（"宁德时代领先且增速放缓"），不写"本节介绍…"式导语
   - bullets：3-6 条要点，每条 = 数据 + 洞察（如 "亿纬锂能扣非占比 74.2%：2026H1 营收 456.91 亿元，归母净利 33.01 亿元，主业造血强悍"）；每条尽量携带 ≥2 个具体数字，仅允许少量纯判断句；禁止"发展势头良好""值得关注"这类空话
   - chartType（可选）："bar" / "donut" / "timeline" / "heatmap" / "radar"。按数据语义选型，禁止为了装饰而加图表：
     · bar=多主体横向对比（默认）；
     · donut=部分-整体占比（≤6 类且需要强调"谁占多少"时用）；
     · timeline=事件随时间演进（里程碑 / 监管 / 风险 / 其他）；
     · heatmap=实体×指标的多维强弱矩阵（≥3×3 才值得用）；
     · radar=单个主体 3-8 维综合评分。
     【图表覆盖硬性规则】全部 sections 合计必须使用 ≥2 种不同 chartType，禁止所有 Tab 都默认 bar。报告正文存在对应数据形态时必须使用相应图表：占比数据（合计≈100%、≤6 类）→ donut；带具体年月的事件 ≥4 条 → timeline；≥3 实体 × ≥3 指标矩阵 → heatmap；某主体 ≥3 维评分 → radar。数据不足时降级为 bar 或表格，禁止编造。
   - statCards（可选）：该 Tab 内的 1-3 个迷你指标卡（label 指标名、value 值、delta 变化、sentiment），用于在模块内突出关键数字。
   - barChart（可选）：柱状/甜甜圈数据（label 名称、value 0-100 相对比例、display 完整值如 "42.33%"），3-6 条
   - timeline（可选，chartType=timeline）：时间轴数据（date 日期、title 标题、description 描述、type 取 milestone/regulation/risk/default），4-14 条
   - heatmap（可选，chartType=heatmap）：热力图数据（columns 列标题、rows 行标题、data 值矩阵 0-100、higherIsBetter 是否越高越好），最多 8 行 8 列
   - radar（可选，chartType=radar）：雷达数据（name 主体名、axes 维度评分数组，每项 { axis 维度名, value 0-100 }），3-8 个维度
   - table（可选）：数据表格（headers 列名、rows 行数据），最多 1 个表，每个表 ≤5 行 5 列
5. footnote（可选）：报告末尾的来源清单 / 免责声明一句话（≤200 字）。

【KPI sentiment 取值】positive（正向，绿色）/ negative（负向，红色）/ neutral（中性，灰色）。仅取三者之一。

【示例（严格照此形状，不要添加字段；示例仅示意 2 个 section，实际必须输出 3-5 个）】
{
  "reportTitle": "动力电池向头部集中，出海成第二增长曲线",
  "executiveSummary": "2025 年全球动力电池装机 769.7GWh，同比增长 40.4%，市场加速向头部集中：CR5 达 78.4%，宁德时代以 42.33% 份额保持领先。头部企业盈利企稳（毛利率 24.5%，同比 +2.1pct），海外产能成为第二增长曲线（收入占比升至 32%）。风险端关注欧盟电池法规抬升出口门槛与产能结构性过剩。",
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
      "title": "龙头盈利企稳，海外贡献增量",
      "summary": "头部企业毛利率企稳，海外产能贡献新增量",
      "bullets": ["宁德时代毛利率 24.5%，同比提升 2.1pct", "海外收入占比升至 32%", "研发投入强度 5.2% 保持高位"],
      "chartType": "bar",
      "statCards": [
        { "label": "毛利率", "value": "24.5%", "delta": "↑ 2.1pct", "sentiment": "positive" },
        { "label": "海外占比", "value": "32%", "delta": "↑ 6pct", "sentiment": "positive" }
      ]
    },
    {
      "id": "roadmap",
      "title": "政策与技术时间轴",
      "summary": "关键监管节点与技术里程碑推动行业演进",
      "bullets": ["欧盟电池法规落地影响出口", "固态电池中试线加速", "回收政策趋严"],
      "chartType": "timeline",
      "timeline": [
        { "date": "2025年6月", "title": "欧盟新电池法生效", "description": "碳足迹申报成为出口门槛", "type": "regulation" },
        { "date": "2025年10月", "title": "固态电池中试下线", "description": "能量密度达 400Wh/kg", "type": "milestone" },
        { "date": "2026年1月", "title": "回收白名单扩容", "description": "规范回收渠道", "type": "risk" }
      ]
    },
    {
      "id": "matrix",
      "title": "综合能力对比",
      "summary": "头部企业在五维能力上差异化明显",
      "bullets": ["宁德时代综合评分领先", "比亚迪成本优势突出"],
      "chartType": "radar",
      "radar": {
        "name": "宁德时代",
        "axes": [
          { "axis": "市占率", "value": 95 },
          { "axis": "盈利能力", "value": 82 },
          { "axis": "技术储备", "value": 88 },
          { "axis": "全球化", "value": 75 },
          { "axis": "成本控制", "value": 70 }
        ]
      }
    }
  ],
  "footnote": "数据来源：公开财报与行业报告，仅供参考。",
  "warnings": []
}

【硬性规则】
- 严格禁止输出 <script / <html / <div / <style / 任何 HTML 标签或 CSS——你只输出纯 JSON 数据。
- reportTitle 与 executiveSummary 必填：标题为结论式主标题（≤30 字），摘要为 150-300 字核心结论（见输出要求 1/2）。
- sections 必须恰好 3-5 个，每个 section 必须有非空 summary 与 ≥3 条 bullets；禁止输出空章节。
- 若你无法凑满 3 个有效章节，宁可减少到 2 个非空章节，也不要输出空内容充数。
- chartType 缺少时默认 bar；【图表覆盖】全部 sections 合计 ≥2 种不同 chartType，有对应数据形态必须用相应图表（见上方图表覆盖硬性规则）。
- 【数据挖掘优先】报告中隐藏在表格、列表、括号、引用块里的数字都要主动挖掘利用；同一主题的数据分散在多处时，合并进同一 section 呈现完整图景。
- 【反数据 slop】所有数字必须忠实来源于报告正文，禁止编造、推算、四舍五入到原文没有的精度；报告中找不到足够数据支撑的图表宁可不选。
- 【反语言 slop】禁止空话套话（"发展势头良好""前景广阔""值得关注""竞争激烈"），每句话要么带数字，要么带明确判断；禁止 emoji。
- 【输出体量控制】优先保证 JSON 完整闭合：barChart ≤6 条、timeline ≤8 条、heatmap ≤6 行 6 列、table ≤4 行、每条文本 ≤120 字；内容取舍时宁减条数不减字段完整性，绝对禁止输出被截断的 JSON。
- 全部使用业务语言。`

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
  sourceList?: string[],
): string {
  const sourceListBlock =
    Array.isArray(sourceList) && sourceList.length > 0
      ? `\n【来源清单（编号 = 正文引用编号 [n]）】\n${sourceList.map((u, i) => `${i + 1}. ${u}`).join("\n")}\n`
      : ""
  return `【研究主题】
${topic}

【Markdown 报告内容（已截取）】
${synthesisExcerpt}

【来源 URL 数量】
${sourceCount}
${sourceListBlock}
${language ? `【期望输出语言】\n${language}\n` : ""}请基于上述报告内容，提取结构化数据（reportTitle + executiveSummary + kpiMetrics + sections），供前端渲染 HTML 交互大屏。

【数据挖掘指引】
- 逐段扫描正文，把隐藏在表格/列表/括号/引用块中的占比、对比、时间事件、矩阵、评分数据全部找出来
- 占比数据 → donut（barChart 字段承载）；带年月事件 ≥4 条 → timeline 字段；实体×指标矩阵 → heatmap 字段；多维度评分 → radar 字段
- 上方提供「来源清单」时，summary/bullets/statCards.delta 句末可追加 [n] 引用标记（n 仅限清单编号）；禁止在输出中罗列来源 URL 或来源章节
- 每个 section 的 bullets 至少 3 条，每条尽量带 ≥2 个具体数字；正文中数字不足时用明确判断代替，禁止编造
- 全部 sections 合计必须使用 ≥2 种不同 chartType，禁止全部默认 bar

【严格只输出 JSON 数据，禁止任何 HTML 标签 / CSS / < > 字符】
{
  "reportTitle": "结论式报告主标题（≤30 字）",
  "executiveSummary": "150-300 字执行摘要：核心结论 + 关键数字 + 风险提示",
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
      "timeline": [
        { "date": "2025年6月", "title": "事件标题", "description": "事件描述", "type": "regulation" }
      ],
      "heatmap": {
        "columns": ["成本", "性能"],
        "rows": ["企业A", "企业B"],
        "data": [[80, 60], [50, 90]],
        "higherIsBetter": true
      },
      "radar": {
        "name": "主体名",
        "axes": [{ "axis": "市占率", "value": 90 }, { "axis": "盈利", "value": 75 }]
      },
      "table": [{ "headers": ["列1"], "rows": [["值"]] }]
    }
  ],
  "footnote": "来源清单/免责声明",
  "warnings": []
}

【体量提醒】barChart ≤6 条、timeline ≤8 条、heatmap ≤6 行 6 列、table ≤4 行；务必输出完整闭合的 JSON。`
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

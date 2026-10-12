/**
 * LLM 响应归一化工具（v3.45 Deep Research 实战 · 2026-08-30）
 *
 * 背景：DeepSeek 等 LLM 即使 prompt 严格约束，仍会偶发输出偏离契约的结构：
 * - summary/questions 等顶层字段偶发缺失或类型不符
 * - options 数量超出 [2,4]，或选项缺 label/id
 * - multiSelect 缺失（schema default 可补齐，但需显式兜底）
 * - 数字字段（estimatedDurationSeconds）被输出为字符串
 *
 * 设计：把「字段归一化」与「契约校验」解耦。
 * - normalize 层：宽容忍修复常见偏差（强力修复后再交给 zod）
 * - 若 normalize 后仍校验失败：把精确 issues 抛给 route 层记录日志，避免全员 502
 *
 * 用法：
 *   const fixed = normalizeJsonToContract(rawParsed, "clarify")  // 尽力修复
 *   const r = ClarifyResponseSchema.safeParse(fixed)
 *
 * 注意：本工具不做强类型校验，只做字符串/数字/数组的容错清洗。
 *       不破坏接口契约——真正严格校验仍由各 ResponseSchema 完成。
 */

// ─── 基础清洗工具 ──────────────────────────────────────────────────

/** 把任意值强转为字符串；null/undefined/对象 → "" */
function asString(v: unknown): string {
  if (v === null || v === undefined) return ""
  if (typeof v === "string") return v
  if (typeof v === "number" || typeof v === "boolean") return String(v)
  return ""
}

/** 强转非负整数；失败回退 fallback */
function asNonNegInt(v: unknown, fallback: number): number {
  const n = typeof v === "string" ? Number(v) : typeof v === "number" ? v : NaN
  if (Number.isFinite(n) && n >= 0) return Math.floor(n)
  return fallback
}

/** 字符串转出后按最大长度截断（防 zod max 校验失败导致整单 502） */
function clipStr(v: unknown, max: number): string {
  return asString(v).slice(0, max)
}

/**
 * 读取字段，兼容 LLM 别名（2026-08-30 修复）：
 * - option: optionId→id, text→label（DeepSeek/GLM 常输出 {optionId,text} 而非 {id,label}）
 * - question: questionId→id, question→text（LLM 常输出 {questionId,question} 而非 {id,text}）
 * 优先取规范字段，回退到别名，再回退到 fallback。
 */
function readField(obj: Record<string, unknown>, primary: string, alias: string): string {
  return asString(obj[primary]) || asString(obj[alias])
}

/** 清洗单个 option 对象，缺失字段用 fallback 补齐；兼容 optionId/text 别名 */
function cleanOption(raw: unknown, fallbackId: string): { id: string; label: string } | null {
  if (typeof raw !== "object" || raw === null) return null
  const obj = raw as Record<string, unknown>
  const id = readField(obj, "id", "optionId") || fallbackId
  // DeepSeek/GLM 选项文字常放 "text" 而非 "label"
  const label = readField(obj, "label", "text")
  if (!label.trim()) return null // 无 label 的选项不可用
  return { id, label }
}

/** 清洗 question 对象；兼容 questionId/question 别名 */
function cleanQuestion(raw: unknown, qIndex: number, optCounters: { q: number }): unknown | null {
  if (typeof raw !== "object" || raw === null) return null
  const obj = raw as Record<string, unknown>
  const id = readField(obj, "id", "questionId") || `q${qIndex + 1}`
  const text = readField(obj, "text", "question")
  if (!text.trim()) return null

  // 清洗 options，保证 2-4 个
  let options = Array.isArray(obj.options)
    ? obj.options
        .map((o, i) => cleanOption(o, `${id}_o${i + 1}`))
        .filter((x): x is { id: string; label: string } => x !== null)
    : []
  // 少于 2 个 → 补默认选项（用问题语境兜底，保底给 2 个通用选项）
  if (options.length < 2) {
    options = [
      ...options,
      { id: `${id}_o${options.length + 1}`, label: "是" },
      { id: `${id}_o${options.length + 2}`, label: "否" },
    ].slice(0, 2)
  }
  // 多于 4 个 → 截断
  if (options.length > 4) options = options.slice(0, 4)

  optCounters.q += 1
  return {
    id,
    text,
    options,
    // multiSelect 缺省 false（zod default 同款，显式兜底）
    multiSelect: typeof obj.multiSelect === "boolean" ? obj.multiSelect : false,
    ...(asString(obj.suggestedOptionId)
      ? { suggestedOptionId: asString(obj.suggestedOptionId) }
      : {}),
    ...(asString(obj.hint) ? { hint: asString(obj.hint) } : {}),
  }
}

// ─── 按契约类型归一化 ──────────────────────────────────────────────

export type NormalizeKind = "clarify" | "plan" | "renderHtml"

/**
 * 尽力归一化（宽容忍）：
 * - clarify：补齐 questions[].options 数量到 2-4、multiSelect、id/text
 * - plan：强转 estimatedDurationSeconds 为数字、outline 补齐 sectionId
 * - renderHtml：强制 html/kpiMetrics 字段
 *
 * 返回清洗后的对象；绝不抛错（清洗失败时返回原对象，交 schema 裁决）。
 */
export function normalizeJsonToContract(raw: unknown, kind: NormalizeKind): Record<string, unknown> {
  if (typeof raw !== "object" || raw === null) return {}
  const obj = raw as Record<string, unknown>

  if (kind === "clarify") {
    const optCounters = { q: 0 }
    const questions = Array.isArray(obj.questions)
      ? obj.questions
          .map((q, i) => cleanQuestion(q, i, optCounters))
          .filter((x): x is NonNullable<typeof x> => x !== null)
      : []
    // questions 超出 [3,5] 时：截断到 5（保留质量最高前 5 个）；不足 3 时补足兜底问题
    // 关键修复（2026-08-30）：GLM 等 LLM 偶发只输出 2 个问题，而 ClarifyResponseSchema
    // 强制 min(3)，导致盘问 stage 整单 502。此处补足到 3 个兜底问题，避免题数不足。
    let boundedQuestions = questions.slice(0, 5)
    const requiredMin = 3
    if (boundedQuestions.length < requiredMin) {
      const filler = [
        { id: "__assume1", text: "是否需要我按行业通用研究框架推进？", options: [
          { id: "__assume1_a", label: "是，按通用框架" },
          { id: "__assume1_b", label: "否，我另有偏好" },
        ], multiSelect: false },
        { id: "__assume2", text: "报告侧重哪类产出？", options: [
          { id: "__assume2_a", label: "数据表格" },
          { id: "__assume2_b", label: "趋势洞察" },
          { id: "__assume2_c", label: "决策建议" },
        ], multiSelect: false },
        { id: "__assume3", text: "研究深度如何把握？", options: [
          { id: "__assume3_a", label: "快速概览" },
          { id: "__assume3_b", label: "深入全盘" },
        ], multiSelect: false },
      ]
      boundedQuestions = boundedQuestions.concat(filler).slice(0, requiredMin)
    }
    // 修复（2026-08-30）：LLM 可能缺 summary 字段，或被截断为空 → schema min(1) 校验失败。
    // 回退到 topic/title 别名，仍为空则用兜底文案（业务语言，不暴露技术栈）。
    let summary = asString(obj.summary)
    if (!summary.trim()) summary = asString(obj.topic) || asString(obj.title)
    if (!summary.trim()) summary = "已明确你的研究方向，将据此拟定研究方案"
    return {
      summary,
      questions: boundedQuestions,
      readyToPlan: typeof obj.readyToPlan === "boolean" ? obj.readyToPlan : false,
      // version/generatedAt 由 route 层补全，这里不强加
      ...(obj.version ? { version: asString(obj.version) } : {}),
      ...(obj.generatedAt ? { generatedAt: asString(obj.generatedAt) } : {}),
    }
  }

  if (kind === "plan") {
    // 修复（2026-08-30）：LLM 章节标题可能放 heading/name 等别名，或 outline 不足 3 个。
    // PlanResponseSchema 强制 outline.min(3)/title.min(1)/candidateSources.min(3)，缺字段会 502。
    // title 兼容别名 + 兜底；outline/candidateSources 不足时补足到 min。
    const rawOutline = Array.isArray(obj.outline) ? obj.outline : Array.isArray(obj.sections) ? obj.sections : []
    const outline = rawOutline
      .map((s, i) => {
        if (typeof s !== "object" || s === null) return null
        const sec = s as Record<string, unknown>
        let title = asString(sec.title) || asString(sec.heading) || asString(sec.name)
        if (!title.trim()) title = `章节 ${i + 1}`
        return {
          sectionId: asString(sec.sectionId) || `s${i + 1}`,
          title,
          bullets: Array.isArray(sec.bullets)
            ? sec.bullets.map((b) => asString(b)).filter((b) => b.trim().length > 0)
            : [],
        }
      })
      .filter((x): x is NonNullable<typeof x> => x !== null)
    // outline 不足 3 个 → 垫兜底章节（防 min(3) 失败）
    while (outline.length < 3) {
      outline.push({ sectionId: `s${outline.length + 1}`, title: `补充章节 ${outline.length + 1}`, bullets: ["按研究框架补充"] })
    }
    if (outline.length > 8) outline.length = 8

    // candidateSources 来源字段也常有别名：url→link/href/address, title→name/site, snippet→desc/summary
    const candidateSources = Array.isArray(obj.candidateSources)
      ? obj.candidateSources.map((s) => {
          if (typeof s !== "object" || s === null) return null
          const sec = s as Record<string, unknown>
          const url = readField(sec, "url", "link") || readField(sec, "url", "href") || readField(sec, "url", "address")
          let stitle = asString(sec.title) || asString(sec.name) || asString(sec.site) || asString(sec.domain)
          if (!url) return null // 无 URL 的来源不可用
          if (!stitle.trim()) stitle = url
          return {
            url,
            title: stitle,
            snippet: asString(sec.snippet) || asString(sec.desc) || asString(sec.summary),
            category: _inArray(asString(sec.category), [
              "official",
              "research",
              "news",
              "industry",
              "market_data",
            ])
              ? asString(sec.category)
              : "industry",
          }
        }).filter((x): x is NonNullable<typeof x> => x !== null)
      : []
    // candidateSources 不足 3 个 → 垫兜底（防 min(3) 失败）。
    // 2026-09-01：占位来源必须显式标注「待真实检索替换」，不得伪装成真实来源展示给用户。
    while (candidateSources.length < 3) {
      candidateSources.push({
        url: "https://example.com",
        title: "占位来源（待真实检索替换）",
        snippet: "系统占位：研究执行阶段将由真实检索结果替换，不作为引用依据",
        category: "industry" as const,
      })
    }
    if (candidateSources.length > 12) candidateSources.length = 12
    // summary 兜底（防 min(1) 失败）
    let planSummary = asString(obj.summary) || asString(obj.topic) || asString(obj.title)
    if (!planSummary.trim()) planSummary = `围绕「${asString(obj.topic) || "你的问题"}」的研究方案`
    return {
      planId: asString(obj.planId),
      summary: planSummary,
      outline,
      candidateSources,
      estimatedDurationSeconds: asNonNegInt(obj.estimatedDurationSeconds, 180),
      ...(obj.version ? { version: asString(obj.version) } : {}),
      ...(obj.generatedAt ? { generatedAt: asString(obj.generatedAt) } : {}),
    }
  }

  // renderHtml（结构化 sections，2026-08-30）
  // 2026-09-01 修复：所有字段按契约 max 截断（clipStr）+ 结构级裁剪（slice），
  // heatmap/radar 结构不完整时丢弃该字段——任何一处超限都会让 zod 整单报废（502），图表全不渲染。
  const sections = Array.isArray(obj.sections)
    ? obj.sections.map((s) => {
        if (typeof s !== "object" || s === null) return null
        const sec = s as Record<string, unknown>
        let stitle = asString(sec.title) || asString(sec.name) || asString(sec.heading)
        if (!stitle.trim()) stitle = "章节"
        stitle = stitle.slice(0, 60)
        const bullets = Array.isArray(sec.bullets)
          ? sec.bullets.map((b) => asString(b).slice(0, 280)).filter((b) => b.trim().length > 0).slice(0, 30)
          : []
        const barChart = Array.isArray(sec.barChart)
          ? sec.barChart.map((b) => {
              if (typeof b !== "object" || b === null) return null
              const bb = b as Record<string, unknown>
              const v = typeof bb.value === "string" ? Number(bb.value) : typeof bb.value === "number" ? bb.value : 0
              const label = clipStr(bb.label, 60)
              if (!label.trim()) return null
              return {
                label,
                value: Number.isFinite(v) ? Math.min(100, Math.max(0, v)) : 0,
                display: clipStr(bb.display, 40) || clipStr(bb.value, 40) || "0",
              }
            }).filter((x): x is NonNullable<typeof x> => x !== null).slice(0, 12)
          : undefined
        const table = Array.isArray(sec.table)
          ? sec.table.map((t) => {
              if (typeof t !== "object" || t === null) return null
              const tt = t as Record<string, unknown>
              return {
                headers: Array.isArray(tt.headers) ? tt.headers.map((h) => clipStr(h, 60)).filter(Boolean).slice(0, 8) : [],
                rows: Array.isArray(tt.rows) ? tt.rows.slice(0, 30).map((r) => Array.isArray(r) ? r.slice(0, 8).map((c) => clipStr(c, 200) || "—") : []) : [],
              }
            }).filter((x): x is NonNullable<typeof x> => x !== null)
              .filter((t) => t.headers.length > 0 && t.rows.length > 0)
              .slice(0, 3)
          : undefined
        // 2026-08-30 增强：statCards 迷你指标卡（label/value/delta/sentiment）
        const statCards = Array.isArray(sec.statCards)
          ? sec.statCards.map((k) => {
              if (typeof k !== "object" || k === null) return null
              const kk = k as Record<string, unknown>
              const label = clipStr(kk.label, 60)
              const value = clipStr(kk.value, 40)
              if (!label.trim() || !value.trim()) return null
              return {
                label,
                value,
                ...(clipStr(kk.delta, 80) ? { delta: clipStr(kk.delta, 80) } : {}),
                sentiment: ["positive", "negative", "neutral"].includes(asString(kk.sentiment))
                  ? asString(kk.sentiment)
                  : "neutral",
              }
            }).filter((x): x is NonNullable<typeof x> => x !== null).slice(0, 4)
          : undefined
        // chartType：bar / donut / timeline / heatmap / radar，非法值回退 "bar"
        const rawChartType = asString(sec.chartType)
        let chartType = ["donut", "timeline", "heatmap", "radar"].includes(rawChartType)
          ? rawChartType
          : "bar"
        // timeline：时间轴（date/title/description/type）
        const timeline = Array.isArray(sec.timeline)
          ? sec.timeline.map((t) => {
              if (typeof t !== "object" || t === null) return null
              const tt = t as Record<string, unknown>
              const evType = asString(tt.type)
              return {
                date: clipStr(tt.date, 40),
                title: clipStr(tt.title, 120),
                description: clipStr(tt.description, 280),
                type: ["milestone", "regulation", "risk", "default"].includes(evType)
                  ? evType
                  : "default",
              }
            }).filter((x): x is NonNullable<typeof x> => x !== null)
              .filter((t) => t.date.trim() && t.title.trim())
              .slice(0, 14)
          : undefined
        // heatmap：热力图（columns/rows/data/higherIsBetter）
        // 契约 columns/rows/data 各 min(1)max(8) 且 data 行数须与 rows 对齐，空结构 → 丢弃
        let heatmap: Record<string, unknown> | undefined
        if (typeof sec.heatmap === "object" && sec.heatmap !== null) {
          const hm = sec.heatmap as Record<string, unknown>
          const columns = Array.isArray(hm.columns) ? hm.columns.map((c) => clipStr(c, 40)).filter(Boolean).slice(0, 8) : []
          const rows = Array.isArray(hm.rows) ? hm.rows.map((r) => clipStr(r, 40)).filter(Boolean).slice(0, 8) : []
          const data = Array.isArray(hm.data)
            ? hm.data.slice(0, rows.length)
                .map((row) => Array.isArray(row)
                  ? row.slice(0, columns.length).map((c) => {
                      const n = typeof c === "string" ? Number(c) : typeof c === "number" ? c : NaN
                      return Number.isFinite(n) ? Math.min(100, Math.max(0, n)) : 0
                    })
                  : [])
                .filter((row) => row.length > 0)
            : []
          if (columns.length > 0 && rows.length > 0 && data.length > 0) {
            heatmap = {
              columns,
              rows,
              data,
              higherIsBetter: typeof hm.higherIsBetter === "boolean" ? hm.higherIsBetter : true,
            }
          }
        }
        // radar：五维雷达（name/axes[{axis,value}]）
        // 契约 axes min(3)，维度不足 3 个的雷达无法成图 → 丢弃
        let radar: Record<string, unknown> | undefined
        if (typeof sec.radar === "object" && sec.radar !== null) {
          const rd = sec.radar as Record<string, unknown>
          const axes = Array.isArray(rd.axes)
            ? rd.axes.map((a) => {
                if (typeof a !== "object" || a === null) return null
                const aa = a as Record<string, unknown>
                const v = typeof aa.value === "string" ? Number(aa.value) : typeof aa.value === "number" ? aa.value : NaN
                return {
                  axis: clipStr(aa.axis, 40),
                  value: Number.isFinite(v) ? Math.min(100, Math.max(0, v)) : 0,
                }
              }).filter((x): x is NonNullable<typeof x> => x !== null)
                .filter((a) => a.axis.trim().length > 0)
                .slice(0, 8)
            : []
          if (axes.length >= 3) {
            radar = {
              name: clipStr(rd.name, 60) || "综合能力对比",
              axes,
            }
          }
        }
        // 2026-09-01 数据侧 chartType 修复：声明类型的数据可能已被本函数裁剪丢弃
        // （heatmap/radar 结构不完整、timeline 项缺 date/title），此时同步把 chartType
        // 重置为有数据的类型——数据侧修复优于渲染侧猜测，与 preview-stage
        // buildSectionChart 的回退优先级（timeline > heatmap > radar > barChart）保持一致，
        // 消除"声明 heatmap 实际渲染 bar"的错标。
        const hasBar = !!barChart && barChart.length > 0
        const hasTimeline = !!timeline && timeline.length > 0
        const hasHeatmap = heatmap !== undefined
        const hasRadar = radar !== undefined
        const declaredTypeHasData =
          chartType === "donut" || chartType === "bar"
            ? hasBar
            : chartType === "timeline"
              ? hasTimeline
              : chartType === "heatmap"
                ? hasHeatmap
                : hasRadar
        if (!declaredTypeHasData) {
          if (hasTimeline) chartType = "timeline"
          else if (hasHeatmap) chartType = "heatmap"
          else if (hasRadar) chartType = "radar"
          else if (hasBar) chartType = rawChartType === "donut" ? "donut" : "bar"
          else chartType = "bar"
        }
        return {
          id: (asString(sec.id) || `sec_${stitle.slice(0, 8) || "x"}`).slice(0, 40),
          title: stitle,
          summary: (asString(sec.summary) || bullets[0] || "本章要点").slice(0, 280),
          bullets,
          chartType,
          ...(statCards ? { statCards } : {}),
          ...(barChart ? { barChart } : {}),
          ...(timeline ? { timeline } : {}),
          ...(heatmap ? { heatmap } : {}),
          ...(radar ? { radar } : {}),
          ...(table ? { table } : {}),
        }
      }).filter((x): x is NonNullable<typeof x> => x !== null).slice(0, 6)
    : []
  // 2026-09-04 空 sections 垫兜底：LLM 偶发输出 sections:[] 或全部章节不可解析，
  // 契约 min(1) 会整单报废——此处垫 1 个兜底章节（对齐 plan 分支的垫兜底策略），
  // 保证降级报告可渲染而非直接失败。
  if (sections.length === 0) {
    sections.push({
      id: "fallback",
      title: "报告内容",
      summary: "结构化数据提取不完整，请查看 Markdown 预览获取完整报告内容。",
      bullets: [] as string[],
      chartType: "bar",
    })
  }
  // 2026-09-04 reportTitle / executiveSummary：报告级标题与执行摘要（契约可选字段）。
  // 缺失时渲染层回退 topic，此处仅做提取 + 截断 + 别名容错。
  const reportTitle =
    clipStr(obj.reportTitle, 120) || clipStr(obj.report_title, 120) || clipStr(obj.title, 120)
  const executiveSummary =
    clipStr(obj.executiveSummary, 600) ||
    clipStr(obj.executive_summary, 600) ||
    clipStr(obj.abstract, 600)
  return {
    topic: clipStr(obj.topic, 280),
    ...(reportTitle.trim() ? { reportTitle: reportTitle.trim() } : {}),
    ...(executiveSummary.trim() ? { executiveSummary: executiveSummary.trim() } : {}),
    kpiMetrics: Array.isArray(obj.kpiMetrics)
      ? obj.kpiMetrics.slice(0, 8).map((k) => {
          const kk = (k ?? {}) as Record<string, unknown>
          const label = clipStr(kk.label, 60)
          const value = clipStr(kk.value, 40)
          if (!label.trim() || !value.trim()) return null
          return {
            label,
            value,
            ...(clipStr(kk.delta, 80) ? { delta: clipStr(kk.delta, 80) } : {}),
            sentiment: ["positive", "negative", "neutral"].includes(asString(kk.sentiment))
              ? asString(kk.sentiment)
              : "neutral",
          }
        }).filter((x): x is NonNullable<typeof x> => x !== null)
      : [],
    sections,
    warnings: Array.isArray(obj.warnings) ? obj.warnings.map((w) => clipStr(w, 280)).filter(Boolean).slice(0, 10) : [],
    ...(clipStr(obj.footnote, 500) ? { footnote: clipStr(obj.footnote, 500) } : {}),
    ...(obj.version ? { version: asString(obj.version) } : {}),
    ...(obj.generatedAt ? { generatedAt: asString(obj.generatedAt) } : {}),
  }
}

/** 判断字符串是否在数组内（asString 后再比对） */
function _inArray(s: string, arr: string[]): boolean {
  return arr.includes(s)
}

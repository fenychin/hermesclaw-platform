/**
 * render-html 模型实测脚本（切换后效果 + 速度 A/B 对比，2026-09-02）
 *
 * 背景：RENDER_HTML_MODEL_ID 由 glm-5-3-flash（智谱强制思考模型，thinking 不可关闭、
 * 延迟高）切换为 deepseek-v4-flash（apiModelId 映射官方正式版 deepseek-v4-flash-vision-exp）。
 *
 * 方法：同一份 synthesis / 同一调用参数（与 render-html-job.generateAndCache 完全一致：
 * maxTokens 16384、temperature 0.3、stage "html"、timeout 180s/total 240s），分别经
 * callLlmJson 真实调用两个模型，测量耗时，并按生产管线（extractStrictJson →
 * normalizeJsonToContract → RenderHtmlResponseSchema）校验产出质量。
 *
 * 运行：cd apps/web && npx tsx scripts/measure-render-model.ts [--only=deepseek|glm]
 * 输出：控制台指标对比 + .tmp-render-measure/<model>.json（完整结构化产出，供人工核验）
 */
import { config } from "dotenv"
import { mkdir, writeFile } from "node:fs/promises"
import path from "node:path"

config({ path: ".env.local" })
config()

interface ModelCase {
  key: string
  model: string
  label: string
}

const CASES: ModelCase[] = [
  {
    key: "deepseek",
    model: "deepseek-v4-flash",
    label: "新版（生产 RENDER_HTML_MODEL_ID → deepseek-v4-flash-vision-exp）",
  },
  {
    key: "glm",
    model: "glm-5-3-flash",
    label: "旧版基线（切换前，智谱强制思考模型）",
  },
]

const TOPIC = "2026 上半年中国锂电池产业出口竞争力与主要厂商格局"

const SOURCES: string[] = [
  "https://www.customs.gov.cn/zongshu/2026/06/battery-export-h1",
  "https://www.miit.gov.cn/gxsj/tjfx/dc/cy/art/2026/art_battery_h1.html",
  "https://sneresearch.com/en/insight/report/2026h1-global-power-battery",
  "https://www.caam.org.cn/chn/4/cate_39/con_5398761.html",
  "https://www.reuters.com/business/autos-transportation/china-battery-exports-2026-06-30/",
  "https://www.bloomberg.com/news/articles/2026-07-12/china-ev-battery-overseas-expansion",
  "https://europe.autonews.com/suppliers/eu-battery-regulation-carbon-footprint",
  "https://www.battery.com.cn/news/2026-07/nedc-092831.shtml",
  "https://www.gg-lb.com/asdisp2-65b095fb-42891.html",
  "https://www.eco.com.cn/report/2026/lfp-price-tracker",
  "https://www.yicai.com/news/102345678.html",
  "https://www.gov.cn/zhengce/2026-02/neirong_6932101.htm",
]

const SYNTHESIS = `# 2026 上半年中国锂电池产业出口竞争力研究报告

## 一、总体规模与增长态势

2026 年上半年，中国锂离子电池出口额达到 312.6 亿美元，同比增长 18.4%，增速较 2025 年下半年（+11.2%）明显回升。出口数量约 32.7 亿只，同比增长 9.8%。其中动力电池出口额 186.3 亿美元（占出口总额 59.6%），储能电池出口额 126.3 亿美元（占 40.4%），储能占比连续 6 个季度提升，较 2024 年同期提高 6.8 个百分点。

分区域看：对欧盟出口 98.4 亿美元（占 31.5%，同比 +14.2%）；对东南亚出口 71.2 亿美元（占 22.8%，同比 +26.5%）；对北美出口 43.7 亿美元（占 14.0%，同比 -12.3%，受 40.9% 关税压制）；对中东出口 31.5 亿美元（占 10.1%，同比 +42.7%，为增速最快区域）；对拉美出口 24.9 亿美元（占 8.0%，同比 +19.8%）。

> 行业平均出口单价 0.956 美元/Wh，同比下降 6.3%；磷酸铁锂储能电芯均价已降至 0.52 元/Wh 附近，较 2023 年高点回落约 63%，价格战压力沿产业链向上游传导。

## 二、厂商竞争格局

2026H1 全球动力电池装机量 486.2GWh，中国企业合计占比 65.3%。SNE Research 口径下主要厂商全球份额与出口表现如下：

| 企业 | 全球份额 | 出口额(亿美元) | 海外营收占比 | 毛利率 | 研发强度 | 平均交付周期(天) |
|------|---------|---------------|-------------|--------|---------|-----------------|
| 宁德时代 | 37.8% | 71.2 | 32.4% | 24.6% | 5.4% | 28 |
| 比亚迪 | 21.5% | 40.3 | 21.8% | 18.9% | 4.8% | 35 |
| 中创新航 | 8.6% | 16.1 | 15.2% | 14.3% | 4.1% | 32 |
| 亿纬锂能 | 7.9% | 14.8 | 24.6% | 17.2% | 5.0% | 30 |
| 国轩高科 | 6.2% | 11.6 | 12.9% | 13.1% | 5.1% | 38 |
| 欣旺达 | 4.1% | 7.7 | 9.8% | 11.8% | 4.3% | 41 |

头部两强合计份额 59.3%，CR2 同比提升 3.1 个百分点；第三至六名合计 26.8%，内部排位频繁变动。宁德时代海外营收占比首次突破 32%，欧洲客户（宝马、Stellantis、大众）贡献其海外收入的 47%；比亚迪依托整车出口带动电池外供，自供比例仍高达 72%。

储能赛道集中度低于动力：阳光电源、华为数字能源、宁德时代位列全球储能系统集成前三，合计份额 38.7%；电芯侧宁德时代 + 亿纬锂能 + 比亚迪合计占全球储能电芯出货的 52.4%。

## 三、区域市场与政策时间线

- **2024年8月**：欧盟《新电池法》碳足迹申报条款生效，动力电池出口欧盟须提供全生命周期碳足迹声明，头部企业因绿电比例高而受冲击较小。
- **2025年1月**：美国 IRA 本土化条款加码，含中国电芯的储能系统丧失 30% 投资税收抵免，对美储能出口单月环比下滑 23%。
- **2025年6月**：欧盟电池护照试点启动，前 20 家获批企业中中国企业占 9 家。
- **2025年11月**：宁德时代匈牙利德布勒森工厂一期投产，规划产能 100GWh，欧洲本地化供应覆盖率提升至 60%。
- **2026年3月**：美国对华动力电池关税上调至 40.9%，当月对美动力电池出口环比 -31%；比亚迪、亿纬加速马来西亚/匈牙利基地建设对冲。
- **2026年6月**：亿纬锂能马来西亚工厂量产，首期 12GWh 面向东南亚与中东储能市场。

## 四、技术与成本竞争力

以 2026H1 数据做五维对比（满分 100）：产能规模、海外营收占比、毛利率、研发强度、交付敏捷度。宁德时代综合评分 88.5 居首，比亚迪 79.2，亿纬锂能 71.8，中创新航 66.4，国轩高科 63.1。

单项看：产能规模维度宁德时代 96 分（全球规划产能超 800GWh）；成本控制维度比亚迪 91 分（垂直整合优势）；海外渠道维度宁德时代 84 分、亿纬锂能 76 分（绑定 Powin、Fluence 等头部集成商）；研发强度维度国轩高科 5.1% 与大众集团协同的大众定增资金贡献显著。

固态电池储备成为新的竞争分水岭：宁德时代凝聚态电池能量密度 500Wh/kg 预计 2027 年小批量装车；清陶能源（上汽参股）半固态已在上汽智己量产装车；卫蓝新能源向蔚来交付 360Wh/kg 半固态电芯。全固态领域宁德时代中试线已下线样品循环寿命达 1000 次，行业普遍预期 2027-2030 年规模化。

## 五、风险与展望

1. **关税与地缘风险**：对美出口占比已从 2024 年的 22.4% 降至 14.0%，但 40.9% 关税下北美市场基本失去价格竞争力，转口/海外建厂是唯一路径，海外产能爬坡期约 18 个月。
2. **碳足迹门槛**：欧盟电池护照 2027 年全面强制，电力结构决定碳足迹水平，国内绿电直购比例仅 31% 的企业面临合规成本上升约 4.2%。
3. **产能过剩与价格战**：全球规划产能 3.1TWh，为 2026 年需求预估（1.65TWh）的 1.9 倍，磷酸铁锂电芯价格已跌破二三线厂商现金成本线，尾部出清加速。
4. **展望**：2026 全年出口额预计 660-690 亿美元（+15%~20%），中东、东南亚贡献主要增量；固态电池与欧洲本地化产能是下一阶段竞争的两个胜负手。

（数据来源：海关总署、工信部、SNE Research、中汽协及公司公告，2026 年 1-6 月口径）`

function parseOnlyFilter(): string | null {
  const arg = process.argv.find((a) => a.startsWith("--only="))
  return arg ? arg.split("=")[1] : null
}

interface CaseResult {
  key: string
  model: string
  label: string
  ok: boolean
  elapsedMs: number
  failure?: string
  metrics?: Record<string, unknown>
}

async function runCase(tc: ModelCase): Promise<CaseResult> {
  const { callLlmJson } = await import("../src/lib/server/llm-provider")
  const {
    RENDER_HTML_SYSTEM_PROMPT,
    buildRenderHtmlUserPrompt,
  } = await import("../src/lib/server/research/prompts")
  const { extractStrictJson } = await import("../src/lib/server/research/json-extractor")
  const { normalizeJsonToContract } = await import(
    "../src/lib/server/research/normalize-llm-response"
  )
  const { sanitizeLlmWarnings } = await import(
    "../src/lib/server/research/sanitize-llm-warnings"
  )
  const { RenderHtmlResponseSchema, RENDER_HTML_VERSION } = await import(
    "@orrix/agent-os/event-contracts"
  )

  const t0 = Date.now()
  try {
    const raw = await callLlmJson({
      systemPrompt: RENDER_HTML_SYSTEM_PROMPT,
      userPrompt: buildRenderHtmlUserPrompt(
        TOPIC,
        SYNTHESIS,
        SOURCES.length,
        "zh-CN",
        SOURCES.slice(0, 24),
      ),
      model: tc.model,
      maxTokens: 16384,
      temperature: 0.3,
      timeoutMs: 180_000,
      totalTimeoutMs: 240_000,
      stage: "html",
    })
    const elapsedMs = Date.now() - t0

    const extracted = extractStrictJson(raw)
    if (extracted.strategy !== "raw") {
      console.log(`[${tc.model}] 提取策略非 raw：${extracted.strategy}`)
    }
    const normalized = normalizeJsonToContract(extracted.json, "renderHtml")
    const warnings: string[] = sanitizeLlmWarnings(
      (extracted.json as { warnings?: unknown }).warnings,
    )
    const candidate = {
      topic: TOPIC,
      kpiMetrics: Array.isArray((normalized as { kpiMetrics?: unknown }).kpiMetrics)
        ? (normalized as { kpiMetrics: unknown[] }).kpiMetrics
        : [],
      sections: Array.isArray((normalized as { sections?: unknown }).sections)
        ? (normalized as { sections: unknown[] }).sections
        : [],
      warnings,
      ...((normalized as { footnote?: string }).footnote
        ? { footnote: (normalized as { footnote: string }).footnote }
        : {}),
      version: RENDER_HTML_VERSION,
      generatedAt:
        (normalized as { generatedAt?: string }).generatedAt ?? new Date().toISOString(),
    }
    const validated = RenderHtmlResponseSchema.safeParse(candidate)
    if (!validated.success) {
      const issues = validated.error.issues
        .slice(0, 5)
        .map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`)
        .join("; ")
      return {
        ...tc,
        ok: false,
        elapsedMs,
        failure: `契约校验失败（共 ${validated.error.issues.length} 处）：${issues}`,
        metrics: { extractStrategy: extracted.strategy, outputChars: String(raw).length },
      }
    }

    const d = validated.data
    const sections = d.sections ?? []
    const chartTypes = [...new Set(sections.map((s) => s.chartType ?? "bar"))]
    const bullets = sections.flatMap((s) => s.bullets ?? [])
    const citedBullets = bullets.filter((b) => /\[\d+\]/.test(b)).length
    const metrics = {
      extractStrategy: extracted.strategy,
      contractPass: true,
      outputChars: JSON.stringify(d).length,
      kpiCount: d.kpiMetrics?.length ?? 0,
      sectionCount: sections.length,
      sectionTitles: sections.map((s) => s.title),
      chartTypes,
      chartTypeDiversity: chartTypes.length,
      bulletCount: bullets.length,
      citedBullets,
      citationRate: bullets.length ? `${Math.round((citedBullets / bullets.length) * 100)}%` : "0%",
      statCardCount: sections.reduce((n: number, s) => n + (s.statCards?.length ?? 0), 0),
      tableCount: sections.filter((s) => Array.isArray(s.table) && s.table.length > 0).length,
      timelineCount: sections.filter((s) => Array.isArray(s.timeline) && s.timeline.length > 0)
        .length,
      heatmapCount: sections.filter((s) => s.heatmap).length,
      radarCount: sections.filter((s) => s.radar).length,
      warningCount: warnings.length,
      hasFootnote: Boolean(d.footnote),
    }

    const outDir = path.resolve(".tmp-render-measure")
    await mkdir(outDir, { recursive: true })
    await writeFile(
      path.join(outDir, `${tc.key}.json`),
      JSON.stringify({ case: { model: tc.model, label: tc.label }, elapsedMs, metrics, data: d }, null, 2),
      "utf8",
    )
    return { ...tc, ok: true, elapsedMs, metrics }
  } catch (err) {
    return {
      ...tc,
      ok: false,
      elapsedMs: Date.now() - t0,
      failure: err instanceof Error ? err.message : String(err),
    }
  }
}

function printResult(r: CaseResult): void {
  console.log("".padEnd(72, "-"))
  console.log(`模型：${r.model}（${r.label}）`)
  console.log(`  耗时：${(r.elapsedMs / 1000).toFixed(1)}s`)
  if (!r.ok) {
    console.log(`  结果：❌ 失败 —— ${r.failure}`)
    return
  }
  const m = r.metrics as Record<string, unknown>
  console.log(`  结果：✅ 契约校验通过`)
  for (const [k, v] of Object.entries(m)) {
    if (k === "sectionTitles" && Array.isArray(v)) {
      console.log(`  ${k}: ${(v as string[]).map((t) => `「${t}」`).join(" / ")}`)
    } else {
      console.log(`  ${k}: ${JSON.stringify(v)}`)
    }
  }
  console.log(`  产出文件：.tmp-render-measure/${r.key}.json`)
}

async function main(): Promise<void> {
  const only = parseOnlyFilter()
  const cases = only ? CASES.filter((c) => c.key === only) : CASES
  if (cases.length === 0) {
    console.error(`--only=${only} 未匹配任何用例（可用：${CASES.map((c) => c.key).join(" | ")}）`)
    process.exit(2)
  }

  console.log(
    `render-html 模型实测：synthesis ${SYNTHESIS.length} 字 / 来源 ${SOURCES.length} 条 / maxTokens 16384 / temperature 0.3`,
  )
  const results: CaseResult[] = []
  for (const tc of cases) {
    console.log(`\n▶ 开始调用：${tc.model} …`)
    const r = await runCase(tc)
    results.push(r)
    printResult(r)
  }

  console.log("".padEnd(72, "="))
  console.log("汇总：")
  for (const r of results) {
    console.log(
      `  ${r.model.padEnd(20)} ${(r.elapsedMs / 1000).toFixed(1).padStart(6)}s  ${r.ok ? "✅ 契约通过" : `❌ ${r.failure?.slice(0, 60)}`}`,
    )
  }
  if (results.every((r) => !r.ok)) process.exit(1)
}

main().catch((err) => {
  console.error("脚本异常退出：", err)
  process.exit(1)
})

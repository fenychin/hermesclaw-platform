/**
 * 深度研究端到端验证脚本（2026-09-02）
 *
 * 背景：深度研究信息源已打通动态浏览器抓取能力（真实 Chromium 网络栈 + 代理候选链，
 * 美国节点出口），修复信息源不足、质量不高的缺陷：
 * - social-media-fetcher.fetchReddit：curl → 动态浏览器双通道（Reddit 对 curl 403 指纹封锁）
 * - multi-search-engine.fetchPageContent：Exa → curl → 动态浏览器三级降级（正文抓取质量补强）
 *
 * 本脚本现场跑一次完整深度研究（真实 LLM 多轮迭代 + 真实搜索引擎 + 真实社交平台抓取），
 * 输出信息源数量/质量/社交媒体命中情况的验证报告。
 *
 * 运行：cd apps/web && npx tsx scripts/run-deep-research-e2e.ts [--topic="..."] [--tier=standard-research]
 * 输出：控制台验证报告 + .tmp-deep-research-e2e/result.json（完整结构化结果，供人工核验）
 */
import { config } from "dotenv"
import { ADMIN_SANDBOX_WORKSPACE_ID } from "../src/lib/server/system-workspace"
import { mkdir, writeFile } from "node:fs/promises"
import Module from "node:module"
import path from "node:path"

config({ path: ".env.local" })
config()

// E2E 脚本运行于 Next.js 服务端 bundle 之外：置空 server-only/client-only 守卫，
// 避免依赖链中 env.ts 等模块在纯 Node/tsx 环境抛 "cannot be imported from a Client Component"
const nativeModuleLoad = Module._load as (request: string, parent: unknown, isMain: boolean) => unknown
Module._load = function serverSafeLoad(request: string, parent: unknown, isMain: boolean): unknown {
  if (request === "server-only" || request === "client-only") return {}
  return nativeModuleLoad(request, parent, isMain)
} as typeof Module._load

function parseArg(name: string, fallback: string): string {
  const arg = process.argv.find((a) => a.startsWith(`--${name}=`))
  return arg ? arg.split("=").slice(1).join("=") : fallback
}

const TOPIC = parseArg("topic", "比亚迪与特斯拉2026年全球电动车销量竞争格局")
const TIER = parseArg("tier", "standard-research")

function domainOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "")
  } catch {
    return "(invalid-url)"
  }
}

async function main(): Promise<void> {
  const { executeDeepResearch } = await import("../src/lib/server/search/deep-research-engine")
  const { isBrowserFetchAvailable } = await import("../src/lib/server/search/browser-fetch")

  console.log("=".repeat(72))
  console.log("深度研究端到端验证（信息源打通动态浏览器抓取能力）")
  console.log(`  主题: ${TOPIC}`)
  console.log(`  预算层级: ${TIER}`)
  console.log(`  动态浏览器通道: ${isBrowserFetchAvailable() ? "✅ 启用（Reddit 双通道 + 页面正文三级降级）" : "❌ 禁用（RESEARCH_BROWSER_FETCH=off?）"}`)
  console.log("=".repeat(72))
  console.log("▶ 开始执行深度研究（真实 LLM 多轮迭代，预计数分钟）…\n")

  const t0 = Date.now()
  const result = await executeDeepResearch(TOPIC, {
    budgetTier: TIER as BudgetTier,
    workspaceId: ADMIN_SANDBOX_WORKSPACE_ID,
    actor: "e2e-script",
    enableSocialMedia: true,
  })
  const elapsedSec = ((Date.now() - t0) / 1000).toFixed(1)

  // ─── 验证报告 ─────────────────────────────────────────────────────────
  console.log("\n" + "=".repeat(72))
  console.log("验证报告")
  console.log("=".repeat(72))
  console.log(`  总耗时: ${elapsedSec}s | 模式: ${result.mode} | 降级: ${result.degraded ? "⚠️ 是" : "否"} | 停止原因: ${result.stopReason}`)
  console.log(`  迭代轮数: ${result.totalRounds} | token 预算: ${result.budget.plannedTokens} / 实际: ${result.budget.actualTokens} (tier=${result.budget.tier})`)

  // 各轮迭代摘要（信息源扩张轨迹）
  for (const r of result.rounds) {
    console.log(`  轮次 ${r.round}: ${r.newSourcesCount} 个新来源, ${r.queries.length} 个 query: ${r.queries.slice(0, 3).map((q) => `"${q.slice(0, 40)}"`).join(", ")}`)
  }

  // 信息源规模与域名多样性（"信息源不足"缺陷的核心验证指标）
  const domains = new Map<string, number>()
  for (const u of result.sourceUrls) {
    const d = domainOf(u)
    domains.set(d, (domains.get(d) ?? 0) + 1)
  }
  const topDomains = [...domains.entries()].sort((a, b) => b[1] - a[1])
  console.log(`\n  信息源总数: ${result.sourceUrls.length} 条，来自 ${domains.size} 个独立域名`)
  console.log(`  域名分布 Top10: ${topDomains.slice(0, 10).map(([d, n]) => `${d}(${n})`).join(", ")}`)

  // 社交媒体平台命中情况（动态浏览器通道的核心验证点）
  if (result.socialMediaStats?.length) {
    console.log("\n  社交媒体平台抓取统计（Reddit 走 curl→动态浏览器双通道）:")
    for (const s of result.socialMediaStats) {
      const mark = s.success ? "✅" : "❌"
      const errInfo = s.error ? ` ← ${s.error.slice(0, 90)}` : ""
      console.log(`    ${mark} ${s.platform.padEnd(12)} 证据 ${s.evidenceCount} 条, ${s.durationMs}ms${errInfo}`)
    }
  } else {
    console.log("\n  ⚠️ 无社交媒体抓取统计（enableSocialMedia 未生效？）")
  }

  // 连接器数据源
  if (result.connectorSources?.length) {
    console.log("\n  连接器数据源:")
    for (const c of result.connectorSources) {
      console.log(`    ${c.success ? "✅" : "❌"} ${c.connectorId} (${c.connectorType}): ${c.evidenceCount} 条${c.error ? ` ← ${c.error}` : ""}`)
    }
  }

  // 综合报告质量
  const synthesis = result.synthesis ?? ""
  console.log(`\n  综合报告: ${synthesis.length} 字符`)
  console.log("  综合报告前 600 字预览:")
  console.log("  " + "-".repeat(68))
  for (const line of synthesis.slice(0, 600).split("\n")) console.log(`  | ${line}`)
  console.log("  " + "-".repeat(68))

  // 完整结果落盘
  const outDir = path.resolve(".tmp-deep-research-e2e")
  await mkdir(outDir, { recursive: true })
  await writeFile(
    path.join(outDir, "result.json"),
    JSON.stringify({ topic: TOPIC, tier: TIER, elapsedSec, result }, null, 2),
    "utf8",
  )
  console.log(`\n  完整结果已写入: .tmp-deep-research-e2e/result.json`)

  // ─── 端到端判定 ───────────────────────────────────────────────────────
  const checks: Array<[string, boolean]> = [
    ["未进入降级模式（LLM 正常工作）", !result.degraded && result.mode !== "db-fallback"],
    ["完成多轮迭代（totalRounds >= 1）", result.totalRounds >= 1],
    ["信息源规模达标（>= 15 条）", result.sourceUrls.length >= 15],
    ["域名多样性达标（>= 5 个独立域名）", domains.size >= 5],
    ["社交媒体统计存在（enableSocialMedia 生效）", (result.socialMediaStats?.length ?? 0) > 0],
    ["综合报告非空且非降级模板（>= 1500 字符）", synthesis.length >= 1500 && !synthesis.includes("深度研究降级模式") && !synthesis.includes("综合报告生成失败")],
  ]
  console.log("\n端到端判定:")
  let pass = 0
  for (const [name, ok] of checks) {
    console.log(`  ${ok ? "✅" : "❌"} ${name}`)
    if (ok) pass++
  }
  console.log(`\n结果: ${pass}/${checks.length} 项通过 → ${pass === checks.length ? "🎉 端到端验证成功" : "存在未通过项，见上方详情"}`)
  if (pass < checks.length) process.exit(1)
}

main().catch((err) => {
  console.error("脚本异常退出:", err)
  process.exit(1)
})

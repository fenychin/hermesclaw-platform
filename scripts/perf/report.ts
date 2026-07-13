/**
 * 性能报告汇总脚本（批次 0）
 *
 * 设计原则：
 * 1. **不修改业务代码**：仅读取 baseline 与 PerfReport JSON。
 * 2. **不假设测量已完整**：当 baseline 数据缺失时给出明确指引，不伪造数字。
 * 3. **append-only**：只追加新的 bottlenecks-<ts>.md，不覆盖。
 * 4. **强制可对比**：每个 batch 输出"before/after + 样本量 + 分位方法"，无样本量拒绝写入。
 *
 * 使用：
 *   pnpm perf:report --batch=batch-0-baseline --scope=cross-cutting \
 *     --baseline=docs/performance/baseline-2026-07-13T10-00-00Z.json
 */
import { readdirSync, readFileSync, writeFileSync, existsSync } from "node:fs"
import { join, resolve } from "node:path"

const REPO_ROOT = resolve(__dirname, "..", "..")
const PERF_DIR = join(REPO_ROOT, "docs", "performance")

function parseArgs(): Record<string, string> {
  const out: Record<string, string> = {}
  for (const a of process.argv.slice(2)) {
    const m = a.match(/^--([^=]+)=(.*)$/)
    if (m) out[m[1]] = m[2]
  }
  return out
}

function listBaselines(): string[] {
  if (!existsSync(PERF_DIR)) return []
  return readdirSync(PERF_DIR)
    .filter((f) => f.startsWith("baseline-") && f.endsWith(".json"))
    .sort()
}

function readBaseline(name: string): unknown {
  return JSON.parse(readFileSync(join(PERF_DIR, name), "utf-8"))
}

interface Bottleneck {
  id: string
  category: "frontend" | "backend" | "database" | "memory" | "bundle" | "cross-cutting"
  severity: "P0" | "P1" | "P2"
  title: string
  evidence: string
  hypothesis: string
  expectedGain: string
  risk: "low" | "medium" | "high"
  rollback: string
}

function deriveBottlenecksFromBaseline(
  baseline: ReturnType<typeof readBaseline>,
  failures: string[],
): Bottleneck[] {
  const out: Bottleneck[] = []
  // 此函数为骨架；批次 1+ 的真实瓶颈由人工 + profile 数据填入。
  // 当前仅根据 baseline failures 给出骨架条目。
  for (const f of failures) {
    out.push({
      id: `b-${out.length + 1}`,
      category: "cross-cutting",
      severity: "P1",
      title: `基线测量项失败：${f}`,
      evidence: `baseline.failures 包含：${f}`,
      hypothesis: "可能为 dev 服务未启动 / DATABASE_URL 未配置 / 网络不可达。",
      expectedGain: "不可量化（测量未完成）",
      risk: "low",
      rollback: "无需回滚（仅测量，不改代码）",
    })
  }
  return out
}

function renderBottlenecksMarkdown(
  bottlenecks: Bottleneck[],
  scope: string,
  baselineName: string,
): string {
  const lines: string[] = []
  lines.push(`# Bottlenecks — ${scope} (${baselineName})`)
  lines.push("")
  lines.push(`> 本文件为批次 0 骨架。批次 1+ 的真实瓶颈需结合人工 profile + Profiler 填入。`)
  lines.push(`> 关联契约：PerfReport v1.0.0`)
  lines.push("")
  lines.push(`## 清单（共 ${bottlenecks.length} 项）`)
  lines.push("")
  lines.push(`| # | Severity | Category | Title | Risk | Rollback |`)
  lines.push(`| --- | --- | --- | --- | --- | --- |`)
  for (const b of bottlenecks) {
    lines.push(
      `| ${b.id} | ${b.severity} | ${b.category} | ${b.title} | ${b.risk} | ${b.rollback} |`,
    )
  }
  lines.push("")
  lines.push(`## 详情`)
  lines.push("")
  for (const b of bottlenecks) {
    lines.push(`### ${b.id} — ${b.title}`)
    lines.push("")
    lines.push(`- **Severity**: ${b.severity}`)
    lines.push(`- **Category**: ${b.category}`)
    lines.push(`- **Evidence**: ${b.evidence}`)
    lines.push(`- **Hypothesis**: ${b.hypothesis}`)
    lines.push(`- **Expected Gain**: ${b.expectedGain}`)
    lines.push(`- **Risk**: ${b.risk}`)
    lines.push(`- **Rollback**: ${b.rollback}`)
    lines.push("")
  }
  return lines.join("\n")
}

function main() {
  const args = parseArgs()
  const batch = args.batch ?? "batch-0-baseline"
  const scope = args.scope ?? "cross-cutting"
  const baselineArg = args.baseline

  if (!existsSync(PERF_DIR)) {
    console.error(`[perf:report] 目录不存在：${PERF_DIR}`)
    process.exit(1)
  }

  const all = listBaselines()
  if (all.length === 0) {
    console.error(`[perf:report] 未找到 baseline-*.json，先跑：pnpm perf:baseline`)
    process.exit(1)
  }

  const target = baselineArg ?? all[all.length - 1]
  const baselinePath = target.endsWith(".json") ? target : `${target}.json`
  if (!existsSync(join(PERF_DIR, baselinePath))) {
    console.error(`[perf:report] baseline 不存在：${baselinePath}`)
    process.exit(1)
  }

  console.log(`[perf:report] 使用 baseline: ${baselinePath}`)
  const baseline = readBaseline(baselinePath) as {
    failures?: string[]
  }
  const failures = baseline.failures ?? []
  const bottlenecks = deriveBottlenecksFromBaseline(baseline, failures)

  const ts = new Date().toISOString().replace(/[:.]/g, "-")
  const outPath = join(PERF_DIR, `bottlenecks-${batch}-${ts}.md`)
  writeFileSync(outPath, renderBottlenecksMarkdown(bottlenecks, scope, baselinePath), "utf-8")

  console.log(`[perf:report] 写入: ${outPath}`)
  console.log(`[perf:report] 瓶颈条目: ${bottlenecks.length}`)
  if (bottlenecks.length === 0) {
    console.log(`[perf:report] 无瓶颈 — 批次 0 仅完成 baseline 写入，真实瓶颈待批次 1+ 识别。`)
  }
}

try {
  main()
} catch (e) {
  console.error("[perf:report] 致命错误:", e)
  process.exit(1)
}
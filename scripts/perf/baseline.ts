/**
 * 性能基线测量脚本（批次 0）
 *
 * 设计原则（v3.45 批次 0）：
 * 1. **零业务代码侵入**：脚本只读取 + curl/psql/explain，不修改任何业务文件。
 * 2. **可重复执行**：所有输出文件带时间戳，多次运行互不覆盖。
 * 3. **可独立验证**：每条测量都记录命令 + 样本数 + 分位计算方法。
 * 4. **失败不中断**：某条测量失败时，记录错误并继续，不让单点失败阻塞整个 baseline。
 *
 * 输出：
 *   docs/performance/baseline-<ts>.md   人类可读
 *   docs/performance/baseline-<ts>.json 机器可读（含 raw samples，供批次 1+ 对比）
 *
 * 使用：
 *   pnpm perf:baseline                      # 自动探测 localhost:3000
 *   BASE_URL=http://staging pnpm perf:baseline
 *
 * 关联契约：
 *   - packages/event-contracts/src/perf-event.ts（PerfReport schema）
 *   - packages/event-contracts/src/audit-action.ts（AuditAction.PERF_BASELINE_WRITE）
 */
import { execSync } from "node:child_process"
import { mkdirSync, writeFileSync, existsSync } from "node:fs"
import { join, resolve } from "node:path"

const BASE_URL = process.env.BASE_URL ?? "http://localhost:3000"
/**
 * 测量模式标识（dev / production / unknown）。
 * - "dev"：pnpm dev，TurboPack + 热更新 + 冷编译抖动
 * - "production"：pnpm build && pnpm start，无冷编译、chunk 已预压缩
 * - "unknown"：未明确，由调用方在报告中标注
 *
 * 优先级：PERF_MODE 环境变量 > 自动探测 > unknown
 */
const PERF_MODE = (process.env.PERF_MODE ?? "unknown") as "dev" | "production" | "unknown"
const REPO_ROOT = resolve(__dirname, "..", "..")
const OUT_DIR = join(REPO_ROOT, "docs", "performance")
const TS = new Date().toISOString().replace(/[:.]/g, "-")

type Percentile = (samples: number[], p: number) => number
const percentile: Percentile = (samples, p) => {
  if (samples.length === 0) return NaN
  const sorted = [...samples].sort((a, b) => a - b)
  const idx = Math.min(
    sorted.length - 1,
    Math.max(0, Math.floor((p / 100) * sorted.length)),
  )
  return Number(sorted[idx].toFixed(2))
}

interface CurlResult {
  name: string
  url: string
  samples: number[]
  p50: number
  p95: number
  p99: number
  errors: number
  status?: number
  /**
   * TTFB (time-to-first-byte) 样本（仅 SSE 端点有效），单位 ms。
   * SSE 长连接无 p50/p95/p99 概念，仅记录首次字节时间。
   */
  ttfbMs?: number
}

function curlSample(url: string, maxTimeSec = 10): number {
  // 用 curl 的 -w "%{time_total}" 拿总耗时（秒），转 ms
  // Windows 下需 shell:true + -o NUL，否则 execSync 引号转义异常
  const out = execSync(
    `curl -sS --max-time ${maxTimeSec} -o NUL -w "%{http_code} %{time_total}" "${url}"`,
    {
      encoding: "utf-8",
      timeout: (maxTimeSec + 2) * 1000,
      shell: true,
      stdio: ["ignore", "pipe", "ignore"],
    },
  ).trim()
  const [codeStr, timeStr] = out.split(/\s+/)
  const code = Number(codeStr)
  const sec = Number(timeStr)
  if (!Number.isFinite(sec) || !Number.isFinite(code)) {
    throw new Error(`curl parse failed: ${out}`)
  }
  if (code >= 500) throw new Error(`HTTP ${code}`)
  return Number((sec * 1000).toFixed(2))
}

/**
 * SSE 端点专用：测 TTFB（time-to-first-byte）。
 * 用 curl `-N`（禁用缓冲）+ `%{time_starttransfer}` 拿首次字节时间。
 * 不等待整个流，只测响应头到达。maxTime 较短（2s）。
 */
function curlSampleTtfb(url: string, maxTimeSec = 2): number {
  const out = execSync(
    `curl -sS -N --max-time ${maxTimeSec} -o NUL -w "%{http_code} %{time_starttransfer}" "${url}"`,
    {
      encoding: "utf-8",
      timeout: (maxTimeSec + 2) * 1000,
      shell: true,
      stdio: ["ignore", "pipe", "ignore"],
    },
  ).trim()
  const [codeStr, ttfbStr] = out.split(/\s+/)
  const code = Number(codeStr)
  const ttfbSec = Number(ttfbStr)
  if (!Number.isFinite(ttfbSec) || !Number.isFinite(code)) {
    throw new Error(`curl ttfb parse failed: ${out}`)
  }
  if (code >= 500) throw new Error(`HTTP ${code}`)
  return Number((ttfbSec * 1000).toFixed(2))
}

function measureRoute(
  name: string,
  path: string,
  samples = 20,
  maxTimeSec = 10,
): CurlResult {
  const url = `${BASE_URL}${path}`
  const results: number[] = []
  let errors = 0
  for (let i = 0; i < samples; i++) {
    try {
      results.push(curlSample(url, maxTimeSec))
    } catch {
      errors++
    }
  }
  return {
    name,
    url,
    samples: results,
    p50: percentile(results, 50),
    p95: percentile(results, 95),
    p99: percentile(results, 99),
    errors,
  }
}

function detectServerUp(): boolean {
  try {
    const out = execSync(
      `curl -sS --max-time 4 -o NUL -w "%{http_code}" ${BASE_URL}/api/health`,
      {
        encoding: "utf-8",
        timeout: 8_000,
        shell: true,
        stdio: ["ignore", "pipe", "ignore"],
      },
    ).trim()
    const code = Number(out)
    return Number.isFinite(code) && code > 0 && code < 600
  } catch {
    return false
  }
}

function ensureOutDir() {
  if (!existsSync(OUT_DIR)) {
    mkdirSync(OUT_DIR, { recursive: true })
  }
}

function nowIso(): string {
  return new Date().toISOString()
}

interface BaselineJson {
  generatedAt: string
  baseUrl: string
  mode: "dev" | "production" | "unknown"
  note: string
  routes: CurlResult[]
  hotspots?: Array<{ sql: string; explain?: string; durationMs?: number }>
  bundle?: { route: string; sizeBytes: number }[]
  memtest?: {
    note: string
    listenerDelta: number
    timerDelta: number
    wsDelta: number
  }
  failures: string[]
}

function main() {
  ensureOutDir()
  const failures: string[] = []

  console.log(`[perf:baseline] BASE_URL=${BASE_URL}`)
  console.log(`[perf:baseline] 生成时间: ${TS}`)

  const serverUp = detectServerUp()
  console.log(`[perf:baseline] 服务探测: ${serverUp ? "up" : "DOWN"}`)

  const routes: CurlResult[] = []
  // 真实测量目标在 serverUp 分支内构造（API-only）

  if (serverUp) {
    // 仅测 /api/* 路径。SSR 页面（/dashboard 等）首次访问需 Turbopack 冷编译
    // （5-15s，§11.3 L0），会触发 §14 死亡螺旋，且测量值会被冷编译污染。
    // SSR 性能留给生产模式 `next build && next start` 阶段单独测量。
    const apiTargets = [
      { name: "health", path: "/api/health" },
      { name: "industry-intel-stream", path: "/api/v1/stream/industry-intel" },
      { name: "models", path: "/api/models" },
      { name: "audit-list", path: "/api/audit" },
      { name: "agents-list", path: "/api/agents" },
    ]

    for (const t of apiTargets) {
      try {
        if (t.path.startsWith("/api/v1/stream")) {
          // SSE 是流式长连接：用 -N + %{time_starttransfer} 测 TTFB。
          // 不可与 REST 路由直接对比分位。
          try {
            const ttfb = curlSampleTtfb(`${BASE_URL}${t.path}`, 2)
            routes.push({
              name: t.name,
              url: `${BASE_URL}${t.path}`,
              samples: [ttfb],
              p50: NaN,
              p95: NaN,
              p99: NaN,
              errors: 0,
              ttfbMs: ttfb,
            })
            console.log(
              `  ${t.name.padEnd(28)} ttfb=${ttfb}ms (SSE 流式，仅 1 次)`,
            )
          } catch (e) {
            const msg = e instanceof Error ? e.message : String(e)
            failures.push(`${t.name}: ${msg}`)
            console.log(`  ${t.name.padEnd(28)} FAILED: ${msg}`)
          }
        } else {
          const r = measureRoute(t.name, t.path, 10)
          routes.push(r)
          console.log(
            `  ${t.name.padEnd(28)} p50=${r.p50}ms p95=${r.p95}ms p99=${r.p99}ms err=${r.errors}`,
          )
        }
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e)
        failures.push(`${t.name}: ${msg}`)
        console.log(`  ${t.name.padEnd(28)} FAILED: ${msg}`)
      }
    }
  } else {
    failures.push("server not reachable at " + BASE_URL)
    console.log(`  ⚠️  服务不可达，跳过 HTTP 测量。请先启动 pnpm dev 后重跑。`)
  }

  // ── DB 探针（仅在 DATABASE_URL 指向 postgres 时执行 EXPLAIN × 3）──
  // tsx 子进程未必继承父 shell 的 DATABASE_URL；优先从 apps/web/.env.local 读
  const fs = require("node:fs") as typeof import("node:fs")
  const envLocalPath = join(REPO_ROOT, "apps", "web", ".env.local")
  let dbUrl = process.env.DATABASE_URL ?? ""
  if (!dbUrl.startsWith("postgres") && existsSync(envLocalPath)) {
    const envContent = fs.readFileSync(envLocalPath, "utf-8")
    const m = envContent.match(/^DATABASE_URL=(.+)$/m)
    if (m) dbUrl = m[1].trim().replace(/^["']|["']$/g, "")
  }
  const hotspots: BaselineJson["hotspots"] = []
  if (dbUrl.startsWith("postgres")) {
    const queries = [
      {
        name: "audit-log-recent",
        sql: `EXPLAIN (ANALYZE, BUFFERS, FORMAT TEXT) SELECT id, action, createdAt FROM "AuditLog" ORDER BY "createdAt" DESC LIMIT 50`,
      },
      {
        name: "workflow-run-by-workspace",
        sql: `EXPLAIN (ANALYZE, BUFFERS, FORMAT TEXT) SELECT id, status, startedAt FROM "WorkflowRun" WHERE "workspaceId" = 'ws_unknown' ORDER BY "startedAt" DESC LIMIT 20`,
      },
      {
        name: "memory-by-workspace",
        sql: `EXPLAIN (ANALYZE, BUFFERS, FORMAT TEXT) SELECT id, content FROM "Memory" WHERE "workspaceId" = 'ws_unknown' LIMIT 20`,
      },
    ]
    for (const q of queries) {
      try {
        const out = execSync(
          `psql "${dbUrl}" -c "${q.sql.replace(/"/g, '\\"')}" 2>&1`,
          { encoding: "utf-8", timeout: 15_000, maxBuffer: 10 * 1024 * 1024 },
        )
        hotspots.push({ sql: q.name, explain: out.slice(0, 4000) })
        console.log(`  db.explain.${q.name} OK`)
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e)
        failures.push(`db.explain.${q.name}: ${msg.slice(0, 200)}`)
        console.log(`  db.explain.${q.name} FAILED: ${msg.slice(0, 80)}`)
      }
    }
  } else {
    console.log(`  ⚠️  DATABASE_URL 非 postgres，跳过 EXPLAIN ANALYZE`)
  }

  const json: BaselineJson = {
    generatedAt: nowIso(),
    baseUrl: BASE_URL,
    mode: PERF_MODE,
    note: "v3.45 批次 1 baseline — 见 docs/upstream-decisions.md 待立项 UIRR #015",
    routes,
    hotspots,
    failures,
    memtest: {
      note: "浏览器侧 mount/unmount × 20 + 路由切换 × 50，需人工在 Chrome DevTools 完成后填入。",
      listenerDelta: 0,
      timerDelta: 0,
      wsDelta: 0,
    },
  }

  const jsonPath = join(OUT_DIR, `baseline-${TS}.json`)
  const mdPath = join(OUT_DIR, `baseline-${TS}.md`)
  writeFileSync(jsonPath, JSON.stringify(json, null, 2), "utf-8")

  // ── 渲染 markdown ──
  const lines: string[] = []
  lines.push(`# Performance Baseline — ${TS}`)
  lines.push("")
  lines.push(`- BASE_URL: \`${BASE_URL}\``)
  lines.push(`- 服务探测: ${serverUp ? "✅ up" : "❌ down"}`)
  lines.push(`- 模式: \`${PERF_MODE}\``)
  lines.push(`- 生成时刻: ${nowIso()}`)
  lines.push(`- 关联契约: PerfReport v${"1.0.0"}（packages/event-contracts/src/perf-event.ts）`)
  lines.push("")
  lines.push(`## 路由 HTTP 测量`)
  lines.push("")
  lines.push(`| Route | p50 (ms) | p95 (ms) | p99 (ms) | Errors | Samples |`)
  lines.push(`| --- | ---: | ---: | ---: | ---: | ---: |`)
  for (const r of routes) {
    lines.push(
      `| ${r.name} | ${r.p50} | ${r.p95} | ${r.p99} | ${r.errors} | ${r.samples.length} |`,
    )
  }
  lines.push("")
  if (hotspots.length > 0) {
    lines.push(`## DB Hotspot EXPLAIN ANALYZE`)
    lines.push("")
    for (const h of hotspots) {
      lines.push(`### ${h.sql}`)
      lines.push("")
      lines.push("```")
      lines.push(h.explain?.slice(0, 2000) ?? "")
      lines.push("```")
      lines.push("")
    }
  } else {
    lines.push(`## DB Hotspot`)
    lines.push("")
    lines.push(`> 未执行（DATABASE_URL 非 postgres 或服务不可达）`)
    lines.push("")
  }
  lines.push(`## memtest（待人工填入）`)
  lines.push("")
  lines.push(`- listener 计数变化: ${json.memtest?.listenerDelta}`)
  lines.push(`- timer 计数变化: ${json.memtest?.timerDelta}`)
  lines.push(`- ws/eventSource 计数变化: ${json.memtest?.wsDelta}`)
  lines.push("")
  if (failures.length > 0) {
    lines.push(`## 失败列表`)
    lines.push("")
    for (const f of failures) lines.push(`- ${f}`)
    lines.push("")
  }
  lines.push(`## Audit Trail`)
  lines.push("")
  lines.push(`- 关联 action: \`performance.baseline.write\``)
  lines.push(`- audit_trace_id: 待批次 0 完成后回填`)
  lines.push("")

  writeFileSync(mdPath, lines.join("\n"), "utf-8")

  console.log(`\n[perf:baseline] 写入:`)
  console.log(`  ${mdPath}`)
  console.log(`  ${jsonPath}`)
  if (failures.length > 0) {
    console.log(`\n[perf:baseline] ⚠️  ${failures.length} 项失败（见输出文件 failures 字段）`)
  }
}

try {
  main()
} catch (e) {
  console.error("[perf:baseline] 致命错误:", e)
  process.exit(1)
}
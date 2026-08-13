/**
 * lint 基线检查（CI 治理）
 *
 * 背景：apps/web 的 eslint 配置（eslint-config-next/typescript）把
 * no-explicit-any / no-unused-vars 设为 error，产生 ~1813 个历史错误
 * （EX-LINT-001 30 天工单）。本脚本做「基线 diff」：
 *   - apps/web：对照 .eslint-baseline.json 只报「新增」违规（存量债不阻断）
 *   - 其他包：必须 0 error（无历史债，直接卡）
 *
 * 用法：
 *   node scripts/lint-baseline-check.mjs           # 检查（CI 用）
 *   node scripts/lint-baseline-check.mjs --update  # 更新基线（修复存量后）
 */
import { execFileSync } from "node:child_process"
import { readFileSync, writeFileSync, existsSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { resolve, dirname } from "node:path"

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const BASELINE = resolve(ROOT, ".eslint-baseline.json")

/** 各包（独立 eslint 配置，需在各自目录内跑 eslint 才会命中对应 config）。 */
const PACKAGES = [
  { dir: "apps/web", baseline: true },
  { dir: "packages/event-contracts", baseline: false },
  { dir: "packages/hermes-kernel", baseline: false },
  { dir: "packages/openclaw-adapter", baseline: false },
  { dir: "packages/industry-pack-sdk", baseline: false },
  { dir: "packages/hermes-runtime-pool", baseline: false },
  { dir: "packages/shared-types", baseline: false },
]

function runEslint(pkgDir) {
  try {
    const stdout = execFileSync("pnpm", ["exec", "eslint", ".", "--format", "json"], {
      cwd: resolve(ROOT, pkgDir),
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      stdio: ["ignore", "pipe", "ignore"],
    })
    return JSON.parse(stdout)
  } catch (e) {
    // eslint 出错时 exit code 1，但 stdout 仍有 JSON
    if (e.stdout) {
      try {
        return JSON.parse(e.stdout)
      } catch {
        /* ignore */
      }
    }
    return []
  }
}

const baseline = existsSync(BASELINE) ? JSON.parse(readFileSync(BASELINE, "utf8")) : {}
const update = process.argv.includes("--update")

const regressions = []
const nextBaseline = {}
let fixedCount = 0

for (const pkg of PACKAGES) {
  const results = runEslint(pkg.dir)
  for (const r of results) {
    const key = r.filePath.replace(ROOT + "/", "")
    const current = r.errorCount
    nextBaseline[key] = current

    if (pkg.baseline) {
      const base = baseline[key] ?? 0
      if (current > base) {
        regressions.push({ file: key, base, current })
      } else if (current < base) {
        fixedCount += base - current
      }
    } else if (current > 0) {
      regressions.push({ file: key, base: 0, current })
    }
  }
}

if (update) {
  writeFileSync(BASELINE, JSON.stringify(nextBaseline, null, 2) + "\n")
  console.log(`✅ lint 基线已更新：${Object.keys(nextBaseline).length} 个文件`)
  process.exit(0)
}

if (regressions.length > 0) {
  const totalNew = regressions.reduce((s, e) => s + (e.current - e.base), 0)
  console.error(`❌ lint 回归：${regressions.length} 个文件新增 ${totalNew} 个错误`)
  for (const e of regressions.slice(0, 30)) {
    console.error(`  ${e.file}: baseline ${e.base} → current ${e.current} (+${e.current - e.base})`)
  }
  process.exit(1)
}

console.log(
  `✅ lint 基线检查通过（无新增违规）${fixedCount > 0 ? `，另修复 ${fixedCount} 个存量错误，建议 --update 基线` : ""}`,
)

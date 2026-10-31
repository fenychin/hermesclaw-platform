/**
 * RT-501（应用层扩围）行业无关性检查 —— apps/web/src 扫描
 *
 * 背景：B3.5 将底座行业无关性红线从 packages/agent-os 扩围到 apps/web/src：
 * 底座应用层不得再持有行业语义（外贸/内容工厂/情报领域硬编码）。
 *
 * 用法：
 *   node scripts/app-industry-agnostic-check.mjs            # 报告模式
 *   node scripts/app-industry-agnostic-check.mjs --list     # 报告 + 全部命中明细
 *   node scripts/app-industry-agnostic-check.mjs --strict   # 门禁模式（有命中即失败）
 */
import { readdirSync, readFileSync, statSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { resolve, dirname, join, relative, sep } from "node:path"

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const STRICT = process.argv.includes("--strict")
const LIST = process.argv.includes("--list")
const SCAN_DIRS = [join(ROOT, "apps/web/src/app/api"), join(ROOT, "apps/web/src/lib/server")]

/** 行业耦合关键词（与 RT-501 同源，覆盖已迁出的三类行业域） */
const PATTERN =
  /foreign-trade|trade\.|inquiry|content-factory|industry-intelligence|marketIntelligence|contentFactory/i

/** 跳过目录：测试、生成产物、测试辅助、开发脚本 */
const SKIP_DIRS = new Set(["__tests__", "__mocks__", "generated", "test", "scripts"])

/**
 * 营销工作室底座域豁免（2026-10-22）：
 * 营销工作室是底座核心，但其 API/服务层以「插件模板资源」方式引用
 * content-factory / growth 命名空间（模板事实源仍在 industry-packs/<packId>/templates）。
 * 该域不再包含行业业务数据；行业语义由包资产提供，详见 docs/orrix/marketing-studio.md。
 */
const MARKETING_DOMAIN_PREFIXES = [
  "apps/web/src/lib/server/content-factory/",
  "apps/web/src/lib/server/growth/",
  "apps/web/src/app/api/growth/",
  "apps/web/src/app/api/content-factory/",
  "apps/web/src/app/api/cron/generation-jobs-reap/",
]

function isMarketingDomain(repoPath) {
  return MARKETING_DOMAIN_PREFIXES.some((prefix) => repoPath.startsWith(prefix))
}

function collect(dir) {
  const out = []
  for (const entry of readdirSync(dir)) {
    if (SKIP_DIRS.has(entry)) continue
    const full = join(dir, entry)
    if (statSync(full).isDirectory()) out.push(...collect(full))
    else if (/\.(ts|tsx)$/.test(entry) && !/\.test\./.test(entry)) out.push(full)
  }
  return out
}

/** 去除注释后再匹配（行业词出现在注释中不计入门禁；注释清理由人工在迁移批次完成） */
function stripComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/[^\r\n]*/g, "$1")
}
const violations = []
let scanned = 0
let exempted = 0
for (const file of SCAN_DIRS.flatMap((dir) => collect(dir))) {
  const repoPath = relative(ROOT, file).split(sep).join("/")
  if (isMarketingDomain(repoPath)) {
    exempted += 1
    continue
  }
  scanned += 1
  const lines = stripComments(readFileSync(file, "utf8")).split(/\r?\n/)
  lines.forEach((line, i) => {
    if (PATTERN.test(line)) {
      violations.push({ file: repoPath, line: i + 1, content: line.trim().slice(0, 180) })
    }
  })
}

const byFile = new Map()
for (const v of violations) byFile.set(v.file, (byFile.get(v.file) ?? 0) + 1)

console.log(`🔍 RT-501(app) 扫描 ${scanned} 个 .ts/.tsx 文件（排除测试/生成产物；营销底座域豁免 ${exempted} 个）`)
console.log(`   命中 ${violations.length} 处 / ${byFile.size} 个文件`)

if (LIST) {
  console.log("\n全部命中：")
  for (const v of violations) console.log(`  ${v.file}:${v.line}  ${v.content}`)
}

if (violations.length > 0) {
  const top = [...byFile.entries()].sort((a, b) => b[1] - a[1]).slice(0, 25)
  console.log("\n存量债 Top 25（文件 → 命中数）：")
  for (const [file, count] of top) console.log(`  ${file}  (${count})`)
}

if (STRICT && violations.length > 0) {
  console.error("\n❌ RT-501(app) 门禁失败：apps/web/src 仍有行业耦合命中（目标 0）")
  process.exit(1)
}

if (violations.length > 0) {
  console.log("\nℹ️ 报告模式：B3.5 清理完成后切换 `--strict` 纳入 CI 门禁")
} else {
  console.log("✅ RT-501(app) apps/web/src 行业无关性 0 命中")
}




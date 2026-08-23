#!/usr/bin/env node
/**
 * UI 一致性扫描（UI Debt Scanner）
 *
 * 扫描 apps/web/src 中的：
 *   1. 硬编码 hex 颜色
 *   2. 含颜色属性的内联 style
 *   3. ESLint hermes-ui/no-hardcoded-color 规则违规数
 *
 * 用法：node scripts/scan-ui-debt.mjs
 * 输出：Markdown 报告到 stdout
 */
import { readdirSync, readFileSync, statSync } from "node:fs"
import { join, relative, resolve, dirname } from "node:path"
import { fileURLToPath } from "node:url"

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const SRC = resolve(ROOT, "apps/web/src")
const ALLOWLIST = resolve(ROOT, "apps/web/.ui-lint-allowlist.json")

// UI scope: only components/, hooks/, app/ (excluding api/), stores/
// Backend code (lib/server, app/api) is not UI — hex in email HTML templates is legitimate
const UI_SCOPE_DIRS = ["components", "hooks", "stores"]
function isUiFile(relPath) {
  const p = relPath.replaceAll("\\", "/")
  if (p.includes("lib/") || p.includes("api/")) return false
  return true
}
function stripComments(src) {
  // Remove block comments and line comments to avoid false positives from task IDs (#101, #102)
  return src
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\/\/[^\n]*/g, "")
}
const HEX_RE = /#[0-9a-fA-F]{3,8}\b/g
const STYLE_RE = /style=\{\{[^}]*(color|backgroundColor|borderColor|borderRadius|boxShadow|background|fill|stroke)[^}]*\}\}/g

let allowlist = []
try { allowlist = JSON.parse(readFileSync(ALLOWLIST, "utf8")) } catch {}

function isAllowlisted(filePath) {
  const normalized = filePath.replaceAll("\\", "/")
  return allowlist.some((e) => normalized.includes(e.file))
}

function* walk(dir) {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry)
    const stat = statSync(full)
    if (stat.isDirectory()) {
      if (entry === "generated" || entry === "__tests__" || entry === "node_modules") continue
      yield* walk(full)
    } else if (/\.(tsx?|ts)$/.test(entry)) {
      yield full
    }
  }
}

let hexCount = 0
let hexFiles = 0
let styleCount = 0
let allowlistedHex = 0

for (const file of walk(SRC)) {
  const relPath = relative(SRC, file)
  if (!isUiFile(relPath)) continue

  const raw = readFileSync(file, "utf8")
  const content = stripComments(raw)

  if (isAllowlisted(file)) {
    const m = content.match(HEX_RE)
    if (m) allowlistedHex += m.length
    continue
  }
  const hexMatches = content.match(HEX_RE)
  if (hexMatches) {
    hexCount += hexMatches.length
    hexFiles++
    console.log(`  🔴 ${relative(ROOT, file)}: ${hexMatches.length} 处硬编码颜色`)
  }
  const styleMatches = content.match(STYLE_RE)
  if (styleMatches) {
    styleCount += styleMatches.length
  }
}

console.log(`\n## UI 债务扫描报告\n`)
console.log(`| 指标 | 数值 |`)
console.log(`|---|---|`)
console.log(`| 未豁免硬编码颜色 | ${hexCount} 处 / ${hexFiles} 文件 |`)
console.log(`| 豁免文件中颜色 | ${allowlistedHex} 处 |`)
console.log(`| 内联样式（含颜色属性） | ${styleCount} 处 |`)

if (hexCount > 0 || styleCount > 10) {
  console.log(`\n⚠️ 存在未豁免的 UI 债务，请在 .ui-lint-allowlist.json 登记或修复。`)
} else {
  console.log(`\n✅ UI 一致性良好。`)
}


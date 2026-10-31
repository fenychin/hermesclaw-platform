#!/usr/bin/env node
/**
 * B7：品牌文档扫描（用户可见文档面）
 *
 * 范围（避免技术文档误报）：
 *   - README.md（对外首页）
 *   - docs/orrix/README.md、docs/orrix/brand/README.md（对外说明/品牌页）
 *
 * 规则：大写 legacy 品牌词（OpenClaw/HermesClaw/ClawHub/Hermes）出现即违规；
 * 允许登记：scripts/brand-docs-allowlist.json [{ file, pattern, reason }]。
 * 技术文档（terminology/deployment/operations/security）允许保留 legacy 内部标识说明兼容性，不扫描。
 *
 * 用法：node scripts/brand-docs-check.mjs [--report]
 */
import { readFileSync, existsSync } from "node:fs"
import { resolve, dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const REPORT_ONLY = process.argv.includes("--report")
const ALLOWLIST = join(ROOT, "scripts/brand-docs-allowlist.json")
const FILES = ["README.md", "docs/orrix/README.md", "docs/orrix/brand/README.md"]
const CAP_RE = /(?<![\w.$\-/])(OpenClaw|HermesClaw|ClawHub|Hermes)(?![\w.$\-/])/g

let allowlist = []
if (existsSync(ALLOWLIST)) {
  try {
    allowlist = JSON.parse(readFileSync(ALLOWLIST, "utf8"))
  } catch {
    allowlist = []
  }
}

const allowed = (file, line) =>
  allowlist.some(
    (e) => file.includes(String(e.file)) && (!e.pattern || new RegExp(e.pattern).test(line)),
  )

const violations = []
for (const rel of FILES) {
  const abs = join(ROOT, rel)
  if (!existsSync(abs)) continue
  const lines = readFileSync(abs, "utf8").split(/\r?\n/)
  lines.forEach((line, i) => {
    const matches = [...line.matchAll(CAP_RE)]
    if (matches.length === 0) return
    if (allowed(rel, line)) return
    violations.push({ file: rel, line: i + 1, content: line.trim().slice(0, 160) })
  })
}

if (violations.length === 0) {
  console.log(`✅ 品牌文档检查通过（${FILES.length} 个文件，0 处 legacy 品牌词）`)
  process.exit(0)
}

console.error(`❌ 品牌文档检查失败：${violations.length} 处 legacy 品牌词`)
for (const v of violations) console.error(`  ${v.file}:${v.line}  ${v.content}`)
if (REPORT_ONLY) process.exit(0)
console.error("修复：对外文档使用 ORRIX 品牌名；确需提及发行版来源时登记 allowlist。")
process.exit(1)

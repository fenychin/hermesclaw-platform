#!/usr/bin/env node
/**
 * 品牌泄漏扫描（Brand Leak Scanner）
 *
 * 事故背景（2026-09-03）：用户可见 UI 文案中残留 legacy 品牌词
 * （「通过 OpenClaw 网关推送…」hint、「Hermes / OpenClaw」域筛选标签、
 *  回退说明中的 .openclaw.json、brain 页渲染内部仓库路径），造成对外品牌表述风险。
 *
 * 治理规则（apps/web/src/lib/branding.ts 头注）：
 *   - 用户可见文案必须从 BRAND / DOMAIN_LABEL / CAPABILITY_LABEL 读取；
 *   - 内部 legacy 标识符（Hermes / OpenClaw / openclaw-adapter / /api/openclaw/*
 *     / OPENCLAW_* / HERMES_* 等）保留不变。
 *
 * 扫描策略（只扫「用户可见面」，压低误报）：
 *   1. 范围 = apps/web/src，剔除 lib/（服务端与基础设施）、app/api/（路由）、
 *      scripts/ 与 test(s)/（开发/测试面，非渲染 UI）、__tests__、generated
 *      （对齐 scan-ui-debt.mjs 的 UI 范围）
 *   2. 先剔除注释（代码注释里的 legacy 词不算泄漏；保留行号结构）
 *   3. 只检查字符串字面量（"..." / '...' / `...`）
 *   4. 豁免：路由路径（以 / 开头或含 /api/）；前后邻接 [A-Za-z0-9._\-/] 的
 *      token（testid、contract key、文件名、env 名）；全大写 SNAKE_CASE（env 常量）
 *   5. 大写品牌词（OpenClaw / HermesClaw / ClawHub / Hermes）：出现在含空格的
 *      句子中，或整串恰为该词（裸标签）→ 违规
 *   6. 小写独立词（openclaw / hermes）：仅出现在含空格句子中 → 违规
 *      （小写无空格串视为契约键 / testid / 类型联合，放行）
 *
 * 豁免登记：apps/web/.brand-lint-allowlist.json
 *   [{ "file": "相对 src 子路径", "pattern": "可选正则", "reason": "豁免原因" }]
 *
 * 用法：
 *   node scripts/brand-leak-check.mjs            # 违规即非 0 退出（可接入 pre-commit）
 *   node scripts/brand-leak-check.mjs --report   # 仅打印报告，不阻断
 */
import { readdirSync, readFileSync, statSync } from "node:fs"
import { join, relative, resolve, dirname } from "node:path"
import { fileURLToPath } from "node:url"

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const SRC = resolve(ROOT, "apps/web/src")
const ALLOWLIST = resolve(ROOT, "apps/web/.brand-lint-allowlist.json")
const REPORT_ONLY = process.argv.includes("--report")

// 大写品牌词：句子中出现或裸标签均算违规
const CAP_RE = /(?<![\w.$\-/])(OpenClaw|HermesClaw|ClawHub|Hermes)(?![\w.$\-/])/g
// 小写品牌词：仅句子中违规（无空格串 = 契约键 / testid / 路径，放行）
const LOWER_RE = /(?<![\w.$\-/])(openclaw|hermes|clawhub)(?![\w.$\-/])/g

let allowlist = []
try { allowlist = JSON.parse(readFileSync(ALLOWLIST, "utf8")) } catch {}

function isAllowlisted(relPath, excerpt) {
  return allowlist.some((e) => {
    if (!relPath.replaceAll("\\", "/").includes(String(e.file).replaceAll("\\", "/"))) return false
    if (e.pattern && !new RegExp(e.pattern).test(excerpt)) return false
    return true
  })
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

/**
 * 剔除注释但保留行号结构：
 * - 块注释 /* ... *​/ 的每个字符替换为空格（换行保留）
 * - 行注释：仅在「不在字符串字面量内」时截断（避免误伤 URL / 路径字符串）
 */
function stripCommentsKeepLines(src) {
  const blockStripped = src.replace(/\/\*[\s\S]*?\*\//g, (m) =>
    m.replace(/[^\n]/g, " "),
  )
  return blockStripped
    .split("\n")
    .map((line) => {
      let out = ""
      let quote = null
      for (let i = 0; i < line.length; i++) {
        const ch = line[i]
        if (quote) {
          out += ch
          if (ch === quote) quote = null
          continue
        }
        if (ch === '"' || ch === "'" || ch === "`") {
          quote = ch
          out += ch
          continue
        }
        if (ch === "/" && line[i + 1] === "/") break
        out += ch
      }
      return out
    })
    .join("\n")
}

/** 提取一行中的字符串字面量 */
function extractStrings(line) {
  const found = []
  const re = /"([^"]*)"|'([^']*)'|`([^`]*)`/g
  let m
  while ((m = re.exec(line)) !== null) {
    found.push(m[1] ?? m[2] ?? m[3] ?? "")
  }
  return found
}

function findViolationsInString(str) {
  if (str.startsWith("/") || str.includes("/api/")) return []
  const hits = []
  const isSentence = /\s/.test(str)
  for (const m of str.matchAll(CAP_RE)) {
    const token = m[1]
    if (isSentence || str === token) hits.push(token)
  }
  if (isSentence) {
    for (const m of str.matchAll(LOWER_RE)) hits.push(m[1])
  }
  return hits
}

const findings = []
let scannedFiles = 0

for (const file of walk(SRC)) {
  const relPath = relative(SRC, file)
  const normalized = relPath.replaceAll("\\", "/")
  // lib/ = 服务端 + 基础设施；/api/ = 路由层；scripts/ + test(s)/ = 开发与测试面：均非用户可见 UI 文案
  if (normalized.startsWith("lib/") || normalized.includes("/api/") || normalized.includes("lib\\")) continue
  if (/^(scripts|tests?)\//.test(normalized)) continue

  const raw = readFileSync(file, "utf8")
  const content = stripCommentsKeepLines(raw)
  scannedFiles++

  const lines = content.split("\n")
  for (let i = 0; i < lines.length; i++) {
    for (const str of extractStrings(lines[i])) {
      for (const token of findViolationsInString(str)) {
        findings.push({ file: relPath, line: i + 1, token, excerpt: str.trim().slice(0, 80) })
      }
    }
  }
}

const resolved = findings.filter((f) => !isAllowlisted(f.file, f.excerpt))
const allowlisted = findings.length - resolved.length

console.log(`\n## 品牌泄漏扫描报告（用户可见面）\n`)
console.log(`| 指标 | 数值 |`)
console.log(`|---|---|`)
console.log(`| 扫描文件 | ${scannedFiles} 个（apps/web/src，剔除 lib / api / 测试） |`)
console.log(`| 违规 | ${resolved.length} 处 |`)
console.log(`| 豁免登记 | ${allowlisted} 处 |`)

for (const f of resolved) {
  console.log(`\n  🔴 ${f.file}:${f.line} — 残留品牌词「${f.token}」`)
  console.log(`     "${f.excerpt}"`)
  console.log(`     → 改从 branding.ts 读取（BRAND / DOMAIN_LABEL），或登记 .brand-lint-allowlist.json`)
}

if (resolved.length > 0) {
  if (REPORT_ONLY) {
    console.log(`\n⚠️ --report 模式：仅打印，不阻断。`)
  } else {
    console.log(`\n🚫 存在用户可见品牌泄漏，请修复或登记豁免后重试。`)
    process.exit(1)
  }
} else {
  console.log(`\n✅ 用户可见面无 legacy 品牌词泄漏。`)
}

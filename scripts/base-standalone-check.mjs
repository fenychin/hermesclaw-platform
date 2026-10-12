/**
 * RT-505 底座独立发布（模拟）检查（CI 治理）
 *
 * 目标：验证 AI Agent OS 底座伞包 @orrix/agent-os（kernel / sdk / adapter / event-contracts / runtime-pool）
 * 可在无 Next.js / 无 apps/web 的前提下独立打包为 npm 包
 * （docs/pack-runtime-context-design.md §7.6 RT-505、§8 Phase 5）。
 *
 * 扫描规则（对伞包 packages/agent-os 的 src/**，排除 __tests__ 与 node_modules）：
 *   - 禁止 import 自 Next.js 特定层：`@/`（apps/web 路径别名）、`next/`、`next`、`react`、`react/`
 *   - 禁止引用 apps/* 及其子模块
 *
 * 注意：伞包内部依赖相对引用是允许的，仅禁止对应用层（apps/*）与 Next.js 的依赖。
 *
 * 用法：
 *   node scripts/base-standalone-check.mjs
 */
import { readFileSync, existsSync, readdirSync, statSync } from "node:fs"
import { join, relative } from "node:path"

const ROOT = process.cwd()
const BASE_PACKS = [
  "packages/agent-os",
]

// Next.js 特定 / apps/* 依赖指纹（需匹配含引导的行：import / require）
// 注：`@hermesclaw/*`（旧底座包内部依赖）与相对引用均允许；`@/` 是 apps/web 路径别名。
const FORBIDDEN_PATTERNS = [
  /from\s+["']@\//,
  /from\s+["']next(\/[^'"]*)?["']/,
  /from\s+["']next["']/,
  /from\s+["']react(\/[^'"]*)?["']/,
  /require\(\s*["']@\//,
  /require\(\s*["']next/,
  /require\(\s*["']react/,
  /from\s+["'](\.\.?\/)+apps\//,
]

/** 递归收集 src 下的 .ts 源码（排除 __tests__ 与 .d.ts） */
function collectTsFiles(dir, acc = []) {
  const entries = readdirSync(dir, { withFileTypes: true })
  for (const entry of entries) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      if (entry.name === "__tests__" || entry.name === "node_modules") continue
      collectTsFiles(full, acc)
    } else if (entry.name.endsWith(".ts") && !entry.name.endsWith(".d.ts")) {
      acc.push(full)
    }
  }
  return acc
}

const violations = []
let scannedFiles = 0

for (const pack of BASE_PACKS) {
  const srcDir = join(ROOT, pack, "src")
  if (!existsSync(srcDir)) {
    violations.push(`${pack}/src 不存在，检查目标缺失`)
    continue
  }
  const files = collectTsFiles(srcDir)
  for (const file of files) {
    scannedFiles++
    const rel = relative(ROOT, file)
    const lines = readFileSync(file, "utf8").split("\n")
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]
      // 只检查 import / require 语句行
      if (!/^\s*(?:import\b|const\s+\w+\s*=\s*require)/.test(line)) continue
      if (FORBIDDEN_PATTERNS.some((re) => re.test(line))) {
        violations.push(`${rel}:${i + 1}: ${line.trim()}`)
      }
    }
  }
}

if (violations.length > 0) {
  console.error(`❌ RT-505 底座独立打包检查失败：${violations.length} 处对应用层 / Next.js 的依赖`)
  for (const v of violations) console.error(`  ${v}`)
  console.error("")
  console.error("底座包禁止依赖 apps/web 与 Next.js，否则无法独立发布为 npm 包（Phase 5 剥离）。")
  console.error("请将 Next.js 特定逻辑下沉到应用层（apps/web），保持底座纯净。")
  process.exit(1)
}

console.log(`✅ RT-505 底座独立打包检查通过（扫描伞包（packages/agent-os）${scannedFiles} 个 .ts 文件，无 apps/web / Next.js 依赖）`)
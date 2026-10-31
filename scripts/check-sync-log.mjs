#!/usr/bin/env node
/**
 * 双轨同步门禁（check:sync-log）
 *
 * 目的：触碰 A 类（共通核）路径的变更，必须同步登记 docs/spec/base-sync-log.md，
 * 否则 CI 红灯，防止生产线与 ORRIX 底座悄悄漂移。
 *
 * 用法：
 *   node scripts/check-sync-log.mjs                    # 对比 origin/main...HEAD
 *   node scripts/check-sync-log.mjs --base <ref>       # 指定基线 ref
 *   node scripts/check-sync-log.mjs --files a.ts,b.ts  # 手动模式（测试/特殊场景）
 *
 * 豁免：base..HEAD 的 commit subject 含 [sync-skip] 或 [orrix-only]（需 PR 说明理由）。
 */
import { execSync } from "node:child_process"
import { fileURLToPath } from "node:url"
import { resolve, dirname } from "node:path"

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const args = process.argv.slice(2)

function argValue(flag) {
  const i = args.indexOf(flag)
  return i >= 0 ? args[i + 1] : undefined
}

const manualFiles = argValue("--files")
const base = argValue("--base") ?? process.env.SYNC_CHECK_BASE ?? "origin/main"

function run(cmd) {
  return execSync(cmd, { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim()
}

function changedFiles() {
  if (manualFiles) return manualFiles.split(",").map((f) => f.trim()).filter(Boolean)
  try {
    run(`git rev-parse --verify --quiet ${base}`)
  } catch {
    console.warn(`⚠️ 无法解析基线 ref：${base}（跳过 check:sync-log；CI 中请确保 fetch origin/main）`)
    process.exit(0)
  }
  const range = `${base}...HEAD`
  try {
    return run(`git diff --name-only ${range}`).split(/\r?\n/).filter(Boolean)
  } catch {
    console.warn(`⚠️ 无法计算 diff：${range}（跳过 check:sync-log）`)
    process.exit(0)
  }
}

/** A 类共通核路径（与 docs/orrix/base-sync-protocol.md §2 对齐） */
const A_CLASS_PATTERNS = [
  /^packages\/agent-os\//,
  /^apps\/web\/src\/lib\/server\//,
  /^prisma\/schema\.prisma$/,
  /^prisma\/migrations\//,
  /^prisma\/packs\//,
  /^scripts\//,
]

const A_CLASS_EXCLUDE = [
  // 测试文件随实现同步即可，仍算 A 类（从严不排除）
]

const isA = (file) => A_CLASS_PATTERNS.some((re) => re.test(file)) && !A_CLASS_EXCLUDE.some((re) => re.test(file))

const files = changedFiles()
const aFiles = files.filter(isA)
const syncLogTouched = files.includes("docs/spec/base-sync-log.md")

if (aFiles.length === 0) {
  console.log("✅ check:sync-log：无 A 类共通核变更，无需同步登记")
  process.exit(0)
}

if (syncLogTouched) {
  console.log(`✅ check:sync-log：A 类变更 ${aFiles.length} 个，已同步登记 docs/spec/base-sync-log.md`)
  process.exit(0)
}

// 显式豁免标记
if (!manualFiles) {
  try {
    const subjects = run(`git log --format=%s ${base}..HEAD`)
    if (/\[sync-skip\]|\[orrix-only\]/.test(subjects)) {
      console.log("⚠️ check:sync-log：检测到 [sync-skip]/[orrix-only] 豁免标记，放行（PR 中必须说明理由）")
      process.exit(0)
    }
  } catch {
    // 忽略 log 失败，继续失败判定
  }
}

console.error("❌ check:sync-log：检测到 A 类共通核变更，但未登记 docs/spec/base-sync-log.md")
for (const f of aFiles.slice(0, 20)) console.error(`   - ${f}`)
if (aFiles.length > 20) console.error(`   ... 其余 ${aFiles.length - 20} 个文件`)
console.error("")
console.error("修复方式（二选一）：")
console.error("  1. 在 docs/spec/base-sync-log.md 追加同步条目（模板见 docs/orrix/base-sync-protocol.md §4）")
console.error("  2. 若确属仅 ORRIX 一侧的架构改动，在 commit message 加 [orrix-only] 并在 PR 模板说明")
process.exit(1)

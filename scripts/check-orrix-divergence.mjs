#!/usr/bin/env node
/**
 * 双轨分歧审计（report-only）
 *
 * 对比生产分支与 ORRIX 分支在 A 类（共通核）路径上的差异，输出 Markdown 报告，
 * 供每日/每月人工审计使用。默认不阻断（exit 0）；`--fail-on-drift` 时有差异则 exit 1。
 *
 * 用法：
 *   node scripts/check-orrix-divergence.mjs
 *   node scripts/check-orrix-divergence.mjs --base origin/V3.00.24.20-Beta --head origin/orrix-os
 *   node scripts/check-orrix-divergence.mjs --out docs/verification/divergence.md --fail-on-drift
 */
import { execSync } from "node:child_process"
import fs from "node:fs"
import { fileURLToPath } from "node:url"
import { resolve, dirname } from "node:path"

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const args = process.argv.slice(2)
const argValue = (flag) => {
  const i = args.indexOf(flag)
  return i >= 0 ? args[i + 1] : undefined
}

// 默认基线随生产线分支更名更新（当前 V3.00.24.30-Beta）；分支再次更名时须同步此处或显式传 --base
const base = argValue("--base") ?? process.env.DIVERGENCE_BASE ?? "origin/V3.00.24.30-Beta"
const head = argValue("--head") ?? process.env.DIVERGENCE_HEAD ?? "HEAD"
const out = argValue("--out")
const failOnDrift = args.includes("--fail-on-drift")

const A_CLASS = [
  /^packages\/agent-os\//,
  /^apps\/web\/src\/lib\/server\//,
  /^prisma\/schema\.prisma$/,
  /^prisma\/migrations\//,
  /^prisma\/packs\//,
  /^scripts\//,
]

const run = (cmd) => execSync(cmd, { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim()

function checkRef(ref) {
  try {
    run(`git rev-parse --verify --quiet ${ref}`)
    return true
  } catch {
    return false
  }
}

if (!checkRef(base)) {
  console.log(`## ORRIX 双轨分歧审计\n\n⚠️ 基线 ref 不存在：\`${base}\`（CI 中请先 fetch；本地可先 \`git fetch origin\`）\n`)
  process.exit(0)
}
if (!checkRef(head)) {
  console.log(`## ORRIX 双轨分歧审计\n\n⚠️ 目标 ref 不存在：\`${head}\`\n`)
  process.exit(0)
}

let raw = ""
try {
  raw = run(`git diff --name-status ${base}...${head}`)
} catch {
  console.log(`## ORRIX 双轨分歧审计\n\n⚠️ 无法计算 diff：${base}...${head}\n`)
  process.exit(0)
}

const rows = raw
  .split(/\r?\n/)
  .filter(Boolean)
  .map((line) => {
    const [status, ...rest] = line.split("\t")
    return { status, file: rest.join("\t") }
  })
  .filter((r) => A_CLASS.some((re) => re.test(r.file)))

const added = rows.filter((r) => r.status.startsWith("A")).length
const modified = rows.filter((r) => r.status.startsWith("M")).length
const deleted = rows.filter((r) => r.status.startsWith("D")).length

const now = new Date().toISOString().replace("T", " ").slice(0, 19)
const lines = [
  `## ORRIX 双轨分歧审计（A 类共通核）`,
  ``,
  `- 时间：${now}（UTC）`,
  `- 基线：\`${base}\``,
  `- 目标：\`${head}\``,
  `- A 类差异文件：**${rows.length}**（新增 ${added} / 修改 ${modified} / 删除 ${deleted}）`,
  ``,
]

if (rows.length === 0) {
  lines.push("✅ A 类路径无差异（两侧共享核一致）。", "")
} else {
  lines.push("| 状态 | 文件 |", "|---|---|")
  for (const r of rows.slice(0, 50)) lines.push(`| ${r.status} | \`${r.file}\` |`)
  if (rows.length > 50) lines.push(`| … | 其余 ${rows.length - 50} 个文件见 artifact |`)
  lines.push("")
  lines.push("说明：差异不一定代表缺陷（ORRIX 架构演进会造成合法差异）；本报告用于**人工审计**，")
  lines.push("重点确认生产侧 hotfix 是否已前向移植（见 `docs/spec/base-sync-log.md`）。")
  lines.push("")
}

const report = lines.join("\n")
if (out) {
  const abs = resolve(ROOT, out)
  fs.mkdirSync(dirname(abs), { recursive: true })
  fs.writeFileSync(abs, report, "utf8")
  console.log(`审计报告已写入：${out}`)
}
// GitHub Actions step summary
if (process.env.GITHUB_STEP_SUMMARY) {
  fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, report + "\n")
}

console.log(report)
if (failOnDrift && rows.length > 0) process.exit(1)
process.exit(0)

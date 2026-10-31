#!/usr/bin/env node
/**
 * ORRIX OS — 行业包运行时预编译（B3.2b）
 *
 * 把 industry-packs/<packId>/src/runtime.ts 打包为 dist/runtime.mjs（ESM，Node20 目标），
 * 解决生产环境无法直接 import .ts / 无扩展名相对导入的问题（R-B3-1）。
 *
 * 用法：
 *   pnpm packs:build
 *   pnpm packs:build --filter content-factory
 *
 * 依赖：复用 packages/agent-os 的 tsup（pnpm -F @orrix/agent-os exec tsup）。
 */
import fs from "node:fs"
import path from "node:path"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { spawnSync } from "node:child_process"

const __dirname = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(__dirname, "..", "..")
const packsDir = join(repoRoot, "industry-packs")

const filterArgIndex = process.argv.indexOf("--filter")
const filter = filterArgIndex >= 0 ? process.argv[filterArgIndex + 1] : undefined

const packs = fs
  .readdirSync(packsDir, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name)
  .filter((name) => !filter || name === filter)
  .filter((name) => fs.existsSync(join(packsDir, name, "src", "runtime.ts")))

if (packs.length === 0) {
  console.error("❌ 没有可打包的包（缺少 src/runtime.ts）")
  process.exit(1)
}

let failed = 0
for (const packId of packs) {
  const entry = join(packsDir, packId, "src", "runtime.ts")
  const outDir = join(packsDir, packId, "dist")
  fs.rmSync(outDir, { recursive: true, force: true })
  console.log(`\n▶ 打包 ${packId} → ${path.relative(repoRoot, outDir)}`)
  const result = spawnSync(
    "pnpm",
    [
      "-F",
      "@orrix/agent-os",
      "exec",
      "tsup",
      entry,
      "--format",
      "esm",
      "--platform",
      "node",
      "--target",
      "node20",
      "--out-dir",
      outDir,
      "--no-dts",
      "--no-splitting",
    ],
    { cwd: repoRoot, stdio: "inherit", shell: process.platform === "win32" },
  )
  if (result.status !== 0) {
    failed += 1
    console.error(`❌ ${packId} 打包失败（exit ${result.status}）`)
  }
}

if (failed > 0) {
  console.error(`\n❌ ${failed}/${packs.length} 个包打包失败`)
  process.exit(1)
}
console.log(`\n✅ ${packs.length} 个包 runtime 打包完成`)

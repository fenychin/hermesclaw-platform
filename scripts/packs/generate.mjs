#!/usr/bin/env node
/**
 * ORRIX OS — 行业包 Prisma Client 生成脚本（B3.1）
 *
 * 依据 ADR-041：
 *   - 底座 schema：prisma/schema.prisma（public）
 *   - 包 schema：prisma/packs/<packId>.prisma（pack_<id> schema）
 *   - 每个包生成独立 Prisma Client 到 industry-packs/<packId>/generated/prisma
 *
 * 用法：
 *   pnpm packs:generate
 *   pnpm packs:generate --filter foreign-trade
 */
import { readdirSync, existsSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { spawnSync } from "node:child_process"

const __dirname = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(__dirname, "..", "..")
const packsDir = join(repoRoot, "prisma", "packs")

const filterArgIndex = process.argv.indexOf("--filter")
const filter = filterArgIndex >= 0 ? process.argv[filterArgIndex + 1] : undefined

if (!existsSync(packsDir)) {
  console.error(`❌ 未找到包 schema 目录：${packsDir}`)
  process.exit(1)
}

const schemaFiles = readdirSync(packsDir)
  .filter((file) => file.endsWith(".prisma"))
  .filter((file) => !filter || file.startsWith(filter))

if (schemaFiles.length === 0) {
  console.error("❌ 没有可生成的包 schema")
  process.exit(1)
}

let failed = 0
for (const file of schemaFiles) {
  const schemaPath = join(packsDir, file)
  console.log(`\n▶ 生成 ${file} …`)
  const result = spawnSync(
    "pnpm",
    ["-F", "@hermesclaw/web", "exec", "prisma", "generate", "--schema", schemaPath],
    { cwd: repoRoot, stdio: "inherit", shell: process.platform === "win32" },
  )
  if (result.status !== 0) {
    failed += 1
    console.error(`❌ ${file} 生成失败（exit ${result.status}）`)
  }
}

if (failed > 0) {
  console.error(`\n❌ ${failed}/${schemaFiles.length} 个包 client 生成失败`)
  process.exit(1)
}

console.log(`\n✅ ${schemaFiles.length} 个包 client 生成完成`)

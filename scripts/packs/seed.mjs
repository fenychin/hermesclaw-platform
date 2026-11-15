#!/usr/bin/env node
/**
 * ORRIX OS — 行业包种子数据导入（B3.1）
 *
 * 用法：
 *   node scripts/packs/seed.mjs --pack foreign-trade --workspace <workspaceId>
 *   node scripts/packs/seed.mjs --pack foreign-trade --workspace <id> --dry
 *
 * 规则：
 *   - 读取 industry-packs/<packId>/schemas/seeds/*.sql，按文件名排序执行；
 *   - 将 {{workspaceId}} 替换为参数值；
 *   - 需要 DATABASE_URL 环境变量；
 *   - 脚本必须幂等（示例使用 ON CONFLICT DO NOTHING）。
 */
import { readdirSync, readFileSync, existsSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { Client } from "pg"

const __dirname = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(__dirname, "..", "..")

function parseArgs(argv) {
  const args = { dry: false }
  for (let i = 0; i < argv.length; i++) {
    const current = argv[i]
    if (current === "--pack") args.pack = argv[++i]
    else if (current === "--workspace") args.workspace = argv[++i]
    else if (current === "--dry") args.dry = true
  }
  return args
}

function splitSqlStatements(sql) {
  return sql
    .split(/\r?\n/)
    .map((line) => line.replace(/--.*$/, ""))
    .join("\n")
    .split(";")
    .map((statement) => statement.trim())
    .filter((statement) => statement.length > 0)
}

const args = parseArgs(process.argv.slice(2))
if (!args.pack || !args.workspace) {
  console.error("用法: node scripts/packs/seed.mjs --pack <packId> --workspace <workspaceId> [--dry]")
  process.exit(1)
}

const seedsDir = join(repoRoot, "industry-packs", args.pack, "schemas", "seeds")
if (!existsSync(seedsDir)) {
  console.error(`❌ 未找到种子目录：${seedsDir}`)
  process.exit(1)
}

const files = readdirSync(seedsDir).filter((file) => file.endsWith(".sql")).sort()
if (files.length === 0) {
  console.error(`❌ 种子目录为空：${seedsDir}`)
  process.exit(1)
}

const statements = []
for (const file of files) {
  const sql = readFileSync(join(seedsDir, file), "utf8").replaceAll(
    "{{workspaceId}}",
    args.workspace,
  )
  for (const statement of splitSqlStatements(sql)) {
    statements.push({ file, statement })
  }
}

console.log(`📦 pack=${args.pack} workspace=${args.workspace} files=${files.length} statements=${statements.length}`)

if (args.dry) {
  console.log("（dry-run，不执行 SQL）")
  process.exit(0)
}

if (!process.env.DATABASE_URL) {
  console.error("❌ DATABASE_URL 未设置")
  process.exit(1)
}

const client = new Client({ connectionString: process.env.DATABASE_URL })
await client.connect()
try {
  for (const { file, statement } of statements) {
    await client.query(statement)
    console.log(`  ✓ ${file}`)
  }
  console.log("✅ 种子导入完成")
} catch (error) {
  console.error("❌ 种子导入失败:", error instanceof Error ? error.message : error)
  process.exitCode = 1
} finally {
  await client.end()
}

#!/usr/bin/env node
/**
 * M8.5 修复脚本：批量将所有历史 migration 中的 DATETIME 改为 TIMESTAMP(3)
 *
 * 修复范围：所有 .sql migration 文件
 * 替换规则：
 *   - DATETIME(3) → TIMESTAMP(3) （保持一致精度）
 *   - DATETIME（无长度）→ TIMESTAMP(3)
 *   - DEFAULT CURRENT_TIMESTAMP 在 PostgreSQL 兼容，保留
 *
 * 执行：
 *   node scripts/fix-migration-datetime.mjs
 */

import { readFileSync, writeFileSync, readdirSync, statSync } from "fs"
import { join, dirname } from "path"
import { fileURLToPath } from "url"

// 当前脚本所在目录的同级 ../prisma/migrations
const __dirname = dirname(fileURLToPath(import.meta.url))
const MIGRATIONS_DIR = join(__dirname, "..", "prisma", "migrations")

let totalReplacements = 0
let filesChanged = 0

function walk(dir) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    const stat = statSync(p)
    if (stat.isDirectory()) {
      walk(p)
    } else if (name.endsWith(".sql")) {
      fixFile(p)
    }
  }
}

function fixFile(path) {
  const original = readFileSync(path, "utf-8")

  let updated = original
  let count = 0

  // DATETIME(3) → TIMESTAMP(3)
  updated = updated.replace(/DATETIME\(3\)/g, () => {
    count++
    return "TIMESTAMP(3)"
  })

  // DATETIME（不带精度参数） → TIMESTAMP(3)
  // (?<!\()  前面不能是 (    → 避免重复匹配上面的 DATETIME(3)
  // (?![\w\(]) 后面不能是字符或 (
  updated = updated.replace(/(?<!\()DATETIME(?![\w\(])/g, () => {
    count++
    return "TIMESTAMP(3)"
  })

  if (count > 0) {
    writeFileSync(path, updated, "utf-8")
    filesChanged++
    totalReplacements += count
    const display = path.replace(MIGRATIONS_DIR, "").replace(/\\/g, "/")
    console.log(`✓ ${display}: ${count} replacements`)
  }
}

console.log(`开始扫描 migration 目录: ${MIGRATIONS_DIR}`)
walk(MIGRATIONS_DIR)
console.log(`\n完成：${filesChanged} 个文件，共 ${totalReplacements} 处替换`)
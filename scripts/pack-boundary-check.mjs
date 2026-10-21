/**
 * B5：包边界检查（check:pack-boundary）
 *
 * 行业包代码必须通过宿主注入的 `PackRuntimeContext` / host shim 访问底座能力：
 *   - 禁止 import 底座内部实现（`@/...`、`apps/web/...`、`lib/server/...`）；
 *   - 禁止相对路径逃逸包根（`../../..` 指向行业包之外）；
 *   - 允许：node 内置模块、`@orrix/agent-os/*` 契约/SDK、包自身相对导入、
 *     宿主依赖（package.json 显式声明的外部包，如 zod/yaml）。
 *
 * 用法：
 *   node scripts/pack-boundary-check.mjs
 *   node scripts/pack-boundary-check.mjs --list
 */
import { readdirSync, readFileSync, statSync, existsSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { resolve, dirname, join, relative, sep } from "node:path"

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const LIST = process.argv.includes("--list")
const PACKS_DIR = join(ROOT, "industry-packs")

/** 允许的外部模块前缀（契约/SDK/第三方依赖） */
const ALLOWED_SPECIFIERS = [
  "@orrix/agent-os", // 契约 + SDK 公共出口
  "zod",
  "yaml",
  "archiver",
  "pg",
  "@prisma/adapter-pg",
  "@prisma/client",
]

const IMPORT_RE = /(?:from\s+|import\s+|require\()\s*["']([^"']+)["']/g

function collect(dir) {
  const out = []
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry)
    if (statSync(full).isDirectory()) {
      if (entry === "generated" || entry === "dist" || entry === "__tests__" || entry === "node_modules") continue
      out.push(...collect(full))
    } else if (/\.(ts|tsx|mjs|js)$/.test(entry)) {
      out.push(full)
    }
  }
  return out
}

const permitted = (spec) =>
  ALLOWED_SPECIFIERS.some((p) => spec === p || spec.startsWith(`${p}/`))

const violations = []
let scanned = 0

if (existsSync(PACKS_DIR)) {
  for (const packEntry of readdirSync(PACKS_DIR, { withFileTypes: true })) {
    if (!packEntry.isDirectory()) continue
    const packId = packEntry.name
    const packSrc = join(PACKS_DIR, packId, "src")
    if (!existsSync(packSrc)) continue
    const packRoot = join(PACKS_DIR, packId
    )
    for (const file of collect(packSrc)) {
      scanned += 1
      const repoPath = relative(ROOT, file).split(sep).join("/")
      const source = readFileSync(file, "utf8")
      let match
      while ((match = IMPORT_RE.exec(source)) !== null) {
        const spec = match[1]
        if (spec.startsWith(".")) {
          const resolved = resolve(dirname(file), spec)
          if (!resolved.startsWith(packRoot) && resolved !== packRoot) {
            violations.push({ packId, file: repoPath, spec, reason: "相对路径逃逸包根" })
          }
          continue
        }
        if (spec.startsWith("node:") || permitted(spec)) continue
        if (spec.startsWith("@/") || spec.startsWith("apps/") || spec.includes("lib/server")) {
          violations.push({ packId, file: repoPath, spec, reason: "禁止 import 底座内部实现" })
        }
        // 其余外部包（如第三方未在允许清单）仅提示，不阻断（由包 package.json 约束）
      }
    }
  }
}

console.log(`🔍 check:pack-boundary 扫描 ${scanned} 个行业包源文件`)
if (violations.length > 0) {
  console.error(`❌ 发现 ${violations.length} 处包边界违规：`)
  for (const v of violations) {
    console.error(`  ${v.file}  import "${v.spec}"  （${v.reason}）`)
    if (LIST) console.error(`    pack=${v.packId}`)
  }
  process.exit(1)
}
console.log("✅ check:pack-boundary 通过（包 src 不依赖底座内部实现，无相对路径逃逸）")

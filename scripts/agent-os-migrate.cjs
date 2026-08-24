/**
 * P5 底座剥离脚本：把五个 @hermesclaw/* 底座包的 src 源码迁入 packages/agent-os/src/<子目录>，
 * 并将内部跨包 import（@hermesclaw/X）重写为相对路径（../<子目录>）。
 *
 * 子目录映射：
 *   event-contracts        -> event-contracts
 *   hermes-kernel          -> kernel
 *   industry-pack-sdk      -> sdk
 *   openclaw-adapter       -> adapter
 *   hermes-runtime-pool    -> runtime-pool
 *
 * 用法：node scripts/agent-os-migrate.cjs          （执行）
 *       node scripts/agent-os-migrate.cjs --dry    （仅打印计划）
 */
const fs = require("fs")
const path = require("path")

const ROOT = path.resolve(__dirname, "..")
const AGENT_OS_SRC = path.join(ROOT, "packages", "agent-os", "src")

const PACKS = [
  { dir: "event-contracts", sub: "event-contracts" },
  { dir: "hermes-kernel", sub: "kernel" },
  { dir: "industry-pack-sdk", sub: "sdk" },
  { dir: "openclaw-adapter", sub: "adapter" },
  { dir: "hermes-runtime-pool", sub: "runtime-pool" },
]

// 旧包名 -> 新子目录（用于计算相对目标路径）
const PKG_TO_SUB = {
  "@hermesclaw/event-contracts": "event-contracts",
  "@hermesclaw/hermes-kernel": "kernel",
  "@hermesclaw/industry-pack-sdk": "sdk",
  "@hermesclaw/openclaw-adapter": "adapter",
  "@hermesclaw/hermes-runtime-pool": "runtime-pool",
}
const OLD_RE = new RegExp(`(${Object.keys(PKG_TO_SUB).join("|")})`, "g")

const DRY = process.argv.includes("--dry")
let copied = 0
let rewrittenFiles = 0
let replacedChunks = 0

function collectTs(dir, acc = []) {
  const entries = fs.readdirSync(dir, { withFileTypes: true })
  for (const e of entries) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) {
      if (e.name === "node_modules") continue
      collectTs(p, acc)
    } else if (e.name.endsWith(".ts")) {
      acc.push(p)
    }
  }
  return acc
}

/** tsconfig 相对导入重写后应存在（不验）。此处仅做字符串替换。 */
function rewriteImports(filePath) {
  const fileDir = path.dirname(filePath)
  const relTarget = (sub) => {
    const targetIndex = path.join(AGENT_OS_SRC, sub)
    let rel = path.relative(fileDir, targetIndex).split(path.sep).join("/")
    // target 为目录时用 import 目录（index）形式；去掉尾部 index 处理
    if (!rel.startsWith(".")) rel = "./" + rel
    return rel
  }
  const src = fs.readFileSync(filePath, "utf8")
  let changed = false
  const out = src.replace(OLD_RE, (m, pkg) => {
    const sub = PKG_TO_SUB[pkg]
    if (!sub) return m
    changed = true
    replacedChunks++
    return relTarget(sub)
  })
  if (changed) {
    rewrittenFiles++
    if (!DRY) fs.writeFileSync(filePath, out, "utf8")
  }
  return changed
}

for (const { dir, sub } of PACKS) {
  const srcDir = path.join(ROOT, "packages", dir, "src")
  const destDir = path.join(AGENT_OS_SRC, sub)
  if (!fs.existsSync(srcDir)) {
    console.error(`[skip] ${dir}/src 不存在`)
    continue
  }
  if (!DRY) fs.mkdirSync(destDir, { recursive: true })
  // 复制整棵 src 树
  fs.cpSync(srcDir, destDir, { recursive: true })
  copied++
  const files = collectTs(destDir)
  for (const f of files) {
    rewriteImports(f)
  }
  console.log(`${DRY ? "[dry] " : ""}copied ${dir} -> agent-os/${sub} (${files.length} .ts)`)
}

console.log(`--- done: copied=${copied} rewrittenFiles=${rewrittenFiles} replacedChunks=${replacedChunks} ${DRY ? "(dry)" : ""}`)
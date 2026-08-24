/**
 * P5 Phase「底座剥离准备：@orrix/agent-os」工具
 *
 * 全仓把旧底座包作用域引用改写为单一伞包 @orrix/agent-os 子入口。
 * 覆盖范围：apps/web 全部源码与脚本 + root 配置（vitest.config.ts / package.json）。
 * 目标：消灭对 @hermesclaw/{event-contracts,hermes-kernel,industry-pack-sdk,
 * openclaw-adapter,hermes-runtime-pool} 的依赖；@hermesclaw/shared-types 保留。
 *
 * 用法：
 *   node scripts/p3-umbrella-rewrite.cjs --dry   （仅打印计划，不改文件）
 *   node scripts/p3-umbrella-rewrite.cjs         （执行改写，打印改动文件）
 */
const fs = require("fs")
const path = require("path")

const DRY = process.argv.includes("--dry")
const ROOT = "d:/Users/frankfeny/Desktop/HermesClaw-v3"

// 旧包名 → 伞包子入口（含子路径：旧 openclaw-adapter/browser → adapter/browser 等）
const MAPPINGS = [
  // 注意顺序：先长后短，避免前缀误吞（实际包名互不构成前缀，仅防御）
  ["@hermesclaw/hermes-runtime-pool", "@orrix/agent-os/runtime-pool"],
  ["@hermesclaw/hermes-kernel", "@orrix/agent-os/kernel"],
  ["@hermesclaw/industry-pack-sdk", "@orrix/agent-os/sdk"],
  ["@hermesclaw/openclaw-adapter", "@orrix/agent-os/adapter"],
  ["@hermesclaw/event-contracts", "@orrix/agent-os/event-contracts"],
]

const IGNORE_DIRS = new Set(["node_modules", "dist", ".next", ".git"])

function rewriteSpecifier(src) {
  let out = src
  for (const [old, nu] of MAPPINGS) {
    const escaped = old.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
    // 仅匹配完整包名，或其后紧跟子路径(/…) / 引号 / 空白 / 行尾
    out = out.replace(new RegExp(`${escaped}(?=\\/|["' ]|$)`, "g"), nu)
  }
  return out
}

const affected = []
function walk(dir, relPrefix = "") {
  for (const f of fs.readdirSync(dir)) {
    const p = path.join(dir, f)
    const st = fs.statSync(p)
    if (st.isDirectory()) {
      if (IGNORE_DIRS.has(f)) continue
      walk(p, p.replace(ROOT, ""))
    } else if (/(\.(ts|tsx|js|cjs|mjs|json))$/.test(f)) {
      let src = fs.readFileSync(p, "utf8")
      let replaced = false
      for (const [old] of MAPPINGS) { if (src.includes(old)) { replaced = true; break } }
      if (!replaced) continue
      const rewritten = rewriteSpecifier(src)
      if (rewritten !== src) affected.push({ file: p, display: p.replace(ROOT + "\\", "").replace(ROOT + "/", ""), src })
    }
  }
}

// 扫描范围：apps/web + root 级配置文件（vitest.config.ts、package.json 的 scripts）
walk(path.join(ROOT, "apps", "web"))
for (const rootCfg of ["vitest.config.ts", "package.json"]) {
  const p = path.join(ROOT, rootCfg)
  const src = fs.readFileSync(p, "utf8")
  const rewritten = rewriteSpecifier(src)
  if (rewritten !== src) affected.push({ file: p, display: `/${rootCfg}` , src })
}

console.log(`[p3] 共 ${affected.length} 个文件包含旧底座作用域引用`)

if (DRY) {
  for (const { display } of affected) console.log(`  DRY 将改写: ${display}`)
  console.log("[p3] dry 演练结束，未改动任何文件")
} else {
  for (const { file, display, src } of affected) {
    fs.writeFileSync(file, rewriteSpecifier(src), "utf8")
    console.log(`  ✅ 改写: ${display}`)
  }
  console.log("[p3] 落盘完成")
}
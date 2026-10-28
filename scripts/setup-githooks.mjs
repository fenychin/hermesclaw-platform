#!/usr/bin/env node
/**
 * 启用双轨同步 pre-push 门禁（Base-First，AGENTS.md §12.10）。
 *
 * 由根 package.json 的 postinstall 自动执行（新克隆 pnpm install 即生效，
 * 堵住"新克隆未启用 hooksPath → 门禁真空"的洞）；幂等；
 * 无 .git 环境（Docker 构建/打包产物）静默跳过，绝不阻断安装。
 */
import { execSync } from "node:child_process"
import { existsSync } from "node:fs"
import { resolve, dirname } from "node:path"
import { fileURLToPath } from "node:url"

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..")

if (!existsSync(resolve(root, ".git"))) {
  console.log("[setup-githooks] 无 .git 目录（构建/打包环境），跳过")
  process.exit(0)
}

let current = ""
try {
  current = execSync("git config core.hooksPath", { cwd: root, encoding: "utf8" }).trim()
} catch {
  current = ""
}
if (current === "githooks") {
  console.log("[setup-githooks] 已启用（core.hooksPath=githooks）")
  process.exit(0)
}

execSync("git config core.hooksPath githooks", { cwd: root, stdio: "inherit" })
console.log(
  "[setup-githooks] 已启用双轨同步门禁：core.hooksPath=githooks（pre-push 强制 A 类同步登记检查，规则见 AGENTS.md §12.10）",
)

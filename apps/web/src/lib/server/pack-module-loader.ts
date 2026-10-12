/*
 * 行业包 src/ 模块的运行时加载器（能力缝统一收敛点）。
 *
 * WHY：
 *   之前各路由用 `import(`@${packId}/${rel}`)` 这类“别名模板”动态 import——
 *   (1) Next.js Turbopack 生产构建会对带静态片段（@ /）的模板做静态解析而失败；
 *   (2) Node 运行时也无法解析 tsconfig 别名。二者共同造成生产不可用。
 *
 * 本模块改为按磁盘绝对路径加载：
 *   - 用 pathToFileURL 构造 specifier，对 bundler 完全透明 → 通过生产构建；
 *   - 运行时 import 绝对文件路径，Node 可真实解析；.ts 由运行环境转译，
 *     若环境不支持则抛错，由调用方按既有模式降级（503 / 安装回滚）。
 */
import fs from "fs"
import path from "path"
import { pathToFileURL } from "url"

/** 行业包根目录探测（与 SDK loader resolvePacksDir 同源：cwd 三候选）。 */
function resolvePackRoot(packId: string): string {
  const candidates = [
    path.join(process.cwd(), "industry-packs"),
    path.resolve(process.cwd(), "..", "industry-packs"),
    path.resolve(process.cwd(), "..", "..", "industry-packs"),
  ]
  const base = candidates.find((c) => fs.existsSync(c)) ?? candidates[candidates.length - 1]
  return path.join(base, packId)
}

const SRC_EXTENSIONS = [".ts", ".tsx", ".mjs", ".js"] as const

/** 把包内相对模块路径归一化到 <root>/src/<rel>，并解析出真实扩展名。 */
function resolveSrcFile(packId: string, modulePath: string): string {
  // 兼容两种约定：
  //   - mounter 传入 "./src/handlers/x.ts"（含  ./src/ 前缀 + 扩展名）
  //   - 路由传入 "handlers/x"（相对 src/、无扩展名，由本函数补齐）
  let rel = modulePath.replace(/\\/g, "/").replace(/^\.\//, "")
  rel = rel.replace(/^src\//, "")
  const base = path.resolve(path.join(resolvePackRoot(packId), "src", rel))

  if (fs.existsSync(base)) return base
  for (const ext of SRC_EXTENSIONS) {
    const candidate = base + ext
    if (fs.existsSync(candidate)) return candidate
  }
  return base + ".ts"
}

/**
 * 运行时加载行业包 src/ 模块（executor/handler）。返回模块 namespace。
 * 路径不存在或运行环境无法转译 .ts 时抛错，由调用方降级处理。
 */
export async function loadPackSrcModule(packId: string, modulePath: string): Promise<unknown> {
  const abs = resolveSrcFile(packId, modulePath)
  return import(/* @vite-ignore */ /* webpackIgnore: true */ pathToFileURL(abs).href)
}
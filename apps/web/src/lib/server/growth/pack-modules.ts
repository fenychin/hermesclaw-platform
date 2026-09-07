/**
 * Growth Pack 行业模块懒加载器（Phase 6 P6-2）
 *
 * 职责：应用层 growth 服务与行业包之间的运行时耦合收敛点。
 *   - 模块路径经变量动态 import：行业包缺失时 TS 编译仍通过（无字面量模块解析）
 *   - 首次加载后模块级缓存，进程内只加载一次
 *   - 加载失败抛 GrowthPackUnavailableError，调用方（服务层）向上传播，
 *     路由层捕获后转 503 降级（对齐 dashboard/inquiries 能力缝模式）
 *   - 类型级引用收敛至 pack-contract-types.ts（类型无法运行时动态化）
 */

import { loadPackSrcModule } from "@/lib/server/pack-module-loader"

const PACK_ID = "foreign-trade"
const PACK_MODULE_PATHS = {
  schemas: "growth-schemas",
  logic: "growth-logic",
  content: "growth-content",
} as const

export class GrowthPackUnavailableError extends Error {
  constructor(modulePath: string, cause?: unknown) {
    super(`Growth 行业模块不可用（${modulePath}）：请确认行业包已安装`)
    this.name = "GrowthPackUnavailableError"
    this.cause = cause
  }
}

const moduleCache = new Map<string, unknown>()

async function loadPackModule(path: string) {
  if (!moduleCache.has(path)) {
    try {
      // 按磁盘绝对路径运行时 import，对 bundler 透明；
      // 行业包删除后本模块仍可编译，运行时失败抛错由调用方降级。
      moduleCache.set(path, await loadPackSrcModule(PACK_ID, path))
    } catch (error) {
      throw new GrowthPackUnavailableError(path, error)
    }
  }
  return moduleCache.get(path)
}

/**
 * 行业包实体 Zod schema 模块（IcpProfileSchema 等）。
 * 行业包按磁盘路径运行时 import，模块导出成员类型在编译期不可知，
 * 返回类型保留 any，由调用方（icp-service 等）在各自边界收窄。
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- 动态行业包模块导出成员类型编译期不可知，调用方各自边界收窄
export function loadGrowthSchemas(): Promise<any> {
  return loadPackModule(PACK_MODULE_PATHS.schemas)
}

/** 行业包获客纯逻辑模块（validateProspectImport / computeDraftDiff 等） */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- 同 loadGrowthSchemas：动态行业包模块成员类型不可知，调用方边界收窄
export function loadGrowthLogic(): Promise<any> {
  return loadPackModule(PACK_MODULE_PATHS.logic)
}

/** 行业包内容工厂纯逻辑模块（generateIpScript / checkBudget 等） */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- 同 loadGrowthSchemas：动态行业包模块成员类型不可知，调用方边界收窄
export function loadGrowthContent(): Promise<any> {
  return loadPackModule(PACK_MODULE_PATHS.content)
}

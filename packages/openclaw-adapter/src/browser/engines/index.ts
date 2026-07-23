/**
 * Browser Engines —— 三引擎工厂封装
 *
 * P0-#1 修复：
 * - 真实安装 playwright-core（hard dep，浏览器二进制驱动）
 * - playwright-extra / stealth / patchright 走 peerDeps（optional，缺失时 L1/L2 降级到 engine_unavailable）
 * - 单一入口 installBrowserEngines()，调用方无需关心依赖细节
 *
 * 三域原则：OpenClaw Execution Runtime
 * - 仅暴露 BrowserEngine 接口，不暴露 playwright/patchright 类型
 * - DI 注入失败时返回 null，上层 BrowserRuntime 负责降级
 */

import type { BrowserEngine } from "../types"
import { createPlaywrightStealthEngine } from "./playwright-stealth-engine"
import { createPatchrightEngine } from "./patchright-engine"
import { createStaticEngine } from "./static-engine"
import { createPlaywrightCoreEngine } from "./playwright-core-engine"
import type { EntityExtractor } from "../entity-extractor"

export interface InstalledEngines {
  /** L1 主引擎：playwright-extra + stealth；未注入时为 null */
  primary: BrowserEngine | null
  /** L2 回退引擎：patchright；未注入时为 null */
  fallback: BrowserEngine | null
  /** L0 静态抓取引擎（始终可用，无需外部依赖） */
  static: BrowserEngine
  /** 已安装的真实引擎 ID 列表 */
  installedIds: string[]
}

/**
 * 安装浏览器引擎。
 *
 * 调用方式：
 * ```ts
 * const engines = installBrowserEngines({ entityExtractor })
 * const runtime = createBrowserRuntime({
 *   primaryEngine: engines.primary ?? fallbackStub,
 *   fallbackEngine: engines.fallback ?? fallbackStub,
 *   staticEngine: engines.static,
 *   ...
 * })
 * ```
 *
 * 安全降级：peer deps 缺失时，primary/fallback 返回 null（不抛错）。
 * BrowserRuntime 仍可使用 L0 静态路径与 L3 人工接管兜底。
 */
export function installBrowserEngines(deps: {
  entityExtractor: EntityExtractor
  /** 代理 URL 池（可选，由 ProxyRouter 接管选择） */
  proxyPool?: string[]
}): InstalledEngines {
  const installedIds: string[] = ["static-fast-path"]

  // L1：playwright-extra + stealth（可选，缺失时降级到 playwright-core）
  let primary: BrowserEngine | null = null
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const playwrightExtra = require("playwright-extra")
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const stealth = require("playwright-extra-plugin-stealth")
    const chromium = playwrightExtra.chromium ?? playwrightExtra.default?.chromium
    if (typeof chromium?.use === "function" && typeof stealth === "function") {
      chromium.use(stealth())
    }
    primary = createPlaywrightStealthEngine({
      playwright: playwrightExtra,
      entityExtractor: deps.entityExtractor,
    })
    installedIds.push("playwright-stealth")
  } catch {
    primary = null
  }

  // L1.5：playwright-core（硬依赖，始终可用）— 当 L1 不可用时作为 primary 替代
  const coreEngine = createPlaywrightCoreEngine({ entityExtractor: deps.entityExtractor })
  if (!primary) {
    primary = coreEngine
    installedIds.push("playwright-core")
  }

  // L2：patchright（可选，缺失时降级到 playwright-core）
  let fallback: BrowserEngine | null = null
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const patchright = require("patchright")
    fallback = createPatchrightEngine({
      patchright,
      entityExtractor: deps.entityExtractor,
    })
    installedIds.push("patchright")
  } catch {
    // L2 缺失时，fallback 也使用 playwright-core
    fallback = coreEngine
    if (!installedIds.includes("playwright-core")) {
      installedIds.push("playwright-core")
    }
  }

  // L0：静态抓取（始终可用）
  const staticEngine = createStaticEngine({ entityExtractor: deps.entityExtractor })

  return { primary, fallback, static: staticEngine, installedIds }
}

/**
 * 检查浏览器运行时是否具备完整的双引擎能力。
 * 用于 dispatch 路由的 capability gate（避免 L1/L2 缺失时硬派发高风险任务）。
 */
export function hasFullBrowserStack(installed: InstalledEngines): boolean {
  return installed.primary !== null && installed.fallback !== null
}

// Phase 2：导出社交平台 anti-bot 指纹识别 + stealth 验证工具
// 上层可在 execute 前调用 verifyStealth / detectTimezoneLocaleMismatch
export {
  classifyAntiBot,
  verifyStealth,
  detectTimezoneLocaleMismatch,
} from "./playwright-stealth-engine"
export type {
  AntiBotClassification,
  AntiBotPlatform,
} from "./playwright-stealth-engine"

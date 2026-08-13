/**
 * Browser Runtime 公共入口
 *
 * 三域原则第二域：OpenClaw Execution Runtime。
 * 仅暴露执行入口与工厂函数，内部 engine 实现细节不导出。
 */

export { createBrowserRuntime } from "./browser-runtime"
export type { BrowserRuntime, BrowserRuntimeDeps, BrowserRuntimeResult } from "./browser-runtime"

// 基础设施工厂（上层可按需要组合）
export { createSessionManager } from "./session-manager"
export { createProxyRouter } from "./proxy-router"
export { createCaptchaHandoff } from "./captcha-handoff"
export { createEntityExtractor } from "./entity-extractor"
export { createReceiptWriter } from "./action-receipt-writer"
export { createEvidencePackBuilder } from "./evidence-pack"

// Phase 2.1: 真实 Playwright Session 工厂
export { createPlaywrightSession, createPlaywrightBrowser } from "./playwright-session"
export type { PlaywrightSessionDeps } from "./playwright-session"

// SEARCH-V3-#C2: L0 安全与质量层
export {
  checkSsrf,
  checkRedirectSsrf,
  checkSsrfBatch,
  checkSsrfWithDns,
  fetchWithSsrfGuard,
} from "./ssrf-guard"
export type {
  SsrfCheckResult,
  FetchWithSsrfGuardOptions,
  FetchSsrfFailure,
  FetchSsrfSuccess,
} from "./ssrf-guard"
export { extractMainContent } from "./content-extractor"
export type { ExtractedContent } from "./content-extractor"
export { evaluateContentQuality, isLowQuality } from "./content-quality"

export type {
  SessionManagerDeps,
} from "./session-manager"
export type {
  ProxyRouterDeps,
} from "./proxy-router"
export type {
  CaptchaHandoffDeps,
} from "./captcha-handoff"
export type {
  BrowserEngine,
  BrowserSession,
  EngineResult,
  BrowserPageContent,
  SearchResultItem,
  ReceiptWriter,
  EvidencePackBuilder,
  HandoffEvidence,
  HandoffResult,
} from "./types"

// 引擎工厂仅供需要自定义引擎组合的高级场景使用；
// 常规用法通过 createBrowserRuntime 注入即可。
export { createPlaywrightStealthEngine } from "./engines/playwright-stealth-engine"
export { createPatchrightEngine } from "./engines/patchright-engine"
export { createStaticEngine } from "./engines/static-engine"
export type { PlaywrightStealthEngineDeps } from "./engines/playwright-stealth-engine"
export type { PatchrightEngineDeps } from "./engines/patchright-engine"
export type { StaticEngineDeps } from "./engines/static-engine"

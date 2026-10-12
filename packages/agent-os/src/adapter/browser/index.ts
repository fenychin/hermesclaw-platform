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
export type { PlaywrightSessionDeps, CreatePlaywrightBrowserOptions, PlaywrightBrowserHandle } from "./playwright-session"

// Phase 5.8: VNC Session 工厂（完整可交互浏览器，通过 CDP 连接 Docker 容器）
// forceReleaseVncContainerLock / VncSessionBusyError：2026-09-10 僵尸锁接管与业务化错误
export {
  createVncBrowserSession,
  getVncConfigFromEnv,
  isVncContainerHealthy,
  forceReleaseVncContainerLock,
  isRestorableUrl,
  VncSessionBusyError,
} from "./vnc-session"
export type { VncSessionDeps } from "./vnc-session"

// 2026-09-13 per-profile 容器 Session 工厂（每画像独立容器+独立 volume，
// 登录态 Chromium 原生持久化，对齐 creao.ai/browser-use 原理；
// 不 acquire、不清空、不导出——旧 createVncBrowserSession 保留作回退开关）
export { createProfileVncBrowserSession } from "./vnc-session"
export type { ProfileVncSessionDeps, LocalStorageOrigin } from "./vnc-session"

// Phase 5.8.1: Screencast Session 工厂（不依赖 Docker/VNC，CDP screencast 双向转发）
export { createScreencastBrowserSession } from "./screencast-session"
export type { ScreencastSessionDeps, ScreencastViewer } from "./screencast-session"

// SEARCH-V3-#C2: L0 安全与质量层
// P1-3 修复：导出 assertDnsResolvedSafe 供 fetch-meta 等服务端路由复用（DNS rebinding 防护）
export { checkSsrf, checkRedirectSsrf, checkSsrfBatch, assertDnsResolvedSafe } from "./ssrf-guard"
export type { SsrfCheckResult } from "./ssrf-guard"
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
  BrowserInputDescriptor,
  BrowserClickableDescriptor,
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

// Phase 2：anti-bot 指纹识别 + stealth 验证工具（供上层 BrowserRuntime / API route 调用）
export {
  classifyAntiBot,
} from "./engines/playwright-stealth-engine"
export type {
  AntiBotClassification,
} from "./engines/playwright-stealth-engine"

/**
 * Browser Runtime 内部类型定义
 *
 * 三域原则第二域：OpenClaw Execution Runtime。
 * - 只描述浏览器执行能力接口，不描述行业业务
 * - 引擎实现通过 BrowserEngine 接口注入，避免直接依赖 playwright-extra/patchright
 */

import type {
  SearchTaskEnvelope,
  SearchActionReceipt,
  SearchEvidencePack,
  SearchExecutionSummary,
  SearchFailureReason,
  SearchEngineType,
  BrowserSessionProfile,
} from "@hermesclaw/event-contracts"

/** 浏览器页面内容的抽象表示（与具体引擎解耦）。 */
export interface BrowserPageContent {
  /** 页面 URL */
  url: string
  /** 页面标题 */
  title: string
  /** 页面 HTML */
  html: string
  /** 页面截图（base64，可选） */
  screenshot?: string
  /** HTTP 状态码 */
  statusCode: number
  /** 响应头（小写 key） */
  headers: Record<string, string>
}

/** 单条搜索结果条目（去行业化）。 */
export interface SearchResultItem {
  url: string
  title: string
  snippet: string
}

/** 引擎执行结果。 */
export interface EngineResult {
  /** 是否成功 */
  success: boolean
  /** 失败原因（success=false 时必填） */
  failureReason?: SearchFailureReason
  /** 错误描述 */
  errorMessage?: string
  /** 页面内容 */
  pageContent?: BrowserPageContent
  /** 提取的搜索结果 */
  results?: SearchResultItem[]
  /** 耗时毫秒 */
  durationMs: number
}

/** 浏览器引擎接口（L1/L2 引擎均需实现）。 */
export interface BrowserEngine {
  /** 引擎唯一标识 */
  readonly id: string
  /** 尝试执行搜索/抓取 */
  execute(task: SearchTaskEnvelope, session: BrowserSession): Promise<EngineResult>
}

/** 浏览器会话抽象（封装 page/context 生命周期）。 */
export interface BrowserSession {
  /** 会话 ID */
  readonly sessionId: string
  /** 当前页面 URL */
  currentUrl?: string
  /** 代理 URL（P1 #5：由 BrowserRuntime 通过 ProxyRouter.selectProxy 注入；
   *  session factory 读取后用于创建 BrowserContext 时的 proxy server 配置） */
  proxyUrl?: string
  /** 关闭会话 */
  close(): Promise<void>
  /** 导航到 URL */
  goto(url: string, options?: { timeoutMs?: number; waitUntil?: "load" | "domcontentloaded" | "networkidle" }): Promise<void>
  /** 获取当前页面内容 */
  getContent(): Promise<BrowserPageContent>
  /** 点击元素 */
  click(selector: string): Promise<void>
  /** 填充输入 */
  fill(selector: string, value: string): Promise<void>
  /** 等待选择器出现 */
  waitForSelector(selector: string, options?: { timeoutMs?: number }): Promise<void>
}

/** 浏览器运行时依赖注入（便于测试与上层配置）。 */
export interface BrowserRuntimeDeps {
  /** 主搜索引擎（L1：playwright-stealth） */
  primaryEngine: BrowserEngine
  /** 备用搜索引擎（L2：patchright） */
  fallbackEngine: BrowserEngine
  /** 静态/fast path 引擎（无需浏览器渲染） */
  staticEngine?: BrowserEngine
  /** 会话管理器 */
  sessionManager: SessionManager
  /** 代理路由器（可选） */
  proxyRouter?: ProxyRouter
  /** 人工接管处理器 */
  captchaHandoff: CaptchaHandoff
  /** 实体提取器 */
  entityExtractor: EntityExtractor
  /** 回执写入器 */
  receiptWriter: ReceiptWriter
  /** 证据包构建器 */
  evidencePackBuilder: EvidencePackBuilder
  /** 事件发射回调 */
  emitEvent?: (event: BrowserRuntimeEvent) => void
}

/** 会话管理器接口。 */
export interface SessionManager {
  createSession(profile: BrowserSessionProfile): Promise<BrowserSession>
  releaseSession(session: BrowserSession): Promise<void>
}

/** 代理路由器接口。 */
export interface ProxyRouter {
  /** 为给定任务选择代理 URL */
  selectProxy(task: SearchTaskEnvelope): string | undefined
}

/** 人工接管接口。 */
export interface CaptchaHandoff {
  /** 提交人工接管请求，返回是否被处理 */
  requestHandoff(task: SearchTaskEnvelope, reason: SearchFailureReason, evidence: HandoffEvidence): Promise<HandoffResult>
}

/** 实体提取器接口。 */
export interface EntityExtractor {
  /** 从页面内容中提取结构化搜索结果 */
  extract(content: BrowserPageContent, target: SearchTaskEnvelope["target"]): SearchResultItem[]
}

/** 回执写入器接口。 */
export interface ReceiptWriter {
  writeReceipt(params: WriteReceiptParams): SearchActionReceipt
}

/** 证据包构建器接口。 */
export interface EvidencePackBuilder {
  buildPack(params: BuildEvidencePackParams): SearchEvidencePack
}

export interface HandoffEvidence {
  url?: string
  screenshot?: string
  htmlSnapshot?: string
  message: string
}

export interface HandoffResult {
  /** 是否被人工处理 */
  handled: boolean
  /** 处理后的内容（如人工通过 captcha 后返回的页面） */
  pageContent?: BrowserPageContent
  /** 失败原因（未处理时） */
  failureReason?: SearchFailureReason
  /** 人类可读信息 */
  message?: string
}

export interface WriteReceiptParams {
  task: SearchTaskEnvelope
  engineType: SearchEngineType
  outcome: "success" | "failure"
  sourceUrls: string[]
  screenshot?: string
  htmlSnapshot?: string
  failureReason?: SearchFailureReason
  errorMessage?: string
  durationMs: number
}

export interface BuildEvidencePackParams {
  task: SearchTaskEnvelope
  receipts: SearchActionReceipt[]
  resultSnippets: { url: string; title: string; snippet: string }[]
}

/** 浏览器运行时内部事件（可映射为 ExecutionEvent）。 */
export interface BrowserRuntimeEvent {
  eventType: "tool.call.started" | "tool.call.progress" | "tool.call.completed" | "tool.call.failed"
  taskId: string
  workflowRunId: string
  runtimeId: string
  status: "started" | "progress" | "completed" | "failed"
  payload: Record<string, unknown>
  error?: string
}

/** 浏览器运行时执行结果。 */
export interface BrowserRuntimeResult {
  summary: SearchExecutionSummary
  receipts: SearchActionReceipt[]
  evidencePack: SearchEvidencePack
  events: BrowserRuntimeEvent[]
}

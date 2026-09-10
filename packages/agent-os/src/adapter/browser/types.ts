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
} from "../../event-contracts"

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

/**
 * Phase 5.8：页面 input/textarea 元素描述符。
 * 由 BrowserSession.listInputs() 返回，供前端下拉选择。
 */
export interface BrowserInputDescriptor {
  /** 推荐的 CSS selector（优先 #id > [name] > [aria-label] > tag） */
  selector: string
  /** 元素标签名（input / textarea） */
  tag: "input" | "textarea"
  /** input 类型（text/email/password/search/url/tel/number/...；textarea 固定 "textarea"） */
  type: string
  /** name 属性（可能为空） */
  name: string
  /** id 属性（可能为空） */
  id: string
  /** placeholder（可能为空） */
  placeholder: string
  /** aria-label（可能为空） */
  ariaLabel: string
  /** 当前值（仅可读；用于让用户识别已有内容） */
  value: string
  /** 用户可读的标签（取 placeholder > aria-label > associated label > name > id） */
  label: string
}

/**
 * Phase 5.8：页面可点击元素描述符。
 * 由 BrowserSession.listClickables() 返回，供前端下拉选择并调用 click 工具。
 */
export interface BrowserClickableDescriptor {
  /** 推荐的 CSS selector（优先 #id > [name] > [aria-label] > [href] > tag） */
  selector: string
  /** 元素标签名（a / button / input[type=submit] / 其他 [role=button]） */
  tag: "a" | "button" | "input" | "other"
  /** 元素类型（input 时为 type；其他为空） */
  type: string
  /** id 属性（可能为空） */
  id: string
  /** name 属性（可能为空） */
  name: string
  /** aria-label（可能为空） */
  ariaLabel: string
  /** href（仅 a 标签有；可能为空） */
  href: string
  /** role 属性（可能为空） */
  role: string
  /** 用户可读的标签（取 textContent > aria-label > title > href > id） */
  label: string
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
  /**
   * Phase 5.8：人工查看实时画面的 URL（VNC/noVNC 等）。
   * 仅 VNC/screencast 等具备真实 viewer 的实现需要返回；其他实现可省略。
   */
  liveViewerUrl?: string
  /**
   * Phase 5.8：Viewer WebSocket URL（前端通过 WS 接入实时帧）。
   * 仅 screencast 等基于 WS 转发的实现需要返回；其他实现可省略。
   */
  viewerWsUrl?: string
  /**
   * Phase 5.8：CDP 远程调试端点（供外部 DevTools / AI attach）。
   * 仅 VNC/screencast 等基于 CDP 的实现需要返回；其他实现可省略。
   */
  cdpEndpoint?: string
  /**
   * 关闭会话。
   *
   * Phase 1 改造点 C4：部分实现（playwright-session）会在关闭前导出 storageState
   * （含 cookies + origins）供上层回写 BrowserProfile。其他实现可仅返回 void。
   */
  close(): Promise<void | { storageState?: string }>
  /**
   * 导出当前会话的登录态（Playwright storageState 序列化 JSON：{ cookies, origins }）。
   *
   * 2026-09-10 新增（Cookie 记忆闭环）：
   *   - 之前只有 playwright-session 在 close() 里"顺手"导出，vnc 模式 close() 只返回 {}，
   *     导致 VNC 会话的 cookie 永远不会回写 BrowserProfile → 每次打开都要重新登录。
   *   - 现在统一为显式契约：上层（apps/web）可以在会话存续期间周期性 checkpoint，
   *     也可以在 close() 之前兜底导出，不再依赖单一实现的 close() 副作用。
   *   - 必须在 context/浏览器被销毁之前调用，否则返回 undefined。
   *
   * 未实现该方法的会话实现视为"不支持登录态导出"，上层需优雅降级。
   */
  exportStorageState?(): Promise<string | undefined>
  /**
   * 续期会话的资源租约（可选）。
   *
   * 2026-09-10 新增：把"租约续期"从 exportStorageState() 中剥离。
   * 背景事故：VNC 共享容器带独占锁，而 exportStorageState() 被 cookie checkpoint
   * 每 60s 调用并顺带续期了锁 —— 客户端早已关闭，锁却被无限续期（实测占锁 27 分钟，
   * 所有账号被 409 拒绝）。现在只有"确认客户端在线"的路径（/heartbeat）才调用本方法；
   * 未实现该方法的会话视为无租约语义。
   */
  renewLease?(): Promise<void>
  /** 导航到 URL */
  goto(url: string, options?: { timeoutMs?: number; waitUntil?: "load" | "domcontentloaded" | "networkidle" }): Promise<void>
  /** 获取当前页面内容 */
  getContent(): Promise<BrowserPageContent>
  /** 点击元素 */
  click(selector: string): Promise<void>
  /** 填充输入 */
  fill(selector: string, value: string): Promise<void>
  /**
   * Phase 5.8：扫描当前页面所有可见 input/textarea 元素，返回结构化清单。
   *
   * 用于人工介入模式下让用户从下拉框选择目标输入框（避免手输 CSS 选择器）。
   * 返回数组按 DOM 顺序；不返回 type=hidden / display:none 的元素。
   */
  listInputs(): Promise<BrowserInputDescriptor[]>
  /**
   * Phase 5.8：扫描当前页面所有可见可点击元素（a/button/[role=button]/[onclick]）。
   *
   * 用于人工介入模式下让用户从下拉框选择目标按钮/链接并点击。
   * 返回数组按 DOM 顺序；不返回 display:none / visibility:hidden 的元素。
   */
  listClickables(): Promise<BrowserClickableDescriptor[]>
  /** 等待选择器出现 */
  waitForSelector(selector: string, options?: { timeoutMs?: number }): Promise<void>

  /**
   * 截图当前页面，返回 base64 编码字符串（不含 data: 前缀）。
   *
   * P0 修复（2026-07-24）：正式在接口中声明 screenshot() 方法。
   *   之前实现侧（screencast/playwright/vnc-session）已提供此方法，
   *   但接口未声明，导致 ai-bridge.ts 通过 BrowserSession 类型调用时
   *   缺失类型安全。现补齐声明。
   *
   * @param options 可选截图参数。默认 type="png"。
   *   动态浏览器 AI 工具调用场景应传 { type: "jpeg", quality: 80 }，
   *   PNG 截图 base64 过大（1-3MB）会导致 MiniMax-M3 等 OpenAI 兼容 API 返回 400，
   *   JPEG quality=80 压缩后约 100-300KB，满足 API 请求体限制。
   */
  screenshot(options?: ScreenshotOptions): Promise<string>
}

/**
 * 截图选项（透传给底层 playwright page.screenshot）。
 * 仅暴露 AI/上层需要的子集，不直接依赖 playwright 类型。
 */
export interface ScreenshotOptions {
  /** 图片格式：png（无损，体积大）或 jpeg（有损压缩，体积小）。默认 png。 */
  type?: "png" | "jpeg"
  /** JPEG 质量 0-100；仅 type="jpeg" 时生效。推荐 80。 */
  quality?: number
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

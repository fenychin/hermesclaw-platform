/**
 * Browser Handler —— 浏览器能力 AI 工具
 *
 * Phase 4：从 apps/web 集成层下沉的浏览器能力契约层。
 *
 * 三域归属：Hermes Control Kernel
 * - 仅暴露业务契约（参数 / 返回 / 安全门禁 / 编排逻辑）
 * - 不直接 import Next.js / Prisma / openclaw-adapter
 * - 所有外部执行能力通过 BrowserHandlerDeps（DI 注入）由 apps/web 提供
 *
 * 4 个工具：
 * - browserNavigate：导航到 URL（带 SSRF + 域名白名单护栏）
 * - browserScreenshot：截图当前 LiveBrowserSession 页面
 * - browserExtractText：抽取页面文本（去除 HTML）
 * - browserClick：点击指定选择器（带白名单验证）
 *
 * 设计要点（CLAUDE.md §2.3 / §11.7）：
 * - 不维护 in-memory registry（与 packages/openclaw-adapter 解耦）
 * - 所有执行依赖 `deps.invokeBrowserSession(sessionId, action)` —— apps/web 负责从
 *   进程内 registry 取 BrowserSession 并调用对应方法
 * - 高危操作（navigate 到非白名单域 / click 危险选择器）通过 `policy.evaluate()` 拦截
 */

export interface BrowserHandlerDeps {
  /**
   * 调用 BrowserSession 执行具体 action。
   * apps/web 侧应从 `__browserSessionRegistry` 反查 BrowserSession 并调对应方法。
   * 返回类型由各工具自行定义。
   */
  invokeBrowserSession: <T>(
    sessionId: string,
    action: BrowserAction,
  ) => Promise<T>

  /**
   * 域名白名单校验（apps/web 注入；可复用现有的 SSRF / 行业包白名单）。
   * 返回 true = 允许，false = 拒绝。
   * Phase 4 缺省实现：仅允许 http(s) + 非内网 IP（与 openclaw-adapter 的 ssrf-guard 一致）。
   */
  isUrlAllowed: (url: string) => boolean | Promise<boolean>

  /**
   * 选择器安全校验（防 click 删除/支付按钮等高危操作）。
   * 返回 true = 允许，false = 拒绝。
   */
  isSelectorSafe?: (selector: string) => boolean

  /** AuditLog 写入（fire-and-forget） */
  writeAudit?: (input: {
    workspaceId: string
    action: string
    targetType: "browser_session" | "browser_action"
    targetId: string
    detail: string
    riskLevel: "low" | "medium" | "high" | "critical"
  }) => Promise<void>

  /**
   * 调用 BrowserUse 自主执行任务（apps/web 注入；HTTP 调 browser-use-svc）。
   *
   * 2026-09-08 新增：解决「对话框一步操作一步」问题。
   * 把任务描述交给上游 browser-use Agent，LLM 视觉决策连续执行多步
   * （搜索 → 点击 → 填表 → 提取 → …）直到任务完成，无需每步等用户。
   */
  invokeBrowserTask?: <T>(
    sessionId: string,
    task: string,
    maxSteps?: number,
  ) => Promise<T>

  /**
   * 任务文本安全校验（可选）。返回拒绝原因字符串；null/undefined = 允许。
   * 用于拦截内网地址探测（http://browser-vnc:9222、10.x、192.168.x 等）等高危任务文本。
   */
  taskGuard?: (task: string) => string | null | Promise<string | null>
}

/** Browser Action 标签（与 Playwright Session 方法对应） */
export type BrowserAction =
  | "navigate"
  | "screenshot"
  | "extract_text"
  | "click"
  | "input_text"
  | "list_inputs"
  | "list_clickables"

// ============================================================================
// 入参 / 出参契约
// ============================================================================

export interface BrowserNavigateInput {
  /** LiveBrowserSession ID（来自 openLiveSession 返回值） */
  sessionId: string
  /** 目标 URL（必须是 http/https） */
  url: string
  /** workspaceId（用于审计 + 白名单作用域） */
  workspaceId: string
  /** 超时毫秒（默认 30_000） */
  timeoutMs?: number
  /** 等待策略（默认 "domcontentloaded"） */
  waitUntil?: "load" | "domcontentloaded" | "networkidle"
}

export interface BrowserNavigateResult {
  ok: boolean
  statusCode?: number
  finalUrl?: string
  title?: string
  /** 失败时填写（用户可读） */
  error?: string
}

export interface BrowserScreenshotInput {
  sessionId: string
  workspaceId: string
  /** base64 PNG；null 表示截图失败 */
  screenshot: string | null
}

export interface BrowserScreenshotResult {
  ok: boolean
  /** MIME type（当前实现固定 image/png） */
  mimeType: "image/png" | null
  /** Base64 编码的截图内容；null 表示获取失败 */
  data: string | null
  /** 当前页面 URL（便于 AI 知道截图是哪一页） */
  url?: string
}

export interface BrowserExtractTextInput {
  sessionId: string
  workspaceId: string
  /** 抽取的最大字符数（默认 8000） */
  maxChars?: number
  /** 是否包含 HTML（默认 false：纯文本） */
  includeHtml?: boolean
}

export interface BrowserExtractTextResult {
  ok: boolean
  url?: string
  title?: string
  /** 抽取的文本；ok=false 时为空 */
  text: string
  /** 截断标记（true = 已截断到 maxChars） */
  truncated: boolean
}

export interface BrowserClickInput {
  sessionId: string
  workspaceId: string
  /** CSS selector */
  selector: string
  /** 超时毫秒（默认 5_000） */
  timeoutMs?: number
}

export interface BrowserClickResult {
  ok: boolean
  /** 点击后当前页面 URL（用于 AI 确认导航是否触发） */
  url?: string
  error?: string
}

export interface BrowserInputTextInput {
  sessionId: string
  workspaceId: string
  /** CSS selector（目标输入框） */
  selector: string
  /** 要输入的文本（账号、密码、搜索词等） */
  value: string
  /** 超时毫秒（默认 5_000） */
  timeoutMs?: number
}

export interface BrowserInputTextResult {
  ok: boolean
  /** 输入后当前页面 URL */
  url?: string
  error?: string
}

/**
 * Phase 5.8：list_inputs 工具 —— 扫描当前页面所有可见输入框。
 *
 * 用途：用户在人工介入模式下点"扫描输入框"按钮，前端展示下拉列表供用户选择目标。
 */
export interface BrowserListInputsInput {
  sessionId: string
  workspaceId: string
}

export interface BrowserInputInfo {
  selector: string
  tag: "input" | "textarea"
  type: string
  name: string
  id: string
  placeholder: string
  ariaLabel: string
  value: string
  label: string
}

export interface BrowserListInputsResult {
  ok: boolean
  /** 当前页面 URL */
  url?: string
  /** 扫描到的输入框列表 */
  inputs: BrowserInputInfo[]
  error?: string
}

/**
 * Phase 5.8：list_clickables 工具 —— 扫描当前页面所有可见可点击元素。
 *
 * 用途：用户在人工介入模式下点"扫描按钮"按钮，前端展示下拉列表供用户选择目标并点击。
 */
export interface BrowserListClickablesInput {
  sessionId: string
  workspaceId: string
}

export interface BrowserClickableInfo {
  selector: string
  tag: "a" | "button" | "input" | "other"
  type: string
  id: string
  name: string
  ariaLabel: string
  href: string
  role: string
  label: string
}

export interface BrowserListClickablesResult {
  ok: boolean
  /** 当前页面 URL */
  url?: string
  /** 扫描到的可点击元素列表 */
  clickables: BrowserClickableInfo[]
  error?: string
}

/**
 * 2026-09-08：browserRunTask 工具 —— 对话框全智能操控动态浏览器（多步自主任务）。
 *
 * 用途：用户下达自然语言任务（如"打开淘宝搜索某关键词并提取前 10 条价格"），
 * 交给上游 browser-use Agent 自主连续执行（视觉决策，无需每步等用户）。
 * 与 VNC 面板同一 Chromium 实例（CDP 连接），用户在面板实时看到 AI 操作过程。
 */
export interface BrowserRunTaskInput {
  sessionId: string
  workspaceId: string
  /** 任务描述（自然语言，≤4000 字符） */
  task: string
  /** 最大自主执行步数（默认 20，上限 50） */
  maxSteps?: number
}

export interface BrowserRunTaskStep {
  index: number
  action: string
  ts?: number
}

export interface BrowserRunTaskResult {
  ok: boolean
  /** browser-use-svc 任务 ID（可追溯） */
  taskId?: string
  status?: "queued" | "running" | "completed" | "failed"
  /** 已执行步骤（progress 展示用） */
  steps?: BrowserRunTaskStep[]
  /** 任务完成后的最终总结（browser-use Agent 输出） */
  result?: string
  /** 任务结束时的页面截图（base64 PNG，可作证据包） */
  screenshot?: string | null
  error?: string
}

// ============================================================================
// 工具实现
// ============================================================================

/**
 * 工具 1：browserNavigate —— 导航到目标 URL
 *
 * 护栏（CLAUDE.md §8.1 / AGENTS.md §6.5）：
 * 1. URL 格式校验（必须 http/https）
 * 2. 域名白名单（isUrlAllowed —— apps/web 注入）
 * 3. 写 AuditLog（riskLevel=medium）
 */
export async function browserNavigate(
  deps: BrowserHandlerDeps,
  input: BrowserNavigateInput,
): Promise<BrowserNavigateResult> {
  // 1. URL 格式校验
  let parsed: URL
  try {
    parsed = new URL(input.url)
  } catch {
    return { ok: false, error: `URL 格式无效: ${input.url}` }
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { ok: false, error: `URL 协议必须是 http(s): ${parsed.protocol}` }
  }

  // 2. 域名白名单校验（SSRF / 行业包白名单）
  const allowed = await deps.isUrlAllowed(parsed.href)
  if (!allowed) {
    return { ok: false, error: `URL 被白名单拒绝: ${parsed.host}` }
  }

  // 3. 写 AuditLog
  await deps
    .writeAudit?.({
      workspaceId: input.workspaceId,
      action: "browser.navigate",
      targetType: "browser_session",
      targetId: input.sessionId,
      detail: `navigate to ${parsed.href}`,
      riskLevel: "medium",
    })
    .catch(() => {
      // fire-and-forget
    })

  // 4. 委托执行
  return deps.invokeBrowserSession<BrowserNavigateResult>(input.sessionId, "navigate")
}

/**
 * 工具 2：browserScreenshot —— 截图当前 LiveBrowserSession
 *
 * Phase 4 行为：返回 base64 PNG；与 LiveBrowserPanel 的 viewer 流同源。
 * AI 调用后可将 base64 直接发给用户查看（CLAUDE.md §14.3 摘要层 + 详情层分离）。
 */
export async function browserScreenshot(
  deps: BrowserHandlerDeps,
  input: BrowserScreenshotInput,
): Promise<BrowserScreenshotResult> {
  await deps
    .writeAudit?.({
      workspaceId: input.workspaceId,
      action: "browser.screenshot",
      targetType: "browser_session",
      targetId: input.sessionId,
      detail: "screenshot",
      riskLevel: "low",
    })
    .catch(() => {})

  const result = await deps.invokeBrowserSession<BrowserScreenshotResult>(
    input.sessionId,
    "screenshot",
  )

  // 兼容：apps/web 侧实现可能返回 { screenshot: string | null }
  if (!result && input.screenshot !== undefined) {
    return {
      ok: input.screenshot !== null,
      mimeType: input.screenshot ? "image/png" : null,
      data: input.screenshot,
    }
  }
  return result
}

/**
 * 工具 3：browserExtractText —— 抽取页面文本
 *
 * 用法：AI 在 navigate 后调此获取页面正文，作为 LLM 输入。
 * maxChars 默认 8000（避免超过 LLM 上下文）。
 */
export async function browserExtractText(
  deps: BrowserHandlerDeps,
  input: BrowserExtractTextInput,
): Promise<BrowserExtractTextResult> {
  await deps
    .writeAudit?.({
      workspaceId: input.workspaceId,
      action: "browser.extract_text",
      targetType: "browser_session",
      targetId: input.sessionId,
      detail: `maxChars=${input.maxChars ?? 8000}`,
      riskLevel: "low",
    })
    .catch(() => {})

  return deps.invokeBrowserSession<BrowserExtractTextResult>(input.sessionId, "extract_text")
}

/**
 * 工具 4：browserClick —— 点击指定 selector
 *
 * 护栏：isSelectorSafe（apps/web 注入；可基于白名单 / 危险关键字拦截）
 */
export async function browserClick(
  deps: BrowserHandlerDeps,
  input: BrowserClickInput,
): Promise<BrowserClickResult> {
  // 1. 选择器安全校验（防 click 删除按钮等）
  if (deps.isSelectorSafe && !deps.isSelectorSafe(input.selector)) {
    return { ok: false, error: `选择器被安全策略拒绝: ${input.selector}` }
  }

  // 2. 写 AuditLog
  await deps
    .writeAudit?.({
      workspaceId: input.workspaceId,
      action: "browser.click",
      targetType: "browser_session",
      targetId: input.sessionId,
      detail: `click ${input.selector}`,
      riskLevel: "medium",
    })
    .catch(() => {})

  // 3. 委托执行
  return deps.invokeBrowserSession<BrowserClickResult>(input.sessionId, "click")
}

/**
 * 工具 5：browserInputText —— 在指定输入框填入文本
 *
 * 使用场景：用户在人工介入模式下，通过前端表单输入账号/密码/搜索词。
 * LLM 也可调用此工具填写表单（但账号密码场景不推荐交给 LLM）。
 *
 * 护栏：isSelectorSafe（与 click 相同的白名单机制）
 */
export async function browserInputText(
  deps: BrowserHandlerDeps,
  input: BrowserInputTextInput,
): Promise<BrowserInputTextResult> {
  // 1. 选择器安全校验
  if (deps.isSelectorSafe && !deps.isSelectorSafe(input.selector)) {
    return { ok: false, error: `选择器被安全策略拒绝: ${input.selector}` }
  }

  // 2. 写 AuditLog（input_text 涉及敏感输入，riskLevel=medium）
  //    注：不记录 value 内容，仅记录 selector（避免密码泄露到审计日志）
  await deps
    .writeAudit?.({
      workspaceId: input.workspaceId,
      action: "browser.input_text",
      targetType: "browser_session",
      targetId: input.sessionId,
      detail: `fill ${input.selector} (value length: ${input.value.length})`,
      riskLevel: "medium",
    })
    .catch(() => {})

  // 3. 委托执行
  return deps.invokeBrowserSession<BrowserInputTextResult>(input.sessionId, "input_text")
}

/**
 * 工具 6：browserListInputs —— 扫描当前页面所有可见输入框
 *
 * 使用场景：
 *   - 人工介入模式下，用户点"扫描输入框"按钮，前端展示下拉列表供选择
 *   - LLM 也可调用此工具自动发现页面表单元素（如自动识别搜索框）
 *
 * 安全性：只读操作，不修改页面状态；riskLevel=low
 */
export async function browserListInputs(
  deps: BrowserHandlerDeps,
  input: BrowserListInputsInput,
): Promise<BrowserListInputsResult> {
  await deps
    .writeAudit?.({
      workspaceId: input.workspaceId,
      action: "browser.list_inputs",
      targetType: "browser_session",
      targetId: input.sessionId,
      detail: "scan visible input/textarea elements",
      riskLevel: "low",
    })
    .catch(() => {})

  return deps.invokeBrowserSession<BrowserListInputsResult>(input.sessionId, "list_inputs")
}

/**
 * 工具 7：browserListClickables —— 扫描当前页面所有可见可点击元素
 *
 * 使用场景：
 *   - 人工介入模式下，用户点"扫描按钮"按钮，前端展示下拉列表供选择并点击
 *   - LLM 也可调用此工具自动发现页面按钮/链接
 *
 * 安全性：只读操作，不修改页面状态；riskLevel=low
 */
export async function browserListClickables(
  deps: BrowserHandlerDeps,
  input: BrowserListClickablesInput,
): Promise<BrowserListClickablesResult> {
  await deps
    .writeAudit?.({
      workspaceId: input.workspaceId,
      action: "browser.list_clickables",
      targetType: "browser_session",
      targetId: input.sessionId,
      detail: "scan visible a/button/[role=button] elements",
      riskLevel: "low",
    })
    .catch(() => {})

  return deps.invokeBrowserSession<BrowserListClickablesResult>(input.sessionId, "list_clickables")
}

/**
 * 工具 8：browserRunTask —— 对话框全智能操控动态浏览器（多步自主任务）
 *
 * 2026-09-08 新增。解决「一步操作一步」：
 * 现有 7 个工具均为单步模式，LLM 每轮只能调 1 个工具；
 * 本工具把自然语言任务整体交给上游 browser-use Agent，
 * LLM 视觉决策连续执行多步直到任务完成，再把最终总结返回给对话。
 *
 * 护栏：
 * 1. 任务文本长度校验（≤4000）
 * 2. taskGuard 校验（apps/web 注入；拦截内网地址探测等高危文本）
 * 3. 写 AuditLog（riskLevel=high：自主浏览属高风险操作）
 * 4. 委托 browser-use-svc 执行（deps.invokeBrowserTask）
 */
export async function browserRunTask(
  deps: BrowserHandlerDeps,
  input: BrowserRunTaskInput,
): Promise<BrowserRunTaskResult> {
  // 1. 任务文本校验
  const task = (input.task ?? "").trim()
  if (!task) {
    return { ok: false, error: "task 不能为空" }
  }
  if (task.length > 4000) {
    return { ok: false, error: "task 超过 4000 字符上限" }
  }

  // 2. 任务级安全校验（内网地址探测等高危文本拦截）
  if (deps.taskGuard) {
    const reason = await deps.taskGuard(task)
    if (reason) {
      return { ok: false, error: `任务被安全策略拒绝: ${reason}` }
    }
  }

  // 3. 写 AuditLog（自主浏览为高风险操作；仅记录摘要，不落完整任务文本）
  await deps
    .writeAudit?.({
      workspaceId: input.workspaceId,
      action: "browser.run_task",
      targetType: "browser_session",
      targetId: input.sessionId,
      detail: `run_task maxSteps=${input.maxSteps ?? 20} task=${task.slice(0, 200)}`,
      riskLevel: "high",
    })
    .catch(() => {
      // fire-and-forget
    })

  // 4. 委托执行（browser-use-svc）
  if (!deps.invokeBrowserTask) {
    return { ok: false, error: "browser-use 自主任务服务未配置（BROWSER_USE_SVC_URL）" }
  }
  return deps.invokeBrowserTask<BrowserRunTaskResult>(input.sessionId, task, input.maxSteps)
}
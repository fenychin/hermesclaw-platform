/**
 * AI Bridge —— 把 BrowserHandlerDeps.invokeBrowserSession 桥接到真实 BrowserSession
 *
 * Phase 4 闭环修复：PR #4 暴露的"AI 工具仅契约未执行"缺口。
 *
 * 三域边界（CLAUDE.md §3.2）：apps/web 集成层。
 * - 反查 apps/web 进程内 registry（Phase 1 session/route.ts 写入）
 * - 调用 BrowserSession 上的 goto / getContent / click / screenshot 方法
 * - 不直接调 openclaw-adapter（保持内核零依赖原则）
 *
 * 设计要点：
 * - 所有方法都校验 workspaceId，防止跨租户调用
 * - getContent 自动降级为页面文本（剥离 HTML，符合 AI 工具契约）
 * - 错误统一返回 { ok: false, error }，由调用方处理
 */

import type { BrowserSession } from "@orrix/agent-os/adapter/browser"
import { extractMainContent } from "@orrix/agent-os/adapter/browser"
import type { BrowserHandlerDeps, BrowserAction } from "@orrix/agent-os/kernel"
// 2026-09-10：进程内 registry 统一实现（此前本文件重复 declare global 导致类型冲突）
import { getSessionRegistry } from "./session-registry"

/**
 * 反查 session 并校验 workspace 隔离
 * 返回 BrowserSession 引用（apps/web 不依赖 playwright-core）
 *
 * Dev bypass（与 session/route.ts / preview/route.ts 一致）：
 * - NODE_ENV=development 且 LIVE_BROWSER_REAL!=="true" 时，session 创建走 dev bypass
 *   不写入 __browserSessionRegistry → registry 始终为空
 * - 此处必须同步 bypass：返回 mock BrowserSession，让 AI 工具链路在 dev 下也能跑通
 *   否则 AI 调用 browserNavigate 等会因 registry 大小=0 直接抛错，阻塞 workflow
 */
function pickBrowserSession(sessionId: string, workspaceId: string): BrowserSession {
  const registry = getSessionRegistry()
  const handle = registry.get(sessionId)
  // 诊断日志（2026-07-24）：确认 registry 中是否有 session
  console.log(`[ai-bridge] pickBrowserSession: sessionId=${sessionId?.slice(0, 8)}, registry 大小=${registry.size}, 找到=${Boolean(handle)}, 已注册 sessions=[${Array.from(registry.keys()).map(s => s.slice(0, 8)).join(",")}]`)

  // Dev bypass：registry 为空时返回 mock session（与 preview/route.ts dev 占位逻辑对齐）
  if (!handle && process.env.NODE_ENV === "development" && process.env.LIVE_BROWSER_REAL !== "true") {
    console.log(`[ai-bridge] dev bypass：返回 mock BrowserSession (sessionId=${sessionId?.slice(0, 8)})`)
    return createDevMockBrowserSession(sessionId)
  }

  if (!handle) {
    throw new Error(`LiveBrowserSession 不存在或已过期: ${sessionId}`)
  }
  if (handle.workspaceId !== workspaceId) {
    throw new Error(`无权跨 workspace 访问 session: ${sessionId}`)
  }
  return handle.browserSession
}

/**
 * Dev mock BrowserSession —— 仅在 NODE_ENV=development 且 LIVE_BROWSER_REAL!=="true" 时使用
 *
 * 目的：让 AI 工具链路（browserNavigate/Screenshot/ExtractText/Click/...）在 dev 下也能跑通，
 *      不阻塞 workflow 测试。返回内容明确标注 "dev mock"，便于在 AI 输出中识别。
 *
 * 行为：
 * - goto：记录当前 URL，getContent 返回包含目标 URL 的最小 HTML
 * - screenshot：返回 1x1 透明 PNG 的 base64
 * - click/fill/listInputs/listClickables：no-op 或空数组
 * - currentUrl：跟踪 goto 的 URL
 */
function createDevMockBrowserSession(sessionId: string): BrowserSession {
  let currentUrl = "about:blank"
  // 1x1 透明 PNG base64（避免 AI 工具链路因空截图报错）
  const PLACEHOLDER_PNG_BASE64 =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII="

  return {
    sessionId,
    get currentUrl() {
      return currentUrl
    },
    async close() {
      /* no-op */
    },
    async goto(url: string) {
      currentUrl = url
    },
    async getContent() {
      return {
        url: currentUrl,
        title: "Dev Mock Page",
        html: `<!DOCTYPE html><html><body><h1>Dev Mock Page</h1><p>sessionId=${sessionId}</p><p>url=${currentUrl}</p><p>LIVE_BROWSER_REAL 未启用，返回 dev mock 内容。</p></body></html>`,
        statusCode: 200,
        headers: {},
      }
    },
    async click() {
      /* no-op */
    },
    async fill() {
      /* no-op */
    },
    async listInputs() {
      return []
    },
    async listClickables() {
      return []
    },
    async waitForSelector() {
      /* no-op */
    },
    async screenshot() {
      return PLACEHOLDER_PNG_BASE64
    },
    // 2026-09-10：与真实实现保持契约一致（dev bypass 下 checkpoint 会安全跳过）
    async exportStorageState() {
      return undefined
    },
  } as unknown as BrowserSession
}

/**
 * invokeBrowserSession —— 把 BrowserAction 映射到 BrowserSession 方法
 *
 * 4 个 action 的执行细节：
 * - "navigate"：goto + 返回最终 URL/title/statusCode
 * - "screenshot"：调用 screenshot() 返回 base64
 * - "extract_text"：getContent() 返回 text 字段（剥 HTML）
 * - "click"：click() + 返回 click 后 URL
 */
async function invokeBrowserSessionImpl<T>(
  sessionId: string,
  workspaceId: string,
  action: BrowserAction,
  payload?: { selector?: string; url?: string; maxChars?: number; value?: string },
): Promise<T> {
  const session = pickBrowserSession(sessionId, workspaceId)

  switch (action) {
    case "navigate": {
      // payload 由调用方注入（browser-handler 已校验 URL）
      // 这里只接收 session 调用；URL 校验在 handler 层
      const url = payload?.url
      if (!url) throw new Error("navigate 需要 url")
      // 修复（2026-08-04 v3）：waitUntil 改回 "domcontentloaded"
      //   v2 改为 "load" 导致国外网站（带 Google Analytics 等被墙资源）永远等不到 load 事件，
      //   30s 超时后 navigate 失败 → 只能打开 baidu.com。
      //   "domcontentloaded" 只等 DOM 解析完成，不等第三方资源。
      //   ERR_ABORTED 由 playwright-session.ts 的重试逻辑处理。
      //   超时延长到 60s 给国外网站足够时间。
      await session.goto(url, { timeoutMs: 60_000, waitUntil: "domcontentloaded" })
      const content = await session.getContent()
      // P0 修复（2026-07-24）：navigate 后自动附带页面文本摘要，让 AI 立即"看到"页面内容。
      //   之前 navigate 只返回 URL/title，AI 无法知道页面实际内容，导致反复追问用户。
      const extracted = extractMainContent(content.html ?? "")
      return {
        ok: true,
        statusCode: content.statusCode,
        finalUrl: content.url,
        title: content.title,
        textSummary: extracted.text.slice(0, 4000),
        isLoginPage: extracted.isLoginPage,
        isCaptchaPage: extracted.isCaptchaPage,
        isCloudflarePage: extracted.isCloudflarePage,
        isPaywallPage: extracted.isPaywallPage,
      } as unknown as T
    }
    case "screenshot": {
      // 彻底修复（2026-08-06，creao.ai browser-use 设计）：
      //   LLM 通过纯文本（textSummary）理解页面，截图只给用户看（通过 screencast 面板）。
      //   之前把 screenshotBase64（100-300KB JPEG）放在 tool 消息内容中发给 LLM，
      //   导致 LLM 收到巨大 base64 字符串 → 400 错误（token 超限/格式不兼容）。
      //   现在只返回 textSummary + 页面状态，任何 LLM（DeepSeek/MiniMax/Anthropic）均可正常处理。
      //   截图通过 screencast WebSocket 实时推送给前端面板，用户可实时看到浏览器画面。
      const content = await session.getContent()
      const extracted = extractMainContent(content.html ?? "")
      return {
        ok: true,
        url: content.url,
        title: content.title,
        textSummary: extracted.text.slice(0, 6000),
        isLoginPage: extracted.isLoginPage,
        isCaptchaPage: extracted.isCaptchaPage,
        isCloudflarePage: extracted.isCloudflarePage,
        isPaywallPage: extracted.isPaywallPage,
      } as unknown as T
    }
    case "extract_text": {
      const content = await session.getContent()
      const maxChars = payload?.maxChars ?? 8000
      // P0 修复（2026-07-24）：调用 extractMainContent 剥离 HTML 标签，
      //   返回纯文本而非原始 HTML。之前返回原始 HTML 导致 YouTube 等 SPA 页面
      //   的有效信息被 <script>/<style>/JSON 噪声淹没，AI 无法解析。
      const extracted = extractMainContent(content.html ?? "")
      const text = extracted.text
      const truncated = text.length > maxChars
      return {
        ok: true,
        url: content.url,
        title: content.title,
        text: text.slice(0, maxChars),
        truncated,
        fullTextLength: text.length,
        isLoginPage: extracted.isLoginPage,
        isCaptchaPage: extracted.isCaptchaPage,
        isCloudflarePage: extracted.isCloudflarePage,
        isPaywallPage: extracted.isPaywallPage,
      } as unknown as T
    }
    case "click": {
      const selector = payload?.selector
      if (!selector) throw new Error("click 需要 selector")
      await session.click(selector)
      return {
        ok: true,
        url: session.currentUrl,
      } as unknown as T
    }
    case "input_text": {
      const selector = payload?.selector
      const value = payload?.value
      if (!selector) throw new Error("input_text 需要 selector")
      if (value === undefined || value === null) throw new Error("input_text 需要 value")
      // BrowserSession 接口提供 fill(selector, value) 方法（playwright-core Page.fill）
      await session.fill(selector, value)
      return {
        ok: true,
        url: session.currentUrl,
      } as unknown as T
    }
    case "list_inputs": {
      // Phase 5.8：扫描当前页面所有可见 input/textarea，返回结构化清单
      const inputs = await session.listInputs()
      return {
        ok: true,
        url: session.currentUrl,
        inputs,
      } as unknown as T
    }
    case "list_clickables": {
      // Phase 5.8：扫描当前页面所有可见可点击元素，返回结构化清单
      const clickables = await session.listClickables()
      return {
        ok: true,
        url: session.currentUrl,
        clickables,
      } as unknown as T
    }
    default: {
      const exhaustive: never = action
      throw new Error(`未知 BrowserAction: ${exhaustive as string}`)
    }
  }
}

/**
 * 内网/保留地址判定（2026-09-10 收敛为单一实现）。
 *
 * 修复背景：`defaultIsUrlAllowed`（浏览器导航白名单）与 `defaultTaskGuard`
 * （browser-use 自主任务文本校验）此前是两套不一致的规则 —— 前者漏掉了
 * 172.16/12、169.254.169.254（云元数据）、[::1]、100.64/10，
 * 而后者的黑名单更全。同一个"防内网探测"目标却有两套口径，
 * 等于给浏览器留了一条访问 postgres:5432 / browser-vnc:9222 / 云元数据的旁路。
 *
 * 注：DNS 解析到内网 IP 的场景（DNS rebinding）需要解析后二次校验，
 * 目前仅在浏览器侧由 Chromium 自身网络栈处理，属已知剩余风险。
 */
export function isPrivateOrReservedHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, "")
  if (!h) return true
  if (
    h === "localhost" ||
    h === "0.0.0.0" ||
    h === "127.0.0.1" ||
    h === "::1" ||
    h === "::" ||
    h === "metadata.google.internal"
  ) {
    return true
  }
  if (h.endsWith(".local") || h.endsWith(".internal") || h.endsWith(".docker.internal")) return true
  // 2026-09-10：单标签主机名（无点、非 IPv6）一律拒绝 ——
  //   Docker/compose 服务名（postgres / browser-vnc / app-blue / hermes …）在容器网络内
  //   可直接解析到内网 IP，是"浏览器导航到内网服务"的主要旁路。公网站点必有 FQDN。
  if (!h.includes(".") && !h.includes(":")) return true
  // IPv4 私网 / 保留段
  const v4 = h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/)
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])]
    if (a === 10) return true
    if (a === 127) return true
    if (a === 0) return true
    if (a === 192 && b === 168) return true
    if (a === 172 && b >= 16 && b <= 31) return true
    if (a === 169 && b === 254) return true // link-local（含 169.254.169.254 云元数据）
    if (a === 100 && b >= 64 && b <= 127) return true // CGNAT 100.64/10
    return false
  }
  // IPv6 ULA / link-local
  if (h.startsWith("fc") || h.startsWith("fd") || h.startsWith("fe80")) return true
  return false
}

/**
 * 默认的 isUrlAllowed 实现 —— 复用 openclaw-adapter 的 SSRF guard
 *
 * Phase 4 简化版：仅做协议 + URL 格式校验；行业包白名单由 apps/web 注入时叠加
 */
async function defaultIsUrlAllowed(url: string): Promise<boolean> {
  try {
    const parsed = new URL(url)
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false
    // 2026-09-10：内网/保留地址判定与 defaultTaskGuard 统一口径
    if (isPrivateOrReservedHost(parsed.hostname)) return false
    return true
  } catch {
    return false
  }
}

/**
 * 默认的 isSelectorSafe —— 防 click 高危选择器
 */
export const DANGEROUS_SELECTOR_PATTERNS = [
  /button\.delete/i,
  /button\.remove/i,
  /\[data-action="delete"\]/i,
  /logout/i,
  /signout/i,
]
export function defaultIsSelectorSafe(selector: string): boolean {
  return !DANGEROUS_SELECTOR_PATTERNS.some((p) => p.test(selector))
}

/**
 * invokeBrowserTaskImpl —— 调用 browser-use-svc 自主执行多步任务
 *
 * 2026-09-08：解决「一步操作一步」问题。
 * - 校验 session 存在且属当前 workspace（防伪造 sessionId）
 * - POST browser-use-svc /run 创建任务（Agent 通过 CDP 连接 VNC 容器 Chromium）
 * - 轮询 /status/{id} 直到 completed/failed（上限 10 分钟，browser-use 多步任务耗时）
 * - 返回最终总结 + 步骤进度 + 证据截图
 */
const BROWSER_USE_TASK_TIMEOUT_MS = 10 * 60 * 1000
const BROWSER_USE_POLL_INTERVAL_MS = 2_000

async function invokeBrowserTaskImpl<T>(
  sessionId: string,
  task: string,
  workspaceId: string,
  maxSteps?: number,
): Promise<T> {
  // 0. session 存在性 + workspace 隔离校验（与单步工具一致）
  pickBrowserSession(sessionId, workspaceId)

  const svcUrl = (process.env.BROWSER_USE_SVC_URL ?? "http://browser-use-svc:8101").replace(/\/+$/, "")

  // 1. 创建任务
  const runRes = await fetch(`${svcUrl}/run`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ task, max_steps: maxSteps ?? 20 }),
    signal: AbortSignal.timeout(15_000),
  })
  if (!runRes.ok) {
    const detail = await runRes.text().catch(() => "")
    throw new Error(`browser-use-svc /run 失败: ${runRes.status} ${detail.slice(0, 200)}`)
  }
  const runJson = (await runRes.json()) as { ok: boolean; task_id: string }
  if (!runJson.ok || !runJson.task_id) {
    throw new Error("browser-use-svc /run 返回异常")
  }
  const taskId = runJson.task_id

  // 2. 轮询任务状态直到终态
  const deadline = Date.now() + BROWSER_USE_TASK_TIMEOUT_MS
  let lastStatus: string | undefined
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, BROWSER_USE_POLL_INTERVAL_MS))
    const stRes = await fetch(`${svcUrl}/status/${taskId}`, { signal: AbortSignal.timeout(8_000) }).catch(() => null)
    if (!stRes) continue
    const st = (await stRes.json().catch(() => null)) as {
      status?: string
      steps?: unknown[]
      result?: string
      screenshot?: string | null
      error?: string
    } | null
    if (!st || !st.status) continue
    lastStatus = st.status
    if (st.status === "completed") {
      return {
        ok: true,
        taskId,
        status: "completed",
        steps: st.steps ?? [],
        result: st.result ?? "",
        screenshot: st.screenshot ?? null,
      } as unknown as T
    }
    if (st.status === "failed") {
      return {
        ok: false,
        taskId,
        status: "failed",
        steps: st.steps ?? [],
        error: st.error ?? "browser-use 任务执行失败",
      } as unknown as T
    }
    // queued / running 继续轮询
  }

  return {
    ok: false,
    taskId,
    status: "failed",
    error: `browser-use 任务执行超时（${BROWSER_USE_TASK_TIMEOUT_MS / 60_000} 分钟），最后状态: ${lastStatus ?? "unknown"}`,
  } as unknown as T
}

/**
 * 默认 taskGuard —— 拦截任务文本中的内网/保留地址探测
 *
 * browser-use 自主浏览运行在 browser-vnc 容器内（Docker 内网可达），
 * 若任务文本引导 Agent 访问内网地址（browser-vnc:9222、10.x、192.168.x 等），
 * 存在内网探测风险。此处对任务中出现的 URL 域名做黑名单校验。
 *
 * 2026-09-10：判定逻辑收敛到 isPrivateOrReservedHost（与 defaultIsUrlAllowed 同一口径）。
 */
export async function defaultTaskGuard(task: string): Promise<string | null> {
  const urls = task.match(/https?:\/\/[^\s"'<>，。；]+/g) ?? []
  for (const raw of urls) {
    try {
      const parsed = new URL(raw.replace(/[），。；、]+$/, ""))
      if (isPrivateOrReservedHost(parsed.hostname)) {
        return `任务包含内网/保留地址: ${parsed.hostname}`
      }
    } catch {
      // 非法 URL 忽略
    }
  }
  return null
}

/**
 * 工厂：构造 BrowserHandlerDeps
 * apps/web 的 API route 调用此工厂得到注入好的 deps，然后传给 browser-handler
 *
 * 设计要点：payload 通过 invokeBrowserSession 的 closure 捕获，
 * 避免 BrowserHandlerDeps 接口签名与 BrowserAction 语义耦合。
 *
 * writeAudit 适配：hermes-kernel 的 RiskLevel 与 apps/web 的 AuditRiskLevel
 * 是"字面量相同但 TS 视为不相关"的两套类型（独立 .d.ts 编译版本）。
 * 这里接受 hermes-kernel 的 RiskLevel 联合（来自 BrowserHandlerDeps 接口），
 * 透传给 createAuditEntry 时再做窄化，避免 TS2719。
 */
export interface CreateBrowserAIDepsOptions {
  /** workspaceId（注入到 invokeBrowserSession 反查时的隔离字段） */
  workspaceId: string
  /** 自定义 isUrlAllowed（默认 defaultIsUrlAllowed） */
  isUrlAllowed?: (url: string) => boolean | Promise<boolean>
  /** 自定义 isSelectorSafe（默认 defaultIsSelectorSafe） */
  isSelectorSafe?: (selector: string) => boolean
  /**
   * 自定义 browser-use 任务执行器（默认 invokeBrowserTaskImpl，HTTP 调 browser-use-svc）。
   * 测试/降级场景可注入 mock。
   */
  invokeBrowserTask?: BrowserHandlerDeps["invokeBrowserTask"]
  /** 自定义任务文本安全校验（默认 defaultTaskGuard） */
  taskGuard?: (task: string) => string | null | Promise<string | null>
  /**
   * apps/web 的 AuditLog writer；
   * 接受 hermes-kernel 的 RiskLevel（与 apps/web 的 AuditRiskLevel 字面量一致），
   * 实现侧负责窄化。
   */
  writeAudit?: BrowserHandlerDeps["writeAudit"]
}

interface AIPayload {
  /** 当前 action 的额外参数 */
  url?: string
  selector?: string
  maxChars?: number
  /** Phase 5.8：input_text 工具的输入值 */
  value?: string
}

export interface BrowserAIDepsHandle {
  /** 当前调用上下文（由 API route 每次调用前设置） */
  setPayload: (payload: AIPayload) => void
  /** 构造 BrowserHandlerDeps */
  build: () => BrowserHandlerDeps
}

export function createBrowserAIDepsHandle(
  options: CreateBrowserAIDepsOptions,
): BrowserAIDepsHandle {
  let currentPayload: AIPayload = {}

  return {
    setPayload: (payload) => {
      currentPayload = payload
    },
    build: () => ({
      invokeBrowserSession: async <T>(
        sessionId: string,
        action: BrowserAction,
      ): Promise<T> => {
        return invokeBrowserSessionImpl<T>(
          sessionId,
          options.workspaceId,
          action,
          currentPayload,
        )
      },
      isUrlAllowed: options.isUrlAllowed ?? defaultIsUrlAllowed,
      isSelectorSafe: options.isSelectorSafe ?? defaultIsSelectorSafe,
      invokeBrowserTask:
        options.invokeBrowserTask ??
        (async <T>(sessionId: string, task: string, maxSteps?: number): Promise<T> =>
          invokeBrowserTaskImpl<T>(sessionId, task, options.workspaceId, maxSteps)),
      taskGuard: options.taskGuard ?? defaultTaskGuard,
      writeAudit: options.writeAudit,
    }),
  }
}

/**
 * 导出工具：把 BrowserHandlerDeps 绑到具体一次 AI 工具调用
 *
 * 用法：
 *   const handle = createBrowserAIDepsHandle({ workspaceId, writeAudit: ... })
 *   handle.setPayload({ url: "https://example.com" })
 *   const result = await browserNavigate(handle.build(), input)
 */
export { invokeBrowserSessionImpl as invokeBrowserSessionForAI }
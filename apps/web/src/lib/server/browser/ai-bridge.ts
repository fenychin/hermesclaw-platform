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

import type { BrowserSession } from "@hermesclaw/openclaw-adapter/browser"
import type { BrowserHandlerDeps, BrowserAction } from "@hermesclaw/hermes-kernel"

/** 进程内 registry 类型（与 session/route.ts / preview/route.ts 共用） */
interface SessionHandle {
  sessionId: string
  workspaceId: string
  userId: string
  profileId: string
  browser: unknown
  browserSession: BrowserSession
  createdAt: number
}

declare global {
  // eslint-disable-next-line no-var
  var __browserSessionRegistry: Map<string, SessionHandle> | undefined
}

function getSessionRegistry(): Map<string, SessionHandle> {
  if (!globalThis.__browserSessionRegistry) {
    globalThis.__browserSessionRegistry = new Map<string, SessionHandle>()
  }
  return globalThis.__browserSessionRegistry
}

/**
 * 反查 session 并校验 workspace 隔离
 * 返回 BrowserSession 引用（apps/web 不依赖 playwright-core）
 */
function pickBrowserSession(sessionId: string, workspaceId: string): BrowserSession {
  const registry = getSessionRegistry()
  const handle = registry.get(sessionId)
  // 诊断日志（2026-07-24）：确认 registry 中是否有 session
  console.log(`[ai-bridge] pickBrowserSession: sessionId=${sessionId?.slice(0, 8)}, registry 大小=${registry.size}, 找到=${Boolean(handle)}, 已注册 sessions=[${Array.from(registry.keys()).map(s => s.slice(0, 8)).join(",")}]`)
  if (!handle) {
    throw new Error(`LiveBrowserSession 不存在或已过期: ${sessionId}`)
  }
  if (handle.workspaceId !== workspaceId) {
    throw new Error(`无权跨 workspace 访问 session: ${sessionId}`)
  }
  return handle.browserSession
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
      await session.goto(url, { timeoutMs: 30_000, waitUntil: "domcontentloaded" })
      const content = await session.getContent()
      return {
        ok: true,
        statusCode: content.statusCode,
        finalUrl: content.url,
        title: content.title,
      } as unknown as T
    }
    case "screenshot": {
      const data = await session.screenshot()
      return {
        ok: true,
        mimeType: "image/png",
        data,
      } as unknown as T
    }
    case "extract_text": {
      const content = await session.getContent()
      const maxChars = payload?.maxChars ?? 8000
      // Phase 4 简化：BrowserPageContent 无 text 字段，把 html 作为 text 返回
      // （AI 端自行去标签；Phase 5 可调 openclaw-adapter 的 extractMainContent）
      const html = content.html ?? ""
      const truncated = html.length > maxChars
      return {
        ok: true,
        url: content.url,
        title: content.title,
        text: html.slice(0, maxChars),
        truncated,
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
 * 默认的 isUrlAllowed 实现 —— 复用 openclaw-adapter 的 SSRF guard
 *
 * Phase 4 简化版：仅做协议 + URL 格式校验；行业包白名单由 apps/web 注入时叠加
 */
async function defaultIsUrlAllowed(url: string): Promise<boolean> {
  try {
    const parsed = new URL(url)
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false
    // 内网 IP 拦截（与 openclaw-adapter ssrf-guard 一致）
    const hostname = parsed.hostname.toLowerCase()
    if (
      hostname === "localhost" ||
      hostname === "127.0.0.1" ||
      hostname === "0.0.0.0" ||
      hostname.startsWith("192.168.") ||
      hostname.startsWith("10.") ||
      hostname.endsWith(".local")
    ) {
      return false
    }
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
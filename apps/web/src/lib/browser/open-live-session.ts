/**
 * openLiveSession —— 统一的「打开实时浏览器」服务层
 *
 * Phase 3 复盘修复：消除 live-browser-button.tsx / add-menu-popover.tsx
 * 两个入口的重复代码（profile 列表解析 + session 创建 + 错误处理）。
 *
 * 三域边界（CLAUDE.md §2.2 / §3.2）：apps/web 服务层，不跨入 openclaw-adapter。
 * 仅做薄包装 + 类型契约统一，便于单元测试 + 未来扩展（多个入口共用）。
 *
 * 设计要点：
 * - 不依赖 React / zustand（保持纯函数风格，调用方自行决定如何更新 store）
 * - 不抛错：所有失败返回 `{ ok: false, error, code }` 让调用方按错误码分类提示
 * - 注入 `fetchImpl` 便于测试（与 static-engine 同模式）
 *
 * Phase 5.5 修复：profiles 为空时返 `NO_PROFILE` 错误码（不再 fallback "default" 导致 404）。
 */

export interface BrowserProfileListItem {
  profileId: string
  status: string
}

/**
 * 错误码分类（Phase 5.5 修复）
 * - NO_PROFILE    ：当前 workspace 下用户没有任何 BrowserProfile（profiles 列表为空）
 * - UNAUTHORIZED  ：用户未登录 / session 过期
 * - NOT_FOUND     ：profile 存在但 server 找不到（极少见，DB 不一致）
 * - BUSY          ：动态浏览器并发已满（2026-09-13 per-profile 改造前为共享容器单用户互斥；现为独立容器并发上限）
 * - SERVER        ：其他 5xx server error
 * - NETWORK       ：fetch reject（网络断开 / CORS）
 */
export type OpenLiveSessionErrorCode =
  | "NO_PROFILE"
  | "UNAUTHORIZED"
  | "NOT_FOUND"
  | "BUSY"
  | "SERVER"
  | "NETWORK"

export interface OpenLiveSessionInput {
  /** fetch 实现（默认 globalThis.fetch，便于测试注入） */
  fetchImpl?: typeof globalThis.fetch
  /** 会话可选 taskId / workflowRunId（live-browser-button 走 handoff 时传；add-menu-popover 不传） */
  taskId?: string
  workflowRunId?: string
  /** TTL 毫秒（默认 30 分钟） */
  ttlMs?: number
  /** 凭据模式（默认 "include"） */
  credentials?: RequestCredentials
}

export interface OpenLiveSessionOk {
  ok: true
  sessionId: string
  profileId: string
  liveViewerUrl: string
  cookiesInjected: boolean
  viewerWsUrl?: string
  cdpEndpoint?: string
  expiresAt?: string
}

export interface OpenLiveSessionErr {
  ok: false
  /** 用户可读的错误信息 */
  error: string
  /** HTTP 状态码（如可获取） */
  status?: number
  /** Phase 5.5：错误码分类（让 UI 选择不同提示文案） */
  code: OpenLiveSessionErrorCode
}

export type OpenLiveSessionResult = OpenLiveSessionOk | OpenLiveSessionErr

const DEFAULT_TTL_MS = 30 * 60 * 1000

/**
 * 拉取当前用户 active BrowserProfile
 * 返回：
 *   - `{ ok: true, profileId }` 找到第一个 active
 *   - `{ ok: 'no_profile' }` 当前 workspace 无任何 BrowserProfile（Phase 5.5 修复：不再静默 fallback "default"）
 *   - `{ ok: 'unauthorized' }` 未登录（401）
 *   - `{ ok: false, code: 'server' }` 其他 server error
 */
type PickProfileResult =
  | { ok: true; profileId: string }
  | { ok: false; code: OpenLiveSessionErrorCode }

async function pickActiveProfileId(
  fetchImpl: typeof globalThis.fetch,
  credentials: RequestCredentials,
): Promise<PickProfileResult> {
  let res: Response
  try {
    res = await fetchImpl("/api/browser/profiles", {
      method: "GET",
      headers: { "Content-Type": "application/json" },
      credentials,
    })
  } catch {
    return { ok: false, code: "NETWORK" }
  }
  if (res.status === 401 || res.status === 403) {
    return { ok: false, code: "UNAUTHORIZED" }
  }
  if (!res.ok) {
    return { ok: false, code: "SERVER" }
  }
  const json = (await res.json().catch(() => ({}))) as {
    data?: { profiles?: BrowserProfileListItem[] }
  }
  const profiles = json.data?.profiles ?? []
  // Phase 5.5 修复：profiles 为空时**明确**返回 NO_PROFILE，不再静默 fallback 到 "default"
  // 后端默认 profile 路由不存在（404），兜底会让用户看到毫无意义的 "未找到可用 BrowserProfile"
  if (profiles.length === 0) {
    return { ok: false, code: "NO_PROFILE" }
  }
  const active = profiles.find((p) => p.status === "active")
  if (!active) {
    // profiles 存在但都 disabled/rotated → 也走 NO_PROFILE 引导用户启用
    return { ok: false, code: "NO_PROFILE" }
  }
  return { ok: true, profileId: active.profileId }
}

export async function openLiveSession(
  input: OpenLiveSessionInput = {},
): Promise<OpenLiveSessionResult> {
  const fetchImpl = input.fetchImpl ?? globalThis.fetch
  const credentials = input.credentials ?? "include"
  const ttlMs = input.ttlMs ?? DEFAULT_TTL_MS

  // Step 1: 选 active profile
  const picked = await pickActiveProfileId(fetchImpl, credentials)
  if (!picked.ok) {
    return {
      ok: false,
      error:
        picked.code === "NO_PROFILE"
          ? "未找到可用 BrowserProfile，请先在『浏览器画像』中创建"
          : picked.code === "UNAUTHORIZED"
            ? "未登录或会话已过期"
            : picked.code === "NETWORK"
              ? "网络异常，请稍后重试"
              : "服务器内部错误，请稍后重试",
      code: picked.code,
    }
  }
  const profileId = picked.profileId

  // Step 2: 创建 session
  const body: Record<string, unknown> = { ttlMs }
  if (input.taskId) body.taskId = input.taskId
  if (input.workflowRunId) body.workflowRunId = input.workflowRunId

  let res: Response
  try {
    res = await fetchImpl(
      `/api/browser/profiles/${encodeURIComponent(profileId)}/session`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials,
        body: JSON.stringify(body),
      },
    )
  } catch {
    return { ok: false, error: "网络异常，请稍后重试", code: "NETWORK" }
  }

  if (res.status === 401 || res.status === 403) {
    return { ok: false, error: "未登录或会话已过期", code: "UNAUTHORIZED", status: res.status }
  }
  if (res.status === 404) {
    return {
      ok: false,
      error: "该 BrowserProfile 不存在或已被删除",
      code: "NOT_FOUND",
      status: res.status,
    }
  }
  if (res.status === 409) {
    // 2026-09-10：共享容器被其他账号独占（会话锁）——可恢复状态，透传服务端业务语言提示
    const busyBody = (await res.json().catch(() => null)) as { error?: string } | null
    return {
      ok: false,
      error: busyBody?.error ?? "当前有其他账户正在使用动态浏览器，请稍后再试",
      code: "BUSY",
      status: res.status,
    }
  }
  if (!res.ok) {
    // 修复（2026-08-28）：优先透传服务端返回的真实错误信息（route 已把根因写入 error 字段），
    //   而不是只显示无诊断价值的通用文案。解析失败/无 error 时再回退到状态码文案。
    const serverErr = (await res.json().catch(() => null)) as { error?: string } | null
    return {
      ok: false,
      error: serverErr?.error ?? `服务器内部错误 (HTTP ${res.status})`,
      code: "SERVER",
      status: res.status,
    }
  }

  const json = (await res.json().catch(() => ({}))) as {
    success?: boolean
    data?: {
      sessionId?: string
      profileId?: string
      liveViewerUrl?: string
      viewerWsUrl?: string
      cdpEndpoint?: string
      cookiesInjected?: boolean
      expiresAt?: string
    }
    error?: string
  }
  if (!json.success || !json.data?.liveViewerUrl) {
    return {
      ok: false,
      error: json.error ?? "服务器返回数据缺失",
      code: "SERVER",
    }
  }
  return {
    ok: true,
    sessionId: json.data.sessionId ?? "",
    profileId: json.data.profileId ?? profileId,
    liveViewerUrl: json.data.liveViewerUrl,
    cookiesInjected: Boolean(json.data.cookiesInjected),
    viewerWsUrl: json.data.viewerWsUrl,
    cdpEndpoint: json.data.cdpEndpoint,
    expiresAt: json.data.expiresAt,
  }
}

/**
 * Phase 5.5：根据错误码返回对应的用户友好提示文案（调用方按需 toast）
 */
export function getOpenLiveSessionErrorHint(code: OpenLiveSessionErrorCode): string {
  switch (code) {
    case "NO_PROFILE":
      return "请先在「浏览器画像」中创建一个 BrowserProfile，再使用动态浏览器"
    case "UNAUTHORIZED":
      return "会话已过期，请重新登录"
    case "NOT_FOUND":
      return "BrowserProfile 不存在或已被删除，请刷新页面"
    case "BUSY":
      // 2026-09-13 per-profile 改造：409 语义从"全局单用户互斥"变为"独立容器并发上限（默认 2）"
      return "动态浏览器并发已满（最多同时运行 2 个），请稍后再试"
    case "SERVER":
      return "服务器内部错误，请稍后重试"
    case "NETWORK":
      return "网络异常，请检查网络连接后重试"
    default:
      return "未知错误"
  }
}
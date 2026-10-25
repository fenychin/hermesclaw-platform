/**
 * 统一 API Client
 * —— 所有前端数据请求的单一入口，调用 Next.js Route Handler
 *
 * API 响应格式（来自 successResponse / errorResponse）：
 *   { success: true, data: { agents: [...], ... } }
 *   { success: false, error: "错误信息" }
 */

import type { HarnessStatus, HarnessEvaluateResult, HermesSuggestionsResult } from "@/types"
import type { KnowledgeAssetView, KnowledgeQueryView, KnowledgeReceiptView, BrandAssetView, EvaluationReportView, IndexSnapshotView, KnowledgeAnswerView, KnowledgeStatsView, KnowledgeGraphNode, KnowledgeGraphEdge, KnowledgeDomainView } from "@/lib/knowledge-types"
import { useUser } from "@/hooks/use-user"
// 注：不从 @orrix/agent-os/adapter 主入口导入，因其打包了 playwright-core（Node.js 专属，依赖 async_hooks），
// 会导致 Turbopack 客户端构建失败。getConnectors/updateConnector 是纯 HTTP 函数，内联即可。

// ============================================================
// 基础 fetch 封装
// ============================================================

/** 通用 API 响应包装 */
interface ApiResponse<T> {
  success: boolean
  data?: T
  error?: string
  /** 后端友好说明（如 L4_FORBIDDEN 的人话文案），UI 优先展示 */
  message?: string
  /** 高危操作护栏：为 true 时需二次确认后重试 */
  requiresConfirmation?: boolean
}

/** 携带「需二次确认」标记的错误，供调用方弹确认对话框 */
export class ConfirmationRequiredError extends Error {
  requiresConfirmation = true as const
  constructor(message: string) {
    super(message)
    this.name = "ConfirmationRequiredError"
  }
}

interface ApiFetchError extends Error {
  status?: number
  isNonJson?: boolean
  isParseError?: boolean
  isNetworkError?: boolean
  errorCode?: string
  responseMessage?: string | null
}

interface ProjectDetailRecord {
  id: string
  name: string
  status: string
  country?: string | null
  relatedClient?: string | null
  [key: string]: unknown
}

async function apiFetch<T>(
  path: string,
  options?: RequestInit,
): Promise<T> {
  const isFormData = options?.body instanceof FormData
  const defaultHeaders: Record<string, string> = isFormData ? {} : { "Content-Type": "application/json" }

  // P2-1C 修复：自动注入 x-workspace-id header（从 Zustand store 读取，非 hook 调用）
  // workspaceId 由 WorkspaceProvider 在客户端 mount 后同步到 store
  const workspaceId = useUser.getState().workspaceId

  const headers: Record<string, string> = {
    ...defaultHeaders,
    "x-workspace-id": workspaceId,
    ...((options?.headers || {}) as Record<string, string>),
  }
  let res: Response
  try {
    res = await fetch(path, {
      ...options,
      headers,
    })
  } catch (err) {
    // P1 修复（2026-10-24）：网络层失败（连接拒绝/DNS/离线/代理中断）原样冒泡，
    //   用户只看到浏览器原生英文报错（Failed to fetch / Load failed / networkerror），
    //   无法判断是"功能坏了"还是"服务没起"。现翻译为可诊断的中文错误并携带请求路径。
    //   仅捕获 TypeError（fetch 规范规定的网络失败类型），AbortError 等保持原样上抛。
    if (err instanceof TypeError) {
      const raw = err.message || "unknown"
      console.error(`[apiFetch] 网络层请求失败: path=${path} | raw=${raw}`)
      const error: ApiFetchError = new Error(
        `网络请求失败：无法连接到服务端（${path}）。请确认 dev server 正在运行（pnpm dev），或检查网络/代理设置后重试`,
      )
      error.isNetworkError = true
      throw error
    }
    throw err
  }

  // 先读 text，再 parse JSON —— Fetch body 只能读取一次
  const text = await res.text()
  const contentType = res.headers.get("content-type") || ""

  // 非 JSON 响应（如 dev 模式 Turbopack 编译失败返回 HTML 500 错误页）抛错，
  // 避免误判为"业务失败"而吞掉真相。调用方 catch 后按真实错误处理。
  //
  // 日志格式：用单行字符串而非对象字面量，避免某些 dev console（React DevTools / Vite
  // overlay）把对象字段折叠成 `{}` 后丢失 status / contentType / responseSnippet。
  if (!contentType.includes("application/json")) {
    const snippet = text.slice(0, 200).replace(/\s+/g, " ").trim()
    const summary = [
      `path=${path}`,
      `status=${res.status} ${res.statusText}`.trim(),
      `content-type=${contentType.split(";")[0] || "(empty)"}`,
      `snippet=${JSON.stringify(snippet)}`,
    ].join(" | ")
     
    console.error(`[apiFetch] 非 JSON 响应: ${summary}`)
    const error: ApiFetchError = new Error(
      `服务端返回非 JSON 响应 (HTTP ${res.status}, content-type=${contentType.split(";")[0]})`,
    )
    error.status = res.status
    error.isNonJson = true
    throw error
  }

  let json: ApiResponse<T>
  try {
    json = JSON.parse(text)
  } catch (err) {
    // 同上：单行字符串便于 dev console 阅读
    const parseSummary = [
      `path=${path}`,
      `status=${res.status} ${res.statusText}`.trim(),
      `content-type=${contentType.split(";")[0] || "(empty)"}`,
      `error=${err instanceof Error ? err.message : String(err)}`,
      `text=${JSON.stringify(text.slice(0, 500))}`,
    ].join(" | ")
     
    console.error(`[apiFetch] JSON 解析失败: ${parseSummary}`)
    const error: ApiFetchError = new Error(`响应 JSON 解析失败 (HTTP ${res.status})`)
    error.status = res.status
    error.isParseError = true
    throw error
  }

  if (!res.ok || !json.success) {
    // 409 + requiresConfirmation：抛专用错误，供 UI 触发二次确认
    if (res.status === 409 && json.requiresConfirmation) {
      throw new ConfirmationRequiredError(json.error || "需要二次确认")
    }
    // v3.44.x L4_FORBIDDEN 复盘修复：保留后端友好 message + errorCode，避免 UI 显示原始错误码
    // 后端契约（guardrail.ts）：{ success:false, error:"L4_FORBIDDEN", message:"L4 动作禁止系统自动审批..." }
    // 修复前：new Error(json.error) 丢失 message，UI 只能显示 "决策提交失败: L4_FORBIDDEN"
    // 修复后：message 优先取 json.message（友好说明），errorCode 单独挂在 .errorCode 字段
    const errorCode = json.error || `HTTP_${res.status}`
    const friendlyMessage = json.message || json.error || `HTTP ${res.status}`
    const error: ApiFetchError = new Error(friendlyMessage)
    error.status = res.status
    error.errorCode = errorCode
    error.responseMessage = json.message || null
    throw error
  }

  return json.data as T
}

/**
 * P2-1C 修复：带 workspaceId header 的 fetch 封装。
 *
 * 用于不适用 apiClient 的场景（如 SSE 流式请求、文件上传、自定义响应处理）。
 * 自动从 Zustand store 读取 workspaceId 并注入 `x-workspace-id` header。
 *
 * 用法：将 `fetch(url, options)` 替换为 `fetchWithWorkspace(url, options)`
 */
export async function fetchWithWorkspace(
  input: string | URL | globalThis.Request,
  init?: RequestInit,
): Promise<Response> {
  const workspaceId = useUser.getState().workspaceId
  const headers = new Headers(init?.headers)
  if (workspaceId && !headers.has("x-workspace-id")) {
    headers.set("x-workspace-id", workspaceId)
  }
  return fetch(input, { ...init, headers })
}

/**
 * 安全解析 JSON 响应（防御性）。
 *
 * 用于 fetchWithWorkspace 等自定义场景：当服务端返回 HTML 错误页（如平台超时 504/502、
 * Turbopack 编译错误）而非 JSON 时，直接 res.json() 会抛出难以定位的
 * `Unexpected token '<', "<!DOCTYPE "... is not valid JSON`。
 *
 * 本函数：
 * - 先读 text，再按 Content-Type 判断是否 JSON
 * - 非 JSON → 抛带 HTTP status / content-type / 前 200 字符快照的友好错误
 * - JSON 解析失败 → 抛带解析错误细节的友好错误
 * - 成功 → 返回解析后的 unknown，调用方自行断言具体结构
 */
export async function safeParseJsonResponse(
  res: Response,
  logLabel = "safeParseJsonResponse",
): Promise<unknown> {
  const text = await res.text()
  const contentType = res.headers.get("content-type") || ""

  if (!contentType.includes("application/json")) {
    const snippet = text.slice(0, 200).replace(/\s+/g, " ").trim()
    const summary = [
      `label=${logLabel}`,
      `status=${res.status} ${res.statusText}`.trim(),
      `content-type=${contentType.split(";")[0] || "(empty)"}`,
      `snippet=${JSON.stringify(snippet)}`,
    ].join(" | ")
    console.error(`[${logLabel}] 非 JSON 响应: ${summary}`)
    const error = new Error(
      `服务端返回非 JSON 响应 (HTTP ${res.status})，可能是请求超时或服务异常`,
    )
    const errMeta = error as Error & {
      status?: number
      isNonJson?: boolean
      responseSnippet?: string
    }
    errMeta.status = res.status
    errMeta.isNonJson = true
    errMeta.responseSnippet = snippet
    throw error
  }

  try {
    return JSON.parse(text)
  } catch (err) {
    const parseSummary = [
      `label=${logLabel}`,
      `status=${res.status} ${res.statusText}`.trim(),
      `content-type=${contentType.split(";")[0] || "(empty)"}`,
      `error=${err instanceof Error ? err.message : String(err)}`,
      `text=${JSON.stringify(text.slice(0, 500))}`,
    ].join(" | ")
    console.error(`[${logLabel}] JSON 解析失败: ${parseSummary}`)
    const error = new Error(`响应 JSON 解析失败 (HTTP ${res.status})`)
    const errMeta = error as Error & { status?: number; isParseError?: boolean }
    errMeta.status = res.status
    errMeta.isParseError = true
    throw error
  }
}

// ============================================================
// API 方法
// ============================================================

export const apiClient = {
  // ---- 智能体 ----
  getAgents: (params?: { skillId?: string }) => {
    const query = params?.skillId ? `?skillId=${encodeURIComponent(params.skillId)}` : ""
    return apiFetch<{ agents: unknown[]; pendingProposalCount?: number; unapprovedAgentCount?: number }>(`/api/agents${query}`)
  },

  // P1-3 修复（2026-07-19）：批量查询多个 skillId 已绑定的 agent 列表
  //   替代 SkillsCatalog 中的 N+1 查询（按 agent 调 /api/agents/${id}/skill-bindings）
  //   数据源：SkillBinding 表 JOIN Agent 表，单一真源
  // P0-2（2026-07-24）：统一走 /api/brain/skills/* 管道（§8.2）
  batchSkillBindings: (skillIds: string[]) =>
    apiFetch<{ bindingsBySkill: Record<string, Array<{ agentId: string; agentName: string; approvalStatus: string }>> }>(
      "/api/brain/skills/batch-bindings",
      {
        method: "POST",
        body: JSON.stringify({ skillIds }),
      },
    ),

  // P0-3 修复（2026-07-24）：统一走 /api/brain/agents/* 管道（§8.2 脑中枢边界）
  //   /api/brain/agents/[id] 已存在且复用相同服务层（serializeAgent + getAgentEvidence），
  //   全局切换后 brain 与 workspace 页面均通过 brain 管道，消除边界违规。
  getAgent: (id: string) =>
    apiFetch<{ agent: unknown }>(`/api/brain/agents/${id}`),

  getAgentLogs: (id: string) =>
    apiFetch<{ logs: unknown[] }>(`/api/agents/${id}/logs`),

  createAgent: (data: Record<string, unknown>) =>
    apiFetch<{ agent: unknown }>("/api/agents", {
      method: "POST",
      body: JSON.stringify(data),
    }),

  updateAgent: (id: string, data: Record<string, unknown>) =>
    apiFetch<{ agent: unknown }>(`/api/agents/${id}`, {
      method: "PATCH",
      body: JSON.stringify(data),
    }),

  getAgentSkillBindings: (agentId: string) =>
    apiFetch<{ id: string; agentId: string; skillId: string; approvalStatus: string; approvalCheckpointId: string | null; approvedAt: string | null; approvedBy: string | null; createdAt: string; updatedAt: string; skill: { id: string; name: string; description: string | null; version: string; category: string | null; automationLevel: string | null; status: string | null } }[]>(`/api/agents/${agentId}/skill-bindings`),

  deleteAgent: (id: string, confirm = false) =>
    apiFetch<{ message: string }>(
      `/api/agents/${id}?confirm=${confirm}`,
      { method: "DELETE" },
    ),

  // ---- 项目空间 ----
  getProjects: () =>
    apiFetch<{ projects: unknown[] }>("/api/projects"),

  getProject: (id: string) =>
    apiFetch<{
      project: ProjectDetailRecord
      memories?: Record<string, unknown>[]
      workflowRuns?: Record<string, unknown>[]
    }>(`/api/projects/${id}`),

  createProject: (data: Record<string, unknown>) =>
    apiFetch<{ project: unknown }>("/api/projects", {
      method: "POST",
      body: JSON.stringify(data),
    }),

  updateProject: (id: string, data: Record<string, unknown>) =>
    apiFetch<{ project: unknown }>(`/api/projects/${id}`, {
      method: "PATCH",
      body: JSON.stringify(data),
    }),

  deleteProject: (id: string, confirm = false) =>
    apiFetch<{ message: string }>(
      `/api/projects/${id}?confirm=${confirm}`,
      { method: "DELETE" },
    ),

  // ---- Harness 提案 ----
  getProposals: () =>
    apiFetch<{ proposals: unknown[] }>("/api/harness/proposals"),

  getProposal: (id: string) =>
    apiFetch<{ proposal: unknown }>(`/api/harness/proposals/${id}`),

  createProposal: (data: Record<string, unknown>) =>
    apiFetch<{ proposal: unknown }>("/api/harness/proposals", {
      method: "POST",
      body: JSON.stringify(data),
    }),

  reviewProposal: (
    id: string,
    action: "approve" | "reject",
    /** 操作人；后端 approve/reject 路由实际从 session 解析，PATCH 路由用此字段 */
    reviewedBy?: string,
    /** L3 二次确认标记：true 时后端放行高风险 approve */
    confirm = false,
  ) =>
    apiFetch<{ proposal: unknown }>(`/api/harness/proposals/${id}`, {
      method: "PATCH",
      body: JSON.stringify({ action, reviewedBy, confirm }),
    }),

  /** v3.00.07-beta 数据链补完：手动启动 approved proposal 的 Canary 观察期
   *  - 后端强校验 proposal.status === 'approved'，否则 400
   *  - 启动成功返回 { status: 'canary', canaryStartedAt, canaryEndAt } */
  startProposalCanary: (id: string) =>
    apiFetch<{ proposalId: string; status: "canary"; canaryStartedAt: string; canaryEndAt: string }>(
      `/api/harness/proposals/${id}/canary`,
      { method: "POST" },
    ),

  // ---- Harness 自演化引擎 ----
  /** 获取 Harness 演化引擎实时状态 */
  getHarnessStatus: () => apiFetch<HarnessStatus>("/api/harness/status"),

  /** 手动触发一次 Harness 自评估（默认标记为 manual） */
  triggerHarnessEvaluate: (triggeredBy: "auto" | "manual" = "manual") =>
    apiFetch<HarnessEvaluateResult>("/api/harness/evaluate", {
      method: "POST",
      body: JSON.stringify({ triggeredBy }),
    }),

  /** 获取 Harness 进化历史（评估日志） */
  getEvolutionLog: (limit = 50) =>
    apiFetch<{ logs: unknown[] }>(`/api/harness/evolution-log?limit=${limit}`),

  // ---- 对话 ----
  getConversations: () =>
    apiFetch<{ conversations: unknown[] }>("/api/conversations"),

  getConversation: (id: string) =>
    apiFetch<{
      conversation: {
        id: string
        projectId?: string | null
        messages: Array<{
          id: string
          role: string
          content: string
          createdAt: string
          trace?: unknown
          taskId?: string | null
          workflowRunId?: string | null
          traceId?: string | null
        }>
      }
    }>(`/api/conversations/${id}`),

  /** 更新对话：关联项目空间或重命名 */
  updateConversation: (id: string, data: { projectId?: string | null; title?: string }) =>
    apiFetch<{ conversation: unknown }>(`/api/conversations/${id}`, {
      method: "PATCH",
      body: JSON.stringify(data),
    }),

  createConversation: (title: string, initialMessage?: string, taskId?: string, projectId?: string) =>
    apiFetch<{ conversation: { id: string } }>("/api/conversations", {
      method: "POST",
      body: JSON.stringify({ title, initialMessage, taskId, projectId }),
    }),

  /** 原子导入：对话 + 完整消息一次事务落库（用于本地 pending 队列回放 + 首条消息持久化） */
  importConversation: (
    title: string,
    messages: Array<{ role: "user" | "assistant"; content: string; trace?: unknown; taskId?: string | null; workflowRunId?: string | null; traceId?: string | null }>,
    projectId?: string,
  ) =>
    apiFetch<{ conversation: { id: string } }>("/api/conversations", {
      method: "POST",
      body: JSON.stringify({ title, messages, projectId }),
    }),

  addMessage: (
    convId: string,
    role: "user" | "assistant",
    content: string,
    trace?: unknown,
    assoc?: { taskId?: string | null; workflowRunId?: string | null; traceId?: string | null },
    /** assistant 消息的智能体归属（服务端校验归属 workspace 后落库） */
    senderAgentId?: string,
  ) =>
    apiFetch<{ message: unknown }>(
      `/api/conversations/${convId}/messages`,
      {
        method: "POST",
        body: JSON.stringify({ role, content, trace, ...assoc, ...(senderAgentId ? { senderAgentId } : {}) }),
      },
    ),

  // ---- 项目成员（2026-10-15 项目多用户协作） ----
  getProjectMembers: (projectId: string) =>
    apiFetch<{ items: Array<{
      id: string
      memberType: "USER" | "AGENT"
      role: string
      createdAt: string
      user?: { id: string; name: string | null; email: string; image: string | null } | null
      agent?: { id: string; name: string; role: string } | null
    }>; viewerRole: string | null }>(`/api/projects/${projectId}/members`),

  addProjectMember: (
    projectId: string,
    input: { memberType: "USER" | "AGENT"; userId?: string; agentId?: string; role?: "MEMBER" | "VIEWER" },
  ) =>
    apiFetch<{ id: string }>(`/api/projects/${projectId}/members`, {
      method: "POST",
      body: JSON.stringify(input),
    }),

  removeProjectMember: (projectId: string, memberId: string) =>
    apiFetch<{ removed: boolean }>(`/api/projects/${projectId}/members/${memberId}`, {
      method: "DELETE",
    }),

  changeProjectMemberRole: (projectId: string, memberId: string, role: "VIEWER" | "MEMBER" | "OWNER") =>
    apiFetch<{ id: string; role: string }>(`/api/projects/${projectId}/members/${memberId}`, {
      method: "PATCH",
      body: JSON.stringify({ role }),
    }),

  /** 邮箱邀请新成员（简化版建号即入项目；initialPassword 仅本次响应明文返回一次） */
  inviteProjectMemberByEmail: (
    projectId: string,
    input: { email: string; name?: string; role?: "MEMBER" | "VIEWER" },
  ) =>
    apiFetch<{ accountCreated: boolean; initialPassword?: string }>(`/api/projects/${projectId}/members/invite`, {
      method: "POST",
      body: JSON.stringify(input),
    }),

  // ---- 技能 ----
  // P0-2 修复（2026-07-24）：全部统一走 /api/brain/skills/* 管道（§8.2 脑中枢边界）
  //   原 /api/skills/* 路由已用 withRBAC 强制工作空间隔离，
  //   /api/brain/skills/* 作为薄门卫 re-export，行为一致，仅满足 §8.2 路径合规。
  getSkills: (params?: { page?: number; pageSize?: number }) => {
    const q = new URLSearchParams()
    if (params?.page != null) q.set("page", String(params.page))
    if (params?.pageSize != null) q.set("pageSize", String(params.pageSize))
    const qs = q.toString()
    return apiFetch<{ skills: unknown[] }>(`/api/brain/skills${qs ? `?${qs}` : ""}`)
  },

  getSkill: (id: string) =>
    apiFetch<{ skill: unknown }>(`/api/brain/skills/${id}`),

  getSkillFileContent: (id: string, filePath: string) =>
    apiFetch<{ content: string }>(`/api/brain/skills/${id}/file-content?path=${encodeURIComponent(filePath)}`),

  /**
   * v3.45.x：保存 SKILL.md 源码内容。
   * 后端仅允许编辑 SKILL.md（MEMBER + 非 BUILTIN），写物理文件并同步 DB。
   */
  updateSkillFileContent: (id: string, filePath: string, content: string) =>
    apiFetch<{ message: string; warnings?: string[] }>(`/api/brain/skills/${id}/file-content?path=${encodeURIComponent(filePath)}`, {
      method: "PUT",
      body: JSON.stringify({ content }),
    }),

  createSkill: (data: {
    name: string
    description: string
    version?: string
    category?: string
    source?: string
    inputSchema?: string
    outputSchema?: string
    scenarios?: string
    automationLevel?: "L1" | "L2" | "L3" | "L4"
    /** SKILL.md frontmatter + body 完整原文,后端会同步创建物理文件 */
    skillMdContent?: string
  }) =>
    apiFetch<{ skill: unknown; warnings?: string[] }>("/api/brain/skills", {
      method: "POST",
      body: JSON.stringify(data),
    }),

  updateSkill: (id: string, data: Record<string, unknown>) =>
    apiFetch<{ skill: unknown }>(`/api/brain/skills/${id}`, {
      method: "PUT",
      body: JSON.stringify(data),
    }),

  deleteSkill: (id: string, force = false) =>
    apiFetch<{ message: string }>(`/api/brain/skills/${id}${force ? "?force=true" : ""}`, {
      method: "DELETE",
    }),

  installSkill: (formData: FormData) =>
    apiFetch<{ skill: unknown }>("/api/brain/skills/install", {
      method: "POST",
      body: formData,
    }),

  // v3.45.x：从 OpenClaw Runtime（clawhub 技能目录）同步技能到 Skill 表
  //   幂等 upsert：新建 / 更新 / 冲突跳过 / 上游删除软下线（clawhub-sync.ts）
  //   2026-09-10：服务端改为受理即返（accepted + 后台执行），结果经 getSkillsSyncStatus 轮询
  syncSkills: (options: { includeBundled?: boolean; includeDisabled?: boolean } = {}) =>
    apiFetch<{
      accepted?: boolean
      async?: boolean
      startedAt?: number
      total?: number
      created?: number
      updated?: number
      conflict?: number
      skipped?: number
      deactivated?: number
      failures?: Array<{ name: string; error: string }>
      durationMs?: number
    }>("/api/brain/skills/sync", {
      method: "POST",
      body: JSON.stringify(options),
    }),

  // 后台同步进度轮询（GET /api/brain/skills/sync）：running=false 且 lastResult/lastError 非空时呈现终态
  getSkillsSyncStatus: () =>
    apiFetch<{
      running: boolean
      includeBundled: boolean
      startedAt: number | null
      lastResult: {
        total: number
        created: number
        updated: number
        conflict: number
        skipped: number
        deactivated: number
        failures: Array<{ name: string; error: string }>
        durationMs: number
      } | null
      lastError: string | null
    }>("/api/brain/skills/sync"),

  // 沙盒连通性探测（runtime-heartbeat-emitter）：/brain/skills 技能全景信息条数据源
  getSandboxStatus: () =>
    apiFetch<{
      hermes: {
        ok: boolean
        latencyMs: number
        version: string
        error: string | null
        memoryRead: { ok: boolean; error: string | null }
      }
      openclaw: {
        ok: boolean
        latencyMs: number
        gatewayLatencyMs: number
        cliLatencyMs: number | null
        cliCached: boolean
        error: string | null
        mcpServers: Array<{ name: string; transport?: string }> | null
        skills: Array<{ name: string; bundled: boolean; disabled: boolean }> | null
      }
      checkedAt: string
    }>("/api/runtime/sandbox-status"),

  // P1-3 修复（2026-07-19）：批量查询多个 skillId 已绑定的 Agent 列表
  // 替代 SkillsCatalog 中按 skill.usedByAgents JSON 字段读取的旧路径
  getBatchSkillBindings: (skillIds: string[]) =>
    apiFetch<{ bindingsBySkill: Record<string, Array<{ agentId: string; agentName: string; approvalStatus: string }>> }>("/api/brain/skills/batch-bindings", {
      method: "POST",
      body: JSON.stringify({ skillIds }),
    }),

  testSkill: (id: string, confirm = false) =>
    apiFetch<{ success?: boolean; message?: string }>(`/api/brain/skills/${id}/test${confirm ? '?confirm=true' : ''}`, {
      method: "POST",
    }),

  // P1-3：按 skillId 查询关联连接器实时租约状态
  getSkillConnectors: (skillId: string) =>
    apiFetch<{
      skillId: string
      dependencies: Array<{
        id: string
        label: string
        required: boolean
        type: "connector" | "skill"
        status: "active" | "expired" | "revoked" | "unknown" | "not-configured"
        leaseExpiresAt?: string | null
        lastUsedAt?: string | null
      }>
      summary: { total: number; active: number; expired: number; notConfigured: number }
    }>(`/api/brain/skills/${skillId}/connectors`),

  // ---- 连接器 ----
  /** 获取连接器列表 */
  getConnectors: () =>
    apiFetch<{ connectors: unknown[] }>("/api/connectors"),

  /** 获取单个连接器详情 */
  getConnector: (id: string) =>
    apiFetch<{ connector: unknown }>(`/api/connectors/${id}`),

  /** 创建连接器 */
  createConnector: (data: {
    name: string
    category: string
    description?: string
    iconEmoji?: string
    source?: string
    permissions?: string[]
    usedByAgents?: string[]
    /**
     * R-02 修复（2026-07-19）：新建连接器时显式声明自动化等级
     *   - L1/L2 直接创建；L3/L4 返回 approvalCheckpointId，前端跳转审批中心
     */
    requiredAutomationLevel?: "L1" | "L2" | "L3" | "L4"
    /**
     * 2026-10-05：从模板创建（REAL_CONNECTORS_BY_ID）。
     * 服务端按模板写入完整 config（registryType/envVars/applyUrl 等），
     * 自动化等级以模板为准（如 Zoho 为 L3，创建后自动发起审批）。
     */
    templateId?: string
  }) =>
    apiFetch<{ connector: unknown; approvalCheckpointId?: string }>("/api/connectors", {
      method: "POST",
      body: JSON.stringify(data),
    }),

  /** 更新连接器 */
  updateConnector: (id: string, data: Record<string, unknown>) =>
    apiFetch<{ connector: unknown }>(`/api/connectors/${id}`, {
      method: "PATCH",
      body: JSON.stringify(data),
    }),

  /** 删除连接器（需二次确认） */
  deleteConnector: (id: string, confirm = false) =>
    apiFetch<{ message: string }>(
      `/api/connectors/${id}?confirm=${confirm}`,
      { method: "DELETE" },
    ),

  /** Brain 连接器列表（含分组、VIEWER RBAC） */
  getBrainConnectors: () =>
    apiFetch<{
      connectors: unknown[];
      grouped: Record<string, unknown[]>;
      /** 2026-10-05：模板目录摘要（REAL_CONNECTORS，供「新建 → 从模板创建」） */
      templates?: unknown[];
      totalCount: number;
    }>("/api/brain/connectors"),

  /** Brain 连接器激活/停用 */
  toggleBrainConnector: (id: string, status: string, approvalCheckpointId?: string) =>
    apiFetch<{ success: boolean }>("/api/brain/connectors", {
      method: "PATCH",
      body: JSON.stringify({ id, status, approvalCheckpointId }),
    }),

  /** Brain 连接器高危激活：先创建审批 checkpoint，拿到 id 后再去 /approvals */
  requestConnectorActivationApproval: (id: string) =>
    apiFetch<{
      checkpointId: string
      automationLevel: string
      expiresAt: string
      message: string
    }>(`/api/brain/connectors/${id}/activation-approval`, {
      method: "POST",
      body: JSON.stringify({}),
    }),

  /**
   * v3.44.x：通用审批检查点决策（统一 /api/approvals/[id]/decide）。
   * - L3/high 工单未传 confirm=true 时，路由抛 409+requiresConfirmation，前端 apiFetch 会自动转 `ConfirmationRequiredError`。
   * - 调用方应在 catch 后弹二次确认弹框，再次调用本方法并传 confirm=true。
   */
  decideApprovalCheckpoint: (
    checkpointId: string,
    decision: "approved" | "rejected" | "changes_requested",
    decidedBy: string,
    comment = "",
    confirm = false,
  ) =>
    apiFetch<{ success: true; data: { checkpointId: string; decision: string } }>(
      `/api/approvals/${checkpointId}/decide`,
      {
        method: "POST",
        body: JSON.stringify({ decision, decidedBy, comment, confirm }),
      },
    ),

  /**
   * 批量决策次要级审批（2026-10-17 审批流简化）。
   * 仅 standard 级 pending 可入通道（服务端逐条二次校验分级，混入重要级整单拒绝）；
   * 每项独立走 decide 状态机 + 审计 + apply 钩子。confirm 由批量确认弹窗前置采集。
   */
  batchDecideApprovals: (
    checkpointIds: string[],
    decision: "approved" | "rejected",
    confirm = false,
  ) =>
    apiFetch<{
      results: Array<{ checkpointId: string; ok: boolean; decision?: string; error?: string }>;
      okCount: number;
      failCount: number;
    }>("/api/approvals/batch-decide", {
      method: "POST",
      body: JSON.stringify({ ids: checkpointIds, decision, confirm }),
    }),

  /** 测试连接器连通性（高风险类型需 confirm=true） */
  testConnector: (id: string, confirm = false) =>
    apiFetch<{
      success: boolean
      latencyMs: number
      error?: string
      details?: Record<string, unknown>
      timestamp: string
      connectorName: string
    }>(`/api/connectors/${id}/test`, {
      method: "POST",
      body: JSON.stringify({ confirm }),
    }),

  /** 连接器用量快照（24h统计 + 最近事件） */
  getConnectorUsage: (id: string) =>
    apiFetch<{
      connectorId: string
      totalCalls24h: number
      successRate24h: number
      avgLatencyMs24h: number
      lastTestResult?: { success: boolean; latencyMs: number; timestamp: string; error?: string }
      lastError?: { timestamp: string; message: string }
      lastSuccessAt?: string
      recentEvents: Array<{ id: string; action: string; status: string; timestamp: string; detail: string; latencyMs?: number }>
    }>(`/api/connectors/${id}/usage`),

  /** 连接器发布前自检（逐项校验凭证/网络/模板/回执/权限） */
  selfCheckConnector: (id: string) =>
    apiFetch<{
      checks: Array<{ label: string; key: string; status: string; detail?: string }>
    }>(`/api/connectors/${id}/test`, {
      method: "POST",
      body: JSON.stringify({ confirm: true, input: { mode: "self-check" } }),
    }),

  /** 连接器执行回执列表（ActionReceipt） */
  getConnectorReceipts: (id: string, limit = 10) =>
    apiFetch<{
      receipts: Array<{
        receiptId: string
        receiptHash?: string
        taskId: string
        workflowRunId: string
        connectorId: string
        idempotencyKey: string
        outcome: 'success' | 'failure'
        executedAt: string
        response?: Record<string, unknown>
        errorCode?: string
        failureReason?: string
        retryable: boolean
        durationMs?: number
        compensationStrategy?: string
        version: string
        createdAt: string
      }>
    }>(`/api/connectors/${id}/receipts?limit=${limit}`),

  /** 获取连接器当前活跃租约 */
  getConnectorLease: (id: string) =>
    apiFetch<{
      lease: {
        leaseId: string
        connectorId: string
        workspaceId: string
        taskId?: string
        runtimeId: string
        grantedAt: string
        expiresAt: string
        scope: string[]
        maxRiskLevel: string
        status: string
        version: string
      } | null
    }>(`/api/connectors/${id}/leases`),

  /** 获取连接器租约历史 */
  getConnectorLeaseHistory: (id: string, limit = 10) =>
    apiFetch<{
      leases: Array<{
        leaseId: string
        connectorId: string
        workspaceId: string
        taskId?: string
        runtimeId: string
        grantedAt: string
        expiresAt: string
        scope: string[]
        maxRiskLevel: string
        status: string
        version: string
      }>
    }>(`/api/connectors/${id}/leases?history=true&limit=${limit}`),

  /** 申请连接器租约 */
  acquireConnectorLease: (
    id: string,
    params: {
      taskId?: string
      scope?: string[]
      maxRiskLevel?: string
      ttlMinutes?: number
      confirm?: boolean
    },
  ) =>
    apiFetch<{
      lease: {
        leaseId: string
        connectorId: string
        workspaceId: string
        taskId?: string
        runtimeId: string
        grantedAt: string
        expiresAt: string
        scope: string[]
        maxRiskLevel: string
        status: string
        version: string
      }
    }>(`/api/connectors/${id}/leases`, {
      method: "POST",
      body: JSON.stringify(params),
    }),

  /** 吊销连接器租约（需 confirm=true） */
  revokeConnectorLease: (id: string, leaseId?: string) =>
    apiFetch<{
      revokedCount?: number
      lease?: unknown
      message: string
    }>(
      `/api/connectors/${id}/leases?confirm=true${leaseId ? `&leaseId=${leaseId}` : ""}`,
      { method: "DELETE" },
    ),

  // ---- 外贸：询盘 / 情报 / 报价 ----
  getInquiries: () =>
    apiFetch<{ inquiries: unknown[] }>("/api/inquiries"),

  getIntelligence: () =>
    apiFetch<{ intelligence: unknown[] }>("/api/intelligence"),

  getQuotations: () =>
    apiFetch<{ quotations: unknown[] }>("/api/quotations"),

  // ---- 审计日志 ----
  getAuditLogs: (
    limitOrParams?:
      | number
      | {
          page?: number
          limit?: number
          actor?: string
          action?: string
          status?: string
          targetType?: string
          riskLevel?: string
          query?: string
          /** AGENTS.md §3.5 四层日志链顶层关联约定：按工作流运行 ID 关联查询 */
          workflowRunId?: string
        },
  ) => {
    let queryStr = ""
    if (typeof limitOrParams === "number") {
      queryStr = `?limit=${limitOrParams}`
    } else if (limitOrParams) {
      const urlParams = new URLSearchParams()
      Object.entries(limitOrParams).forEach(([k, v]) => {
        if (v !== undefined && v !== null) {
          urlParams.set(k, String(v))
        }
      })
      queryStr = `?${urlParams.toString()}`
    }
    return apiFetch<{ logs: unknown[]; total?: number; page?: number; limit?: number }>(
      `/api/audit${queryStr}`,
    )
  },

  // ---- 知识证据中心（KB-2 / Knowledge Evidence Plane）----
  getKnowledgeAssets: () =>
    apiFetch<{ assets: KnowledgeAssetView[] }>("/api/knowledge/assets"),

  /** 检索工作台实时查询（P2：ACL 过滤 → 混合检索 → 证据回执）。 */
  runKnowledgeQuery: (params: { query: string; retrievalMode?: "hybrid" | "graph" | "multimodal"; minCitations?: number }) =>
    apiFetch<KnowledgeAnswerView>("/api/knowledge/query", {
      method: "POST",
      body: JSON.stringify({
        query: params.query,
        retrievalMode: params.retrievalMode ?? "hybrid",
        purpose: "answer",
        minCitations: params.minCitations ?? 1,
      }),
    }),

  getKnowledgeQueries: () =>
    apiFetch<{ queries: KnowledgeQueryView[] }>("/api/knowledge/queries"),

  getKnowledgeReceipt: (id: string) =>
    apiFetch<{ receipt: KnowledgeReceiptView }>(`/api/knowledge/evidence/${id}`),

  getKnowledgeReceipts: () =>
    apiFetch<{ receipts: KnowledgeReceiptView[] }>("/api/knowledge/receipts"),

  getKnowledgeBrand: () =>
    apiFetch<{ assets: BrandAssetView[] }>("/api/knowledge/brand"),

  getKnowledgeEvaluationReports: () =>
    apiFetch<{ reports: EvaluationReportView[] }>("/api/knowledge/evaluation"),

  getKnowledgeIndexSnapshots: () =>
    apiFetch<{ snapshots: IndexSnapshotView[] }>("/api/knowledge/index-snapshots"),

  /** 统计看板聚合（P3 图表化）。 */
  getKnowledgeStats: () => apiFetch<KnowledgeStatsView>("/api/knowledge/stats"),

  /** 知识图谱数据（P3 视觉化）。 */
  getKnowledgeGraph: () =>
    apiFetch<{ nodes: KnowledgeGraphNode[]; edges: KnowledgeGraphEdge[] }>("/api/knowledge/graph"),

  /** 知识域列表（P4 知识本体；首访懒播种默认域）。 */
  getKnowledgeDomains: () =>
    apiFetch<{ domains: KnowledgeDomainView[] }>("/api/knowledge/domains"),

  listKnowledgeAssets: (params?: { query?: string; status?: string; kind?: string; limit?: number; offset?: number }) => {
    const search = new URLSearchParams()
    if (params?.query) search.set("query", params.query)
    if (params?.status) search.set("status", params.status)
    if (params?.kind) search.set("kind", params.kind)
    if (typeof params?.limit === "number") search.set("limit", String(params.limit))
    if (typeof params?.offset === "number") search.set("offset", String(params.offset))
    const qs = search.toString()
    return apiFetch<{
      assets: Array<Record<string, unknown>>
      total: number
      limit: number
      offset: number
    }>(`/api/knowledge/assets${qs ? `?${qs}` : ""}`)
  },

  getKnowledgeAsset: (id: string) =>
    apiFetch<{ asset: Record<string, unknown> }>(`/api/knowledge/assets/${id}`),

  updateKnowledgeAsset: (id: string, patch: Record<string, unknown>) =>
    apiFetch<{ asset: Record<string, unknown>; auditTraceId: string }>(
      `/api/knowledge/assets/${id}`,
      { method: "PATCH", body: JSON.stringify(patch) },
    ),

  deleteKnowledgeAsset: (id: string) =>
    apiFetch<{ asset: Record<string, unknown>; auditTraceId: string }>(
      `/api/knowledge/assets/${id}`,
      { method: "DELETE" },
    ),

  /** 重新解析资产（重分块；此后需重新构建索引快照）。 */
  parseKnowledgeAsset: (id: string) =>
    apiFetch<{ assetId: string; assetVersionId: string; status: string }>(`/api/knowledge/assets/${id}/parse`, {
      method: "POST",
    }),

  /** 构建候选索引快照（含向量写入；promote 仍走评估+审批门禁）。 */
  indexKnowledgeAsset: (id: string) =>
    apiFetch<{ indexSnapshotId: string; status: string; embeddingModelVersion: string }>(`/api/knowledge/assets/${id}/index`, {
      method: "POST",
    }),

  createKnowledgeAsset: (data: Record<string, unknown>) =>
    apiFetch<{ assetId: string; assetVersionId: string; status: string }>("/api/knowledge/assets", {
      method: "POST",
      body: JSON.stringify(data),
    }),

  /**
   * 上传知识资产（multipart/form-data）。
   * - 文本文件 → content 抽文本后入库。
   * - 图像/视频/音频 → 本地落盘，content 为占位 + metadata.storageKey/filename/size/mimeType。
   * - 业务 metadata（图像用途/版权/视频时长/品牌 owner 等）作为 JSON 字符串传入。
   */
  uploadKnowledgeAsset: (params: {
    file: File
    kind: string
    title?: string
    businessDomain?: string
    sensitivity?: string
    principals?: string[]
    metadata?: Record<string, unknown>
  }) => {
    const form = new FormData()
    form.append("file", params.file)
    form.append("kind", params.kind)
    if (params.title) form.append("title", params.title)
    if (params.businessDomain) form.append("businessDomain", params.businessDomain)
    if (params.sensitivity) form.append("sensitivity", params.sensitivity)
    if (params.principals && params.principals.length > 0) {
      form.append("principals", params.principals.join(","))
    }
    if (params.metadata) form.append("metadata", JSON.stringify(params.metadata))
    return apiFetch<{
      assetId: string
      assetVersionId: string
      status: string
      sourceRef: string | null
    }>("/api/knowledge/assets", { method: "POST", body: form })
  },

  createKnowledgeConnector: (data: Record<string, unknown>) =>
    apiFetch<{ binding: Record<string, unknown> }>("/api/knowledge/connectors", {
      method: "POST",
      body: JSON.stringify(data),
    }),

  syncKnowledgeConnector: (connectorId: string, data: Record<string, unknown>) =>
    apiFetch<{ assetVersionIds: string[]; eventIds: string[]; receiptIds: string[]; failureReason: string | null }>(
      `/api/knowledge/connectors/${connectorId}/sync`,
      {
        method: "POST",
        body: JSON.stringify(data),
      },
    ),

  // ---- 工具注册表 ----
  getTools: () =>
    apiFetch<{ tools: unknown[] }>("/api/tools"),

  grantTool: (data: Record<string, unknown>) =>
    apiFetch<{ grant: unknown }>("/api/tools/grant", {
      method: "POST",
      body: JSON.stringify(data),
    }),

  // ---- Hermes 今日建议 ----
  getHermesSuggestions: () =>
    apiFetch<HermesSuggestionsResult>("/api/hermes/suggestions"),

  // ---- Harness Spec 生成（P6 Spec-First）----
  generateHarnessSpec: (data: {
    businessIntent: string
    industry: string
    agentRole: string
  }) =>
    apiFetch<{
      spec: Record<string, unknown>
      markdown: string
      provider: string
      model: string
    }>("/api/harness/generate-spec", {
      method: "POST",
      body: JSON.stringify(data),
    }),

  // ---- 最近记录（以 AuditLog 为真相源） ----
  // v0.2 — 新增可选 searchTerm 参数；默认不传时行为与 v0.1 完全一致
  getRecent: (type = "all", searchTerm?: string) => {
    const params = new URLSearchParams({ type })
    if (searchTerm) {
      params.set("q", searchTerm)
    }
    return apiFetch<{ records: RecentRecordItem[] }>(
      `/api/recent?${params.toString()}`,
    )
  },

  // ---- AGENTS.md 规则文档 ----
  getAgentsMd: () =>
    apiFetch<{ content: string }>("/api/agents-md"),

  // ---- 深度研究报告（SEARCH-P2-#102） ----
  /** 保存/收藏一份深度研究报告到资料库 */
  saveReport: (body: {
    bodyJson: string
    title?: string
    taskId?: string
    messageId?: string
  }) =>
    apiFetch<{
      id: string
      title: string
      sourceCount: number
      insightCount: number
      createdAt: string
    }>("/api/search/reports", {
      method: "POST",
      body: JSON.stringify(body),
    }),

  /** 列出资料库中的深度研究报告 */
  listReports: (opts?: {
    ownerOnly?: boolean
    q?: string
    take?: number
    skip?: number
  }) => {
    const params = new URLSearchParams()
    if (opts?.ownerOnly === false) params.set("ownerOnly", "false")
    if (opts?.q) params.set("q", opts.q)
    if (opts?.take) params.set("take", String(opts.take))
    if (opts?.skip) params.set("skip", String(opts.skip))
    const qs = params.toString()
    return apiFetch<{
      reports: Array<{
        id: string
        title: string
        sourceUrls: string[]
        taskId: string | null
        createdAt: string
        updatedAt: string
      }>
      total: number
      take: number
      skip: number
    }>(`/api/search/reports${qs ? `?${qs}` : ""}`)
  },

  /** 按 id 查单条报告详情（含 bodyJson parsed） */
  getReport: (id: string) =>
    apiFetch<{
      id: string
      title: string
      body: unknown
      sourceUrls: string[]
      taskId: string | null
      messageId: string | null
      createdAt: string
      updatedAt: string
    }>(`/api/search/reports/${encodeURIComponent(id)}`),

  /** 删除一份深度研究报告 */
  deleteReport: (id: string) =>
    apiFetch<{ id: string; deleted: boolean }>(
      `/api/search/reports/${encodeURIComponent(id)}`,
      { method: "DELETE" },
    ),

  // ---- Phase 4: 交付卡片与回滚闭环 ----
  /** 获取 WorkflowRun 状态（含 plan/deliveryRecord/rollback/证据） */
  getWorkflowRunStatus: (workflowRunId: string) =>
    apiFetch<WorkflowRunStatusResponse>(
      `/api/workflow-runs/${encodeURIComponent(workflowRunId)}/status`,
    ),

  /** 取消工作流（调 Hermes API，禁止前端直连执行层） */
  cancelWorkflowRun: (workflowRunId: string, reason: string, confirm = false) =>
    apiFetch<{ success: true }>(
      `/api/workflow-runs/${encodeURIComponent(workflowRunId)}/cancel`,
      { method: "POST", body: JSON.stringify({ reason, confirm }) },
    ),

  /** 请求交付回滚（调 Hermes API，后端 gate 决定是否执行） */
  requestDeliveryRollback: (
    workflowRunId: string,
    reason: string,
    confirm = false,
    execute = false,
  ) =>
    apiFetch<{ success: true; data: RollbackRecordView }>(
      `/api/workflow-runs/${encodeURIComponent(workflowRunId)}/rollback`,
      { method: "POST", body: JSON.stringify({ reason, confirm, execute }) },
    ),
}

/** 最近记录统合类型（与 /api/recent 返回一致） */
export interface RecentRecordItem {
  id: string
  type: "conversation" | "task" | "project" | "file" | "upgrade" | "workflow" | "connector" | "approval" | "system"
  title: string
  timestamp: string
  href: string
  /** AuditLog 原始 action，如 "task.dispatch"、"conversation.create" */
  action: string
  /** 审计记录 ID（同时作为 traceId） */
  traceId: string
  /** 关联的工作流运行 ID，跨系统追踪 */
  workflowRunId?: string
  /** 目标实体类型 */
  targetType: string
  /** 目标实体 ID */
  targetId: string
  /** 审计状态 */
  status?: string
  /** 关联的项目空间 ID */
  projectId?: string | null
  /** 扩展元数据 */
  meta?: Record<string, unknown>
}

// ---- Phase 4: 交付卡片类型定义 ----

/** 回滚证据条目 */
export interface RollbackEvidence {
  type: "receipt" | "artifact" | "audit-log" | "step"
  id: string
  description: string
}

/** 回滚契约（卡片展示与操作判定依据） */
export interface RollbackContractView {
  available: boolean
  method: "harness-snapshot" | "delivery-manual" | "none"
  status: "unavailable" | "available" | "requested" | "pending_approval" | "in-progress" | "completed" | "failed"
  rollbackPlan: string | null
  reason: string | null
  rollbackRecordId: string | null
  checkpointId: string | null
  evidence: RollbackEvidence[]
}

/** 回滚记录视图 */
export interface RollbackRecordView {
  rollbackId: string
  workflowRunId: string
  taskId: string | null
  planId: string | null
  deliveryRecordId: string | null
  rollbackType: "harness-snapshot" | "delivery-manual" | "none"
  status: "unavailable" | "available" | "requested" | "pending_approval" | "in-progress" | "completed" | "failed"
  rollbackPlan: string | null
  reason: string | null
  requestedBy: string
  requestedAt: string
  checkpointId: string | null
  executedAt: string | null
  completedAt: string | null
  errorMessage: string | null
  evidence: RollbackEvidence[]
  traceId: string | null
}

/** 交付记录视图（来自 GET /api/workflow-runs/[id]/status） */
export interface DeliveryRecordView {
  recordId: string
  status: "completed" | "partial" | "failed" | "waiting_approval"
  summary: {
    title: string
    goal: string
    finalStatus: string
    taskId: string | null
    workflowRunId: string
    traceId: string | null
    planId: string | null
    criteriaResults: Array<{
      criterionId: string
      description: string
      verificationMethod: string
      required: boolean
      status: "passed" | "failed" | "pending" | "skipped"
      evidenceRefs: Array<{ type: string; id: string }>
      failureReason?: string
      verifiedAt?: string
    }>
    receiptIntegrity: boolean
    receiptCount: number
    approvalStatus: string | null
    rollbackPlan: string | null
    evaluatedAt: string
    evaluatedBy: string
  }
  receiptIntegrity: boolean
  receiptCompleteness: boolean
  approvalStatus: string | null
  traceId: string | null
  evaluatedAt: string
}

/** GET /api/workflow-runs/[id]/status 响应（Phase 4 卡片数据源） */
export interface WorkflowRunStatusResponse {
  status: string
  policySnapshotVersion: string
  auditTraceId: string | null
  leaseStatus: string
  runtimeHealth: string
  currentNodeId: string | null
  progress: number
  checkpointId: string | null
  taskProjectId: string | null
  plan: {
    planId: string
    version: number
    status: string
    goal: string
    scope: string
    steps: Array<{ id: string; label: string; actionType: string; hasExternalSideEffect: boolean }>
    acceptanceCriteria: string[]
    risks: Array<{ description: string; severity: string }>
    rollbackPlan: string
    approvalCheckpointId: string | null
  } | null
  approvalStatus: string | null
  riskLevel: string | null
  automationLevel: string | null
  deliveryRecord: DeliveryRecordView | null
  rollback: RollbackContractView
  eventStreamStatus: string
  steps: Array<{ nodeId: string; nodeType: string; status: string; outputData: unknown; errorMessage: string | null }>
  errorMessage: string | null
  completedAt: string | null
  auditLogs: Array<{
    auditId: string
    actor: string
    action: string
    targetType: string
    targetId: string
    detail: string | null
    riskLevel: string | null
    automationLevel: string | null
    status: string
    triggeredBy: string
    timestamp: string
    contextSnapshot: unknown
  }>
  actionReceipts: Array<{
    receiptId: string
    receiptHash: string
    taskId: string | null
    connectorId: string | null
    outcome: string
    executedAt: string
    errorCode: string | null
    failureReason: string | null
    retryable: boolean | null
    durationMs: number | null
    version: string | null
  }>
  executionSummaries: Array<{
    summaryId: string
    taskId: string | null
    finalStatus: string
    eventCount: number
    createdAt: string
  }>
  memories: Array<{
    id: string
    type: string
    summary: string
    source: string
    createdAt: string
  }>
}

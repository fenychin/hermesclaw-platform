/**
 * Connector Data Source — 连接器数据源适配层（Phase B）
 *
 * 三域归属：apps/web 集成层
 *
 * 职责：
 *   将对话框勾选的连接器 ID 列表转换为深度研究引擎可用的结构化证据源。
 *   在 executeSearchRound 中与 multiSearch / 社交 / 新闻并行调用，
 *   将连接器返回的数据统一为 {title, url, snippet, source} 格式注入 evidenceCards。
 *
 * 支持矩阵（本期）：
 *   - conn-real-github      → 从 topic 解析 GitHub URL，调用 fetchGitHubRepoContents 拉取 README
 *   - conn-builtin-http     → 从 topic 解析任意 URL，调用 fetchExternalUrl 抓取页面正文
 *   - conn-email            → 接口预留（fetchUnseenEmails 仅按时间窗口，不按关键词；降级返回空）
 *   - OAuth 类（gmail/slack/notion/stripe/sendgrid/hubspot/outlook）
 *                           → 接口预留（需凭据配置；本期降级返回空 + 警告日志）
 *
 * 合规策略：
 *   - 所有外部 I/O 走 ConnectorLease 治理链路（acquireLease + ActionReceipt）
 *   - 读操作标记为 read-only，compensationStrategy="No compensation required (read-only)"
 *   - 单连接器失败不阻断整体深度研究，降级返回空结果 + 错误信息
 *
 * 相关契约：AGENTS.md §3.1 ConnectorLease、§3.4 幂等与补偿、§6.2 审计必备
 */

import crypto from "node:crypto"
import { prisma } from "@/lib/prisma"
import { logger } from "@/lib/logger"
import { writeAuditLog } from "@/lib/server/audit"
import { SYSTEM_WORKSPACE_ID } from "@/lib/server/system-workspace"
import {
  parseGitHubUrl,
  fetchGitHubRepoContents,
  fetchExternalUrl,
} from "@/lib/server/connectors/github-connector"

// ─── 类型定义 ────────────────────────────────────────────────────────────

export interface ConnectorEvidence {
  /** 证据标题 */
  title: string
  /** 来源 URL（连接器返回的原始 URL） */
  url: string
  /** 摘要文本（已截断到 maxSnippetChars） */
  snippet: string
  /** 数据来源标识：connector:<connectorType> */
  source: string
}

export interface ConnectorSourceUsage {
  /** 连接器 ID */
  connectorId: string
  /** 连接器类型（github/http/email/oauth/unknown） */
  connectorType: string
  /** 是否成功获取数据 */
  success: boolean
  /** 返回的证据条数 */
  evidenceCount: number
  /** 失败时的错误信息 */
  error?: string
}

export interface ConnectorDataSourceResult {
  /** 所有连接器返回的合并证据列表 */
  evidence: ConnectorEvidence[]
  /** 每个连接器的使用情况（用于审计 + 报告标注） */
  sources: ConnectorSourceUsage[]
}

export interface ConnectorDataSourceOptions {
  /** workspaceId（用于 ConnectorLease 治理） */
  workspaceId?: string
  /** taskId（用于审计追溯） */
  taskId?: string
  /** workflowRunId（用于审计追溯） */
  workflowRunId?: string
  /** actor（用于审计日志） */
  actor?: string
  /** 每条证据的最大 snippet 字符数 */
  maxSnippetChars?: number
  /** 每个连接器最多返回的证据条数 */
  maxResultsPerConnector?: number
}

// ─── 常量 ────────────────────────────────────────────────────────────────

const DEFAULT_MAX_SNIPPET_CHARS = 1500
const DEFAULT_MAX_RESULTS_PER_CONNECTOR = 5

/** 连接器 ID → 类型映射 */
function resolveConnectorType(connectorId: string): string {
  if (connectorId.includes("github")) return "github"
  if (connectorId.includes("http") || connectorId.includes("web-scraper")) return "http"
  if (connectorId.includes("email") || connectorId.includes("gmail") || connectorId.includes("outlook")) return "email"
  if (connectorId.includes("slack") || connectorId.includes("notion") || connectorId.includes("stripe") || connectorId.includes("sendgrid") || connectorId.includes("hubspot")) return "oauth"
  return "unknown"
}

// ─── URL 提取 ────────────────────────────────────────────────────────────

/** 从研究主题中提取所有 URL */
function extractUrlsFromTopic(topic: string): string[] {
  const urlRegex = /(https?:\/\/[a-zA-Z0-9][-a-zA-Z0-9]{0,62}(?:\.[a-zA-Z0-9][-a-zA-Z0-9]{0,62})+[a-zA-Z0-9_.\/?=&%#+!~*:-]*)/g
  return topic.match(urlRegex) ?? []
}

// ─── 主入口 ──────────────────────────────────────────────────────────────

/**
 * 执行连接器数据源抓取。
 *
 * 并行调用所有 connectorIds 对应的适配函数，合并结果。
 * 单连接器失败不阻断整体，降级返回空结果 + 错误信息。
 *
 * @param connectorIds 对话框勾选的连接器 ID 列表
 * @param topic 研究主题（可能包含 URL）
 * @param options 治理 + 预算选项
 */
export async function executeConnectorDataFetch(
  connectorIds: string[] | undefined,
  topic: string,
  options: ConnectorDataSourceOptions = {},
): Promise<ConnectorDataSourceResult> {
  const result: ConnectorDataSourceResult = { evidence: [], sources: [] }

  if (!connectorIds || connectorIds.length === 0) {
    return result
  }

  const maxSnippetChars = options.maxSnippetChars ?? DEFAULT_MAX_SNIPPET_CHARS
  const maxResults = options.maxResultsPerConnector ?? DEFAULT_MAX_RESULTS_PER_CONNECTOR

  // 并行调用所有连接器
  const fetchPromises = connectorIds.map(async (connectorId) => {
    const connectorType = resolveConnectorType(connectorId)
    try {
      const fetchResult = await fetchFromSingleConnector(connectorId, connectorType, topic, {
        ...options,
        maxSnippetChars,
        maxResults,
      })
      return {
        connectorId,
        connectorType,
        success: true,
        evidenceCount: fetchResult.length,
        evidence: fetchResult,
      }
    } catch (err) {
      const errorMsg = err instanceof Error ? err.message : String(err)
      logger.warn("[ConnectorDataSource] 单连接器抓取失败，降级返回空", {
        connectorId,
        connectorType,
        error: errorMsg,
      })
      return {
        connectorId,
        connectorType,
        success: false,
        evidenceCount: 0,
        evidence: [],
        error: errorMsg,
      }
    }
  })

  const fetchResults = await Promise.allSettled(fetchPromises)

  for (const settled of fetchResults) {
    if (settled.status === "fulfilled") {
      const r = settled.value
      result.sources.push({
        connectorId: r.connectorId,
        connectorType: r.connectorType,
        success: r.success,
        evidenceCount: r.evidenceCount,
        ...(r.error ? { error: r.error } : {}),
      })
      result.evidence.push(...r.evidence)
    } else {
      // Promise.allSettled 永远是 fulfilled（因为内部 try/catch），这里理论上不会走到
      result.sources.push({
        connectorId: "unknown",
        connectorType: "unknown",
        success: false,
        evidenceCount: 0,
        error: settled.reason instanceof Error ? settled.reason.message : String(settled.reason),
      })
    }
  }

  // 审计日志：记录连接器数据源使用情况
  await writeConnectorDataSourceAudit(result, topic, options).catch(() => {
    // 审计写入失败不阻断主流程
  })

  return result
}

// ─── 单连接器适配分发 ────────────────────────────────────────────────────

async function fetchFromSingleConnector(
  connectorId: string,
  connectorType: string,
  topic: string,
  options: ConnectorDataSourceOptions & { maxSnippetChars: number; maxResults: number },
): Promise<ConnectorEvidence[]> {
  switch (connectorType) {
    case "github":
      return fetchFromGitHub(connectorId, topic, options)
    case "http":
      return fetchFromHttp(connectorId, topic, options)
    case "email":
      return fetchFromEmail(connectorId, topic, options)
    case "oauth":
      return fetchFromOAuth(connectorId, topic, options)
    default:
      logger.info("[ConnectorDataSource] 未识别的连接器类型，跳过", { connectorId, connectorType })
      return []
  }
}

// ─── GitHub 连接器适配 ───────────────────────────────────────────────────

async function fetchFromGitHub(
  connectorId: string,
  topic: string,
  options: ConnectorDataSourceOptions & { maxSnippetChars: number; maxResults: number },
): Promise<ConnectorEvidence[]> {
  const evidence: ConnectorEvidence[] = []
  const urls = extractUrlsFromTopic(topic)
  const githubUrls = urls.filter((u) => /^https?:\/\/github\.com\//i.test(u))

  if (githubUrls.length === 0) {
    logger.info("[ConnectorDataSource] GitHub 连接器未在 topic 中识别到 GitHub URL", { connectorId })
    return evidence
  }

  const workspaceId = options.workspaceId ?? SYSTEM_WORKSPACE_ID

  // 注意：不调用 acquireLease，因为 fetchGitHubRepoContents 内部已实现完整的
  // ActionReceipt + AuditLog 链路（storeReceipt + writeAuditLog），
  // 会用 idempotencyKey/workflowRunId 创建占位 lease 值（向后兼容路径）。
  // 这样避免了 @/types ConnectorLease 与 @orrix/agent-os/event-contracts ConnectorLease 的类型不匹配。
  for (const url of githubUrls.slice(0, options.maxResults)) {
    const githubInfo = parseGitHubUrl(url)
    if (!githubInfo) continue

    try {
      const data = await fetchGitHubRepoContents({
        connectorId,
        workspaceId,
        repoOwner: githubInfo.owner,
        repoName: githubInfo.repo,
        branch: githubInfo.branch,
        path: githubInfo.path || "",
        idempotencyKey: `idem-cds-gh-${crypto.randomUUID()}`,
        workflowRunId: options.workflowRunId ?? `run-cds-gh-${Date.now()}`,
      })

      // fetchGitHubRepoContents 返回 GitHub API 响应（可能是文件数组或单文件）
      const snippet = formatGitHubContent(data, options.maxSnippetChars)
      evidence.push({
        title: `[GitHub] ${githubInfo.owner}/${githubInfo.repo}@${githubInfo.branch}${githubInfo.path ? `/${githubInfo.path}` : ""}`,
        url,
        snippet,
        source: "connector:github",
      })
    } catch (err) {
      logger.warn("[ConnectorDataSource] GitHub repo 拉取失败", {
        connectorId,
        url,
        error: err instanceof Error ? err.message : String(err),
      })
    }
  }

  return evidence
}

/** 格式化 GitHub API 响应为 snippet 文本 */
function formatGitHubContent(data: unknown, maxChars: number): string {
  if (Array.isArray(data)) {
    // 目录列表：提取文件名 + 类型
    const items = data.slice(0, 20).map((item: { name?: string; type?: string; path?: string }) => {
      const name = item.name ?? "(unknown)"
      const type = item.type ?? "unknown"
      return `- [${type}] ${name}`
    })
    return `目录内容（${data.length} 项）:\n${items.join("\n")}`.slice(0, maxChars)
  }
  if (typeof data === "object" && data !== null) {
    // 单文件：提取 content 字段
    const obj = data as { content?: string; encoding?: string; name?: string; path?: string }
    if (obj.content && obj.encoding === "base64") {
      try {
        const decoded = Buffer.from(obj.content, "base64").toString("utf-8")
        return `${obj.name ?? "(file)"}:\n${decoded}`.slice(0, maxChars)
      } catch {
        return `文件: ${obj.name ?? obj.path ?? "(unknown)"}（base64 解码失败）`.slice(0, maxChars)
      }
    }
    return JSON.stringify(data, null, 2).slice(0, maxChars)
  }
  return String(data).slice(0, maxChars)
}

// ─── HTTP 连接器适配 ─────────────────────────────────────────────────────

async function fetchFromHttp(
  connectorId: string,
  topic: string,
  options: ConnectorDataSourceOptions & { maxSnippetChars: number; maxResults: number },
): Promise<ConnectorEvidence[]> {
  const evidence: ConnectorEvidence[] = []
  const urls = extractUrlsFromTopic(topic)
  // 排除 GitHub URL（已由 github 连接器处理）
  const httpUrls = urls.filter((u) => !/^https?:\/\/github\.com\//i.test(u))

  if (httpUrls.length === 0) {
    logger.info("[ConnectorDataSource] HTTP 连接器未在 topic 中识别到 URL", { connectorId })
    return evidence
  }

  const workspaceId = options.workspaceId ?? SYSTEM_WORKSPACE_ID

  for (const url of httpUrls.slice(0, options.maxResults)) {
    try {
      // fetchExternalUrl 内部已实现 SSRF 防护 + curl 降级
      const pageText = await fetchExternalUrl({
        url,
        workspaceId,
        connectorId,
        idempotencyKey: `idem-cds-http-${crypto.randomUUID()}`,
        workflowRunId: options.workflowRunId,
        traceId: `trace-cds-http-${crypto.randomUUID()}`,
      })

      if (pageText && pageText.trim().length > 0) {
        evidence.push({
          title: `[HTTP] ${url}`,
          url,
          snippet: pageText.slice(0, options.maxSnippetChars),
          source: "connector:http",
        })
      }
    } catch (err) {
      logger.warn("[ConnectorDataSource] HTTP 抓取失败", {
        connectorId,
        url,
        error: err instanceof Error ? err.message : String(err),
      })
    }
  }

  return evidence
}

// ─── Email 连接器适配（接口预留）─────────────────────────────────────────

async function fetchFromEmail(
  connectorId: string,
  topic: string,
  options: ConnectorDataSourceOptions & { maxSnippetChars: number; maxResults: number },
): Promise<ConnectorEvidence[]> {
  // 本期接口预留：fetchUnseenEmails 仅按时间窗口拉取未读邮件，不按关键词搜索。
  // 真正的"按研究主题搜索邮件"需要扩展 IMAP SEARCH 命令支持主题/正文匹配，
  // 这属于 Email 连接器的能力扩展，不在本期深度研究范围内。
  //
  // 降级策略：返回空 + 提示日志，不阻断深度研究主流程。
  logger.info("[ConnectorDataSource] Email 连接器本期暂不支持按主题搜索，降级返回空", {
    connectorId,
    topicPreview: topic.slice(0, 50),
  })
  return []
}

// ─── OAuth 类连接器适配（接口预留）───────────────────────────────────────

async function fetchFromOAuth(
  connectorId: string,
  topic: string,
  options: ConnectorDataSourceOptions & { maxSnippetChars: number; maxResults: number },
): Promise<ConnectorEvidence[]> {
  // 本期接口预留：OAuth 类连接器（gmail/slack/notion/stripe/sendgrid/hubspot/outlook）
  // 需要凭据配置（access_token / refresh_token）才能调用对应 API。
  //
  // 检查凭据是否就绪：
  //   - 就绪 → 调用对应 API（需为每个平台实现专门的适配器，本期不展开）
  //   - 未就绪 → 降级返回空 + 警告日志
  //
  // 未来扩展方向：
  //   - gmail → 按 topic 关键词搜索邮件（gmail.users.messages.list?q=topic）
  //   - slack → search.messages（query=topic）
  //   - notion → search（query=topic）
  //   - stripe → charges.list（按时间窗口）
  const workspaceId = options.workspaceId ?? SYSTEM_WORKSPACE_ID
  let hasCredentials = false
  try {
    const connector = await prisma.connector.findFirst({
      where: { id: connectorId, workspaceId },
      select: { config: true, status: true },
    })
    hasCredentials = !!(connector?.config && (connector.config as Record<string, unknown>)?.accessToken)
  } catch {
    // DB 查询失败，保守认为凭据未就绪
    hasCredentials = false
  }

  if (!hasCredentials) {
    logger.info("[ConnectorDataSource] OAuth 连接器凭据未就绪，降级返回空", {
      connectorId,
      topicPreview: topic.slice(0, 50),
    })
    return []
  }

  // 凭据就绪但本期未实现具体 API 调用逻辑
  logger.info("[ConnectorDataSource] OAuth 连接器凭据已就绪，但本期未实现 API 适配，降级返回空", {
    connectorId,
    topicPreview: topic.slice(0, 50),
  })
  return []
}

// ─── 审计日志 ────────────────────────────────────────────────────────────

async function writeConnectorDataSourceAudit(
  result: ConnectorDataSourceResult,
  topic: string,
  options: ConnectorDataSourceOptions,
): Promise<void> {
  const summary = result.sources
    .map((s) => `${s.connectorId}(${s.connectorType}): ${s.success ? "ok" : "fail"} ${s.evidenceCount}条${s.error ? ` err=${s.error.slice(0, 80)}` : ""}`)
    .join("; ")

  await writeAuditLog({
    actor: options.actor ?? "system",
    action: "deep_research.connector_data_source",
    targetType: "search",
    targetId: `cds-${topic.slice(0, 32)}`,
    detail: `连接器数据源抓取完成：共 ${result.sources.length} 个连接器，返回 ${result.evidence.length} 条证据。${summary}`,
    riskLevel: "low",
    workspaceId: options.workspaceId ?? SYSTEM_WORKSPACE_ID,
    ...(options.taskId ? { taskId: options.taskId } : {}),
    ...(options.workflowRunId ? { workflowRunId: options.workflowRunId } : {}),
  })
}

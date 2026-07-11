/**
 * Social Connector — 社交媒体合规执行层（SEARCH-V3-#C3）
 *
 * 三域归属：apps/web 集成层（调用 Hermes 决策 + OpenClaw 执行）
 *
 * 合规策略矩阵（C3 要求）：
 * | 类别 | 默认策略 | 是否需要审批 |
 * |------|----------|-------------|
 * | 公开可索引帖子/账号 | public-index（合法搜索索引摘要） | 否，L1/L2 |
 * | 用户明确授权的官方 API | official-api（ConnectorLease + scope） | 取决于 scope/risk |
 * | 已登录/私密内容 | 不自动抓取；进入认证/人工交接 | 是，L3 |
 * | CAPTCHA/登录墙/付费墙 | 不绕过；展示原因并允许人工交接 | 是，L3 |
 * | 不支持的平台 | 返回"不可验证" | 否 |
 *
 * 关键约束：
 * - Hermes 只选择能力类型（social-public-index / social-official-api / browser-public-page / captcha-handoff）
 * - 平台域名到 capability 的映射由 social-intent-mapper.ts 配置化
 * - 不在聊天组件中写平台 if/else
 * - 每个平台记录 accessMode：public-page | indexed-snippet | official-api | human-handoff | unavailable
 * - 不暴露敏感认证资料
 */

import { createSocialIntentMapper, buildSiteQuery, type SocialIntentResult, type SocialIntentMapper } from "@hermesclaw/hermes-kernel"
import { multiSearch, type MultiSearchResult } from "./multi-search-engine"
import { logger } from "@/lib/logger"
import { writeAuditLog } from "@/lib/server/audit"

// ─── 类型定义 ─────────────────────────────────────────────────────────

export interface SocialConnectorInput {
  /** 用户输入的 URL 或查询文本 */
  input: string
  /** workspace ID */
  workspaceId: string
  /** workflowRunId（用于审计关联） */
  workflowRunId?: string
  /** traceId（用于审计关联） */
  traceId?: string
  /** taskId（用于审计关联） */
  taskId?: string
  /** 用户原始查询（用于 site: 查询构建，当 input 是 URL 时） */
  userQuery?: string
}

export interface SocialConnectorResult {
  /** 是否识别为社交平台 */
  isSocial: boolean
  /** 识别到的平台 */
  platformId?: string
  /** 能力类型 */
  capability?: string
  /** 访问模式 */
  accessMode?: string
  /** 是否需要审批 */
  requiresApproval: boolean
  /** 风险等级 */
  riskLevel: string
  /** 执行结果状态 */
  status: "success" | "handoff-required" | "unsupported" | "error"
  /** 格式化的文本结果（注入到 chat） */
  formattedText: string
  /** 来源 URL 列表 */
  sourceUrls: string[]
  /** 来源类型（indexed-snippet / page-content / official-api / human-captured） */
  sourceKind?: string
  /** 失败原因（status=error/handoff-required 时） */
  failureReason?: string
  /** 审计上下文 */
  auditContext?: Record<string, unknown>
}

// ─── 常量 ─────────────────────────────────────────────────────────────

/** site: 查询最大结果数 */
const MAX_SITE_QUERY_RESULTS = 5

/** 搜索结果 snippet 最大字符数 */
const MAX_SNIPPET_CHARS = 300

// ─── Social Connector ─────────────────────────────────────────────────

export interface SocialConnector {
  /** 处理社交平台 URL 或查询 */
  process(input: SocialConnectorInput): Promise<SocialConnectorResult>
  /** 获取映射表（供 UI 展示） */
  listMappings(): ReturnType<SocialIntentMapper["listMappings"]>
}

export function createSocialConnector(mapper?: SocialIntentMapper): SocialConnector {
  const intentMapper = mapper ?? createSocialIntentMapper()

  return {
    async process(input: SocialConnectorInput): Promise<SocialConnectorResult> {
      const { input: rawInput, workspaceId, workflowRunId, traceId, taskId, userQuery } = input

      // 1. 识别是否为社交平台 URL
      let socialIntent: SocialIntentResult
      const isUrl = /^https?:\/\//i.test(rawInput)
      if (isUrl) {
        socialIntent = intentMapper.identify(rawInput)
      } else {
        socialIntent = intentMapper.identifyFromQuery(rawInput)
      }

      // 非社交平台：返回 isSocial=false
      if (!socialIntent.isSocial) {
        return {
          isSocial: false,
          requiresApproval: false,
          riskLevel: "L1_low",
          status: "success",
          formattedText: "",
          sourceUrls: [],
        }
      }

      // 2. 根据能力类型路由执行
      const auditBase = {
        workspaceId,
        workflowRunId,
        traceId,
        taskId,
        platformId: socialIntent.platformId,
        capability: socialIntent.capability,
        accessMode: socialIntent.accessMode,
      }

      try {
        switch (socialIntent.capability) {
          case "public-index":
            return await executePublicIndex(rawInput, socialIntent, userQuery, auditBase)

          case "browser-public-page":
            // browser-public-page 委托给 executeSearchTask（BrowserRuntime L0→L1）
            // 这里只返回路由信息，实际执行由调用方（chat-search-bridge）处理
            return {
              isSocial: true,
              platformId: socialIntent.platformId,
              capability: socialIntent.capability,
              accessMode: socialIntent.accessMode,
              requiresApproval: socialIntent.requiresApproval,
              riskLevel: socialIntent.riskLevel,
              status: "success",
              formattedText: "", // 由 chat-search-bridge 走 executeSearchTask
              sourceUrls: [rawInput],
              sourceKind: "page-content",
              auditContext: { ...auditBase, delegatedTo: "executeSearchTask" },
            }

          case "captcha-handoff":
            // 需要人工交接：返回 handoff-required，由上层创建 ApprovalCheckpoint
            return {
              isSocial: true,
              platformId: socialIntent.platformId,
              capability: socialIntent.capability,
              accessMode: socialIntent.accessMode,
              requiresApproval: true,
              riskLevel: socialIntent.riskLevel,
              status: "handoff-required",
              formattedText: formatHandoffMessage(socialIntent, rawInput),
              sourceUrls: [],
              failureReason: "captcha_handoff_required",
              auditContext: { ...auditBase, handoffReason: "login_wall_or_captcha" },
            }

          case "official-api":
            // 官方 API：需要 ConnectorLease + scope 校验（未来扩展点）
            return {
              isSocial: true,
              platformId: socialIntent.platformId,
              capability: socialIntent.capability,
              accessMode: socialIntent.accessMode,
              requiresApproval: true,
              riskLevel: socialIntent.riskLevel,
              status: "handoff-required",
              formattedText: formatOfficialApiMessage(socialIntent, rawInput),
              sourceUrls: [],
              failureReason: "official_api_not_configured",
              auditContext: { ...auditBase, handoffReason: "official_api_requires_lease" },
            }

          case "unsupported":
            return {
              isSocial: true,
              platformId: socialIntent.platformId,
              capability: socialIntent.capability,
              accessMode: "unavailable",
              requiresApproval: false,
              riskLevel: "L1_low",
              status: "unsupported",
              formattedText: formatUnsupportedMessage(socialIntent, rawInput),
              sourceUrls: [],
              failureReason: "platform_unsupported",
              auditContext: { ...auditBase, reason: "platform_not_supported" },
            }

          default:
            return {
              isSocial: true,
              platformId: socialIntent.platformId,
              capability: socialIntent.capability,
              accessMode: socialIntent.accessMode,
              requiresApproval: socialIntent.requiresApproval,
              riskLevel: socialIntent.riskLevel,
              status: "error",
              formattedText: `【社交平台访问错误】：未知能力类型 ${socialIntent.capability}`,
              sourceUrls: [],
              failureReason: "unknown_capability",
              auditContext: { ...auditBase, reason: "unknown_capability" },
            }
        }
      } catch (err) {
        logger.error("[social-connector] 执行失败", {
          platformId: socialIntent.platformId,
          error: err instanceof Error ? err.message : String(err),
        })
        return {
          isSocial: true,
          platformId: socialIntent.platformId,
          capability: socialIntent.capability,
          accessMode: socialIntent.accessMode,
          requiresApproval: socialIntent.requiresApproval,
          riskLevel: socialIntent.riskLevel,
          status: "error",
          formattedText: `【社交平台访问失败】：${err instanceof Error ? err.message : String(err)}`,
          sourceUrls: [],
          failureReason: "execution_error",
          auditContext: { ...auditBase, error: err instanceof Error ? err.message : String(err) },
        }
      }
    },

    listMappings() {
      return intentMapper.listMappings()
    },
  }
}

// ─── 执行函数 ─────────────────────────────────────────────────────────

/**
 * public-index 执行：使用合法搜索索引摘要（site:domain.com 查询）。
 *
 * 关键约束：
 * - 结果标记为 sourceKind: indexed-snippet（不可声称已抓取完整帖子正文）
 * - 使用 multiSearch（6 引擎免费聚合），不直接抓取社交平台页面
 * - 不绕过认证或反爬
 */
async function executePublicIndex(
  input: string,
  socialIntent: SocialIntentResult,
  userQuery: string | undefined,
  auditBase: Record<string, unknown>,
): Promise<SocialConnectorResult> {
  const domain = socialIntent.matchedDomain ?? ""
  const query = userQuery ?? extractQueryFromUrl(input)

  // 构建 site: 查询
  const siteQuery = buildSiteQuery(query, domain)

  // 审计：搜索派发
  void writeAuditLog({
    actor: "social-connector",
    action: "social.public_index.search",
    targetType: "search",
    targetId: auditBase.taskId as string ?? `social-${socialIntent.platformId}`,
    detail: `social public-index: platform=${socialIntent.platformId} query="${siteQuery.slice(0, 100)}"`,
    riskLevel: "low",
    workspaceId: auditBase.workspaceId as string,
    workflowRunId: auditBase.workflowRunId as string | undefined,
  }).catch(() => {})

  // 执行搜索（multiSearch 6 引擎聚合，免费）
  let searchResult: MultiSearchResult
  try {
    searchResult = await multiSearch(siteQuery, 3, false)
  } catch (err) {
    logger.warn("[social-connector] public-index 搜索失败", {
      platformId: socialIntent.platformId,
      error: err instanceof Error ? err.message : String(err),
    })
    return {
      isSocial: true,
      platformId: socialIntent.platformId,
      capability: "public-index",
      accessMode: "indexed-snippet",
      requiresApproval: false,
      riskLevel: socialIntent.riskLevel,
      status: "error",
      formattedText: `【社交平台搜索失败】：${socialIntent.platformId} 的公开索引搜索暂时不可用。建议稍后重试或直接访问 ${domain} 查看。`,
      sourceUrls: [],
      failureReason: "search_engine_error",
      auditContext: { ...auditBase, error: err instanceof Error ? err.message : String(err) },
    }
  }

  // 格式化结果
  const results = searchResult.results.slice(0, MAX_SITE_QUERY_RESULTS)
  const sourceUrls = results.map((r) => r.link).filter(Boolean)

  const formattedText = formatIndexedSnippets(socialIntent, results)

  // 审计：搜索完成
  void writeAuditLog({
    actor: "social-connector",
    action: "social.public_index.completed",
    targetType: "search",
    targetId: auditBase.taskId as string ?? `social-${socialIntent.platformId}`,
    detail: `social public-index completed: ${results.length} results from ${searchResult.enginesUsed.join(", ")}`,
    riskLevel: "low",
    workspaceId: auditBase.workspaceId as string,
    workflowRunId: auditBase.workflowRunId as string | undefined,
  }).catch(() => {})

  return {
    isSocial: true,
    platformId: socialIntent.platformId,
    capability: "public-index",
    accessMode: "indexed-snippet",
    requiresApproval: false,
    riskLevel: socialIntent.riskLevel,
    status: "success",
    formattedText,
    sourceUrls,
    sourceKind: "indexed-snippet",
    auditContext: {
      ...auditBase,
      enginesUsed: searchResult.enginesUsed,
      resultCount: results.length,
    },
  }
}

// ─── 格式化函数 ───────────────────────────────────────────────────────

/**
 * 格式化索引摘要结果（明确标注是搜索索引摘要，非页面正文）。
 */
function formatIndexedSnippets(
  socialIntent: SocialIntentResult,
  results: Array<{ title: string; link: string; snippet: string }>,
): string {
  if (results.length === 0) {
    return `【${socialIntent.platformId} 社交平台搜索】：未找到公开索引摘要。该平台可能限制了搜索引擎索引，建议直接访问平台或使用官方 API。`
  }

  const header = `【${socialIntent.platformId} 社交平台公开索引摘要】（来源：搜索引擎索引，非页面正文抓取）`
  const items = results
    .map((r, i) => {
      const snippet = r.snippet.slice(0, MAX_SNIPPET_CHARS)
      return `${i + 1}. **${r.title}**\n   URL: ${r.link}\n   摘要: ${snippet}`
    })
    .join("\n\n")

  const footer = `\n\n> ⚠️ 以上为搜索引擎索引摘要，非完整帖子正文。如需完整内容，请直接访问原链接或使用平台官方 API。`

  return `${header}\n\n${items}${footer}`
}

/**
 * 格式化人工交接消息。
 */
function formatHandoffMessage(socialIntent: SocialIntentResult, url: string): string {
  return `【${socialIntent.platformId} 社交平台需要人工接管】

该平台（${socialIntent.matchedDomain}）需要登录或存在 CAPTCHA/反爬保护，系统不会自动绕过。

**当前状态**：等待人工审批
**风险等级**：${socialIntent.riskLevel}
**访问 URL**：${url}

**下一步**：
1. 在受控浏览器中手动打开上述 URL 并完成登录/验证
2. 系统将通过审批检查点记录人工回填的内容
3. 回填内容会通过 evidence + receipt 持久化，不会直接拼入 LLM context

> 合规说明：系统不绕过认证、CAPTCHA 或平台访问控制。`
}

/**
 * 格式化官方 API 消息。
 */
function formatOfficialApiMessage(socialIntent: SocialIntentResult, url: string): string {
  return `【${socialIntent.platformId} 社交平台需要官方 API 授权】

该平台支持官方 API 访问，但需要配置 ConnectorLease 和授权 scope。

**当前状态**：等待 ConnectorLease 配置
**风险等级**：${socialIntent.riskLevel}
**访问 URL**：${url}

**下一步**：
1. 在 /settings/runtime 配置 ${socialIntent.platformId} 官方 API 连接器
2. 授权所需的 scope（如 read_user_profile / read_public_posts）
3. 系统将通过 ConnectorLease + ActionReceipt 执行合规访问

> 合规说明：官方 API 访问受平台条款约束，所有调用通过 ConnectorLease 审计。`
}

/**
 * 格式化不支持平台消息。
 */
function formatUnsupportedMessage(socialIntent: SocialIntentResult, url: string): string {
  return `【${socialIntent.platformId} 平台暂不支持自动化访问】

该平台暂不支持自动化内容获取。

**访问 URL**：${url}

**建议**：
1. 提供公开链接或数据导出文件
2. 使用平台官方 API（如支持）
3. 手动复制内容到对话中

> 合规说明：系统不会对不支持的平台强制抓取。`
}

/**
 * 从 URL 中提取查询关键词（用于 site: 查询）。
 */
function extractQueryFromUrl(url: string): string {
  try {
    const parsed = new URL(url)
    // 提取 path 中的关键词（如 /username/status/123 → username）
    const pathParts = parsed.pathname.split("/").filter(Boolean)
    if (pathParts.length > 0) {
      return pathParts[0]
    }
    return parsed.hostname.replace(/^www\./, "")
  } catch {
    return url
  }
}

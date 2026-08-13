/**
 * Social Intent Mapper — 社交媒体意图映射器
 *
 * SEARCH-V3-#C3：Hermes 识别社交 URL/查询意图，映射到 capability 类型。
 *
 * 三域原则：
 * - Hermes 只选择能力类型（social-public-index / social-official-api /
 *   browser-public-page / captcha-handoff），不硬编码平台专有抓取细节。
 * - 平台域名到 capability 的具体映射由 Industry Pack manifest 配置化
 *   （social-research-manifest.ts），本模块只提供查询接口。
 *
 * 合规优先（C3 要求）：
 * - 公开可索引内容 → public-index（合法搜索索引摘要）
 * - 用户明确授权的官方 API → official-api（经 ConnectorLease + scope）
 * - 已登录/私密内容 → 不自动抓取，进入认证/人工交接
 * - CAPTCHA/登录墙 → 不绕过，展示原因并允许人工交接
 * - 不支持的平台 → 返回"不可验证"
 */

/** 社交平台能力类型（Hermes 选择，OpenClaw 执行）。 */
export type SocialCapability =
  | "public-index"        // 合法搜索提供商的公开索引摘要
  | "official-api"        // 官方 API（需 ConnectorLease + scope 校验）
  | "browser-public-page" // 浏览器抓取公开页面
  | "captcha-handoff"     // 人工接管（CAPTCHA/登录墙）
  | "unsupported"         // 平台不支持自动化访问

/** 访问模式（与 SearchAccessMode 对齐，但此处用于策略决策阶段）。 */
export type SocialAccessMode =
  | "public-page"
  | "indexed-snippet"
  | "official-api"
  | "human-handoff"
  | "unavailable"

/** 社交平台映射条目（由 Industry Pack manifest 提供）。 */
export interface SocialPlatformMapping {
  /** 平台标识，如 "twitter" / "linkedin" */
  platformId: string
  /** 匹配的域名列表，如 ["twitter.com", "x.com"] */
  domains: string[]
  /** 默认能力 */
  capability: SocialCapability
  /** 默认访问模式 */
  accessMode: SocialAccessMode
  /** 是否需要认证 profile */
  requiresAuthProfile: boolean
  /** 是否需要审批 */
  requiresApproval: boolean
  /** 风险等级 */
  riskLevel: "L1_low" | "L2_medium" | "L3_high" | "L4_critical"
}

/** 社交意图识别结果。 */
export interface SocialIntentResult {
  /** 是否识别为社交平台 URL/查询 */
  isSocial: boolean
  /** 识别到的平台（isSocial=true 时提供） */
  platformId?: string
  /** 能力类型 */
  capability?: SocialCapability
  /** 访问模式 */
  accessMode?: SocialAccessMode
  /** 是否需要认证 */
  requiresAuthProfile: boolean
  /** 是否需要审批 */
  requiresApproval: boolean
  /** 风险等级 */
  riskLevel: "L1_low" | "L2_medium" | "L3_high" | "L4_critical"
  /** 识别到的域名（用于 site: 查询） */
  matchedDomain?: string
}

/**
 * 默认社交平台映射表（可被 Industry Pack manifest 覆盖）。
 *
 * 合规策略：
 * - x.com/twitter.com → public-index（合法索引摘要）+ captcha-handoff（页面访问常遇 CF）
 * - linkedin.com → public-index + captcha-handoff（登录墙常见）
 * - youtube.com → public-index（视频元数据可索引）+ browser-public-page（公开页面）
 * - reddit.com → public-index + browser-public-page（公开内容）
 * - facebook.com → captcha-handoff（强登录墙）+ public-index
 * - instagram.com → captcha-handoff（登录墙）+ public-index
 * - weibo.com → public-index + browser-public-page
 * - xiaohongshu.com → captcha-handoff（登录墙）+ public-index
 */
export const DEFAULT_SOCIAL_PLATFORM_MAPPINGS: SocialPlatformMapping[] = [
  {
    platformId: "twitter",
    domains: ["twitter.com", "x.com"],
    capability: "public-index",
    accessMode: "indexed-snippet",
    requiresAuthProfile: false,
    requiresApproval: false,
    riskLevel: "L2_medium",
  },
  {
    platformId: "linkedin",
    domains: ["linkedin.com"],
    capability: "public-index",
    accessMode: "indexed-snippet",
    requiresAuthProfile: false,
    requiresApproval: false,
    riskLevel: "L2_medium",
  },
  {
    platformId: "youtube",
    domains: ["youtube.com", "youtu.be"],
    capability: "public-index",
    accessMode: "indexed-snippet",
    requiresAuthProfile: false,
    requiresApproval: false,
    riskLevel: "L1_low",
  },
  {
    platformId: "reddit",
    domains: ["reddit.com"],
    capability: "browser-public-page",
    accessMode: "public-page",
    requiresAuthProfile: false,
    requiresApproval: false,
    riskLevel: "L1_low",
  },
  {
    platformId: "facebook",
    domains: ["facebook.com", "fb.com"],
    capability: "captcha-handoff",
    accessMode: "human-handoff",
    requiresAuthProfile: true,
    requiresApproval: true,
    riskLevel: "L3_high",
  },
  {
    platformId: "instagram",
    domains: ["instagram.com"],
    capability: "captcha-handoff",
    accessMode: "human-handoff",
    requiresAuthProfile: true,
    requiresApproval: true,
    riskLevel: "L3_high",
  },
  {
    platformId: "weibo",
    domains: ["weibo.com", "weibo.cn"],
    capability: "public-index",
    accessMode: "indexed-snippet",
    requiresAuthProfile: false,
    requiresApproval: false,
    riskLevel: "L2_medium",
  },
  {
    platformId: "xiaohongshu",
    domains: ["xiaohongshu.com"],
    capability: "captcha-handoff",
    accessMode: "human-handoff",
    requiresAuthProfile: true,
    requiresApproval: true,
    riskLevel: "L3_high",
  },
]

/** 默认非社交结果。 */
const NON_SOCIAL_RESULT: SocialIntentResult = {
  isSocial: false,
  requiresAuthProfile: false,
  requiresApproval: false,
  riskLevel: "L1_low",
}

export interface SocialIntentMapperDeps {
  /** 平台映射表（缺省使用 DEFAULT_SOCIAL_PLATFORM_MAPPINGS） */
  mappings?: SocialPlatformMapping[]
}

export interface SocialIntentMapper {
  /** 识别 URL 是否属于社交平台，返回能力映射。 */
  identify(url: string): SocialIntentResult
  /** 识别查询文本是否包含社交平台关键词。 */
  identifyFromQuery(query: string): SocialIntentResult
  /** 获取所有已注册平台映射（供 Industry Pack 校验）。 */
  listMappings(): SocialPlatformMapping[]
}

export function createSocialIntentMapper(
  deps: SocialIntentMapperDeps = {},
): SocialIntentMapper {
  const mappings = deps.mappings ?? DEFAULT_SOCIAL_PLATFORM_MAPPINGS

  return {
    identify(url) {
      try {
        const parsed = new URL(url)
        const hostname = parsed.hostname.toLowerCase().replace(/^www\./, "")
        return matchPlatform(hostname, mappings)
      } catch {
        return NON_SOCIAL_RESULT
      }
    },

    identifyFromQuery(query) {
      const lower = query.toLowerCase()
      for (const mapping of mappings) {
        for (const domain of mapping.domains) {
          if (lower.includes(domain)) {
            return buildResult(mapping, domain)
          }
        }
        // 平台 ID 关键词匹配（如 "twitter" / "linkedin"）
        if (lower.includes(mapping.platformId)) {
          return buildResult(mapping, mapping.domains[0])
        }
      }
      return NON_SOCIAL_RESULT
    },

    listMappings() {
      return [...mappings]
    },
  }
}

function matchPlatform(
  hostname: string,
  mappings: SocialPlatformMapping[],
): SocialIntentResult {
  for (const mapping of mappings) {
    for (const domain of mapping.domains) {
      if (hostname === domain || hostname.endsWith(`.${domain}`)) {
        return buildResult(mapping, domain)
      }
    }
  }
  return NON_SOCIAL_RESULT
}

function buildResult(
  mapping: SocialPlatformMapping,
  matchedDomain: string,
): SocialIntentResult {
  return {
    isSocial: true,
    platformId: mapping.platformId,
    capability: mapping.capability,
    accessMode: mapping.accessMode,
    requiresAuthProfile: mapping.requiresAuthProfile,
    requiresApproval: mapping.requiresApproval,
    riskLevel: mapping.riskLevel,
    matchedDomain,
  }
}

/**
 * 生成 site: 查询（用于合法搜索索引摘要）。
 * 如 query="ACME 公司" + domain="linkedin.com" → "site:linkedin.com ACME 公司"
 */
export function buildSiteQuery(query: string, domain: string): string {
  const trimmed = query.trim()
  if (!trimmed) return `site:${domain}`
  return `site:${domain} ${trimmed}`
}

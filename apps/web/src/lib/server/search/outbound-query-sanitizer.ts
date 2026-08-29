/**
 * OutboundQuerySanitizer — 外部搜索引擎外发查询脱敏门（G2 合规策略）
 *
 * 背景：TinyFish / Tavily / Exa 属于"外部 egress"，查询词会离开受控边界。
 * 依据 P0 上下文安全治理（restricted-blocklist + DataClassification）：
 *   - PUBLIC      已公开资料、公共查询 — 可直发外部搜索
 *   - INTERNAL    含内部网络/IP 痕迹 — 脱敏内部 URL/主机后可发
 *   - CONFIDENTIAL 含 PII（邮箱/手机/证件号） — 脱敏 PII 后降级为准 PUBLIC，可发
 *   - RESTRICTED  含密钥/token/连接串/私钥 — 永不可外发（Fail Closed → 阻断）
 *
 * 规则（G1 + G2）：
 *   - 命中 RESTRICTED 值模式 → classification=RESTRICTED，restricted=true，阻断外发
 *   - 命中 PII / 内部 URL|IP → 就地脱敏（替换占位符）后返回，标注 classification
 *   - 无命中 → PUBLIC
 *
 * 约束：本模块只读地脱敏查询文本，不持久化、不记明文。审计由调用方记录
 *       sanitized 查询的 hash + classification（不含原文）。
 */

import {
  looksLikeRestrictedValue,
  scanRestrictedValues,
} from "@/lib/server/context-security/restricted-blocklist"

// ─── 类型 ─────────────────────────────────────────────────────────────

export type OutboundClassification = "PUBLIC" | "INTERNAL" | "CONFIDENTIAL" | "RESTRICTED"

export interface SanitizeOutboundResult {
  /** 脱敏后的查询（可安全外发；RESTRICTED 时为空串） */
  sanitizedQuery: string
  /** 数据分级结果 */
  classification: OutboundClassification
  /** 是否命中 RESTRICTED（=禁止外发） */
  restricted: boolean
  /** 命中模式描述（用于审计，不含原文） */
  hits: string[]
  /** 命中模式原文（不含敏感值，仅模式名，用于告警） */
  redactions: string[]
}

// ─── RESTRICTED 值检测（复用 restricted-blocklist）──────────────────────

/** 检测查询是否包含 RESTRICTED 值（密钥/token/连接串/私钥/凭据赋值） */
function detectRestricted(query: string): { detected: boolean; hits: string[] } {
  // 1. 独立敏感值（AWS Key / JWT / GitHub PAT / Bearer / 私钥 / 连接串等）
  if (looksLikeRestrictedValue(query)) {
    const scanned = scanRestrictedValues(query)
    return {
      detected: true,
      hits: scanned.length > 0
        ? scanned.map((s) => s.pattern)
        : ["restricted_value_like"],
    }
  }
  // 2. 凭据字段赋值（api_key=xxx / password=xxx / secret=xxx ...）
  const credentialAssignment =
    /(?:api[_-]?key|api[_-]?secret|access[_-]?token|auth[_-]?token|password|passwd|secret[_-]?key|client[_-]?secret|webhook[_-]?secret|db[_-]?password|bearer)\s*[:=]\s*/i
  if (credentialAssignment.test(query)) {
    return { detected: true, hits: ["credential_assignment"] }
  }
  return { detected: false, hits: [] }
}

// ─── PII 检测与脱敏 ────────────────────────────────────────────────────

/** 邮箱 / 中国大陆手机号 / 身份证号 / 通用 token 参数 */
const PII_PATTERNS: Array<{ re: RegExp; placeholder: string; hit: string }> = [
  { re: /(?<![A-Za-z0-9._+-])[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}(?![A-Za-z0-9])/gi, placeholder: "[EMAIL]", hit: "email" },
  { re: /(?<![\d])1[3-9]\d{9}(?![\d])/g, placeholder: "[PHONE]", hit: "phone" },
  // 18 位身份证号（17 位数字 + 尾字符 0-9/X）
  { re: /(?<![\d])\d{17}[\dXx](?![\d])/g, placeholder: "[ID_CARD]", hit: "id_card" },
]

/** 内部网络痕迹：localhost / 私网 IP / 内部域名后缀 / 自身对外域名 */
const INTERNAL_INFRA_PATTERNS: Array<{ re: RegExp; placeholder: string; hit: string }> = [
  { re: /localhost(?::\d+)?/gi, placeholder: "[INTERNAL_HOST]", hit: "internal_localhost" },
  { re: /127\.0\.0\.1(?::\d+)?/g, placeholder: "[INTERNAL_HOST]", hit: "internal_loopback" },
  { re: /(?<!\d)(?:10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3})(?!\d)/g, placeholder: "[INTERNAL_HOST]", hit: "internal_private_ip" },
  { re: /\.internal\b|\.local\b|\.intranet\b/gi, placeholder: "[INTERNAL_DOMAIN]", hit: "internal_domain" },
  { re: /(?:os\.acadai\.cn|acadai\.cn)(?::\d+)?/gi, placeholder: "[INTERNAL_DOMAIN]", hit: "internal_self_domain" },
]

/** 脱敏任意匹配，返回次数 */
function redactAll(query: string, patterns: Array<{ re: RegExp; placeholder: string; hit: string }>): {
  out: string
  hits: string[]
} {
  let out = query
  const hits: string[] = []
  for (const { re, placeholder, hit } of patterns) {
    let matchCount = 0
    // 一次性替换所有命中（保留匹配计数用于审计）
    let guard = 0
    out = out.replace(re, () => {
      matchCount++
      if (guard++ > 1000) return placeholder // 防御异常输入
      hits.push(hit)
      return placeholder
    })
    if (matchCount > 0 && !hits.includes(hit)) hits.push(hit)
  }
  return { out, hits }
}

// ─── 主入口 ────────────────────────────────────────────────────────────

/**
 * 对外部搜索查询做合规脱敏门。
 *
 * @param query 原始查询文本
 * @returns SanitizeOutboundResult；restricted=true 时调用方必须阻断外发（Fail Closed）
 */
export function sanitizeOutboundQuery(query: string): SanitizeOutboundResult {
  if (!query || query.trim().length === 0) {
    return {
      sanitizedQuery: "",
      classification: "PUBLIC",
      restricted: false,
      hits: [],
      redactions: [],
    }
  }

  // 1. RESTRICTED 值检测 — 命中即阻断（Fail Closed）
  const restricted = detectRestricted(query)
  if (restricted.detected) {
    return {
      sanitizedQuery: "",
      classification: "RESTRICTED",
      restricted: true,
      hits: restricted.hits,
      redactions: restricted.hits,
    }
  }

  // 2. 内部网络痕迹 → 脱敏内部 URL/IP/域名
  const infra = redactAll(query, INTERNAL_INFRA_PATTERNS)
  let out = infra.out
  const infraHits = infra.hits

  // 3. PII → 脱敏邮箱/手机/证件号
  const pii = redactAll(out, PII_PATTERNS)
  out = pii.out
  const piiHits = pii.hits

  const allHits = [...infraHits, ...piiHits].filter((v, i, a) => a.indexOf(v) === i)

  // 4. 分级：RESTRICTED 已在前返回；PII → CONFIDENTIAL；内部痕迹 → INTERNAL；否则 PUBLIC
  let classification: OutboundClassification = "PUBLIC"
  if (piiHits.length > 0) {
    classification = "CONFIDENTIAL"
  } else if (infraHits.length > 0) {
    classification = "INTERNAL"
  }

  return {
    sanitizedQuery: out,
    classification,
    restricted: false,
    hits: allHits,
    redactions: allHits,
  }
}
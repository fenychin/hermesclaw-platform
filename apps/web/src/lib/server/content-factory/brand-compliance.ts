/**
 * 品牌合规校验（M1 产出，P3/P4 校验链强制输入）：
 * 命中 disallowedTerms / sensitiveClaims → blocked + matched 明细。
 * 纯函数、无 DB 依赖；词库脏数据（null/非数组/非字符串项）一律忽略不误杀。
 */

export interface BrandKitComplianceInput {
  disallowedTerms?: unknown
  sensitiveClaims?: unknown
}

export interface BrandComplianceResult {
  blocked: boolean
  /** 命中的 disallowedTerms（禁用词） */
  matched: string[]
  /** 命中的 sensitiveClaims（敏感主张） */
  matchedSensitiveClaims: string[]
}

function normalizeTermList(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value
    .filter((item): item is string => typeof item === "string")
    .map((item) => item.trim())
    .filter((item) => item.length > 0)
}

function matchTerms(text: string, terms: string[]): string[] {
  const haystack = text.toLowerCase()
  return terms.filter((term) => haystack.includes(term.toLowerCase()))
}

export function checkBrandCompliance(
  text: string,
  brandKit: BrandKitComplianceInput,
): BrandComplianceResult {
  const matched = matchTerms(text, normalizeTermList(brandKit.disallowedTerms))
  const matchedSensitiveClaims = matchTerms(text, normalizeTermList(brandKit.sensitiveClaims))

  return {
    blocked: matched.length > 0 || matchedSensitiveClaims.length > 0,
    matched,
    matchedSensitiveClaims,
  }
}

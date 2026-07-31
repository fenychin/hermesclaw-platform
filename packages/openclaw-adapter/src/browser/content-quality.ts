/**
 * Content Quality Evaluator — 内容质量评估（SEARCH-V3-#C2 L0 质量层）
 *
 * 三域归属：OpenClaw Execution Runtime（执行层质量评估）
 *
 * 评估维度（与 SearchEvidencePack.ContentQuality 对齐）：
 * - contentChars: 原始内容字符数
 * - readableChars: 去除导航/模板后的可读字符数
 * - boilerplateRatio: 模板/导航占比 (0-1)
 * - titlePresent: 是否有标题
 * - language: 检测语言（zh/en/other）
 * - contentHash: 内容指纹（用于去重）
 * - isLikelyBlockedPage: 是否是拦截/挑战页
 *
 * 质量判定规则：
 * - readableChars < 200 → 低质量（可能是 JS 空壳或拦截页）
 *   搜索引擎结果页（SERP）放宽到 < 60，因为 SERP 正文提取主要是链接文本，正文字符数天然偏低
 * - boilerplateRatio > 0.85 → 几乎全是模板
 *   SERP 页放宽到 > 0.97，因为 SERP 模板占比 95%+ 但依然是合法有效页面
 * - isLikelyBlockedPage = true → 拦截页（不应用作正文）
 */

import type { ContentQuality } from "@hermesclaw/event-contracts"
import { createHash } from "node:crypto"
import type { ExtractedContent } from "./content-extractor"

/** 搜索引擎 SERP 域名白名单（用于放宽质量阈值） */
const SERP_HOSTS = new Set([
  "www.bing.com",
  "cn.bing.com",
  "www.duckduckgo.com",
  "duckduckgo.com",
  "html.duckduckgo.com",
  "lite.duckduckgo.com",
  "www.google.com",
  "www.google.com.hk",
  "www.google.cn",
  "search.yahoo.com",
  "sg.search.yahoo.com",
  "www.baidu.com",
  "m.baidu.com",
  "www.so.com",
  "www.sogou.com",
  "swisscows.com",
  "www.qwant.com",
  "api.qwant.com",
])

/** 判断 URL 是否是搜索引擎结果页（SERP），用于放宽质量判定阈值 */
export function isSearchEngineResultPage(pageUrl: string | undefined | null): boolean {
  if (!pageUrl) return false
  try {
    const u = new URL(pageUrl)
    if (SERP_HOSTS.has(u.hostname)) return true
    // 带 q/query/search/wd 参数 + /search 路径一般也是 SERP
    if (
      u.pathname.toLowerCase().includes("/search") &&
      (u.searchParams.has("q") || u.searchParams.has("query") || u.searchParams.has("wd"))
    ) {
      return true
    }
    return false
  } catch {
    return false
  }
}

/**
 * 评估内容质量。
 *
 * @param extracted 已提取的内容
 * @param rawHtml 原始 HTML（用于计算 boilerplateRatio）
 * @param pageUrl 当前页面 URL（可选，用于判断是否是 SERP 页以放宽阈值）
 * @returns ContentQuality
 */
export function evaluateContentQuality(
  extracted: ExtractedContent,
  rawHtml: string,
  pageUrl?: string | null,
): ContentQuality & { isSerp: boolean } {
  const contentChars = rawHtml.length
  const readableChars = extracted.text.length

  // boilerplateRatio = (contentChars - readableChars) / contentChars
  // 如果原始 HTML 很短，ratio 可能为负或 NaN
  const boilerplateRatio = contentChars > 0
    ? Math.max(0, Math.min(1, (contentChars - readableChars) / contentChars))
    : 1

  const titlePresent = extracted.title.length > 0
  const language = detectLanguage(extracted.text)
  const contentHash = hashContent(extracted.text)
  const isLikelyBlockedPage = detectBlockedPage(extracted)
  const isSerp = isSearchEngineResultPage(pageUrl)

  return {
    contentChars,
    readableChars,
    boilerplateRatio: Math.round(boilerplateRatio * 100) / 100,
    titlePresent,
    language,
    contentHash,
    isLikelyBlockedPage,
    isSerp,
  }
}

/**
 * 判断内容质量是否达标（L0 是否需要降级到 L1）。
 *
 * 降级条件（普通页）：
 * 1. readableChars < 200（内容太少，可能是 JS 空壳）
 * 2. isLikelyBlockedPage = true（拦截/挑战页）
 * 3. boilerplateRatio > 0.85（几乎全是模板）
 *
 * SERP 页（search?q= 搜索结果页）使用宽松阈值：
 * 1. readableChars < 60（SERP 正文以链接文本为主，正文字符数偏低）
 * 2. isLikelyBlockedPage = true（仍然拦截挑战页）
 * 3. boilerplateRatio > 0.97（SERP 允许高达 97% 的模板占比）
 */
export function isLowQuality(
  quality: ContentQuality & { isSerp?: boolean },
  pageUrl?: string | null,
): boolean {
  if (quality.isLikelyBlockedPage) return true
  const serp = Boolean(quality.isSerp) || isSearchEngineResultPage(pageUrl)
  const minReadable = serp ? 60 : 200
  const maxBoilerplate = serp ? 0.97 : 0.85
  if (quality.readableChars < minReadable) return true
  if (quality.boilerplateRatio > maxBoilerplate) return true
  return false
}

/**
 * 检测文本语言。
 * 简化版：中文字符占比 > 30% → "zh"，否则 → "en"。
 */
function detectLanguage(text: string): "zh" | "en" | "other" {
  if (!text || text.length === 0) return "other"
  const chineseChars = (text.match(/[\u4e00-\u9fff]/g) || []).length
  const latinChars = (text.match(/[a-zA-Z]/g) || []).length
  const totalChars = text.replace(/\s+/g, "").length
  if (totalChars === 0) return "other"
  if (chineseChars / totalChars > 0.3) return "zh"
  if (latinChars / totalChars > 0.3) return "en"
  return "other"
}

/**
 * 计算内容指纹（SHA-256 前 16 字符）。
 */
function hashContent(text: string): string {
  if (!text) return ""
  return createHash("sha256").update(text).digest("hex").substring(0, 16)
}

/**
 * 检测是否是拦截/挑战页。
 */
function detectBlockedPage(extracted: ExtractedContent): boolean {
  if (extracted.isCloudflarePage) return true
  if (extracted.isCaptchaPage) return true
  if (extracted.isLoginPage && extracted.text.length < 500) return true
  return false
}

/**
 * Entity Extractor — 从页面内容提取搜索结果
 *
 * 三域原则第二域：OpenClaw Execution Runtime。
 * 仅做通用页面解析，不引入行业字段。
 */

import type { SearchTarget } from "@hermesclaw/event-contracts"
import type { BrowserPageContent, EntityExtractor, SearchResultItem } from "./types"

export type { EntityExtractor }

export function createEntityExtractor(): EntityExtractor {
  return {
    extract(content, target) {
      const results: SearchResultItem[] = []
      const seen = new Set<string>()

      // 1. 尝试从常见搜索引擎结果结构提取
      const linkSelectors = [
        "a[href^='http']",
        "a[data-ved]",
        "a.result",
        "a.result__a",
        ".g a[href]",
        "[data-testid='result-title-a']",
      ]

      for (const selector of linkSelectors) {
        const anchors = tryQuerySelectorAll(content.html, selector)
        for (const anchor of anchors) {
          const href = anchor.getAttribute("href")
          if (!href || seen.has(href)) continue
          const title = anchor.textContent?.trim() ?? ""
          if (!title) continue
          seen.add(href)
          results.push({
            url: normalizeUrl(href, content.url),
            title,
            snippet: extractSnippet(anchor),
          })
          if (results.length >= (target.maxResults ?? 10)) break
        }
        if (results.length >= (target.maxResults ?? 10)) break
      }

      // 2. 兜底：所有外链
      if (results.length === 0) {
        const allAnchors = tryQuerySelectorAll(content.html, "a[href^='http']")
        for (const anchor of allAnchors) {
          const href = anchor.getAttribute("href")
          if (!href || seen.has(href)) continue
          const title = anchor.textContent?.trim() ?? ""
          if (!title) continue
          seen.add(href)
          results.push({
            url: normalizeUrl(href, content.url),
            title,
            snippet: extractSnippet(anchor),
          })
          if (results.length >= (target.maxResults ?? 10)) break
        }
      }

      return results
    },
  }
}

function normalizeUrl(href: string, baseUrl: string): string {
  try {
    return new URL(href, baseUrl).toString()
  } catch {
    return href
  }
}

function extractSnippet(anchor: ElementLike): string {
  const parent = anchor.parentElement
  if (!parent) return ""
  let snippet = ""
  let sibling = anchor.nextElementSibling
  let guard = 0
  while (sibling && guard < 3) {
    const text = sibling.textContent?.trim()
    if (text) {
      snippet = text
      break
    }
    sibling = sibling.nextElementSibling
    guard++
  }
  if (!snippet) {
    snippet = parent.textContent?.replace(anchor.textContent ?? "", "").trim() ?? ""
  }
  return snippet.slice(0, 500)
}

interface ElementLike {
  getAttribute(name: string): string | null
  textContent: string | null
  parentElement: ElementLike | null
  nextElementSibling: ElementLike | null
}

function tryQuerySelectorAll(html: string, selector: string): ElementLike[] {
  try {
    // 轻量级解析：在浏览器/Node 环境下均可用 DOMParser；Node 测试环境可注入 jsdom
    if (typeof DOMParser !== "undefined") {
      const doc = new DOMParser().parseFromString(html, "text/html")
      return Array.from(doc.querySelectorAll(selector)) as unknown as ElementLike[]
    }
  } catch {
    // ignore
  }
  // Node 环境无 DOMParser 时的最小兜底：用正则提取 a 标签
  return parseAnchorsWithRegex(html)
}

function parseAnchorsWithRegex(html: string): ElementLike[] {
  const anchors: ElementLike[] = []
  const regex = /<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi
  let match
  while ((match = regex.exec(html)) !== null) {
    const href = match[1]
    const innerHtml = match[2].replace(/<[^>]*>/g, " ").trim()
    anchors.push({
      getAttribute(name: string) {
        return name === "href" ? href : null
      },
      textContent: innerHtml,
      parentElement: null,
      nextElementSibling: null,
    })
  }
  return anchors
}

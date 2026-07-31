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
      const hostBlacklist = new Set([
        // Bing 站内导航
        "bing.com", "www.bing.com", "cn.bing.com",
        "duckduckgo.com", "www.duckduckgo.com", "html.duckduckgo.com", "lite.duckduckgo.com",
        "google.com", "www.google.com", "www.google.com.hk", "www.google.cn",
        "baidu.com", "www.baidu.com", "m.baidu.com",
        "yahoo.com", "search.yahoo.com", "sg.search.yahoo.com",
        "sogou.com", "www.sogou.com", "so.com", "www.so.com",
      ])
      const baseHost = (() => {
        try { return content.url ? new URL(content.url).hostname : null } catch { return null }
      })()

      function shouldKeep(url: string): boolean {
        // 过滤掉 javascript:/#/mailto:/tel:
        if (/^(javascript:|#|mailto:|tel:)/i.test(url)) return false
        if (!/^https?:\/\//i.test(url)) return false
        try {
          const h = new URL(url, content.url).hostname
          if (hostBlacklist.has(h)) return false
          // 如果是 SERP 所在 host 下的其它内部路径（/images、/videos、/maps、/dict、/news、/academic、/travel、/shop、/weather、/web）
          // 一律作为站内导航过滤
          if (baseHost && (h === baseHost || h.endsWith("." + baseHost.replace(/^www\./, "")))) return false
          return true
        } catch {
          return false
        }
      }

      // 1. 优先使用搜索引擎的结构化结果容器（Bing/Google/DuckDuckGo）
      //    这样可以跳过顶部导航、tab 导航、广告位等非真实结果链接
      const containerSelectors = [
        "li.b_algo",                    // Bing
        "div.b_algo",                   // Bing
        "div.g",                         // Google
        "div.g > div:first-of-type",        // Google
        "div.result",                     // DuckDuckGo HTML
        "div.web-result",                 // 通用
        "article.search-result",           // 通用
        "div[data-testid=\"result\"]",        // DuckDuckGo 新 UI
      ]
      let hitContainer = false
      for (const cs of containerSelectors) {
        const containers = tryQuerySelectorAll(content.html, cs)
        if (containers.length === 0) continue
        hitContainer = true
        for (const el of containers) {
          // 取第一个有 href 的标题 a 作为结果链接（通常是 <h2><a>）
          const anchors = (el as unknown as ElementLike & {
            querySelectorAll?: (s: string) => ElementLike[]
          }).querySelectorAll?.("a[href]") ?? []
          for (const anchor of anchors) {
            const href = anchor.getAttribute("href")
            if (!href || seen.has(href)) continue
            if (!shouldKeep(href)) continue
            const title = anchor.textContent?.trim() ?? ""
            if (!title) continue
            seen.add(href)
            results.push({
              url: normalizeUrl(href, content.url),
              title,
              snippet: extractSnippet(anchor),
            })
            break // 一个容器只取第一条：主结果标题链接
          }
          if (results.length >= (target.maxResults ?? 10)) break
        }
        if (results.length >= (target.maxResults ?? 10)) break
      }

      // 2. 回退：通用 selectors + 过滤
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
          if (!shouldKeep(href)) continue
          const title = anchor.textContent?.trim() ?? ""
          if (!title) continue
          // 2a. 对过短的标题（1-2 字/tab 名 Images/Videos/News/Maps/学术 等常见 tab 导航）过滤
          if (hitContainer) break // 已通过容器命中时不再走通用回退；否则只挑长度阈值
          if (title.length < 6 && ["Images","Videos","News","学术","图片","视频","地图","词典","翻译","词典","Dict","Translate","Academic","Maps","Travel","Shopping","Weather","Web"].includes(title)) continue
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

      // 3. 兜底：所有外链（仍需通过 shouldKeep 过滤）
      if (results.length === 0) {
        const allAnchors = tryQuerySelectorAll(content.html, "a[href^='http']")
        for (const anchor of allAnchors) {
          const href = anchor.getAttribute("href")
          if (!href || seen.has(href)) continue
          if (!shouldKeep(href)) continue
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
  /**
   * 可选：仅 DOMParser 场景返回真实 querySelectorAll；
   * 对 regex fallback 场景会是 undefined，调用方需做空判断。
   */
  querySelectorAll?: (selector: string) => ElementLike[]
}

function tryQuerySelectorAll(html: string, selector: string): ElementLike[] {
  try {
    if (typeof DOMParser !== "undefined") {
      const doc = new DOMParser().parseFromString(html, "text/html")
      return Array.from(doc.querySelectorAll(selector)) as unknown as ElementLike[]
    }
  } catch {
    // ignore
  }
  return parseAnchorsWithRegex(html, selector)
}

function parseAnchorsWithRegex(html: string, selectorHint?: string): ElementLike[] {
  // regex 兜底：仅针对 <a href=...>；对于容器选择器（如 "li.b_algo"）会返回空数组，
  // 由调用方的 fallback 路径继续处理。
  if (selectorHint && !selectorHint.startsWith("a") && !selectorHint.includes("a[")) {
    return []
  }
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

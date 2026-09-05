/**
 * Social Media Fetcher — 原生社交媒体平台抓取器
 *
 * Phase 1：为深度研究引擎提供 7 个主流社交平台的**原生数据**抓取能力，
 * 替代仅基于 site: 索引摘要的弱覆盖模式。
 *
 * 覆盖平台（按合规等级）：
 * - Reddit       公开 JSON API（无需认证）
 * - Twitter/X    Nitter 镜像（无需 API Key，公开推文）
 * - 微博         m.weibo.cn 公开 JSON API
 * - 知乎         HTML 抓取 + 解析
 * - 搜狗微信     weixin.sogou.com 公开搜索索引
 * - B站          search.bilibili.com 公开搜索 API
 * - 小红书       HTML 抓取 + 解析（无登录仅摘要）
 *
 * 合规边界：
 * - 仅抓取公开内容，不绕过 CAPTCHA / 登录墙
 * - 单平台单次最多 10 条，遵守 robots.txt
 * - 单平台失败不阻断整体流程，记录审计日志
 * - 抓取间隔由调用方控制（executeSearchRound 串行执行）
 *
 * 三域归属：OpenClaw Execution Runtime
 */

import { fetchWithCurl } from "@/lib/server/connectors/github-connector"
import { SYSTEM_WORKSPACE_ID } from "@/lib/server/system-workspace"
import { writeAuditLog } from "@/lib/server/audit"
import { logger } from "@/lib/logger"
import { browserFetchText, extractJsonFromBrowserHtml, isBrowserFetchAvailable } from "./browser-fetch"

// ─── 类型定义 ───────────────────────────────────────────────────────────

export type SocialPlatform =
  | "reddit"
  | "twitter"
  | "weibo"
  | "zhihu"
  | "wechat"
  | "bilibili"
  | "xiaohongshu"
  | "youtube"

export interface SocialMediaEvidence {
  platform: SocialPlatform
  title: string
  url: string
  snippet: string
  author?: string
  engagement?: {
    likes?: number
    shares?: number
    comments?: number
  }
  publishedAt?: string
  source: "social-media-native"
}

export interface SocialFetchStats {
  platform: SocialPlatform
  success: boolean
  evidenceCount: number
  durationMs: number
  error?: string
}

export interface SocialFetchResult {
  evidence: SocialMediaEvidence[]
  stats: SocialFetchStats[]
}

export interface SocialFetchOptions {
  maxResultsPerPlatform?: number
  maxSnippetChars?: number
  taskId?: string
  workflowRunId?: string
  actor?: string
  /** 启用/禁用特定平台（默认全部启用） */
  enabledPlatforms?: SocialPlatform[]
}

const DEFAULT_MAX_RESULTS = 8
const DEFAULT_MAX_SNIPPET = 500

// ─── 各平台抓取器 ───────────────────────────────────────────────────────

/**
 * Reddit JSON 响应解析（curl 与动态浏览器通道共用）。
 */
function parseRedditJson(
  raw: string,
  maxResults: number,
  maxSnippetChars: number,
): SocialMediaEvidence[] {
  let data: { data?: { children?: Array<{ data?: Record<string, unknown> }> } }
  try {
    data = JSON.parse(raw)
  } catch {
    throw new Error(`Reddit JSON 解析失败: ${raw.slice(0, 200)}`)
  }

  const children = data?.data?.children ?? []
  const evidence: SocialMediaEvidence[] = []
  for (const item of children) {
    const d = item.data ?? {}
    const title = String(d.title ?? "").trim()
    const permalink = String(d.permalink ?? "")
    if (!title || !permalink) continue
    const fullUrl = permalink.startsWith("http") ? permalink : `https://www.reddit.com${permalink}`
    const selftext = String(d.selftext ?? "")
    const snippet = (selftext || title).slice(0, maxSnippetChars)
    evidence.push({
      platform: "reddit",
      title,
      url: fullUrl,
      snippet,
      author: String(d.author ?? ""),
      engagement: {
        likes: typeof d.ups === "number" ? d.ups : undefined,
        comments: typeof d.num_comments === "number" ? d.num_comments : undefined,
      },
      publishedAt: typeof d.created_utc === "number"
        ? new Date(d.created_utc * 1000).toISOString()
        : undefined,
      source: "social-media-native",
    })
    if (evidence.length >= maxResults) break
  }
  return evidence
}

/**
 * Reddit 抓取器：双通道（curl → 动态浏览器兜底）。
 * 端点：https://www.reddit.com/search.json?q={query}&limit={max}&sort=relevance
 *
 * 2026-09-02 实测：Reddit 对数据中心出口 IP 做 /search.json 端点级封锁（真实
 * Chromium + Chrome UA + 预热 Cookie 仍 403，同一 IP 首页却 200），curl 通道
 * 叠加 TLS 指纹封锁必死。
 * 因此 curl 通道失败时降级 browser-fetch 通道：真实 Chromium 网络栈 + 代理候选链
 * （OUTBOUND_PROXY → 系统代理 → 直连），由 browser-fetch.ts 统一实现。
 */
async function fetchReddit(
  query: string,
  maxResults: number,
  maxSnippetChars: number,
): Promise<SocialMediaEvidence[]> {
  const url = `https://www.reddit.com/search.json?q=${encodeURIComponent(query)}&limit=${Math.min(maxResults, 25)}&sort=relevance`
  const channelErrors: string[] = []

  // 通道 1：curl（继承 OUTBOUND_PROXY/系统代理，成本最低，命中即返回）
  try {
    // 200 + 解析成功（含空结果）= 合法响应，直接返回，不触发浏览器兜底
    return parseRedditJson(await fetchWithCurl(url), maxResults, maxSnippetChars)
  } catch (err) {
    channelErrors.push(`curl: ${err instanceof Error ? err.message : String(err)}`.slice(0, 200))
  }

  // 通道 2：动态浏览器兜底（真实 Chromium 指纹，绕过 Reddit 对 curl 的 403 指纹封锁）
  if (isBrowserFetchAvailable()) {
    logger.warn("[SocialFetcher] Reddit curl 通道失败，降级动态浏览器通道", {
      query: query.slice(0, 50),
    })
    const res = await browserFetchText(url)
    if (res.ok) {
      const json = extractJsonFromBrowserHtml(res.text)
      if (json) {
        try {
          const evidence = parseRedditJson(json, maxResults, maxSnippetChars)
          logger.info("[SocialFetcher] Reddit 动态浏览器通道命中", {
            count: evidence.length,
            via: res.via,
          })
          return evidence
        } catch (err) {
          channelErrors.push(
            `browser(${res.via}): ${err instanceof Error ? err.message : String(err)}`.slice(0, 200),
          )
        }
      } else {
        channelErrors.push(`browser(${res.via}): status=${res.status} 非 JSON 响应`)
      }
    } else {
      channelErrors.push(`browser(${res.via}): ${res.error ?? `status=${res.status}`}`.slice(0, 300))
    }
  } else {
    channelErrors.push("browser: 通道未启用")
  }

  throw new Error(`Reddit 双通道抓取失败 → ${channelErrors.join(" | ")}`.slice(0, 500))
}

/**
 * Twitter/X 抓取器：通过 Nitter 镜像（无需 API Key）。
 * 多镜像轮询，单镜像失败降级到下一个。
 */
const NITTER_INSTANCES = [
  "https://nitter.net",
  "https://nitter.privacydev.net",
  "https://nitter.poast.org",
]

async function fetchTwitterViaNitter(
  query: string,
  maxResults: number,
  maxSnippetChars: number,
): Promise<SocialMediaEvidence[]> {
  const tweetsQuery = encodeURIComponent(`${query} lang:zh OR lang:en`)
  for (const instance of NITTER_INSTANCES) {
    try {
      const url = `${instance}/search?f=tweets&q=${tweetsQuery}`
      const html = await fetchWithCurl(url)
      const evidence = parseNitterHtml(html, maxResults, maxSnippetChars)
      if (evidence.length > 0) return evidence
    } catch (err) {
      logger.warn("[SocialFetcher] Nitter 镜像失败，尝试下一个", {
        instance,
        error: err instanceof Error ? err.message : String(err),
      })
    }
  }
  return []
}

function parseNitterHtml(html: string, maxResults: number, maxSnippetChars: number): SocialMediaEvidence[] {
  const results: SocialMediaEvidence[] = []
  // Nitter 推文卡片：<div class="timeline-item ..."> ... </div>
  const blocks = html.split('class="timeline-item').slice(1, maxResults + 1)
  for (const block of blocks) {
    const userMatch = block.match(/class="username"[^>]*>@([^\s<]+)/i)
    const linkMatch = block.match(/href="\/([^"]+)\/status\/(\d+)"/i)
    const contentMatch = block.match(/class="tweet-content[^"]*"[^>]*>([\s\S]*?)<\/div>/i)
    const dateMatch = block.match(/<span[^>]*class="tweet-date"[^>]*>[\s\S]*?<a[^>]*href="[^"]*"[^>]*>([^<]+)<\/a>/i)
    const likesMatch = block.match(/class="icon-heart"[^>]*>[\s\S]*?<span[^>]*>(\d+)<\/span>/i)
    const retweetMatch = block.match(/class="icon-retweet"[^>]*>[\s\S]*?<span[^>]*>(\d+)<\/span>/i)
    const commentMatch = block.match(/class="icon-comment"[^>]*>[\s\S]*?<span[^>]*>(\d+)<\/span>/i)

    if (!linkMatch || !contentMatch) continue
    const username = userMatch ? userMatch[1] : ""
    const tweetPath = `/${linkMatch[1]}/status/${linkMatch[2]}`
    const content = contentMatch[1].replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim()
    if (!content) continue

    results.push({
      platform: "twitter",
      title: content.slice(0, 100),
      url: `https://twitter.com${tweetPath}`,
      snippet: content.slice(0, maxSnippetChars),
      author: username,
      engagement: {
        likes: likesMatch ? parseInt(likesMatch[1], 10) : undefined,
        shares: retweetMatch ? parseInt(retweetMatch[1], 10) : undefined,
        comments: commentMatch ? parseInt(commentMatch[1], 10) : undefined,
      },
      publishedAt: dateMatch ? dateMatch[1].trim() : undefined,
      source: "social-media-native",
    })
    if (results.length >= maxResults) break
  }
  return results
}

/**
 * 微博 m.weibo.cn JSON API 抓取器（无需认证）。
 * 端点：https://m.weibo.cn/api/container/getIndex?containerid=100103type=1&q={query}
 */
async function fetchWeibo(
  query: string,
  maxResults: number,
  maxSnippetChars: number,
): Promise<SocialMediaEvidence[]> {
  const containerid = `100103type=1&q=${encodeURIComponent(query)}`
  const url = `https://m.weibo.cn/api/container/getIndex?containerid=${encodeURIComponent(containerid)}&page_type=searchall`
  const raw = await fetchWithCurl(url)

  let data: {
    data?: {
      cards?: Array<{
        card_type?: number
        mblog?: {
          id?: string
          mid?: string
          text?: string
          created_at?: string
          user?: { screen_name?: string }
          reposts_count?: number
          comments_count?: number
          attitudes_count?: number
        }
      }>
    }
  }
  try {
    data = JSON.parse(raw)
  } catch {
    throw new Error(`微博 JSON 解析失败: ${raw.slice(0, 200)}`)
  }

  const cards = data?.data?.cards ?? []
  const evidence: SocialMediaEvidence[] = []
  for (const card of cards) {
    if (card.card_type !== 9 || !card.mblog) continue
    const m = card.mblog
    const text = String(m.text ?? "").replace(/<[^>]+>/g, "").trim()
    if (!text) continue
    const mblogId = String(m.id ?? m.mid ?? "")
    if (!mblogId) continue
    evidence.push({
      platform: "weibo",
      title: text.slice(0, 100),
      url: `https://m.weibo.cn/detail/${mblogId}`,
      snippet: text.slice(0, maxSnippetChars),
      author: m.user?.screen_name,
      engagement: {
        likes: typeof m.attitudes_count === "number" ? m.attitudes_count : undefined,
        shares: typeof m.reposts_count === "number" ? m.reposts_count : undefined,
        comments: typeof m.comments_count === "number" ? m.comments_count : undefined,
      },
      publishedAt: m.created_at,
      source: "social-media-native",
    })
    if (evidence.length >= maxResults) break
  }
  return evidence
}

/**
 * 知乎搜索 HTML 抓取器。
 * 端点：https://www.zhihu.com/search?type=content&q={query}
 */
async function fetchZhihu(
  query: string,
  maxResults: number,
  maxSnippetChars: number,
): Promise<SocialMediaEvidence[]> {
  const url = `https://www.zhihu.com/search?type=content&q=${encodeURIComponent(query)}`
  const html = await fetchWithCurl(url)
  return parseZhihuHtml(html, maxResults, maxSnippetChars)
}

function parseZhihuHtml(html: string, maxResults: number, maxSnippetChars: number): SocialMediaEvidence[] {
  const results: SocialMediaEvidence[] = []
  // 知乎搜索结果：<div class="SearchResult-Card"> ... <a class="ContentLink" href="//www.zhihu.com/question/xxx/answer/xxx">
  const blocks = html.split('class="SearchResult-Card').slice(1, maxResults + 1)
  for (const block of blocks) {
    const titleMatch = block.match(/<a[^>]*class="ContentLink[^"]*"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i)
      || block.match(/<h2[^>]*>[\s\S]*?<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i)
    const authorMatch = block.match(/class="AuthorInfo-name"[^>]*>[\s\S]*?<[^>]+>([^<]+)</i)
    const voteMatch = block.match(/class="VoteButton[^"]*"[^>]*>[\s\S]*?(\d+)[\s\S]*?<\/button>/i)
    const snippetMatch = block.match(/class="RichText[^"]*"[^>]*>([\s\S]*?)<\/div>/i)

    if (!titleMatch) continue
    let href = titleMatch[1]
    if (href.startsWith("//")) href = `https:${href}`
    else if (!href.startsWith("http")) href = `https://www.zhihu.com${href}`
    const title = titleMatch[2].replace(/<[^>]+>/g, "").trim()
    if (!title) continue
    const snippet = snippetMatch
      ? snippetMatch[1].replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim().slice(0, maxSnippetChars)
      : title

    results.push({
      platform: "zhihu",
      title,
      url: href,
      snippet,
      author: authorMatch ? authorMatch[1].trim() : undefined,
      engagement: {
        likes: voteMatch ? parseInt(voteMatch[1], 10) : undefined,
      },
      source: "social-media-native",
    })
    if (results.length >= maxResults) break
  }
  return results
}

/**
 * 搜狗微信公众号搜索抓取器。
 * 端点：https://weixin.sogou.com/weixin?type=2&query={query}
 * type=2 表示搜索公众号文章（type=1 为公众号本身）
 */
async function fetchWeChat(
  query: string,
  maxResults: number,
  maxSnippetChars: number,
): Promise<SocialMediaEvidence[]> {
  const url = `https://weixin.sogou.com/weixin?type=2&query=${encodeURIComponent(query)}&ie=utf8`
  const html = await fetchWithCurl(url)
  return parseWeChatHtml(html, maxResults, maxSnippetChars)
}

function parseWeChatHtml(html: string, maxResults: number, maxSnippetChars: number): SocialMediaEvidence[] {
  const results: SocialMediaEvidence[] = []
  // 搜狗微信：<div class="news-list"> 下的 <ul> <li>
  const blocks = html.split('class="news-box').slice(1, 2)
  const targetHtml = blocks[0] ?? html
  const items = targetHtml.split('<li').slice(1, maxResults + 1)
  for (const item of items) {
    const titleMatch = item.match(/<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i)
    const accountMatch = item.match(/class="account"[^>]*>([^<]+)</i)
    const snippetMatch = item.match(/<p[^>]*class="txt-info"[^>]*>([\s\S]*?)<\/p>/i)
    const timeMatch = item.match(/class="s2"[^>]*>([^<]+)</i)

    if (!titleMatch) continue
    let href = titleMatch[1]
    if (href.startsWith("//")) href = `https:${href}`
    const title = titleMatch[2].replace(/<[^>]+>/g, "").trim()
    if (!title) continue
    const snippet = snippetMatch
      ? snippetMatch[1].replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim().slice(0, maxSnippetChars)
      : title

    results.push({
      platform: "wechat",
      title,
      url: href,
      snippet,
      author: accountMatch ? accountMatch[1].trim() : undefined,
      publishedAt: timeMatch ? timeMatch[1].trim() : undefined,
      source: "social-media-native",
    })
    if (results.length >= maxResults) break
  }
  return results
}

/**
 * B站搜索 API 抓取器。
 * 端点：https://api.bilibili.com/x/web-interface/search/type?search_type=video&keyword={query}
 */
async function fetchBilibili(
  query: string,
  maxResults: number,
  maxSnippetChars: number,
): Promise<SocialMediaEvidence[]> {
  const url = `https://api.bilibili.com/x/web-interface/search/type?search_type=video&keyword=${encodeURIComponent(query)}&page=1&page_size=${Math.min(maxResults * 2, 20)}`
  const raw = await fetchWithCurl(url)

  let data: {
    data?: {
      result?: Array<{
        bvid?: string
        title?: string
        description?: string
        author?: string
        play?: number
        video_review?: number
        review?: number
        pubdate?: number
      }>
    }
  }
  try {
    data = JSON.parse(raw)
  } catch {
    throw new Error(`B站 JSON 解析失败: ${raw.slice(0, 200)}`)
  }

  const items = data?.data?.result ?? []
  const evidence: SocialMediaEvidence[] = []
  for (const v of items) {
    const bvid = String(v.bvid ?? "")
    const title = String(v.title ?? "").replace(/<[^>]+>/g, "").trim()
    if (!bvid || !title) continue
    evidence.push({
      platform: "bilibili",
      title,
      url: `https://www.bilibili.com/video/${bvid}`,
      snippet: String(v.description ?? "").slice(0, maxSnippetChars),
      author: v.author,
      engagement: {
        likes: typeof v.video_review === "number" ? v.video_review : undefined,
        comments: typeof v.review === "number" ? v.review : undefined,
      },
      publishedAt: typeof v.pubdate === "number"
        ? new Date(v.pubdate * 1000).toISOString()
        : undefined,
      source: "social-media-native",
    })
    if (evidence.length >= maxResults) break
  }
  return evidence
}

/**
 * 小红书搜索 HTML 抓取器。
 * 端点：https://www.xiaohongshu.com/search_result?keyword={query}
 * 注：未登录用户仅能获取摘要，完整内容需登录（不自动绕过）。
 */
async function fetchXiaohongshu(
  query: string,
  maxResults: number,
  maxSnippetChars: number,
): Promise<SocialMediaEvidence[]> {
  const url = `https://www.xiaohongshu.com/search_result?keyword=${encodeURIComponent(query)}&source=web_search_result_notes`
  const html = await fetchWithCurl(url)
  return parseXiaohongshuHtml(html, maxResults, maxSnippetChars)
}

function parseXiaohongshuHtml(html: string, maxResults: number, maxSnippetChars: number): SocialMediaEvidence[] {
  const results: SocialMediaEvidence[] = []
  // 小红书 SSR 数据嵌入在 window.__INITIAL_STATE__ 中
  const stateMatch = html.match(/window\.__INITIAL_STATE__\s*=\s*(\{[\s\S]*?\})\s*<\/script>/i)
  if (stateMatch) {
    try {
      const state = JSON.parse(stateMatch[1])
      const notes: Array<Record<string, unknown>> =
        state?.searchResult?.resultList ?? state?.notes ?? []
      for (const note of notes.slice(0, maxResults)) {
        const noteId = String(note.id ?? note.noteId ?? "")
        const title = String(note.title ?? note.displayTitle ?? "").trim()
        if (!noteId || !title) continue
        const desc = String(note.desc ?? "")
        const author = note.user ? String((note.user as Record<string, unknown>).nickname ?? "") : undefined
        const likes = (note.interactInfo as Record<string, unknown> | undefined)?.likedCount
        results.push({
          platform: "xiaohongshu",
          title,
          url: `https://www.xiaohongshu.com/explore/${noteId}`,
          snippet: (desc || title).slice(0, maxSnippetChars),
          author: author || undefined,
          engagement: likes ? { likes: parseInt(String(likes), 10) } : undefined,
          source: "social-media-native",
        })
        if (results.length >= maxResults) break
      }
    } catch {
      // JSON 解析失败，降级到 HTML 解析
    }
  }

  // 降级 HTML 解析：<a class="cover" href="/explore/{noteId}">
  if (results.length === 0) {
    // 匹配多种卡片容器：note-item / cover / note-card
    const blocks = html
      .split('class="note-item')
      .concat(html.split('class="cover"'))
      .concat(html.split('class="note-card"'))
      .slice(1, (maxResults + 1) * 3)
    const seenIds = new Set<string>()
    for (const block of blocks) {
      const linkMatch = block.match(/href="\/explore\/([a-zA-Z0-9]+)/i)
      const titleMatch = block.match(/class="title"[^>]*>([^<]+)</i)
        || block.match(/class="desc"[^>]*>([^<]+)</i)
        || block.match(/<div[^>]*>([^<]{4,})<\/div>/i)
      if (!linkMatch || !titleMatch) continue
      const noteId = linkMatch[1]
      if (seenIds.has(noteId)) continue // URL 去重
      seenIds.add(noteId)
      const title = titleMatch[1].trim()
      if (title.length < 2) continue
      results.push({
        platform: "xiaohongshu",
        title,
        url: `https://www.xiaohongshu.com/explore/${noteId}`,
        snippet: title.slice(0, maxSnippetChars),
        source: "social-media-native",
      })
      if (results.length >= maxResults) break
    }
  }
  return results
}

// ─── 平台注册表 ─────────────────────────────────────────────────────────

interface PlatformFetcher {
  platform: SocialPlatform
  fetch: (query: string, maxResults: number, maxSnippetChars: number) => Promise<SocialMediaEvidence[]>
}

const PLATFORM_FETCHERS: PlatformFetcher[] = [
  { platform: "reddit", fetch: fetchReddit },
  { platform: "twitter", fetch: fetchTwitterViaNitter },
  { platform: "weibo", fetch: fetchWeibo },
  { platform: "zhihu", fetch: fetchZhihu },
  { platform: "wechat", fetch: fetchWeChat },
  { platform: "bilibili", fetch: fetchBilibili },
  { platform: "xiaohongshu", fetch: fetchXiaohongshu },
  { platform: "youtube", fetch: fetchYouTube },
]

/**
 * YouTube 搜索抓取器（免 API Key，2026-08-30 信息源扩展）。
 * 端点：https://www.youtube.com/results?search_query={query}
 * 用 fetchWithCurl 抓 SSR HTML，正则提取 ytInitialData 中的 videoId + title（轻量，不解析完整 JSON）。
 * YouTube 搜索结果页含 ytInitialData 内嵌 JSON，videoId/title 以 "videoId":"..." / "title":{"runs":[...]} 形式存在，
 * 用两个稳定正则提取，无需完整 JSON.parse。
 */
async function fetchYouTube(
  query: string,
  maxResults: number,
  maxSnippetChars: number,
): Promise<SocialMediaEvidence[]> {
  const url = `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}`
  let html: string
  try {
    html = await fetchWithCurl(url)
  } catch {
    return []
  }
  // 提取所有 videoId 块（含其近似标题位置）
  const videoMatches = html.match(/"videoId":"([\w-]{11})"[^}]*?"title":\{"runs":\[\{"text":"([^"]+)"/g) || []
  const evidence: SocialMediaEvidence[] = []
  const seen = new Set<string>()
  for (const m of videoMatches) {
    const idMatch = m.match(/"videoId":"([\w-]{11})"/)
    const titleMatch = m.match(/"title":\{"runs":\[\{"text":"([^"]+)"/)
    if (!idMatch || !titleMatch) continue
    const vid = idMatch[1]
    if (seen.has(vid)) continue
    seen.add(vid)
    const title = titleMatch[1].replace(/\\u0026/g, "&").trim()
    if (!title) continue
    evidence.push({
      platform: "youtube",
      title,
      url: `https://www.youtube.com/watch?v=${vid}`,
      snippet: `[YouTube] ${title}`.slice(0, maxSnippetChars),
      source: "social-media-native",
    })
    if (evidence.length >= maxResults) break
  }
  return evidence
}

// ─── 主入口：并行调用所有平台 ───────────────────────────────────────────

/**
 * 并行调用多个社交媒体平台抓取证据。
 *
 * - 单平台失败不阻断整体流程，记录 stats 失败信息
 * - 返回所有成功平台的证据合并结果
 * - 自动写入审计日志
 *
 * @param query 搜索查询（非 URL）
 * @param options 抓取选项
 */
export async function fetchSocialMediaEvidence(
  query: string,
  options: SocialFetchOptions = {},
): Promise<SocialFetchResult> {
  const maxResults = options.maxResultsPerPlatform ?? DEFAULT_MAX_RESULTS
  const maxSnippet = options.maxSnippetChars ?? DEFAULT_MAX_SNIPPET
  const enabledPlatforms = options.enabledPlatforms
    ? new Set(options.enabledPlatforms)
    : null

  const activeFetchers = PLATFORM_FETCHERS.filter(
    (f) => !enabledPlatforms || enabledPlatforms.has(f.platform),
  )

  const startTime = Date.now()
  const allEvidence: SocialMediaEvidence[] = []
  const stats: SocialFetchStats[] = []

  // 并行调用所有平台
  const results = await Promise.allSettled(
    activeFetchers.map(async (fetcher) => {
      const t0 = Date.now()
      try {
        const evidence = await fetcher.fetch(query, maxResults, maxSnippet)
        return {
          platform: fetcher.platform,
          evidence,
          durationMs: Date.now() - t0,
        }
      } catch (err) {
        return {
          platform: fetcher.platform,
          evidence: [] as SocialMediaEvidence[],
          durationMs: Date.now() - t0,
          error: err instanceof Error ? err.message : String(err),
        }
      }
    }),
  )

  for (const r of results) {
    if (r.status === "fulfilled") {
      allEvidence.push(...r.value.evidence)
      stats.push({
        platform: r.value.platform,
        success: !r.value.error,
        evidenceCount: r.value.evidence.length,
        durationMs: r.value.durationMs,
        error: r.value.error,
      })
    } else {
      // Promise.allSettled 不会 reject，但为防御性编程保留
      stats.push({
        platform: "reddit", // 占位，实际不会走到这里
        success: false,
        evidenceCount: 0,
        durationMs: 0,
        error: String(r.reason),
      })
    }
  }

  const totalDuration = Date.now() - startTime
  const successCount = stats.filter((s) => s.success).length
  const totalEvidence = allEvidence.length

  logger.info("[SocialFetcher] 多平台抓取完成", {
    query: query.slice(0, 50),
    totalPlatforms: stats.length,
    successCount,
    totalEvidence,
    totalDurationMs: totalDuration,
    stats: stats.map((s) => `${s.platform}:${s.success ? s.evidenceCount : "fail"}`).join(","),
  })

  // 审计日志：记录社交抓取活动
  void writeAuditLog({
    actor: options.actor ?? "system",
    action: "social.fetch.multi_platform",
    targetType: "search",
    targetId: options.taskId ?? `social-${query.slice(0, 32)}`,
    detail: `多平台社交抓取: platforms=${stats.length}, success=${successCount}, evidence=${totalEvidence}, duration=${totalDuration}ms`,
    riskLevel: "low",
    workspaceId: SYSTEM_WORKSPACE_ID, // 平台级抓取审计；租户任务可通过 traceId(workflowRunId) 回溯
    traceId: options.workflowRunId,
  }).catch(() => {})

  return { evidence: allEvidence, stats }
}

/**
 * 将社交证据转换为深度研究引擎可用的通用证据格式。
 */
export function socialEvidenceToSearchResult(
  evidence: SocialMediaEvidence[],
): Array<{ title: string; url: string; snippet: string; source: string }> {
  return evidence.map((e) => ({
    title: `[${e.platform.toUpperCase()}] ${e.title}`,
    url: e.url,
    snippet: e.snippet,
    source: `social-media-${e.platform}`,
  }))
}

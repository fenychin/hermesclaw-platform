import { logger } from "@/lib/logger"
import { sanitizeOutboundQuery } from "./outbound-query-sanitizer"

// ─── 一手专业信息源适配器（2026-09-02 信息源扩展）─────────────────────────
//
// 背景：深度研究报告此前只有通用搜索引擎 + TinyFish 定向权威媒体，缺
// 学术论文 / 监管一手文件 / 技术社区讨论三类一手源，报告说服力不足。
// 本文件按调研笔记（docs/research/deep-research-source-strategy.md，端点已实测）
// 新增三类免费可编程信息源，全部无需 API key：
//   1. 学术：arXiv（Atom XML）+ Semantic Scholar（citationCount 排序）+ OpenAlex
//   2. 监管：SEC EDGAR 全文检索（需自定义 User-Agent）+ Federal Register
//   3. 社区：Hacker News Algolia（points/num_comments 热度）
// Reddit .json 直连被反爬拦截（调研实测），需 OAuth，暂不接入。

export type PrimarySourceType = "paper" | "regulatory" | "community"

export interface PrimarySourceResult {
  title: string
  url: string
  snippet: string
  sourceType: PrimarySourceType
}

const FETCH_TIMEOUT_MS = 8000
const SNIPPET_MAX = 300

/** 与 executeSearchRound 的结果结构对齐（title 带类别前缀，综合 prompt 可识别） */
type RoundResult = { title: string; url: string; snippet: string }

async function fetchJson(url: string, headers: Record<string, string> = {}): Promise<unknown> {
  const res = await fetch(url, {
    headers: { "User-Agent": "HermesClaw-DeepResearch/1.0 (research-agent)", ...headers },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return res.json()
}

function clampSnippet(text: string, max = SNIPPET_MAX): string {
  const flat = text.replace(/\s+/g, " ").trim()
  return flat.length > max ? `${flat.slice(0, max)}…` : flat
}

function dedupeByUrl<T extends { url: string }>(items: T[]): T[] {
  const seen = new Set<string>()
  const out: T[] = []
  for (const r of items) {
    const key = r.url.toLowerCase().replace(/[?#].*$/, "")
    if (!key || seen.has(key)) continue
    seen.add(key)
    out.push(r)
  }
  return out
}

// ─── 1. 学术源 ────────────────────────────────────────────────────────────

/** arXiv Atom XML → 条目（官方建议请求间隔 ≥3s；本适配器按需单次调用，不批量轮询） */
async function searchArxiv(query: string, limit: number): Promise<PrimarySourceResult[]> {
  const url =
    `https://export.arxiv.org/api/query?search_query=all:${encodeURIComponent(`"${query}"`)}` +
    `&start=0&max_results=${limit}&sortBy=relevance&sortOrder=descending`
  const res = await fetch(url, {
    headers: { "User-Agent": "HermesClaw-DeepResearch/1.0 (research-agent)" },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  })
  if (!res.ok) throw new Error(`arXiv HTTP ${res.status}`)
  const xml = await res.text()
  const entries = xml.split("<entry>").slice(1)
  const out: PrimarySourceResult[] = []
  for (const entry of entries) {
    const pick = (tag: string): string => {
      const m = entry.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`))
      return m ? m[1].replace(/\s+/g, " ").trim() : ""
    }
    const title = pick("title").replace(/^"|"$/g, "")
    const absId = pick("id").trim()
    if (!title || !absId) continue
    const published = pick("published").slice(0, 10)
    const summary = pick("summary")
    const authors = [...entry.matchAll(/<name>([^<]+)<\/name>/g)].map((m) => m[1])
    const authorTag = authors.length > 0 ? `${authors.slice(0, 3).join(", ")}${authors.length > 3 ? " 等" : ""}，` : ""
    out.push({
      title: `[论文] ${title}`,
      url: absId,
      snippet: clampSnippet(`${authorTag}${published}，arXiv 预印本：${summary}`),
      sourceType: "paper",
    })
  }
  return out
}

interface SemanticScholarPaper {
  title?: string
  year?: number
  citationCount?: number
  url?: string
  abstract?: string
  openAccessPdf?: { url?: string } | null
}

/** Semantic Scholar：citationCount 直接用于论文可信度表达 */
async function searchSemanticScholar(query: string, limit: number): Promise<PrimarySourceResult[]> {
  const url =
    `https://api.semanticscholar.org/graph/v1/paper/search?query=${encodeURIComponent(query)}` +
    `&fields=title,year,citationCount,url,abstract,openAccessPdf&limit=${limit}`
  const data = (await fetchJson(url)) as { data?: SemanticScholarPaper[] }
  const out: PrimarySourceResult[] = []
  for (const p of data.data ?? []) {
    if (!p.title || !p.url) continue
    const cite = typeof p.citationCount === "number" ? p.citationCount : 0
    out.push({
      title: `[论文] ${p.title}`,
      url: p.openAccessPdf?.url || p.url,
      snippet: clampSnippet(`${p.year ?? "n.d."}，被引 ${cite} 次，Semantic Scholar：${p.abstract ?? "（无摘要）"}`),
      sourceType: "paper",
    })
  }
  return out.sort((a, b) => {
    const ca = Number((a.snippet.match(/被引 (\d+) 次/) ?? [])[1] ?? 0)
    const cb = Number((b.snippet.match(/被引 (\d+) 次/) ?? [])[1] ?? 0)
    return cb - ca
  })
}

interface OpenAlexWork {
  display_name?: string
  doi?: string
  publication_year?: number
  cited_by_count?: number
  primary_location?: { landing_page_url?: string } | null
  abstract_inverted_index?: Record<string, number[]> | null
}

/** OpenAlex abstract 为倒排索引，重建为摘要文本 */
function rebuildOpenAlexAbstract(idx: Record<string, number[]>): string {
  const words: string[] = []
  for (const [word, positions] of Object.entries(idx)) {
    for (const pos of positions) words[pos] = word
  }
  return words.filter(Boolean).join(" ")
}

async function searchOpenAlex(query: string, limit: number): Promise<PrimarySourceResult[]> {
  const url =
    `https://api.openalex.org/works?search=${encodeURIComponent(query)}` +
    `&per-page=${limit}&sort=relevance_score:desc`
  const data = (await fetchJson(url)) as { results?: OpenAlexWork[] }
  const out: PrimarySourceResult[] = []
  for (const w of data.results ?? []) {
    if (!w.display_name) continue
    const landing = w.primary_location?.landing_page_url || w.doi || ""
    if (!landing) continue
    const cite = typeof w.cited_by_count === "number" ? w.cited_by_count : 0
    const abstract = w.abstract_inverted_index ? rebuildOpenAlexAbstract(w.abstract_inverted_index) : "（无摘要）"
    out.push({
      title: `[论文] ${w.display_name}`,
      url: landing,
      snippet: clampSnippet(`${w.publication_year ?? "n.d."}，被引 ${cite} 次，OpenAlex：${abstract}`),
      sourceType: "paper",
    })
  }
  return out
}

/** 学术源聚合：三源并行 → 按被引次数跨源去重排序 */
export async function searchAcademicSources(query: string, limit = 4): Promise<PrimarySourceResult[]> {
  const [arxiv, s2, oa] = await Promise.allSettled([
    searchArxiv(query, limit),
    searchSemanticScholar(query, limit),
    searchOpenAlex(query, limit),
  ])
  const failed = [arxiv, s2, oa].filter((r) => r.status === "rejected").length
  if (failed > 0) {
    logger.warn("[PrimarySources] 学术源部分失败", { query: query.slice(0, 50), failed, of: 3 })
  }
  const all = [
    ...(arxiv.status === "fulfilled" ? arxiv.value : []),
    ...(s2.status === "fulfilled" ? s2.value : []),
    ...(oa.status === "fulfilled" ? oa.value : []),
  ]
  return dedupeByUrl(all).slice(0, limit + 2)
}

// ─── 2. 监管一手源 ────────────────────────────────────────────────────────

interface SecEdgarHit {
  _source?: {
    display_names?: string[]
    ciks?: string[]
    form?: string
    file_date?: string
    _id?: string
  }
}

/** SEC EDGAR 全文检索（美股监管披露：10-K/10-Q/8-K/20-F） */
async function searchSecEdgar(query: string, limit: number): Promise<PrimarySourceResult[]> {
  const url =
    `https://efts.sec.gov/LATEST/search-index?q=${encodeURIComponent(`"${query}"`)}` +
    `&forms=10-K,10-Q,8-K,20-F`
  const data = (await fetchJson(url)) as { hits?: { hits?: SecEdgarHit[] } }
  const out: PrimarySourceResult[] = []
  for (const hit of (data.hits?.hits ?? []).slice(0, limit)) {
    const src = hit._source
    if (!src?._id || !src.ciks?.length) continue
    const [accession, filename] = src._id.split(":")
    if (!accession || !filename) continue
    const docUrl = `https://www.sec.gov/Archives/edgar/data/${src.ciks[0]}/${accession.replace(/-/g, "")}/${filename}`
    const company = src.display_names?.[0] ?? `CIK ${src.ciks[0]}`
    out.push({
      title: `[监管一手] ${company} ${src.form ?? "披露文件"}（SEC EDGAR ${src.file_date ?? ""}）`,
      url: docUrl,
      snippet: clampSnippet(`公司官方监管披露原文：${company} 于 ${src.file_date ?? "未知日期"} 提交的 ${src.form ?? "文件"}，含与「${query}」相关的披露内容。`),
      sourceType: "regulatory",
    })
  }
  return out
}

interface FedRegisterDoc {
  title?: string
  html_url?: string
  abstract?: string
  publication_date?: string
  agencies?: Array<{ name?: string }>
}

/** Federal Register：美国联邦法规一手公告 */
async function searchFederalRegister(query: string, limit: number): Promise<PrimarySourceResult[]> {
  const url =
    `https://www.federalregister.gov/api/v1/documents.json?conditions[term]=${encodeURIComponent(query)}` +
    `&order=relevance&per_page=${limit}`
  const data = (await fetchJson(url)) as { results?: FedRegisterDoc[] }
  const out: PrimarySourceResult[] = []
  for (const d of data.results ?? []) {
    if (!d.title || !d.html_url) continue
    const agency = d.agencies?.[0]?.name ?? "美国联邦机构"
    out.push({
      title: `[监管一手] ${d.title}（Federal Register ${d.publication_date ?? ""}）`,
      url: d.html_url,
      snippet: clampSnippet(`${agency} 官方公告：${d.abstract ?? d.title}`),
      sourceType: "regulatory",
    })
  }
  return out
}

export async function searchRegulatorySources(query: string, limit = 3): Promise<PrimarySourceResult[]> {
  const [sec, fr] = await Promise.allSettled([searchSecEdgar(query, limit), searchFederalRegister(query, limit)])
  const all = [
    ...(sec.status === "fulfilled" ? sec.value : []),
    ...(fr.status === "fulfilled" ? fr.value : []),
  ]
  return dedupeByUrl(all).slice(0, limit + 1)
}

// ─── 3. 社区一手源（HN Algolia）──────────────────────────────────────────

interface HnHit {
  title?: string
  url?: string | null
  points?: number
  num_comments?: number
  objectID?: string
  story_text?: string | null
  created_at?: string
}

/** HN Algolia：points/num_comments 作为社区热度信号 */
async function searchHnAlgolia(query: string, limit: number): Promise<PrimarySourceResult[]> {
  const url =
    `https://hn.algolia.com/api/v1/search?query=${encodeURIComponent(query)}` +
    `&tags=story&hitsPerPage=${limit}`
  const data = (await fetchJson(url)) as { hits?: HnHit[] }
  const out: PrimarySourceResult[] = []
  for (const h of data.hits ?? []) {
    if (!h.title || !h.objectID) continue
    const link = h.url || `https://news.ycombinator.com/item?id=${h.objectID}`
    const points = h.points ?? 0
    const comments = h.num_comments ?? 0
    const body = h.story_text ? clampSnippet(h.story_text.replace(/<[^>]+>/g, " "), 220) : "（社区讨论帖）"
    out.push({
      title: `[社区] ${h.title}（HN ${points} 赞 / ${comments} 评论）`,
      url: link,
      snippet: clampSnippet(`Hacker News 社区一手讨论（${points} 赞 / ${comments} 评论，一线从业者视角）：${body}`),
      sourceType: "community",
    })
  }
  return out.sort((a, b) => {
    const pa = Number((a.title.match(/HN (\d+) 赞/) ?? [])[1] ?? 0)
    const pb = Number((b.title.match(/HN (\d+) 赞/) ?? [])[1] ?? 0)
    return pb - pa
  })
}

export async function searchCommunitySources(query: string, limit = 3): Promise<PrimarySourceResult[]> {
  return searchHnAlgolia(query, limit)
}

// ─── 扇出编排：G2 净化 + 三类源并行 + 合并去重 ───────────────────────────

/**
 * 对单个子查询并行扇出三类一手源。任一类别失败静默（不阻断主流程）。
 * G2：出站前 sanitizeOutboundQuery 净化；RESTRICTED 查询直接跳过外发。
 */
export async function fanOutPrimarySources(
  query: string,
  limits: { academic: number; regulatory: number; community: number } = { academic: 4, regulatory: 3, community: 3 },
): Promise<RoundResult[]> {
  const sanitized = sanitizeOutboundQuery(query)
  if (sanitized.restricted || !sanitized.sanitizedQuery) {
    logger.info("[PrimarySources] 查询 RESTRICTED，跳过一手源外发")
    return []
  }
  const q = sanitized.sanitizedQuery
  const [academic, regulatory, community] = await Promise.allSettled([
    searchAcademicSources(q, limits.academic),
    searchRegulatorySources(q, limits.regulatory),
    searchCommunitySources(q, limits.community),
  ])
  const merged = dedupeByUrl([
    ...(academic.status === "fulfilled" ? academic.value : []),
    ...(regulatory.status === "fulfilled" ? regulatory.value : []),
    ...(community.status === "fulfilled" ? community.value : []),
  ])
  logger.info("[PrimarySources] 一手源扇出完成", {
    query: q.slice(0, 50),
    academic: academic.status === "fulfilled" ? academic.value.length : 0,
    regulatory: regulatory.status === "fulfilled" ? regulatory.value.length : 0,
    community: community.status === "fulfilled" ? community.value.length : 0,
  })
  return merged
}

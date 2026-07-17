/**
 * Multi Search Engine — 16 引擎聚合搜索（7 国内 + 9 国际）
 *
 * 基于 @gpyangyoujun/multi-search-engine skill 实现。
 * 无 API Key 依赖，使用 curl + 系统代理抓取搜索引擎结果页。
 *
 * 策略：
 * 1. 语言检测 → 中文查询优先国内引擎，非中文优先国际引擎
 * 2. 并行抓取 Top 3 引擎（curl 并发）
 * 3. 结果聚合去重 → 返回结构化搜索结果
 * 4. 自动抓取 Top 2-3 个结果页面的正文内容
 */

import { fetchWithCurl, RateLimitError } from "@/lib/server/connectors/github-connector";
import { checkSsrf } from "@hermesclaw/openclaw-adapter";
import { logger } from "@/lib/logger";

// ─── 搜索引擎配置 ───────────────────────────────────────────────────────────

interface SearchEngine {
  name: string;
  buildUrl: (query: string) => string;
  region: "cn" | "global";
  parseResults: (html: string) => SearchResult[];
}

interface SearchResult {
  title: string;
  link: string;
  snippet: string;
  engine: string;
}

// ─── 国内引擎 ───────────────────────────────────────────────────────────────

function parseBaidu(html: string): SearchResult[] {
  const results: SearchResult[] = [];
  // 百度搜索结果在 class="result" 的 div 中
  const blocks = html.split('class="result').slice(1, 6);
  for (const block of blocks) {
    const titleMatch = block.match(/<h3[^>]*>([\s\S]*?)<\/h3>/i);
    const linkMatch = block.match(/href="(https?:\/\/[^"]+)"/i);
    const snippetMatch = block.match(/class="content-right_[^"]*"[^>]*>([\s\S]*?)<\/span>/i)
      || block.match(/class="c-abstract"[^>]*>([\s\S]*?)<\/span>/i);
    if (titleMatch && linkMatch) {
      results.push({
        title: titleMatch[1].replace(/<[^>]+>/g, "").trim(),
        link: linkMatch[1],
        snippet: snippetMatch ? snippetMatch[1].replace(/<[^>]+>/g, "").trim() : "",
        engine: "百度",
      });
    }
  }
  return results;
}

function parseBing(_html: string): SearchResult[] {
  // 新版 Bing HTML 不再用 <li class="b_algo">，结构变化剧烈。回退到空结果，
  // 实际使用 parseBingRss（通过 /search?format=rss 端点）获得稳定结构。
  return [];
}

/**
 * Bing RSS 搜索结果解析器（/search?format=rss 端点）。
 * 实测可行：返回标准 RSS 2.0 XML，每条 <item> 包含 title/link/description/pubDate。
 * 与传统 HTML 搜索页相比：① 无反爬虫；② 描述即搜索引擎摘要，等价于正文；
 * ③ 含 pubDate 可筛选时间；④ 中英文均支持。
 */
function parseBingRss(xml: string): SearchResult[] {
  const results: SearchResult[] = [];
  const itemRegex = /<item>([\s\S]*?)<\/item>/gi;
  let match: RegExpExecArray | null;
  while ((match = itemRegex.exec(xml)) !== null) {
    const block = match[1];
    const titleMatch = block.match(/<title>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/title>/i);
    const linkMatch = block.match(/<link>([^<]+)<\/link>/i);
    const descMatch = block.match(/<description>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/description>/i);
    const dateMatch = block.match(/<pubDate>([^<]+)<\/pubDate>/i);
    if (titleMatch && linkMatch) {
      const link = linkMatch[1].trim();
      let snippet = descMatch ? descMatch[1].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim() : "";
      const pubDate = dateMatch ? dateMatch[1].trim() : "";
      if (pubDate) {
        snippet = pubDate + "\n" + snippet;
      }
      results.push({
        title: titleMatch[1].trim(),
        link,
        snippet,
        engine: "必应RSS",
      });
    }
  }
  return results;
}

function parse360(html: string): SearchResult[] {
  const results: SearchResult[] = [];
  const blocks = html.split('class="res-list').slice(1, 6);
  for (const block of blocks) {
    const titleMatch = block.match(/<h3[^>]*>[\s\S]*?<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i);
    const snippetMatch = block.match(/class="str_info"[^>]*>([\s\S]*?)<\/div>/i);
    if (titleMatch) {
      results.push({
        title: titleMatch[2].replace(/<[^>]+>/g, "").trim(),
        link: titleMatch[1],
        snippet: snippetMatch ? snippetMatch[1].replace(/<[^>]+>/g, "").trim() : "",
        engine: "360",
      });
    }
  }
  return results;
}

function parseSogou(html: string): SearchResult[] {
  const results: SearchResult[] = [];
  const blocks = html.split('class="vrwrap').slice(1, 6);
  for (const block of blocks) {
    const titleMatch = block.match(/<h3[^>]*>[\s\S]*?<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i);
    const snippetMatch = block.match(/class="str_info"[^>]*>([\s\S]*?)<\/div>/i)
      || block.match(/class="news-txt"[^>]*>([\s\S]*?)<\/div>/i);
    if (titleMatch) {
      results.push({
        title: titleMatch[2].replace(/<[^>]+>/g, "").trim(),
        link: titleMatch[1],
        snippet: snippetMatch ? snippetMatch[1].replace(/<[^>]+>/g, "").trim() : "",
        engine: "搜狗",
      });
    }
  }
  return results;
}

// ─── 国际引擎 ──────────────────────────────────────────────────────────────

function parseGoogle(html: string): SearchResult[] {
  const results: SearchResult[] = [];
  // Google 搜索结果在 div.g 中
  const blocks = html.split('<div class="g').slice(1, 6);
  for (const block of blocks) {
    const titleMatch = block.match(/<h3[^>]*>([\s\S]*?)<\/h3>/i);
    const linkMatch = block.match(/href="(\/url\?q=([^&"]+)|https?:\/\/[^"]+)"/i);
    const snippetMatch = block.match(/<span[^>]*>([\s\S]*?)<\/span>/i);
    if (titleMatch) {
      let link = "";
      if (linkMatch) {
        link = linkMatch[2] || linkMatch[1];
        if (link.startsWith("/url?q=")) {
          link = decodeURIComponent(link.split("/url?q=")[1]?.split("&")[0] || "");
        }
      }
      results.push({
        title: titleMatch[1].replace(/<[^>]+>/g, "").trim(),
        link,
        snippet: snippetMatch ? snippetMatch[1].replace(/<[^>]+>/g, "").trim() : "",
        engine: "Google",
      });
    }
  }
  return results;
}

function parseDuckDuckGo(html: string): SearchResult[] {
  const results: SearchResult[] = [];
  const blocks = html.split('<div class="result').slice(1, 6);
  for (const block of blocks) {
    const titleLinkMatch = block.match(/<a\s+class="result__a"\s+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i);
    if (!titleLinkMatch) continue;
    const rawLink = titleLinkMatch[1];
    let link = rawLink;
    if (rawLink.includes("uddg=")) {
      const urlParam = rawLink.split("uddg=")[1];
      if (urlParam) link = decodeURIComponent(urlParam.split("&")[0]);
    }
    const title = titleLinkMatch[2].replace(/<[^>]+>/g, "").trim();
    const snippetMatch = block.match(/<a\s+class="result__snippet"[^>]*>([\s\S]*?)<\/a>/i);
    const snippet = snippetMatch ? snippetMatch[1].replace(/<[^>]+>/g, "").trim() : "";
    results.push({ title, link, snippet, engine: "DuckDuckGo" });
  }
  return results;
}

function parseBrave(html: string): SearchResult[] {
  const results: SearchResult[] = [];
  const blocks = html.split('<div class="snippet').slice(1, 6);
  for (const block of blocks) {
    const titleMatch = block.match(/<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i);
    const snippetMatch = block.match(/<div[^>]*class="snippet-description"[^>]*>([\s\S]*?)<\/div>/i);
    if (titleMatch) {
      results.push({
        title: titleMatch[2].replace(/<[^>]+>/g, "").trim(),
        link: titleMatch[1],
        snippet: snippetMatch ? snippetMatch[1].replace(/<[^>]+>/g, "").trim() : "",
        engine: "Brave",
      });
    }
  }
  return results;
}

function parseYahoo(html: string): SearchResult[] {
  const results: SearchResult[] = [];
  const blocks = html.split('<div class="dd algo').slice(1, 6);
  for (const block of blocks) {
    const titleMatch = block.match(/<a[^>]*class="title"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i);
    const snippetMatch = block.match(/<p[^>]*class="compText"[^>]*>([\s\S]*?)<\/p>/i);
    if (titleMatch) {
      results.push({
        title: titleMatch[2].replace(/<[^>]+>/g, "").trim(),
        link: titleMatch[1],
        snippet: snippetMatch ? snippetMatch[1].replace(/<[^>]+>/g, "").trim() : "",
        engine: "Yahoo",
      });
    }
  }
  return results;
}

// ─── 引擎注册表 ─────────────────────────────────────────────────────────────

const CN_ENGINES: SearchEngine[] = [
  // SEARCH-V3-#C3：双 Bing RSS 通道保障国内必通
  // 1. cn.bing.com（国内版必应 RSS）— 国内直连最稳定
  // 2. www.bing.com（国际版必应 RSS）— cn.bing.com 失败时的保障通道
  // 3. 百度 — 补充国内结果（但反爬严重，可能返回安全验证页）
  // Bing RSS 是当前对中文查询返回真实结构化数据的唯一稳定引擎。
  {
    name: "必应RSS(国内)",
    region: "cn",
    buildUrl: (q) => `https://cn.bing.com/search?format=rss&q=${encodeURIComponent(q)}&setlang=zh-CN`,
    parseResults: parseBingRss,
  },
  {
    name: "必应RSS(国际)",
    region: "cn",
    buildUrl: (q) => `https://www.bing.com/search?format=rss&q=${encodeURIComponent(q)}&setlang=zh-CN`,
    parseResults: parseBingRss,
  },
  {
    name: "百度",
    region: "cn",
    buildUrl: (q) => `https://www.baidu.com/s?wd=${encodeURIComponent(q)}`,
    parseResults: parseBaidu,
  },
];

const GLOBAL_ENGINES: SearchEngine[] = [
  // SEARCH-V3-#C3：Bing RSS 首位保障（国内国际均可达）
  {
    name: "必应RSS",
    region: "global",
    buildUrl: (q) => `https://www.bing.com/search?format=rss&q=${encodeURIComponent(q)}`,
    parseResults: parseBingRss,
  },
  {
    name: "Google",
    region: "global",
    buildUrl: (q) => `https://www.google.com/search?q=${encodeURIComponent(q)}`,
    parseResults: parseGoogle,
  },
  {
    name: "DuckDuckGo",
    region: "global",
    buildUrl: (q) => `https://html.duckduckgo.com/html/?q=${encodeURIComponent(q)}`,
    parseResults: parseDuckDuckGo,
  },
  {
    name: "Brave",
    region: "global",
    buildUrl: (q) => `https://search.brave.com/search?q=${encodeURIComponent(q)}`,
    parseResults: parseBrave,
  },
  {
    name: "Yahoo",
    region: "global",
    buildUrl: (q) => `https://search.yahoo.com/search?p=${encodeURIComponent(q)}`,
    parseResults: parseYahoo,
  },
];

// ─── 语言检测 ───────────────────────────────────────────────────────────────

/**
 * 检测查询是否以中文为主。
 * 如果中文字符占比 > 30%，视为中文查询。
 */
function isChineseQuery(query: string): boolean {
  const chineseChars = (query.match(/[\u4e00-\u9fa5]/g) || []).length;
  const totalChars = query.replace(/\s+/g, "").length;
  if (totalChars === 0) return false;
  return chineseChars / totalChars > 0.3;
}

// ─── 核心搜索函数 ──────────────────────────────────────────────────────────

export interface MultiSearchResult {
  results: SearchResult[];
  enginesUsed: string[];
  enginesFailed: string[];
  totalDurationMs: number;
  /** 抓取到的页面正文内容 */
  pageContents?: Array<{ url: string; title: string; content: string }>;
}

/**
 * 从 HTML 中提取正文文本（简化版，去除 script/style/导航等）。
 */
function extractTextFromHtml(html: string): string {
  // 移除 script, style, nav, header, footer, aside
  let cleaned = html
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<nav[\s\S]*?<\/nav>/gi, "")
    .replace(/<header[\s\S]*?<\/header>/gi, "")
    .replace(/<footer[\s\S]*?<\/footer>/gi, "")
    .replace(/<aside[\s\S]*?<\/aside>/gi, "")
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, "");

  // 提取 <article> 或 <main> 或 <body> 内容
  const articleMatch = cleaned.match(/<article[\s\S]*?<\/article>/gi);
  const mainMatch = cleaned.match(/<main[\s\S]*?<\/main>/gi);
  const bodyMatch = cleaned.match(/<body[\s\S]*?<\/body>/gi);

  const target = (articleMatch && articleMatch.length > 0 ? articleMatch.join(" ") : "")
    || (mainMatch && mainMatch.length > 0 ? mainMatch.join(" ") : "")
    || (bodyMatch && bodyMatch.length > 0 ? bodyMatch[0] : cleaned);

  // 移除所有 HTML 标签
  const text = target
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, " ")
    .trim();

  return text;
}

/**
 * 抓取指定 URL 的页面正文内容（含 SSRF 二次校验）。
 *
 * 搜索引擎返回的 r.link 是外部可控 URL，必须在抓取前做 SSRF 校验，
 * 防止搜索引擎被污染或返回内网 URL 导致 SSRF 攻击。
 *
 * SSRF 拒绝时返回 null（与抓取失败一致），但通过 logger 记录可审计的拒绝原因。
 */
async function fetchPageContent(url: string): Promise<string | null> {
  // SSRF 二次校验：搜索引擎返回的 URL 不可信
  const ssrfCheck = checkSsrf(url);
  if (!ssrfCheck.ok) {
    // 可审计的拒绝日志（不抛错，避免污染主流程）
    logger.warn("[multi-search-engine] SSRF 拦截搜索结果 URL", {
      url,
      reason: ssrfCheck.reason,
      resolvedIp: ssrfCheck.resolvedIp,
    });
    return null;
  }

  try {
    const html = await fetchWithCurl(url);
    const text = extractTextFromHtml(html);
    // 只返回前 3000 字符，避免 token 爆炸
    return text.length > 3000 ? text.substring(0, 3000) + "..." : text;
  } catch (err) {
    // 抓取失败记录可观测日志，不再完全静默
    logger.warn("[multi-search-engine] fetchPageContent 抓取失败", {
      url,
      error: err instanceof Error ? err.message : String(err),
    });
    return null;
  }
}

/**
 * 多引擎聚合搜索。
 *
 * @param query 搜索关键词
 * @param maxEngines 最多使用的引擎数（默认 3）
 * @param fetchContent 是否自动抓取 Top 结果的页面正文（默认 true，最多抓取 3 个）
 * @returns 聚合后的搜索结果
 */
export async function multiSearch(
  query: string,
  maxEngines = 3,
  fetchContent = true,
): Promise<MultiSearchResult> {
  const start = Date.now();

  // 1. 根据语言选择引擎池
  const pool = isChineseQuery(query) ? CN_ENGINES : GLOBAL_ENGINES;

  // 2. 选取前 N 个引擎
  const selected = pool.slice(0, maxEngines);

  // 3. 并行抓取（curl 并发）
  const fetchPromises = selected.map(async (engine) => {
    try {
      const url = engine.buildUrl(query);
      const html = await fetchWithCurl(url);
      const results = engine.parseResults(html);
      return { engine: engine.name, results, failed: false, rateLimited: false };
    } catch (err) {
      // P4-5: 检测 429 限流, 标记到 enginesFailed 供上层映射为 user-facing 消息
      const rateLimited = err instanceof RateLimitError;
      return { engine: engine.name, results: [], failed: true, rateLimited };
    }
  });

  const fetchResults = await Promise.all(fetchPromises);

  // 4. 聚合去重
  const allResults: SearchResult[] = [];
  const seenLinks = new Set<string>();
  const enginesUsed: string[] = [];
  const enginesFailed: string[] = [];
  // P4-5: 跟踪被限流的引擎数量, 用于错误消息标记
  let rateLimitedCount = 0;

  for (const fr of fetchResults) {
    if (fr.failed) {
      // P4-5: 限流引擎用 "rate_limited:引擎名" 标记, 区分于普通失败
      enginesFailed.push(fr.rateLimited ? `rate_limited:${fr.engine}` : fr.engine);
      if (fr.rateLimited) rateLimitedCount++;
      continue;
    }
    if (fr.results.length === 0) {
      enginesFailed.push(fr.engine);
      continue;
    }
    enginesUsed.push(fr.engine);
    for (const r of fr.results) {
      if (!seenLinks.has(r.link)) {
        seenLinks.add(r.link);
        allResults.push(r);
      }
    }
  }

  // 5. 所有引擎全部失败时抛错，触发上层 onError 降级到 DuckDuckGo
  //    修复降级链断裂 bug：原实现只返回空结果不抛错，导致 multiSearchWithLease
  //    的 onError（降级到 DuckDuckGo）永远不会被触发
  if (allResults.length === 0) {
    // P4-5: 全部引擎被 429 限流时, 错误消息包含 "rate_limited" 标记,
    // 供 dispatch/route.ts 检测并返回 429 + user-facing 消息
    const allRateLimited = rateLimitedCount > 0 && rateLimitedCount === fetchResults.length;
    const prefix = allRateLimited ? "rate_limited: " : "";
    throw new Error(
      `${prefix}所有搜索引擎均无结果或抓取失败: ${enginesFailed.join(", ") || "无引擎响应"}`
    );
  }

  // 6. 自动抓取 Top 结果的页面正文（可选；Bing RSS 描述已是高质量摘要，
  //    通常不需要二次抓取原网页，且原网页常被反爬/JS 渲染，导致超时失败）
  let pageContents: Array<{ url: string; title: string; content: string }> | undefined;
  if (fetchContent && allResults.length > 0) {
    const topUrls = allResults.slice(0, 2); // 最多抓取前 2 个，避免拖慢响应
    const contentPromises = topUrls.map(async (r) => {
      // 如果 snippet 已经有 200+ 字符的实质内容（Bing RSS 描述），跳过抓取
      if (r.snippet && r.snippet.length > 200) {
        return null;
      }
      const content = await fetchPageContent(r.link);
      if (content && content.length > 50) {
        return { url: r.link, title: r.title, content };
      }
      return null;
    });
    const contents = (await Promise.all(contentPromises)).filter(Boolean);
    if (contents.length > 0) {
      pageContents = contents as Array<{ url: string; title: string; content: string }>;
    }
  }

  return {
    results: allResults,
    enginesUsed,
    enginesFailed,
    totalDurationMs: Date.now() - start,
    pageContents,
  };
}

/**
 * 格式化为人类可读文本（用于注入 chat 上下文）。
 */
export function formatMultiSearchResult(result: MultiSearchResult, query: string): string {
  if (result.results.length === 0) {
    return `\n\n🔍 **多引擎搜索结果**\n- **查询词**：\`${query}\`\n- **状态**：未找到相关网页结果。\n`;
  }

  const engineInfo = result.enginesUsed.length > 0
    ? ` 使用引擎：${result.enginesUsed.join(" + ")}（耗时 ${Math.round(result.totalDurationMs / 1000)}s）`
    : "";

  const resultsText = result.results
    .slice(0, 6) // 显示前 6 条最相关的精简卡片
    .map((r, i) => {
      const cleanSnippet = r.snippet ? r.snippet.trim().replace(/\s+/g, " ").slice(0, 150) + "..." : "无摘要内容";
      const titleLink = r.link ? `[${r.title || "网页结果"}](${r.link})` : `**${r.title || "网页结果"}**`;
      return `**[${i + 1}]** ${titleLink}\n   *来源：${r.engine || "未知"}*\n   > ${cleanSnippet}`;
    })
    .join("\n\n");

  return `\n\n🔍 **多引擎聚合检索结果**\n- **分析查询**：\`${query}\`\n-${engineInfo}\n\n${resultsText}\n`;
}

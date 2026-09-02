/**
 * Multi Search Engine — 10 引擎聚合搜索（5 国内 + 5 国际）
 *
 * 基于 @gpyangyoujun/multi-search-engine skill 实现。
 * 无 API Key 依赖，使用 curl + 系统代理抓取搜索引擎结果页。
 *
 * 策略：
 * 1. 语言检测 → 中文查询优先国内引擎，非中文优先国际引擎
 * 2. 并行抓取 Top 3 引擎（curl 并发）
 * 3. 结果聚合去重 → 返回结构化搜索结果
 * 4. 自动抓取 Top 2-3 个结果页面的正文内容
 *
 * SEARCH-V3-#C6 修复：激活死代码（parse360 + parseSogou），修正注释 16→10 引擎。
 */

import { fetchWithCurl } from "@/lib/server/connectors/github-connector";
import { sanitizeOutboundQuery } from "./outbound-query-sanitizer";
import { resolveExternalSearchPolicy, isClassificationAllowed } from "./external-search-policy";
import { browserFetchText, isBrowserFetchAvailable } from "./browser-fetch";

// ─── 搜索引擎配置 ───────────────────────────────────────────────────────────

interface SearchEngine {
  name: string;
  buildUrl: (query: string) => string;
  region: "cn" | "global";
  parseResults: (html: string) => SearchResult[];
}

export interface SearchResult {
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
export function parseBingRss(xml: string): SearchResult[] {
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
  // 4. 360 搜索 — 国内补充引擎（SEARCH-V3-#C6 激活）
  // 5. 搜狗 — 国内补充引擎（SEARCH-V3-#C6 激活）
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
    // SEARCH-GEO-#1: 加 cc=CN 国家代码,避免中文查询命中法语/非中文页面
    buildUrl: (q) => `https://www.bing.com/search?format=rss&q=${encodeURIComponent(q)}&setlang=zh-CN&cc=CN`,
    parseResults: parseBingRss,
  },
  {
    name: "百度",
    region: "cn",
    buildUrl: (q) => `https://www.baidu.com/s?wd=${encodeURIComponent(q)}`,
    parseResults: parseBaidu,
  },
  {
    name: "360",
    region: "cn",
    buildUrl: (q) => `https://www.so.com/s?q=${encodeURIComponent(q)}`,
    parseResults: parse360,
  },
  {
    name: "搜狗",
    region: "cn",
    buildUrl: (q) => `https://www.sogou.com/web?query=${encodeURIComponent(q)}`,
    parseResults: parseSogou,
  },
];

const GLOBAL_ENGINES: SearchEngine[] = [
  // SEARCH-V3-#C3：Bing RSS 首位保障（国内国际均可达）
  {
    name: "必应RSS",
    region: "global",
    // SEARCH-GEO-#1: 国际版也加 cc=CN,与国内版保持一致,避免命中非中文页面
    buildUrl: (q) => `https://www.bing.com/search?format=rss&q=${encodeURIComponent(q)}&cc=CN`,
    parseResults: parseBingRss,
  },
  // SEARCH-V3-#C8: Google HTML 抓取已移除 — 从大陆机房/代理 IP 直抓 google.com/search
  // 会 100% 触发 reCAPTCHA，返回 "Our systems have detected unusual traffic" 页面。
  // 替代方案：Bing RSS + Brave + Yahoo + DuckDuckGo 四引擎组合覆盖国际搜索需求。
  // 如需高质量 Google 结果，应使用 Tavily API（已配置）或 Google Custom Search JSON API。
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
  {
    name: "DuckDuckGo",
    region: "global",
    // SEARCH-GEO-#1: 加 kl=cn-zh 区域参数,默认 kl=wt-wt(全球)会返回法语等非中文结果
    buildUrl: (q) => `https://html.duckduckgo.com/html/?q=${encodeURIComponent(q)}&kl=cn-zh`,
    parseResults: parseDuckDuckGo,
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
  const cleaned = html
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
 * 抓取指定 URL 的页面正文内容。
 */
async function fetchPageContent(url: string): Promise<string | null> {
  // 1. 优先用 Exa web_fetch_exa（免代理，高质量 Markdown，阿里云直连）
  //    10s 超时：Exa 服务端抓取通常 1-3s，10s 足够，超时则降级
  try {
    const { exaFetch, isExaAvailable } = await import("./exa-mcp-client");
    if (isExaAvailable()) {
      const results = await Promise.race([
        exaFetch([url], 3000),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error("Exa fetch 超时 10s")), 10000),
        ),
      ]);
      if (results.length > 0 && results[0].content.length > 50) {
        const content = results[0].content;
        return content.length > 3000 ? content.substring(0, 3000) + "..." : content;
      }
    }
  } catch {
    // Exa 失败或超时，降级到 curl
  }

  // 2. 降级：curl + HTML 解析（原有逻辑，保持不变）
  const channelErrors: string[] = [];
  try {
    const html = await fetchWithCurl(url);
    const text = extractTextFromHtml(html);
    if (text.length > 0) {
      // 只返回前 3000 字符，避免 token 爆炸
      return text.length > 3000 ? text.substring(0, 3000) + "..." : text;
    }
    channelErrors.push("curl: 正文为空");
  } catch (err) {
    channelErrors.push(`curl: ${(err as Error).message ?? String(err)}`.slice(0, 150));
  }

  // 3. 终极降级：动态浏览器抓取（Chromium 指纹，绕过 curl 被反爬拦截的站点）
  if (isBrowserFetchAvailable()) {
    try {
      const res = await browserFetchText(url);
      if (res.ok) {
        const text = extractTextFromHtml(res.text);
        if (text.length > 0) {
          console.log(`[MultiSearch] 页面正文动态浏览器通道命中 (${res.via}): ${url.slice(0, 100)}`);
          return text.length > 3000 ? text.substring(0, 3000) + "..." : text;
        }
        channelErrors.push(`browser(${res.via}): 正文为空`);
      } else {
        channelErrors.push(`browser: ${res.error ?? "未知错误"}`.slice(0, 150));
      }
    } catch (err) {
      channelErrors.push(`browser: ${(err as Error).message ?? String(err)}`.slice(0, 150));
    }
  }

  if (channelErrors.length > 0) {
    console.warn(
      `[MultiSearch] 页面正文抓取全通道失败 ${url.slice(0, 100)} → ${channelErrors.join(" | ")}`,
    );
  }
  return null;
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
  options?: { workspaceId?: string },
): Promise<MultiSearchResult> {
  const start = Date.now();

  // G5：解析工作空间外发策略；未提供 workspaceId → 默认全开+PUBLIC（历史调用行为不变）
  const policy = await resolveExternalSearchPolicy(options?.workspaceId);

  // 1. 根据语言选择引擎池
  const pool = isChineseQuery(query) ? CN_ENGINES : GLOBAL_ENGINES;

  // 2. 选取前 N 个引擎
  const selected = pool.slice(0, maxEngines);

  // 3. 并行抓取（curl 并发）+ Exa 语义搜索并行启动
  //    Exa 与现有引擎同时执行，不串行等待，总延迟由最慢的引擎决定
  const exaSearchPromise = (async () => {
    try {
      const { exaSearch, isExaAvailable } = await import("./exa-mcp-client");
      if (!isExaAvailable()) return [];
      // G5/G2：租户外发关闭或分类超阈值 → 跳过 Exa 外发
      if (!policy.enabled) return [];
      const exaGate = sanitizeOutboundQuery(query);
      if (exaGate.restricted) return [];
      if (options?.workspaceId && !isClassificationAllowed(exaGate.classification, policy.classificationCeiling)) return [];
      return await exaSearch(exaGate.sanitizedQuery, 5);
    } catch {
      return [];
    }
  })();

  // 首选源：TinyFish Search（G2/G5 门控在 client 内部执行；失败静默降级）
  //   并行启动，结果 unshift 到 allResults 最前（优先于 Exa 与 RSS 引擎）
  const tinyfishPromise = (async () => {
    try {
      const { tinyfishSearch, isTinyfishAvailable } = await import("./tinyfish-client");
      if (!isTinyfishAvailable()) return [];
      return await tinyfishSearch(query, { maxResults: 5, workspaceId: options?.workspaceId });
    } catch {
      return [];
    }
  })();

  const fetchPromises = selected.map(async (engine) => {
    try {
      const url = engine.buildUrl(query);
      const html = await fetchWithCurl(url);
      const results = engine.parseResults(html);
      return { engine: engine.name, results, failed: false };
    } catch {
      return { engine: engine.name, results: [], failed: true };
    }
  });

  const fetchResults = await Promise.all(fetchPromises);

  // 4. 聚合去重
  const allResults: SearchResult[] = [];
  const seenLinks = new Set<string>();
  const enginesUsed: string[] = [];
  const enginesFailed: string[] = [];

  for (const fr of fetchResults) {
    if (fr.failed) {
      enginesFailed.push(fr.engine);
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

  // 稳定性修复 3（2026-08-08）：部分引擎失败时记录日志（可观测性）
  //   仅在有成功结果但部分引擎失败时记录，便于排查引擎稳定性问题
  if (enginesFailed.length > 0 && allResults.length > 0) {
    try {
      const { logger } = await import("@/lib/logger");
      logger.info("multiSearch 部分引擎失败", {
        query: query.slice(0, 100),
        enginesUsed,
        enginesFailed,
        resultCount: allResults.length,
        durationMs: Date.now() - start,
      });
    } catch {
      // logger 导入失败时静默降级
    }
  }

  // 4.5 Exa 语义搜索结果合并（与现有引擎并行执行，此处 await 结果）
  //     Exa 在阿里云上海免代理可达、免 API Key，返回高质量语义搜索结果
  //     失败时静默降级（不加入 enginesFailed，避免触发上层 onError 抛错）
  //     Exa 结果优先排序（unshift 到前面），因为语义搜索质量高于 RSS
  try {
    const exaResults = await exaSearchPromise;
    const exaToAdd: SearchResult[] = [];
    for (const r of exaResults) {
      if (!seenLinks.has(r.url)) {
        seenLinks.add(r.url);
        exaToAdd.push({
          title: r.title,
          link: r.url,
          snippet: r.snippet,
          engine: "Exa",
        });
      }
    }
    if (exaToAdd.length > 0) {
      allResults.unshift(...exaToAdd);
      enginesUsed.push("Exa");
    }
  } catch {
    // Exa 失败不影响现有搜索流程
  }

  // 4.6 TinyFish 首选源结果合并（unshift 到最前，优先于 Exa 与 RSS 引擎）
  //     TinyFish 在 client 内部已执行 G2 合规脱敏门（RESTRICTED 阻断 / PII 脱敏）
  try {
    const tinyfishResults = await tinyfishPromise;
    const tfToAdd: SearchResult[] = [];
    for (const r of tinyfishResults) {
      if (!seenLinks.has(r.url)) {
        seenLinks.add(r.url);
        tfToAdd.push({
          title: r.title,
          link: r.url,
          snippet: r.snippet,
          engine: "TinyFish",
        });
      }
    }
    if (tfToAdd.length > 0) {
      allResults.unshift(...tfToAdd);
      enginesUsed.push("TinyFish");
    }
  } catch {
    // TinyFish 失败不影响现有搜索流程
  }

  // 5. 所有引擎全部失败时的稳定性修复（2026-08-08）
  //    原实现：抛错 → 上层 catch 后显示"搜索失败"，但注释声称的"降级到 DuckDuckGo"
  //    在 chat-search-bridge.ts 和 chat-connector-service.ts 中均未实现
  //    修复方案：不抛错，返回空结果 + enginesFailed 列表
  //    原因：
  //    a) 抛错会导致 chat 对话中断，用户体验差
  //    b) 上层调用方（deep-research-engine.ts）有自己的降级链（multiSearch→Tavily→DDG）
  //    c) 返回空结果让上层决定如何处理（显示"无结果"或降级到其他引擎）
  //    d) 不破坏现有功能：上层调用方原本就 catch 了 multiSearch 的错误
  if (allResults.length === 0) {
    // 稳定性修复 3：记录失败日志（可观测性）
    //   之前 enginesFailed 不落库、不日志，无法排查搜索失败原因
    //   现在通过 logger.warn 记录，便于后续添加失败率告警
    try {
      const { logger } = await import("@/lib/logger");
      logger.warn("multiSearch 所有引擎无结果", {
        query: query.slice(0, 100),
        enginesFailed,
        enginesUsed,
        durationMs: Date.now() - start,
      });
    } catch {
      // logger 导入失败时降级到 console.warn
      console.warn(`[multiSearch] 所有引擎无结果: query="${query.slice(0, 50)}" failed=[${enginesFailed.join(",")}]`);
    }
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

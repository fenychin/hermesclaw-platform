/**
 * Exa MCP Client — 通过 MCP 协议调用 Exa 语义搜索 + 网页全文抓取
 *
 * 设计要点：
 * 1. Session 复用：进程内维护 MCP session（initialize 一次，后续复用），减少 HTTP 往返
 * 2. 内存 LRU 缓存：30 分钟 TTL，避免重复查询打 Exa
 * 3. 被动健康检查：连续失败自动降级（30 分钟冷却），恢复后自动重试
 * 4. 免代理：mcp.exa.ai 在阿里云上海可直连（实测验证）
 * 5. 免 API Key：Exa 官方 MCP 端点免费开放
 *
 * 调用方式：HTTP JSON-RPC over Streamable HTTP
 *   POST https://mcp.exa.ai/mcp
 *   Header: Accept: application/json, text/event-stream
 *   Body: {"jsonrpc":"2.0","id":N,"method":"tools/call","params":{...}}
 *
 * Exa 提供两个工具：
 *   - web_search_exa: 语义搜索，返回 Title/URL/Published/Author/Highlights
 *   - web_fetch_exa:  网页全文抓取，返回 Markdown
 */

import { logger } from "@/lib/logger";

// ─── 类型 ─────────────────────────────────────────────────────────────

export interface ExaSearchResult {
  title: string;
  url: string;
  snippet: string;
  publishedDate?: string;
  author?: string;
}

export interface ExaFetchResult {
  url: string;
  content: string;
  searchTimeMs?: number;
}

interface McpSession {
  sessionId: string | null;
  initializedAt: number;
  lastUsedAt: number;
}

interface HealthState {
  consecutiveFailures: number;
  lastFailureAt: number;
  cooledDownUntil: number; // 降级冷却到期时间戳
}

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

// ─── 常量 ─────────────────────────────────────────────────────────────

const EXA_MCP_URL = "https://mcp.exa.ai/mcp";
const CLIENT_INFO = { name: "orrix", version: "1.0" };
const PROTOCOL_VERSION = "2024-11-05";

const SESSION_TTL_MS = 5 * 60 * 1000;          // session 5 分钟过期
const SESSION_IDLE_MS = 3 * 60 * 1000;         // 3 分钟未使用重新 initialize
const REQUEST_TIMEOUT_MS = 30_000;              // 单次请求超时
const CACHE_TTL_MS = 30 * 60 * 1000;           // 缓存 30 分钟
const CACHE_MAX_ENTRIES = 500;                  // 最多 500 条缓存
const HEALTH_FAIL_THRESHOLD = 3;                // 连续 3 次失败触发降级
const HEALTH_COOLDOWN_MS = 30 * 60 * 1000;     // 降级冷却 30 分钟

// ─── 进程内单例（避免 Next.js hot reload 丢失） ─────────────────────────

interface ExaGlobalState {
  session: McpSession | null;
  health: HealthState;
  cache: Map<string, CacheEntry<unknown>>;
}

function getExaState(): ExaGlobalState {
  const g = globalThis as unknown as { __exaMcpState?: ExaGlobalState };
  if (!g.__exaMcpState) {
    g.__exaMcpState = {
      session: null,
      health: {
        consecutiveFailures: 0,
        lastFailureAt: 0,
        cooledDownUntil: 0,
      },
      cache: new Map(),
    };
  }
  return g.__exaMcpState;
}

// ─── 健康检查 ─────────────────────────────────────────────────────────

/**
 * Exa 是否当前可用（未被降级）。
 * 降级冷却期内返回 false，冷却到期后自动恢复（允许重试）。
 */
export function isExaAvailable(): boolean {
  const state = getExaState();
  // 冷却期已过，自动恢复
  if (state.health.cooledDownUntil > 0 && Date.now() >= state.health.cooledDownUntil) {
    state.health.cooledDownUntil = 0;
    state.health.consecutiveFailures = 0;
  }
  return state.health.cooledDownUntil === 0;
}

/**
 * 获取 Exa 健康状态（供 /api/search/health 端点使用）。
 */
export function getExaHealthStatus(): {
  available: boolean;
  consecutiveFailures: number;
  cooledDownUntil: number | null;
  cooldownRemainingMs: number;
} {
  const state = getExaState();
  const available = isExaAvailable();
  return {
    available,
    consecutiveFailures: state.health.consecutiveFailures,
    cooledDownUntil: state.health.cooledDownUntil || null,
    cooldownRemainingMs: available ? 0 : Math.max(0, state.health.cooledDownUntil - Date.now()),
  };
}

function recordSuccess(): void {
  const state = getExaState();
  state.health.consecutiveFailures = 0;
  state.health.cooledDownUntil = 0;
}

function recordFailure(): void {
  const state = getExaState();
  state.health.consecutiveFailures++;
  state.health.lastFailureAt = Date.now();
  if (state.health.consecutiveFailures >= HEALTH_FAIL_THRESHOLD) {
    state.health.cooledDownUntil = Date.now() + HEALTH_COOLDOWN_MS;
    logger.warn("[ExaMCP] 连续失败触发降级", {
      failures: state.health.consecutiveFailures,
      cooldownMs: HEALTH_COOLDOWN_MS,
    });
  }
}

// ─── 内存 LRU 缓存 ────────────────────────────────────────────────────

function cacheGet<T>(key: string): T | null {
  const state = getExaState();
  const entry = state.cache.get(key);
  if (!entry) return null;
  if (Date.now() >= entry.expiresAt) {
    state.cache.delete(key);
    return null;
  }
  // LRU: 命中时移到末尾（Map 保持插入顺序，delete+set 即可）
  state.cache.delete(key);
  state.cache.set(key, entry);
  return entry.value as T;
}

function cacheSet<T>(key: string, value: T): void {
  const state = getExaState();
  // 容量限制：超过上限删除最旧条目
  if (state.cache.size >= CACHE_MAX_ENTRIES) {
    const oldestKey = state.cache.keys().next().value;
    if (oldestKey) state.cache.delete(oldestKey);
  }
  state.cache.set(key, {
    value,
    expiresAt: Date.now() + CACHE_TTL_MS,
  });
}

function cacheKeySearch(query: string, numResults: number): string {
  return `search:${query.trim().toLowerCase()}:${numResults}`;
}

function cacheKeyFetch(url: string, maxChars: number): string {
  return `fetch:${url}:${maxChars}`;
}

// ─── MCP 协议层 ───────────────────────────────────────────────────────

interface McpResponse {
  result?: {
    content?: Array<{ type: string; text?: string }>;
    isError?: boolean;
  };
  error?: { code: number; message: string };
}

/**
 * 解析 SSE 格式的 MCP 响应（event: message\ndata: {...}）。
 */
function parseMcpSseResponse(raw: string): McpResponse | null {
  // 提取 data: 行的 JSON
  const dataMatch = raw.match(/^data:\s*(.+)$/m);
  if (!dataMatch) {
    // 非 SSE 格式，尝试直接解析为 JSON
    try {
      return JSON.parse(raw) as McpResponse;
    } catch {
      return null;
    }
  }
  try {
    return JSON.parse(dataMatch[1]) as McpResponse;
  } catch {
    return null;
  }
}

/**
 * 确保 MCP session 可用，必要时重新 initialize。
 */
async function ensureSession(): Promise<string | null> {
  const state = getExaState();
  const now = Date.now();

  // 已有 session 且未过期、未闲置太久 → 复用
  if (state.session?.sessionId) {
    const age = now - state.session.initializedAt;
    const idle = now - state.session.lastUsedAt;
    if (age < SESSION_TTL_MS && idle < SESSION_IDLE_MS) {
      state.session.lastUsedAt = now;
      return state.session.sessionId;
    }
  }

  // 重新 initialize
  try {
    const resp = await fetch(EXA_MCP_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: PROTOCOL_VERSION,
          capabilities: {},
          clientInfo: CLIENT_INFO,
        },
      }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });

    if (!resp.ok) {
      throw new Error(`initialize HTTP ${resp.status}`);
    }

    // 从响应头读取 session id
    const sessionId = resp.headers.get("mcp-session-id");
    if (!sessionId) {
      throw new Error("initialize 响应缺少 mcp-session-id 头");
    }

    state.session = {
      sessionId,
      initializedAt: now,
      lastUsedAt: now,
    };

    logger.info("[ExaMCP] session 初始化成功", { sessionId: sessionId.slice(0, 12) + "..." });
    return sessionId;
  } catch (err) {
    logger.warn("[ExaMCP] session 初始化失败", {
      error: err instanceof Error ? err.message : String(err),
    });
    state.session = null;
    return null;
  }
}

/**
 * 调用 Exa MCP 工具（带 session 复用 + 失败重试）。
 */
async function callExaTool(
  toolName: "web_search_exa" | "web_fetch_exa",
  args: Record<string, unknown>,
): Promise<string | null> {
  // 降级检查
  if (!isExaAvailable()) {
    logger.debug("[ExaMCP] 降级中，跳过调用", { toolName });
    return null;
  }

  const sessionId = await ensureSession();
  if (!sessionId) {
    recordFailure();
    return null;
  }

  const body = JSON.stringify({
    jsonrpc: "2.0",
    id: Date.now(),
    method: "tools/call",
    params: { name: toolName, arguments: args },
  });

  try {
    const resp = await fetch(EXA_MCP_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        "Mcp-Session-Id": sessionId,
      },
      body,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });

    if (!resp.ok) {
      // 401/403 可能是 session 失效，清除后下次重新 initialize
      if (resp.status === 401 || resp.status === 403) {
        getExaState().session = null;
      }
      throw new Error(`tools/call HTTP ${resp.status}`);
    }

    const raw = await resp.text();
    const parsed = parseMcpSseResponse(raw);
    if (!parsed) {
      throw new Error("无法解析 MCP 响应");
    }
    if (parsed.error) {
      throw new Error(`MCP error ${parsed.error.code}: ${parsed.error.message}`);
    }
    if (parsed.result?.isError) {
      const text = parsed.result.content?.[0]?.text ?? "未知错误";
      throw new Error(`Exa 工具返回错误: ${text.slice(0, 200)}`);
    }

    const text = parsed.result?.content?.[0]?.text;
    if (!text) {
      throw new Error("Exa 响应内容为空");
    }

    recordSuccess();
    return text;
  } catch (err) {
    recordFailure();
    logger.warn("[ExaMCP] 工具调用失败", {
      toolName,
      error: err instanceof Error ? err.message : String(err),
      failures: getExaState().health.consecutiveFailures,
    });
    return null;
  }
}

// ─── 公开 API ─────────────────────────────────────────────────────────

/**
 * Exa 语义搜索。
 *
 * @param query 自然语言查询（描述理想页面，而非关键词）
 * @param numResults 返回结果数（默认 5）
 * @returns 搜索结果数组；失败返回空数组
 */
export async function exaSearch(
  query: string,
  numResults = 5,
): Promise<ExaSearchResult[]> {
  const cacheK = cacheKeySearch(query, numResults);
  const cached = cacheGet<ExaSearchResult[]>(cacheK);
  if (cached) {
    logger.debug("[ExaMCP] 缓存命中", { query: query.slice(0, 50) });
    return cached;
  }

  const raw = await callExaTool("web_search_exa", { query, numResults });
  if (!raw) return [];

  const results = parseExaSearchText(raw);
  if (results.length > 0) {
    cacheSet(cacheK, results);
  }
  return results;
}

/**
 * Exa 网页全文抓取（返回 Markdown）。
 *
 * @param urls 要抓取的 URL 列表
 * @param maxChars 每页最大字符数（默认 3000）
 * @returns 抓取结果数组；失败返回空数组
 */
export async function exaFetch(
  urls: string[],
  maxChars = 3000,
): Promise<ExaFetchResult[]> {
  // 单 URL 时检查缓存
  if (urls.length === 1) {
    const cacheK = cacheKeyFetch(urls[0], maxChars);
    const cached = cacheGet<ExaFetchResult[]>(cacheK);
    if (cached) {
      logger.debug("[ExaMCP] fetch 缓存命中", { url: urls[0] });
      return cached;
    }
  }

  const raw = await callExaTool("web_fetch_exa", { urls, maxCharacters: maxChars });
  if (!raw) return [];

  const results = parseExaFetchText(raw, urls);
  if (results.length > 0 && urls.length === 1) {
    cacheSet(cacheKeyFetch(urls[0], maxChars), results);
  }
  return results;
}

// ─── Exa 文本格式解析 ─────────────────────────────────────────────────

/**
 * 解析 web_search_exa 返回的文本格式：
 *
 * Title: xxx
 * URL: https://...
 * Published: 2026-01-01T00:00:00.000Z
 * Author: xxx
 * Highlights:
 * 正文摘要...
 *
 * ---
 *
 * Title: 第二条...
 */
function parseExaSearchText(text: string): ExaSearchResult[] {
  // 多条结果用 \n\n---\n\n 分隔
  // 但 --- 也可能出现在 highlights 正文中，所以用更精确的分割：
  // 仅在 "\n---\n" 且后面紧跟 "Title:" 时分割
  const blocks = text.split(/\n---\n+(?=Title:)/);

  const results: ExaSearchResult[] = [];
  for (const block of blocks) {
    const titleMatch = block.match(/^Title:\s*(.+)$/m);
    const urlMatch = block.match(/^URL:\s*(.+)$/m);
    const publishedMatch = block.match(/^Published:\s*(.+)$/m);
    const authorMatch = block.match(/^Author:\s*(.+)$/m);
    const highlightsMatch = block.match(/^Highlights:\s*\n([\s\S]*?)$/m);

    if (!titleMatch || !urlMatch) continue;

    const url = urlMatch[1].trim();
    if (!url.startsWith("http")) continue;

    const title = titleMatch[1].trim();
    const snippet = highlightsMatch
      ? highlightsMatch[1].trim()
      : "";

    results.push({
      title,
      url,
      snippet: snippet.length > 2000 ? snippet.slice(0, 2000) + "..." : snippet,
      publishedDate: publishedMatch?.[1].trim() || undefined,
      author: authorMatch?.[1].trim() || undefined,
    });
  }

  return results;
}

/**
 * 解析 web_fetch_exa 返回的文本格式：
 *
 * # 页面标题
 * URL: https://...
 *
 * Markdown 正文...
 */
function parseExaFetchText(text: string, requestedUrls: string[]): ExaFetchResult[] {
  // web_fetch_exa 对成功 URL 返回 Markdown 全文（以 # 标题开头）
  // 对失败 URL 返回 "Error fetching URL(s): xxx: ERROR_CODE"
  // 多 URL 时各段用分隔线隔开

  // 检查是否为错误响应
  if (text.startsWith("Error fetching URL")) {
    logger.debug("[ExaMCP] fetch 返回错误", { text: text.slice(0, 200) });
    return [];
  }

  // 单 URL 情况：整个 text 就是该 URL 的内容
  if (requestedUrls.length === 1) {
    return [{
      url: requestedUrls[0],
      content: text,
    }];
  }

  // 多 URL 情况：尝试按 URL: 分割
  // Exa 对每个 URL 返回独立的段，包含 URL: 行
  const results: ExaFetchResult[] = [];
  const segments = text.split(/(?=^# |^URL:)/m);

  let currentUrl = "";
  let currentContent = "";

  for (const seg of segments) {
    const urlMatch = seg.match(/^URL:\s*(.+)$/m);
    if (urlMatch) {
      // 保存前一段
      if (currentUrl) {
        results.push({ url: currentUrl, content: currentContent.trim() });
      }
      currentUrl = urlMatch[1].trim();
      currentContent = seg.replace(/^URL:\s*.+\n?/, "");
    } else {
      currentContent += seg;
    }
  }
  if (currentUrl) {
    results.push({ url: currentUrl, content: currentContent.trim() });
  }

  return results;
}

// ─── 测试函数（供 /api/search/health 调用） ───────────────────────────

/**
 * 执行一次轻量 Exa 连通性测试。
 * @returns { ok: boolean, latencyMs: number, error?: string }
 */
export async function probeExaConnectivity(): Promise<{
  ok: boolean;
  latencyMs: number;
  error?: string;
}> {
  const start = Date.now();
  try {
    const results = await exaSearch("connectivity test", 1);
    const latencyMs = Date.now() - start;
    return {
      ok: results.length > 0,
      latencyMs,
      error: results.length === 0 ? "empty_results" : undefined,
    };
  } catch (err) {
    return {
      ok: false,
      latencyMs: Date.now() - start,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

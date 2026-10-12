"""
GPT Researcher 风格深度研究子服务 —— LangChain 实现。

架构：planner + execution agents + aggregator
搜索引擎降级链：Tavily → Bing HTML → DuckDuckGo（3 层容错，阿里云万无一失）

LLM: DeepSeek via OpenAI-compatible LangChain Adapter
搜索引擎：
  - Tavily: 官方 API，中国大陆可直连，免费额度 1000 次/月（主引擎）
  - Bing HTML: 抓取 bing.com/search，无需 API key，中国大陆可直连（备用引擎）
  - DuckDuckGo: DuckDuckGoSearchAPIWrapper，无需 API key（末位引擎）
"""

import asyncio
import hashlib
import os
import re
import time
import traceback
import urllib.parse
from contextlib import asynccontextmanager
from typing import Any

import httpx
from bs4 import BeautifulSoup
from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import JSONResponse, StreamingResponse
from loguru import logger
from pydantic import BaseModel, Field

from config import CONFIG


# ─── 启动前环境变量适配 ──────────────────────────────────────────────────
# LangChain OpenAI Adapter 读取 OPENAI_API_KEY 环境变量
if CONFIG.llm_api_key:
    os.environ["OPENAI_API_KEY"] = CONFIG.llm_api_key
    os.environ["LLM_BASE_URL"] = CONFIG.llm_base_url


# ─── 代理配置：根据 OUTBOUND_PROXY 环境变量决定是否使用代理 ─────────────
# 背景：
#   - 系统环境变量可能设置了 HTTP_PROXY/HTTPS_PROXY 指向本地代理（如 127.0.0.1:10808）
#   - DeepSeek API（api.deepseek.com）在中国大陆可直连，走代理反而会因代理未运行而失败
#   - DuckDuckGo 搜索在清除代理后也可直连（实测验证，走代理反而失败）
#   - 页面抓取（httpx）同样需要直连
# 方案：
#   - 未设置 OUTBOUND_PROXY 时：清除所有代理环境变量，所有连接直连（原有行为）
#   - 设置了 OUTBOUND_PROXY 时：注入到 HTTP_PROXY/HTTPS_PROXY，httpx/LangChain 走代理
#     用于阿里云服务器访问 YouTube/TikTok/X/Reddit 等被墙网站
def _setup_proxy_env() -> None:
    """根据 OUTBOUND_PROXY 配置代理环境变量。"""
    outbound_proxy = os.environ.get("OUTBOUND_PROXY", "").strip()

    # 先清除所有现有代理变量（避免系统遗留的无效代理）
    proxy_vars = [
        "HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy",
        "ALL_PROXY", "all_proxy", "NO_PROXY", "no_proxy",
    ]
    cleared = []
    for var in proxy_vars:
        val = os.environ.pop(var, None)
        if val:
            cleared.append(f"{var}={val}")

    if outbound_proxy:
        # 设置了 OUTBOUND_PROXY：注入到标准代理环境变量
        # httpx 会自动读取 HTTP_PROXY/HTTPS_PROXY 环境变量
        os.environ["HTTP_PROXY"] = outbound_proxy
        os.environ["HTTPS_PROXY"] = outbound_proxy
        os.environ["http_proxy"] = outbound_proxy
        os.environ["https_proxy"] = outbound_proxy
        # NO_PROXY：排除 docker 内部网络与本地地址，避免对 app 容器的
        # InternalSearch 请求走代理导致 503（出站代理对内网地址会返回 503）。
        # - app / app-blue / app-green：docker compose 中 app 容器的 service name。
        #   生产为蓝绿部署，实际 hostname 是 app-blue / app-green；仅写 app 时
        #   请求会被送到出站代理并返回 503 → 深度研究静默降级到 Tavily/Bing/DDG。
        # - localhost/127.0.0.1：本机回环
        # - 10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16：RFC1918 私有网段
        # - .internal：云厂商内部元数据服务
        no_proxy_hosts = [
            "app", "app-blue", "app-green",
            "localhost", "127.0.0.1",
            "10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16",
            ".internal",
        ]
        # 动态追加 INTERNAL_SEARCH_URL 的 host：即使部署配色/服务名变化
        # （app-blue/app-green 之外的命名），内部搜索也不会误走代理。
        internal_host = urllib.parse.urlparse(CONFIG.internal_search_url).hostname
        if internal_host and internal_host not in no_proxy_hosts:
            no_proxy_hosts.append(internal_host)
        no_proxy = ",".join(no_proxy_hosts)
        os.environ["NO_PROXY"] = no_proxy
        os.environ["no_proxy"] = no_proxy
        logger.info(
            f"已配置出站代理: {outbound_proxy}"
            f"（NO_PROXY={no_proxy}，清除遗留变量: {len(cleared)} 个）"
        )
    else:
        # 未设置 OUTBOUND_PROXY：所有连接直连（原有行为）
        if cleared:
            logger.info(f"已清除代理环境变量（所有连接直连）: {', '.join(cleared)}")
        else:
            logger.info("无代理环境变量需要清除（所有连接直连）")


_setup_proxy_env()


# ─── 延迟导入 LangChain 组件 ─────────────────────────────────────────────
_langchain_available = False
ChatOpenAI = None
DuckDuckGoSearchAPIWrapper = None
TavilyClient = None
AsyncChromiumLoader = None

try:
    from langchain_openai import ChatOpenAI  # type: ignore
    from langchain_community.utilities import DuckDuckGoSearchAPIWrapper  # type: ignore
    _langchain_available = True
    logger.info("LangChain 组件已加载")
except ImportError as e:
    logger.warning(f"LangChain 未完整安装，服务将以降级模式启动: {e}")

# Tavily SDK（独立于 LangChain，在中国大陆可直连）
try:
    from tavily import TavilyClient  # type: ignore
    logger.info("Tavily SDK 已加载")
except ImportError:
    logger.warning("Tavily SDK 未安装，DuckDuckGo 失败时将无法降级到 Tavily")


# ─── 请求/响应模型 ────────────────────────────────────────────────────────

class ResearchRequest(BaseModel):
    """深度研究请求。"""

    query: str = Field(..., min_length=1, description="研究主题/查询")
    report_type: str | None = Field(
        None,
        description="报告类型覆盖（保留兼容性字段，当前未使用）",
    )
    language: str | None = Field(
        None,
        description="报告语言覆盖（如 zh-CN / en），空=跟随查询",
    )
    model: str | None = Field(
        None,
        description=(
            "2026-08-31 Phase 1 模型透传：前端选中的研究模型（apiModelId，"
            "如 deepseek-v4-pro / glm-5.3 / kimi-k3 / MiniMax-M3）。"
            "按 OpenAI-compatible 路由表匹配 provider，未匹配或 key 缺失时回退 CONFIG.llm_model（DeepSeek）"
        ),
    )


class ResearchResponse(BaseModel):
    """深度研究响应。"""

    topic: str
    synthesis: str
    source_urls: list[str]
    costs: dict[str, Any]
    total_duration_ms: int
    mode: str
    degraded: bool
    error: str | None = None


# ─── Phase 1 模型路由（2026-08-31）──────────────────────────────────────
# 前端深研流程允许用户指定研究模型；Python 服务按 apiModelId 匹配 OpenAI-compatible
# provider（base_url + key + model）。所有 provider 均带 DeepSeek 兜底：
#   - 主模型运行时失败 → with_fallbacks 自动切 DeepSeek
#   - 前端模型不在路由表 / 对应 key 未配置 → 直接用 CONFIG（DeepSeek）默认
# 路由表与 TS 端 config/models.ts 的 apiModelId 保持一致（结构对齐，非运行时依赖）。

_RESEARCH_MODEL_ROUTES: list[dict[str, str]] = [
    {"api_model_id": "deepseek-v4-pro", "model": "deepseek-v4-pro", "base_url_env": "", "key_env": "DEEPSEEK_API_KEY", "provider": "deepseek"},
    {"api_model_id": "deepseek-v4-flash-vision-exp", "model": "deepseek-v4-flash-vision-exp", "base_url_env": "", "key_env": "DEEPSEEK_API_KEY", "provider": "deepseek"},
    {"api_model_id": "glm-5.3", "model": "glm-5.3", "base_url_env": "ZHIPU_BASE_URL", "key_env": "ZHIPU_API_KEY", "provider": "zai"},
    {"api_model_id": "glm-5.3-flash", "model": "glm-5.3-flash", "base_url_env": "ZHIPU_BASE_URL", "key_env": "ZHIPU_API_KEY", "provider": "zai"},
    {"api_model_id": "kimi-k3", "model": "kimi-k3", "base_url_env": "MOONSHOT_BASE_URL", "key_env": "MOONSHOT_API_KEY", "provider": "moonshot"},
    {"api_model_id": "MiniMax-M3", "model": "MiniMax-M3", "base_url_env": "MINIMAX_BASE_URL", "key_env": "MINIMAX_API_KEY", "provider": "minimax"},
]

_RESEARCH_PROVIDER_BASE_URLS: dict[str, str] = {
    "deepseek": "https://api.deepseek.com/v1",
    "zai": "https://open.bigmodel.cn/api/paas/v4",
    "moonshot": "https://api.moonshot.cn/v1",
    "minimax": "https://api.minimax.chat/v1",
}


def _resolve_research_llm(model: str | None) -> Any:
    """按前端模型选择构造带 DeepSeek 兜底的 LLM（Phase 1 模型透传）。

    返回 Runnable（ChatOpenAI 或 RunnableWithFallbacks），下游 planner/
    execution/aggregator 统一用 `await llm.ainvoke(prompt)` 调用。
    """
    primary = ChatOpenAI(
        model=CONFIG.llm_model,
        api_key=CONFIG.llm_api_key,
        base_url=CONFIG.llm_base_url,
        temperature=0.3,
        max_tokens=4000,
        timeout=120,
    )
    if not model:
        return primary

    route = next((r for r in _RESEARCH_MODEL_ROUTES if r["api_model_id"] == model), None)
    if not route:
        logger.warning(f"[model-route] 前端模型 '{model}' 不在路由表，回退 {CONFIG.llm_model}")
        return primary

    api_key = os.getenv(route["key_env"], "")
    if not api_key:
        logger.warning(f"[model-route] 前端模型 '{model}' 对应 {route['key_env']} 未配置，回退 {CONFIG.llm_model}")
        return primary

    default_base = _RESEARCH_PROVIDER_BASE_URLS.get(route["provider"], "")
    base_url = os.getenv(route["base_url_env"], "") if route["base_url_env"] else ""
    routed = ChatOpenAI(
        model=route["model"],
        api_key=api_key,
        base_url=base_url or default_base,
        temperature=0.3,
        max_tokens=4000,
        timeout=120,
    )
    if route["provider"] == "deepseek":
        logger.info(f"[model-route] 使用前端指定 DeepSeek 模型: {route['model']}")
        return routed

    # 非 DeepSeek 主模型 → DeepSeek 运行时兜底（ainvoke 失败自动切换）
    logger.info(f"[model-route] 使用前端指定模型: {route['model']} ({route['provider']})，DeepSeek 兜底")
    return routed.with_fallbacks([primary])


# ─── Planner: 子问题生成 ─────────────────────────────────────────────────

PLANNER_PROMPT = """你是一位资深研究规划师。你的任务是把用户的研究主题拆解为 3-5 个具体的子问题，
这些问题合在一起能完整覆盖主题的关键维度。

要求：
1. 每个子问题应该是独立的、可搜索的
2. 子问题应覆盖：背景、核心事实、对比维度、最新进展、争议焦点
3. 不要生成过于宽泛的问题，要具体到能用搜索引擎查询
4. 用与用户主题相同的语言输出

输出格式（严格遵循，不要添加任何其他内容）：
1. 子问题1
2. 子问题2
3. 子问题3
4. 子问题4（可选）
5. 子问题5（可选）

用户主题：{query}
"""


async def planner_decompose(query: str, llm: ChatOpenAI) -> list[str]:
    """Planner agent：把研究主题拆解为子问题列表。"""

    prompt = PLANNER_PROMPT.format(query=query)
    response = await llm.ainvoke(prompt)
    content = response.content if hasattr(response, "content") else str(response)

    # 解析编号列表（支持 "1. xxx" / "1) xxx" / "- xxx"）
    questions: list[str] = []
    for line in content.strip().split("\n"):
        line = line.strip()
        if not line:
            continue
        # 去掉编号前缀
        cleaned = re.sub(r"^\d+[\.\)]\s*", "", line)
        cleaned = re.sub(r"^[-•]\s*", "", cleaned)
        if cleaned and len(cleaned) > 3:
            questions.append(cleaned)

    # 兜底：如果 LLM 没返回有效子问题，用原始 query
    if not questions:
        questions = [query]

    # 限制最多 5 个子问题
    return questions[:5]


# ─── Tavily 搜索适配器 ───────────────────────────────────────────────────
# 包装 Tavily SDK，提供与 DuckDuckGoSearchAPIWrapper.results() 兼容的接口

class TavilySearchAdapter:
    """Tavily 搜索适配器，提供统一的 results(title/link/snippet/href) 接口。"""

    def __init__(self, api_key: str, max_results: int = 20):
        self._client = TavilyClient(api_key=api_key)
        self._max_results = max_results

    def results(self, query: str, max_results: int) -> list[dict[str, str]]:
        """执行搜索，返回统一格式结果列表。"""
        response = self._client.search(
            query=query,
            max_results=min(max_results, self._max_results),
            search_depth="basic",
        )
        results: list[dict[str, str]] = []
        for item in response.get("results", []):
            url = item.get("url", "")
            results.append({
                "title": item.get("title", ""),
                "link": url,
                "snippet": item.get("content", ""),
                "href": url,
            })
        return results


# ─── Bing HTML 搜索适配器 ─────────────────────────────────────────────────
# 直接抓取 bing.com/search HTML 页面并用 BeautifulSoup 解析，
# 无需 API key，中国大陆可直连，作为 Tavily 失败时的核心备用引擎

_BING_UA = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) "
    "Chrome/120.0.0.0 Safari/537.36"
)


class InternalSearchAdapter:
    """统一搜索适配器 —— 调用 TS multiSearch（10 引擎 + Exa）。

    搜索引擎统一方案（2026-08-08）：
      之前 Python research-service 有独立的 3 引擎降级链（Tavily→Bing→DDG），
      与 TS multiSearch 完全独立，导致数据源不一致。

      现通过此适配器调用 TS /api/search/internal 端点，复用 multiSearch 的
      10 引擎并行搜索 + Exa 语义搜索，统一数据源。

      认证：CRON_SECRET（与 cron 任务一致，Bearer token）
      降级：TS 不可用时，降级到 Tavily/Bing/DDG（保留原有降级链）
    """

    def __init__(self, url: str, token: str, max_results: int = 20):
        self._url = url
        self._token = token
        self._max_results = max_results

    def results(self, query: str, max_results: int) -> list[dict[str, str]]:
        """调用 TS /api/search/internal 执行统一搜索。"""
        if not self._url or not self._token:
            logger.warning("InternalSearch: URL 或 token 未配置，跳过")
            return []

        limit = min(max_results, self._max_results)
        try:
            resp = httpx.post(
                self._url,
                json={
                    "query": query,
                    "maxEngines": 3,
                    "fetchContent": False,
                },
                headers={
                    "Authorization": f"Bearer {self._token}",
                    "Content-Type": "application/json",
                },
                timeout=30.0,  # multiSearch 最坏 30s（Exa 30s 超时）
            )
            if resp.status_code != 200:
                logger.warning(f"InternalSearch HTTP {resp.status_code}: {resp.text[:200]}")
                return []

            data = resp.json()
            if not data.get("success"):
                logger.warning(f"InternalSearch 失败: {data.get('error', {})}")
                return []

            payload = data.get("data", {})
            raw_results = payload.get("results", [])
            engines_used = payload.get("enginesUsed", [])
            engines_failed = payload.get("enginesFailed", [])

            logger.info(
                f"InternalSearch 成功 ({query[:50]}...): "
                f"{len(raw_results)} 条结果, "
                f"engines_used={engines_used}, "
                f"engines_failed={engines_failed}"
            )

            # 转换为 Python 统一格式 { title, link, snippet, href }
            results: list[dict[str, str]] = []
            for r in raw_results[:limit]:
                url = r.get("link", "") or r.get("href", "")
                if not url:
                    continue
                results.append({
                    "title": r.get("title", ""),
                    "link": url,
                    "snippet": r.get("snippet", ""),
                    "href": url,
                })
            return results

        except httpx.TimeoutException:
            logger.warning(f"InternalSearch 超时 ({query[:50]}...)")
            return []
        except Exception as e:
            logger.warning(f"InternalSearch 异常 ({query[:50]}...): {e}")
            return []


class BingHTMLSearchAdapter:
    """Bing HTML 抓取适配器。无需 API key，中国大陆可直连。

    通过 httpx 抓取 https://www.bing.com/search?q=xxx 的 HTML，
    用 BeautifulSoup 解析 <li class="b_algo"> 条目。
    """

    BASE_URL = "https://www.bing.com/search"

    def __init__(self, max_results: int = 20):
        self._max_results = max_results

    def results(self, query: str, max_results: int) -> list[dict[str, str]]:
        """执行 Bing HTML 搜索并解析。"""
        limit = min(max_results, self._max_results)
        params = {
            "q": query,
            "setlang": "zh-CN",
            "mkt": "zh-CN",
            "count": max(limit, 30),
        }
        url = f"{self.BASE_URL}?{urllib.parse.urlencode(params)}"

        try:
            resp = httpx.get(
                url,
                headers={
                    "User-Agent": _BING_UA,
                    "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
                    "Accept": (
                        "text/html,application/xhtml+xml,"
                        "application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8"
                    ),
                },
                follow_redirects=True,
                timeout=20.0,
            )
            if resp.status_code != 200:
                logger.warning(f"Bing HTTP {resp.status_code}: {url[:100]}")
                return []
            html = resp.text
        except Exception as e:
            logger.warning(f"Bing 请求失败: {e}")
            return []

        soup = BeautifulSoup(html, "html.parser")
        results: list[dict[str, str]] = []

        for li in soup.select("li.b_algo"):
            if len(results) >= limit:
                break
            h2 = li.select_one("h2 a")
            if not h2:
                continue
            title = h2.get_text(" ", strip=True)
            href = h2.get("href", "")
            # Bing 有时把 URL 包在 /ck/a? 重定向中，优先取原始目标
            real_url = href
            if href.startswith("/") or "bing.com" in href or "microsoft.com" in href:
                # 尝试从 URL 参数中提取 u=
                try:
                    parsed = urllib.parse.urlparse(href if href.startswith("http") else f"https://www.bing.com{href}")
                    u_param = urllib.parse.parse_qs(parsed.query).get("u", [None])[0]
                    if u_param and u_param.startswith("http"):
                        real_url = u_param
                except Exception:
                    pass
            if not real_url.startswith("http"):
                continue
            # 摘要：优先 .b_caption p，其次 .b_snippet p，再次 p
            caption = (
                li.select_one(".b_caption p")
                or li.select_one(".b_snippet p")
                or li.select_one("p")
            )
            snippet = caption.get_text(" ", strip=True) if caption else ""
            results.append({
                "title": title,
                "link": real_url,
                "snippet": snippet,
                "href": real_url,
            })
        return results


class AuthoritativeNewsAdapter:
    """权威媒体 RSS 聚合适配器（2026-08-30 信息源扩展）。

    抓取 Google News RSS（news.google.com/rss/search?q=xxx），按研究实体聚合
    Reuters / Bloomberg / AP / FT / BBC 等国际权威媒体的即时新闻，弥补
    「深研信息源基本都是国内」的缺口。无需 API key，Google News RSS 是公开 feed。

    results() 返回与 DuckDuckGo/Bing 兼容的 {title, link, snippet, href}，可直接进深研降级链。
    """

    GOOGLE_NEWS_RSS = "https://news.google.com/rss/search"

    def __init__(self, max_results: int = 20):
        self._max_results = max_results

    def results(self, query: str, max_results: int) -> list[dict[str, str]]:
        limit = min(max_results, self._max_results)
        params = {
            "q": query,
            "hl": "en-US",
            "gl": "US",
            "ceid": "US:en",
        }
        url = f"{self.GOOGLE_NEWS_RSS}?{urllib.parse.urlencode(params)}"
        try:
            resp = httpx.get(
                url,
                headers={"User-Agent": "Mozilla/5.0 (compatible; HermesClawResearch/0.1)"},
                follow_redirects=True,
                timeout=15.0,
            )
            if resp.status_code != 200:
                logger.warning(f"权威媒体 RSS HTTP {resp.status_code}: {url[:100]}")
                return []
            xml = resp.text
        except Exception as e:
            logger.warning(f"权威媒体 RSS 请求失败: {e}")
            return []

        # 解析 RSS 2.0 <item>（与 TS parseBingRss 同款 regex）
        results: list[dict[str, str]] = []
        for item in re.findall(r"<item>([\s\S]*?)</item>", xml):
            title_m = re.search(r"<title>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?</title>", item)
            link_m = re.search(r"<link>([^<]+)</link>", item)
            desc_m = re.search(r"<description>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?</description>", item)
            if not (title_m and link_m):
                continue
            title = title_m.group(1).strip()
            link = link_m.group(1).strip()
            snippet = re.sub(r"<[^>]+>", " ", desc_m.group(1)).strip() if desc_m else ""
            snippet = re.sub(r"\s+", " ", snippet)
            results.append({
                "title": title,
                "link": link,
                "snippet": snippet,
                "href": link,
            })
            if len(results) >= limit:
                break
        return results


# ─── 搜索引擎连通性检测 ───────────────────────────────────────────────────
# 启动时对每个引擎做一次轻量连通性测试，确定"引擎链"的实际可用性顺序，
# 避免把不可达引擎放在前面导致每次搜索都先超时再降级。

_engine_health: dict[str, dict[str, Any]] = {}   # name -> {reachable, error, latency_ms}


def _probe_engine(name: str, probe_fn) -> dict[str, Any]:
    """对单个引擎执行连通性探测。返回 {reachable, error, latency_ms}。"""
    t0 = time.time()
    try:
        ok = probe_fn()
        lat = int((time.time() - t0) * 1000)
        if ok:
            logger.info(f"搜索引擎连通性 {name}: ✅ 可达 ({lat}ms)")
            return {"reachable": True, "error": None, "latency_ms": lat}
        else:
            logger.warning(f"搜索引擎连通性 {name}: ❌ 空结果 ({lat}ms)")
            return {"reachable": False, "error": "empty_results", "latency_ms": lat}
    except Exception as e:
        lat = int((time.time() - t0) * 1000)
        err = f"{type(e).__name__}: {str(e)[:120]}"
        logger.warning(f"搜索引擎连通性 {name}: ❌ 失败 ({lat}ms) {err}")
        return {"reachable": False, "error": err, "latency_ms": lat}


def probe_all_engines() -> dict[str, dict[str, Any]]:
    """启动时探测所有可用搜索引擎的连通性。结果写入 _engine_health 并返回。"""
    global _engine_health
    _engine_health = {}

    # 1. Tavily（如果配置了 API key + SDK）
    if CONFIG.tavily_api_key and TavilyClient:
        def _tavily_probe() -> bool:
            c = TavilyClient(api_key=CONFIG.tavily_api_key)
            r = c.search(query="connectivity test", max_results=1, search_depth="basic")
            return len(r.get("results", [])) > 0
        _engine_health["tavily"] = _probe_engine("tavily", _tavily_probe)
    else:
        _engine_health["tavily"] = {
            "reachable": False,
            "error": "missing_api_key_or_sdk",
            "latency_ms": 0,
        }
        logger.info("搜索引擎连通性 tavily: ⏭  跳过（缺 API key 或 SDK）")

    # 2. Bing HTML（无需 key，直接 HTTP）
    def _bing_probe() -> bool:
        bing = BingHTMLSearchAdapter(max_results=1)
        return len(bing.results("connectivity test", 1)) > 0
    _engine_health["bing"] = _probe_engine("bing", _bing_probe)

    # 3. DuckDuckGo（LangChain wrapper）
    if DuckDuckGoSearchAPIWrapper:
        def _ddg_probe() -> bool:
            w = DuckDuckGoSearchAPIWrapper(max_results=1)
            return len(w.results("connectivity test", 1)) > 0
        _engine_health["duckduckgo"] = _probe_engine("duckduckgo", _ddg_probe)
    else:
        _engine_health["duckduckgo"] = {
            "reachable": False,
            "error": "missing_langchain",
            "latency_ms": 0,
        }
        logger.info("搜索引擎连通性 duckduckgo: ⏭  跳过（缺 LangChain）")

    # 统计可用引擎
    available = [k for k, v in _engine_health.items() if v.get("reachable")]
    logger.info(
        f"搜索引擎连通性汇总: 可用 {len(available)} / {len(_engine_health)} "
        f"→ {available if available else '（全部不可达）'}"
    )
    return _engine_health


def _build_search_wrappers(
    primary: str,
    max_results: int,
) -> list[dict[str, Any]]:
    """构造搜索引擎列表（统一搜索 + 3 层降级链），按连通性 + 配置优先级排序。

    搜索引擎统一方案（2026-08-08）：
      首选引擎改为 InternalSearchAdapter（调用 TS multiSearch，10 引擎 + Exa），
      统一 Python research-service 与 TS chat 搜索的数据源。
      TS 不可用时降级到 Tavily/Bing/DDG（保留原有降级链）。

    优先级规则：
      1. InternalSearchAdapter（TS multiSearch）—— 首选，统一数据源
      2. 用户配置的 SEARCH_PROVIDER（primary）若可达 → 第 2 位
      3. 其余已被探测为可达的引擎 → 按预置顺序（bing > duckduckgo > tavily）
      4. 不可达引擎仍然追加到末尾（万一某次突然可用，不至于完全跳过）
    """
    # 预置顺序：authority（权威媒体RSS，全球/即时）→ bing → duckduckgo → tavily
    # 2026-08-30 信息源扩展：authority 放最前，即使 deep(主流经降级链)也优先获得国际权威源
    # 2026-09-02 额度保护（用户要求）：Tavily 免费额度仅 1000 次/月，不能首选，
    #   降级链中也殿后——先消耗免费引擎（Bing HTML / DuckDuckGo），Tavily 仅作最后保底
    PREF_ORDER = ["authority", "bing", "duckduckgo", "tavily"]

    def _make(name: str) -> dict[str, Any] | None:
        if name == "internal" and CONFIG.internal_search_url and CONFIG.internal_search_token:
            return {
                "name": "internal",
                "wrapper": InternalSearchAdapter(
                    url=CONFIG.internal_search_url,
                    token=CONFIG.internal_search_token,
                    max_results=max_results,
                ),
            }
        if name == "authority":
            return {
                "name": "authority",
                "wrapper": AuthoritativeNewsAdapter(max_results=max_results),
            }
        if name == "tavily" and CONFIG.tavily_api_key and TavilyClient:
            return {
                "name": "tavily",
                "wrapper": TavilySearchAdapter(
                    api_key=CONFIG.tavily_api_key, max_results=max_results
                ),
            }
        if name == "bing":
            return {
                "name": "bing",
                "wrapper": BingHTMLSearchAdapter(max_results=max_results),
            }
        if name == "duckduckgo" and DuckDuckGoSearchAPIWrapper:
            return {
                "name": "duckduckgo",
                "wrapper": DuckDuckGoSearchAPIWrapper(max_results=max_results),
            }
        return None

    wrappers: list[dict[str, Any]] = []
    seen: set[str] = set()

    # Step 0: InternalSearchAdapter（TS multiSearch）—— 首选，统一数据源
    #   不参与启动时连通性探测（TS app 可能还没启动）
    #   直接放入第 1 位，运行时失败自动降级到后续引擎
    internal_w = _make("internal")
    if internal_w:
        wrappers.append(internal_w)
        seen.add("internal")
        logger.info(
            f"统一搜索引擎已启用: {CONFIG.internal_search_url} "
            f"(TS multiSearch: 10 引擎 + Exa)"
        )
    else:
        logger.warning(
            "统一搜索引擎未配置（INTERNAL_SEARCH_URL 或 CRON_SECRET 缺失），"
            "将使用降级链 Tavily→Bing→DDG"
        )

    # Step 0.5: 权威媒体 RSS（2026-08-30 信息源扩展）—— 全球/即时权威源，不依赖连通性探测
    #   Google News RSS 即使中国大陆直连不稳也优先尝试（有 15s 超时兜底），确保深研主链路
    #   优先获得 Reuters/Bloomberg/AP 等国际权威源，解决「信息源基本都是国内」。
    #   若 internal 已启用则 authority 排其后（internal 含 TS 权威源，冗余但不冲突）。
    authority_w = _make("authority")
    if authority_w:
        wrappers.append(authority_w)
        seen.add("authority")
        logger.info("权威媒体 RSS 引擎已启用（全球/即时权威源）")

    # Step 1: 主引擎（若可达，且不是 internal / authority）
    if primary in PREF_ORDER and _engine_health.get(primary, {}).get("reachable"):
        w = _make(primary)
        if w:
            wrappers.append(w)
            seen.add(primary)

    # Step 2: 其余可达引擎（按 PREF_ORDER，排除已加入的）
    for n in PREF_ORDER:
        if n in seen:
            continue
        if _engine_health.get(n, {}).get("reachable"):
            w = _make(n)
            if w:
                wrappers.append(w)
                seen.add(n)

    # Step 3: 不可达引擎兜底（最后尝试，即使探测失败也有可能某次偶然可用）
    for n in PREF_ORDER:
        if n in seen:
            continue
        w = _make(n)
        if w:
            wrappers.append(w)
            seen.add(n)

    return wrappers


# ─── Execution Agent: 搜索 + 抓取 + 摘要 ─────────────────────────────────

async def execution_agent(
    sub_query: str,
    search_wrappers: list[Any],
    llm: ChatOpenAI,
    max_results: int,
) -> dict[str, Any]:
    """
    Execution agent：对单个子问题执行 搜索 + 抓取 + 摘要。

    search_wrappers 是搜索引擎列表，按优先级排序，失败时自动降级到下一个。

    返回：
    {
        "sub_query": str,
        "summaries": list[{"url", "title", "summary"}],
        "urls": list[str],
    }
    """

    # 1. 复用：搜索（按优先级尝试多个搜索引擎，失败时降级）
    results, _engine_used = await _search_sub_query(sub_query, search_wrappers, max_results)
    if not results:
        return {"sub_query": sub_query, "summaries": [], "urls": []}

    # 2. 并发抓取每个搜索结果的页面正文并做摘要
    semaphore = asyncio.Semaphore(3)

    async def bounded_fetch(item: dict[str, str]) -> dict[str, str] | None:
        async with semaphore:
            return await _fetch_and_summarize_one(item, sub_query, llm)

    tasks = [bounded_fetch(item) for item in results[:max_results]]
    fetch_results = await asyncio.gather(*tasks, return_exceptions=True)

    summaries: list[dict[str, str]] = []
    urls: list[str] = []
    for r in fetch_results:
        if isinstance(r, dict) and r:
            summaries.append(r)
            urls.append(r["url"])

    return {"sub_query": sub_query, "summaries": summaries, "urls": urls}


async def _search_sub_query(
    sub_query: str,
    search_wrappers: list[Any],
    max_results: int,
) -> tuple[list[dict[str, str]], str]:
    """执行子问题搜索：按优先级尝试多个搜索引擎，失败时降级。"""
    results: list[dict[str, str]] = []
    engine_used = ""
    for wrapper in search_wrappers:
        engine_name = wrapper.get("name", "unknown")
        search_instance = wrapper.get("wrapper")
        if not search_instance:
            continue
        try:
            results = await asyncio.to_thread(search_instance.results, sub_query, max_results)
            if results:
                engine_used = engine_name
                logger.info(f"搜索成功 ({engine_name}): {sub_query[:50]}... ({len(results)} 条结果)")
                return results, engine_used
            else:
                logger.warning(f"搜索返回空结果 ({engine_name}): {sub_query[:50]}...")
        except Exception as e:
            logger.warning(f"搜索失败 ({engine_name}) ({sub_query[:50]}...): {e}")
            results = []
    return results, engine_used


async def _fetch_and_summarize_one(
    item: dict[str, str],
    sub_query: str,
    llm: ChatOpenAI,
) -> dict[str, str] | None:
    """
    单条来源的「抓取页面 + LLM 摘要」流程。
    提取为 module-level 函数，便于 /research/stream SSE 端点复用。
    """
    url = item.get("link", "") or item.get("href", "")
    title = item.get("title", "")
    snippet = item.get("snippet", "")

    if not url:
        return None

    page_content = ""
    try:
        async with httpx.AsyncClient(
            timeout=15.0,
            follow_redirects=True,
            headers={"User-Agent": "Mozilla/5.0 (compatible; HermesClawResearch/0.1)"},
        ) as client:
            resp = await client.get(url)
            if resp.status_code == 200:
                text = resp.text[:50_000]
                page_content = _html_to_text(text)[:3000]
    except Exception as fetch_err:
        logger.debug(f"抓取页面失败 {url}: {fetch_err}")

    combined = f"标题: {title}\nURL: {url}\n摘要: {snippet}\n正文摘录:\n{page_content}"
    summary_text = await _summarize_for_query(llm, sub_query, combined)

    return {"url": url, "title": title, "summary": summary_text}


def _extract_domain(url: str) -> str:
    """从 URL 提取域名（前端展示 favicon 用）。"""
    try:
        from urllib.parse import urlparse

        return urlparse(url).netloc or ""
    except Exception:
        return ""


SUMMARIZE_PROMPT = """你是一位研究助手。请基于下面的资料片段，针对研究子问题生成一个简洁的摘要。

要求：
1. 摘要应包含与子问题相关的关键事实、数据、观点
2. 保留具体数字、名称、时间等可验证信息
3. 如果资料与子问题无关，返回"（无关资料）"
4. 用与资料相同的语言输出
5. 摘要长度 100-300 字

研究子问题：{sub_query}

资料片段：
{content}
"""


async def _summarize_for_query(llm: ChatOpenAI, sub_query: str, content: str) -> str:
    """LLM 摘要：把单条搜索结果针对子问题做摘要。"""

    # 如果内容太短，直接返回
    if len(content) < 50:
        return content

    try:
        prompt = SUMMARIZE_PROMPT.format(sub_query=sub_query, content=content[:4000])
        response = await llm.ainvoke(prompt)
        text = response.content if hasattr(response, "content") else str(response)
        return text.strip()
    except Exception as e:
        logger.warning(f"LLM 摘要失败: {e}")
        # 降级：返回原始 snippet
        return content[:500]


def _html_to_text(html: str) -> str:
    """简单的 HTML 转纯文本（去标签 + 压缩空白）。"""

    # 移除 script/style 标签及内容
    html = re.sub(r"<script[\s\S]*?</script>", "", html, flags=re.IGNORECASE)
    html = re.sub(r"<style[\s\S]*?</style>", "", html, flags=re.IGNORECASE)
    # 移除 HTML 注释
    html = re.sub(r"<!--[\s\S]*?-->", "", html)
    # 去掉所有标签
    text = re.sub(r"<[^>]+>", " ", html)
    # 压缩空白
    text = re.sub(r"\s+", " ", text).strip()
    return text


# ─── Aggregator: 综合报告生成 ────────────────────────────────────────────

AGGREGATOR_PROMPT = """你是一位资深研究分析师。请基于以下多轮搜索获得的资料摘要，
针对用户的研究主题撰写一份完整、深入的 Markdown 长篇研究报告。

报告要求：
1. 使用 Markdown 格式，包含清晰的章节标题（## 一、二章、三章…）
2. 报告长度 2000-4000 字
3. 必须包含以下章节：
   - 研究概要（150 字内概括核心结论）
   - 核心发现与事实对照（含数据表格）
   - 多维度深度剖析
   - 争议、局限与未明事实
   - 结论与行动建议
4. 引用具体数据时，在句末用 [来源N] 标注，对应来源列表的编号
5. 用与用户主题相同的语言输出
6. 不要编造未在资料中出现的数据，如数据缺失，明确标注"数据缺失"
7. 直接输出 Markdown 正文：第一行必须是章节标题（如 "## 一、研究概要"），不要输出"以下是报告"之类的开场白或结尾客套话
8. 严禁用 ``` 代码围栏（code fence）包裹报告整体或任何章节。你的输出会被直接渲染为 Markdown，一旦套上围栏，整份报告会显示成一个代码块，用户将无法阅读

用户研究主题：{query}

资料摘要（按子问题分组）：
{materials}

来源列表：
{sources}
"""

_FENCE_DECL_RE = re.compile(r"^\s*(`{3,}|~{3,})[ \t]*(?:markdown|md)?[ \t]*$", re.IGNORECASE)


def _strip_outer_code_fence(text: str) -> str:
    """剥掉 LLM 在报告外层误加的代码围栏，恢复可直接渲染的 Markdown 正文。"""
    lines = text.splitlines()
    first_idx = next((i for i, line in enumerate(lines) if line.strip()), None)
    if first_idx is None:
        return text
    match = _FENCE_DECL_RE.match(lines[first_idx])
    if not match:
        return text
    fence = match.group(1)
    close_re = re.compile(rf"^\s*{re.escape(fence[0])}{{{len(fence)},}}\s*$")
    close_idx = next(
        (i for i in range(first_idx + 1, len(lines)) if close_re.match(lines[i])),
        None,
    )
    if close_idx is None:
        del lines[first_idx]
        return _strip_outer_code_fence("\n".join(lines))
    last_idx = max(i for i, line in enumerate(lines) if line.strip())
    if close_idx != last_idx:
        trailing = [line for line in lines[close_idx + 1 : last_idx] if line.strip()]
        if close_re.match(lines[last_idx]) and not trailing:
            del lines[last_idx]
            return _strip_outer_code_fence("\n".join(lines))
        return text
    inner = "\n".join(lines[first_idx + 1 : close_idx]).strip()
    return _strip_outer_code_fence(inner) if inner else inner


async def aggregator_synthesize(
    query: str,
    sub_results: list[dict[str, Any]],
    llm: ChatOpenAI,
) -> tuple[str, list[str]]:
    """Aggregator：把所有子问题的摘要综合为完整报告。

    返回 (report, all_urls)：
    - report: 完整 Markdown 报告，其中 [来源N] 已被替换为可点击的 [来源N](url) 链接
    - all_urls: 按编号顺序的去重 URL 列表
    """

    # 拼装资料分组
    materials_parts: list[str] = []
    sources_parts: list[str] = []
    all_urls: list[str] = []
    url_index: dict[str, int] = {}        # url -> 编号
    index_to_url: dict[int, str] = {}     # 编号 -> url（反向映射，用于后处理链接化）
    index_to_title: dict[int, str] = {}   # 编号 -> 标题（用于悬停 tooltip）

    for idx, sub in enumerate(sub_results, 1):
        materials_parts.append(f"\n### 子问题 {idx}: {sub['sub_query']}\n")
        for s in sub.get("summaries", []):
            url = s["url"]
            if url not in url_index:
                num = len(url_index) + 1
                url_index[url] = num
                index_to_url[num] = url
                index_to_title[num] = s.get("title", "")
                all_urls.append(url)
                sources_parts.append(f"[来源{num}] {s['title']} - {url}")
            source_id = url_index[url]
            materials_parts.append(
                f"- [来源{source_id}] {s['title']}: {s['summary']}\n"
            )

    materials = "\n".join(materials_parts) if materials_parts else "（无可用资料）"
    sources = "\n".join(sources_parts) if sources_parts else "（无来源）"

    prompt = AGGREGATOR_PROMPT.format(
        query=query,
        materials=materials,
        sources=sources,
    )

    response = await llm.ainvoke(prompt)
    text = response.content if hasattr(response, "content") else str(response)
    report = _strip_outer_code_fence(text.strip())

    # ── 后处理：把 [来源N] 替换为可点击的 Markdown 链接 [来源N](url) ──
    # LLM 输出纯文本 [来源N] 标注，不可点击溯源。
    # 这里根据编号映射表把每个 [来源N] 替换为标准 Markdown 链接 [来源N](url)，
    # 渲染后变成可点击的超链接，符合深度研究的数据溯源验证本质。
    def _replace_source_ref(match: re.Match) -> str:
        num = int(match.group(1))
        url = index_to_url.get(num)
        if not url:
            # 编号不存在（LLM 可能编造），保留原始文本
            return match.group(0)
        # 使用标准 Markdown 链接格式，显示文本为 [来源N]，链接目标为真实 URL
        return f"[来源{num}]({url})"

    report = re.sub(r"\[来源(\d+)\]", _replace_source_ref, report)

    return report, all_urls


# ─── SSE 流式端点（Deep Research 4 阶段 · 2026-08-30）────────────────────
#
# 端点：GET /research/stream?topic=...&answers=...&plan_id=...
# 协议：SSE（text/event-stream），data 帧内嵌 {"event": "...", ...}
# 事件：plan_ready → source_found (×N per sub_query) → sub_query_done → aggregator_done → done / error
#
# 设计要点：
# 1. 复用 planner_decompose / aggregator_synthesize / _search_sub_query / _fetch_and_summarize_one
# 2. 每个子问题内逐条 yield source_found（前端实时显示"已检索来源"卡片 / 滚动思考面板）
# 3. aggregator 仍同步返回完整 Markdown（返回 aggregator_done 事件）

import json as _json
from datetime import datetime as _datetime


def _now_iso() -> str:
    """ISO-8601 时间戳（带时区偏移，与 TS TimestampSchema 对齐）。"""
    return _datetime.now(_datetime.now().astimezone().tzinfo).isoformat(timespec="seconds")


def _format_sse(event: str, data: dict, seq: int | None = None) -> str:
    """
    SSE 帧格式化：[id: <seq>\n]data: <json>\n\n（仅 data 行，且 data 内嵌 event 字段）
    与前端 EventSource.onmessage + dispatchStreamEvent(event.event) 对齐：
    - 前端 es.onmessage 只对「无 event: 命名头」的帧触发，因此这里不发 event: 头
    - 前端 switch(event.event) 分发，因此 data 内必须携带 event 字段
    - id: 头供浏览器 EventSource 断线自动重连时携带 Last-Event-ID（2026-09-01 续传基础）
    """
    payload = dict(data)
    payload.setdefault("event", event)
    if seq is not None:
        payload["seq"] = seq
    body = f"data: {_json.dumps(payload, ensure_ascii=False)}\n\n"
    return f"id: {seq}\n{body}" if seq is not None else body


# ─── 流式运行注册表：研究独立于连接生命周期，断线续传不重跑 ─────────────
# 2026-09-01 根治「10 分钟转圈」：原实现研究协程寄生在 SSE 生成器内，代理/网络
# 抖动断连即取消研究；浏览器 EventSource 自动重连又整个重跑 → 反复烧搜索配额，
# 永远到不了 done。现改为「运行注册表 + 事件缓冲 + Last-Event-ID 续传」。
STREAM_HEARTBEAT_SECONDS = 20        # 空闲期心跳间隔（防代理/网关掐断静默连接）
STREAM_RUN_RETENTION_SECONDS = 900   # 终态后保留 15 分钟供重连回放


class _StreamRun:
    """一次流式研究的运行态：事件缓冲 + 订阅者队列扇出。"""

    def __init__(self, run_key: str) -> None:
        self.run_key = run_key
        self.buffer: list[dict] = []  # [{"seq", "event", "data"}]，seq 从 1 自增且等于下标+1
        self.seq = 0
        self.finished = False
        self.finished_at: float | None = None
        self.created_at = time.time()
        self.task: asyncio.Task | None = None
        self.subscribers: list[asyncio.Queue] = []

    def append(self, event: str, data: dict) -> dict:
        self.seq += 1
        entry = {"seq": self.seq, "event": event, "data": data}
        self.buffer.append(entry)
        for q in list(self.subscribers):
            q.put_nowait(entry)
        return entry


_stream_runs: dict[str, _StreamRun] = {}


def _stream_run_key(
    topic: str, answers: str, plan_id: str | None,
    industry_id: str | None, language: str | None, model: str | None,
) -> str:
    raw = "|".join([topic, answers or "", plan_id or "", industry_id or "", language or "", model or ""])
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()[:20]


def _gc_stream_runs() -> None:
    now = time.time()
    for key in list(_stream_runs.keys()):
        run = _stream_runs[key]
        if run.finished:
            if run.finished_at and now - run.finished_at > STREAM_RUN_RETENTION_SECONDS:
                _stream_runs.pop(key, None)
        elif now - run.created_at > CONFIG.timeout_seconds + 120:
            # 超过 deadline 仍未终态的运行属异常残留（正常必在 deadline 内结束），清出注册表
            _stream_runs.pop(key, None)


async def _stream_sub_query(
    sub_query: str,
    search_wrappers: list[Any],
    llm: ChatOpenAI,
    max_results: int,
):
    """流式版本的 execution_agent：复用 _search_sub_query + _fetch_and_summarize_one。

    2026-08-30 修复（来源过多/无关信息多）：
    - 每子问题最多取 MIN(max_results, 8) 条（收紧，避免 20×17=340 条）
    - LLM 判定"（无关资料）"的摘要直接跳过（SSUMMARIZE_PROMPT 已让 LLM 返回该标记但从未拦截）
    """
    # 收紧每子问题来源条数（原 20 → 8），大幅压降"子问题数 × 每子问题条数"
    per_query_limit = min(max_results, 8)
    results, _engine_used = await _search_sub_query(sub_query, search_wrappers, per_query_limit)
    if not results:
        yield {
            "event": "sub_query_done",
            "sub_query": sub_query,
            "sources_count": 0,
            "duration_ms": 0,
            "timestamp": _now_iso(),
        }
        return

    semaphore = asyncio.Semaphore(3)

    async def bounded_fetch(item):
        async with semaphore:
            return await _fetch_and_summarize_one(item, sub_query, llm)

    tasks = [asyncio.create_task(bounded_fetch(item)) for item in results[:per_query_limit]]
    sources_count = 0
    t0 = _datetime.now().astimezone()
    # 先收集相关源（过滤"明确无关标记"），若本子问题全被过滤则"保底"保留前几条避免报告缺据
    kept: list[dict[str, str]] = []
    for coro in asyncio.as_completed(tasks):
        try:
            r = await coro
        except Exception as fetch_err:
            logger.warning(f"流式 fetch 失败: {fetch_err}")
            continue
        if not (isinstance(r, dict) and r):
            continue
        summary_text = str(r.get("summary", ""))
        # 相关性过滤：仅当摘要整体就是无关标记（很短且全部是"无关"）才丢弃，避免误杀有关内容
        stripped = summary_text.strip()
        is_irrelevant = (
            stripped in ("（无关资料）", "无关资料", "（无关）")
            or (len(stripped) <= 12 and "无关" in stripped and "资料" in stripped)
        )
        if is_irrelevant:
            logger.debug(f"跳过无关来源: {r.get('url', '')[:60]}")
            continue
        kept.append(r)
    # 保底：若全被过滤，保留前几条原始（至少 2 条，避免子问题 0 来源）。
    # 注意：results 是搜索引擎原始条目，url 可能是 link/href 键，需统一提取。
    if not kept and results:
        for r in results[:2]:
            url = r.get("url") or r.get("link") or r.get("href") or ""
            if not url:
                continue
            kept.append({
                "url": url,
                "title": str(r.get("title", "")),
                "summary": str(r.get("snippet", "") or r.get("summary", "")),
            })
    for r in kept:
        src_url = r.get("url") or r.get("link") or r.get("href") or ""
        if not src_url:
            continue
        sources_count += 1
        yield {
            "event": "source_found",
            "url": src_url,
            "title": r.get("title", ""),
            "summary": str(r.get("summary", "")),
            "sub_query": sub_query,
            "domain": _extract_domain(src_url),
            "timestamp": _now_iso(),
        }
    duration_ms = int((_datetime.now().astimezone() - t0).total_seconds() * 1000)

    yield {
        "event": "sub_query_done",
        "sub_query": sub_query,
        "sources_count": sources_count,
        "duration_ms": duration_ms,
        "timestamp": _now_iso(),
    }


async def _research_producer(run: _StreamRun, topic: str, answers: str, model: str | None) -> None:
    """研究执行体：独立于 SSE 连接生命周期，事件写入 run 缓冲区供任意订阅者续传。

    2026-09-01 全局 deadline 强制生效：planner / 检索汇聚 / aggregator 三阶段逐一
    wait_for 超时（原 CONFIG.timeout_seconds 从未生效，except TimeoutError 是死分支）。
    """
    t_start = time.time()
    total_deadline = CONFIG.timeout_seconds
    sub_tasks: list[asyncio.Task] = []

    def _remaining() -> float:
        return max(1.0, total_deadline - (time.time() - t_start))

    try:
        try:
            _parsed_answers = _json.loads(answers) if answers else []
            logger.info(f"[stream run={run.run_key[:8]}] 开始: {topic[:50]}... (answers={len(_parsed_answers)})")
        except Exception:
            logger.warning(f"answers 参数 JSON 解析失败，使用空列表: {answers[:50]}")

        llm = _resolve_research_llm(model)
        search_wrappers = _build_search_wrappers(
            primary=CONFIG.search_provider, max_results=CONFIG.max_results,
        )
        logger.info(f"流式搜索引擎降级链: {[w['name'] for w in search_wrappers]}")

        logger.info("[stream] Planner: 拆解子问题")
        sub_queries = await asyncio.wait_for(planner_decompose(topic, llm), timeout=_remaining())
        run.append("plan_ready", {"sub_queries": sub_queries, "timestamp": _now_iso()})

        logger.info(f"[stream] Execution: {len(sub_queries)} 个子问题流式检索")
        # 2026-09-01 子问题并发化 + 全局来源上限（沿用既有语义）
        SUB_QUERY_CONCURRENCY = 3
        GLOBAL_MAX_SOURCES = 40
        total_sources = 0
        sub_results: list = [None] * len(sub_queries)
        sem = asyncio.Semaphore(SUB_QUERY_CONCURRENCY)
        event_queue: asyncio.Queue = asyncio.Queue()

        async def _run_sub_query(idx: int, sq: str) -> None:
            nonlocal total_sources
            try:
                # 全局来源上限：达到后不再启动排队中的新子问题，尽快收敛
                #（拿到信号量后二次确认，排队期间其他任务可能已触顶）
                if total_sources >= GLOBAL_MAX_SOURCES:
                    logger.info(f"[stream] 达全局来源上限 {GLOBAL_MAX_SOURCES}，跳过子问题: {sq[:40]}")
                    return
                async with sem:
                    if total_sources >= GLOBAL_MAX_SOURCES:
                        logger.info(f"[stream] 达全局来源上限 {GLOBAL_MAX_SOURCES}，跳过子问题: {sq[:40]}")
                        return
                    summaries: list[dict[str, str]] = []
                    urls: list[str] = []
                    async for event in _stream_sub_query(sq, search_wrappers, llm, CONFIG.max_results):
                        if event["event"] == "source_found":
                            summaries.append({"url": event["url"], "title": event["title"], "summary": event["summary"]})
                            urls.append(event["url"])
                            total_sources += 1
                        await event_queue.put(event)
                    sub_results[idx] = {"sub_query": sq, "summaries": summaries, "urls": urls}
            except Exception as e:
                # 单个子问题失败不中断整体流（其余子问题结果照常聚合）
                logger.warning(f"[stream] 子问题失败（不中断整体）: {sq[:40]}: {e}")
                sub_results[idx] = {"sub_query": sq, "summaries": [], "urls": []}
            finally:
                await event_queue.put(None)  # 任务结束哨兵

        sub_tasks = [asyncio.create_task(_run_sub_query(i, sq)) for i, sq in enumerate(sub_queries)]
        sentinels_remaining = len(sub_tasks)
        # 每个 event_queue.get() 都以剩余 deadline 为超时 → 全局 deadline 贯穿整个检索阶段
        while sentinels_remaining > 0:
            event = await asyncio.wait_for(event_queue.get(), timeout=_remaining())
            if event is None:
                sentinels_remaining -= 1
                continue
            run.append(event["event"], event)
        await asyncio.gather(*sub_tasks, return_exceptions=True)
        sub_results = [r for r in sub_results if r is not None]

        logger.info("[stream] Aggregator: 综合报告生成")
        report, all_urls = await asyncio.wait_for(
            aggregator_synthesize(topic, sub_results, llm), timeout=_remaining(),
        )
        duration_ms = int((time.time() - t_start) * 1000)

        run.append("aggregator_done", {
            "synthesis": report or "（综合报告生成失败）",
            "source_urls": all_urls,
            "total_duration_ms": duration_ms,
            "mode": "langchain-planner-execution-aggregator-stream",
            "degraded": False,
            "timestamp": _now_iso(),
        })
        run.append("done", {"status": "ok", "timestamp": _now_iso()})
        logger.info(
            f"[stream run={run.run_key[:8]}] 完成: {topic[:50]}...",
            extra={"duration_ms": duration_ms, "source_count": len(all_urls)},
        )

    except asyncio.TimeoutError:
        logger.warning(f"[stream run={run.run_key[:8]}] 全局超时（{total_deadline}s），发终态 error")
        run.append("error", {
            "code": "TIMEOUT", "message": f"流式研究超时（{total_deadline}s）",
            "next_step": "请缩小研究范围或增加 RESEARCH_TIMEOUT_SECONDS", "timestamp": _now_iso(),
        })
    except asyncio.CancelledError:
        run.append("error", {"code": "CANCELLED", "message": "研究任务被取消（服务关闭）", "timestamp": _now_iso()})
        raise
    except Exception as e:
        logger.error(f"[stream] 流式研究失败: {e}\n{traceback.format_exc()}")
        run.append("error", {
            "code": "INTERNAL", "message": f"流式研究执行失败: {str(e)[:200]}", "timestamp": _now_iso(),
        })
    finally:
        # 兜底回收子问题任务（超时/取消路径下不能遗留后台任务持续烧搜索配额）
        for t in sub_tasks:
            if not t.done():
                t.cancel()
        run.finished = True
        run.finished_at = time.time()


async def _stream_subscriber(run: _StreamRun, cursor: int):
    """SSE 订阅生成器：先回放缓冲区 cursor 之后的事件，再续流直至终态。

    - 空闲超过 STREAM_HEARTBEAT_SECONDS 发 ping 保活帧（不写入缓冲、不推进 Last-Event-ID）
    - 队列事件 seq <= cursor 直接丢弃（注册订阅与回放窗口竞争产生的重复）
    - 客户端断开：本生成器被关闭，仅摘除自己的订阅队列，研究协程照常跑完
    """
    q: asyncio.Queue = asyncio.Queue()
    run.subscribers.append(q)
    try:
        while True:
            while cursor < run.seq:
                entry = run.buffer[cursor]
                cursor = entry["seq"]
                yield _format_sse(entry["event"], entry["data"], seq=entry["seq"])
            if run.finished:
                return
            try:
                entry = await asyncio.wait_for(q.get(), timeout=STREAM_HEARTBEAT_SECONDS)
            except asyncio.TimeoutError:
                yield "data: " + _json.dumps(
                    {"event": "ping", "timestamp": _now_iso()}, ensure_ascii=False,
                ) + "\n\n"
                continue
            if entry["seq"] <= cursor:
                continue
            cursor = entry["seq"]
            yield _format_sse(entry["event"], entry["data"], seq=entry["seq"])
    finally:
        try:
            run.subscribers.remove(q)
        except ValueError:
            pass


async def research_stream(
    request: Request,
    topic: str,
    answers: str = "[]",
    plan_id: str | None = None,
    industry_id: str | None = None,
    language: str | None = None,
    model: str | None = None,
    run_key: str | None = None,
) -> StreamingResponse:
    """
    SSE 流式深度研究端点（路由在 app 定义后挂载）。

    事件流：plan_ready → source_found (×N) → sub_query_done → aggregator_done → done / error
    断线续传：EventSource 自动重连携带 Last-Event-ID → 从运行注册表回放缓冲事件后续流，
    研究绝不重跑（2026-09-01 根治「重连→重跑→墙钟超时→无限循环」的 10 分钟转圈）。
    """
    _gc_stream_runs()
    key = (run_key or "").strip() or _stream_run_key(
        topic, answers, plan_id, industry_id, language, model,
    )
    try:
        cursor = max(0, int(request.headers.get("last-event-id") or ""))
    except ValueError:
        cursor = 0

    if key not in _stream_runs:
        if not _langchain_available:
            async def _error_gen():
                yield _format_sse("error", {
                    "code": "INTERNAL", "message": "LangChain 组件未安装，无法执行流式深度研究",
                    "next_step": "请检查 Python service 依赖", "timestamp": _now_iso(),
                })
            return StreamingResponse(_error_gen(), media_type="text/event-stream")

        if not CONFIG.llm_api_key:
            async def _no_key_gen():
                yield _format_sse("error", {
                    "code": "LLM_UNAVAILABLE", "message": "DEEPSEEK_API_KEY 未配置，无法调用 LLM",
                    "next_step": "请联系管理员配置 LLM 服务", "timestamp": _now_iso(),
                })
            return StreamingResponse(_no_key_gen(), media_type="text/event-stream")

        run = _StreamRun(key)
        _stream_runs[key] = run
        run.task = asyncio.create_task(_research_producer(run, topic, answers, model))
        logger.info(f"[stream run={key[:8]}] 新建研究运行")
    else:
        run = _stream_runs[key]
        logger.info(
            f"[stream run={key[:8]}] 复用运行: finished={run.finished}, cursor={cursor}（断线续传）"
        )

    return StreamingResponse(
        _stream_subscriber(run, cursor),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache, no-transform",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


# ─── 生命周期 ─────────────────────────────────────────────────────────────

@asynccontextmanager
async def lifespan(app: FastAPI):
    """FastAPI 生命周期钩子：启动前探测搜索引擎连通性。"""

    logger.info(
        "Research Service 启动",
        extra={
            "host": CONFIG.host,
            "port": CONFIG.port,
            "llm_model": CONFIG.llm_model,
            "search_provider": CONFIG.search_provider,
            "langchain_available": _langchain_available,
        },
    )
    # 启动时搜索引擎连通性探测（一次性，用于健康检查与降级链排序）
    try:
        probe_all_engines()
    except Exception as e:
        logger.warning(f"启动时搜索引擎连通性探测异常（不阻塞服务启动）: {e}")
    yield
    logger.info("Research Service 关闭")


# ─── FastAPI 应用 ─────────────────────────────────────────────────────────

app = FastAPI(
    title="HermesClaw Research Service",
    description="GPT Researcher 风格深度研究服务（LangChain 实现）",
    version="0.2.0",
    lifespan=lifespan,
)

# 注册 SSE 流式端点（research_stream 定义在文件前部，此处 app 就绪后挂载）
app.get("/research/stream", name="research_stream")(research_stream)


@app.get("/health")
async def health() -> dict[str, Any]:
    """健康检查端点。包含搜索引擎连通性状态。"""

    available_engines = [
        k for k, v in _engine_health.items() if v.get("reachable")
    ]
    return {
        "status": "ok",
        "service": "research-service",
        "version": "0.3.0",
        "langchain_available": _langchain_available,
        "llm_model": CONFIG.llm_model,
        "search_provider_primary": CONFIG.search_provider,
        "search_engines_available": available_engines,
        "search_engines": _engine_health,
    }


@app.post("/research", response_model=ResearchResponse)
async def research(req: ResearchRequest) -> ResearchResponse:
    """执行深度研究任务（planner + execution + aggregator）。"""

    if not _langchain_available:
        raise HTTPException(
            status_code=503,
            detail="LangChain 组件未安装，无法执行深度研究",
        )

    if not CONFIG.llm_api_key:
        raise HTTPException(
            status_code=500,
            detail="DEEPSEEK_API_KEY 未配置，无法调用 LLM",
        )

    start_time = time.time()
    logger.info(f"开始深度研究: {req.query}")

    try:
        # 构造 LLM（Phase 1 模型透传：按 req.model 路由，DeepSeek 兜底）
        llm = _resolve_research_llm(req.model)

        # 构造 3 层搜索引擎降级链（连通性 + 配置优先级排序）
        # 顺序：Tavily（主引擎，若可达）→ Bing HTML（无 key，阿里云直连）→ DuckDuckGo（末位兜底）
        search_wrappers = _build_search_wrappers(
            primary=CONFIG.search_provider,
            max_results=CONFIG.max_results,
        )
        engine_chain_names = [w["name"] for w in search_wrappers]
        logger.info(f"搜索引擎降级链: {engine_chain_names}")
        # 如果所有引擎探测不可达，输出警告（仍降级追加，不会为空）
        if not any(_engine_health.get(n, {}).get("reachable") for n in engine_chain_names):
            logger.warning(
                "所有搜索引擎启动探测均不可达，仍按降级链依次尝试，"
                "但搜索大概率失败。建议检查网络或更换 SEARCH_PROVIDER"
            )

        # 1. Planner: 拆解子问题
        logger.info("Planner: 拆解子问题")
        sub_queries = await planner_decompose(req.query, llm)
        logger.info(f"Planner 生成 {len(sub_queries)} 个子问题: {sub_queries}")

        # 2. Execution agents: 并行搜索 + 抓取 + 摘要
        logger.info("Execution agents: 并行搜索")
        execution_tasks = [
            execution_agent(sq, search_wrappers, llm, CONFIG.max_results)
            for sq in sub_queries
        ]
        sub_results = await asyncio.gather(*execution_tasks, return_exceptions=True)

        # 处理异常
        clean_results: list[dict[str, Any]] = []
        for r in sub_results:
            if isinstance(r, Exception):
                logger.warning(f"Execution agent 失败: {r}")
                continue
            if isinstance(r, dict):
                clean_results.append(r)

        # 3. Aggregator: 综合报告（返回 report + all_urls）
        # aggregator 内部维护编号→URL 映射，并把 [来源N] 替换为可点击链接
        logger.info("Aggregator: 综合报告生成")
        report, all_urls = await aggregator_synthesize(req.query, clean_results, llm)

        duration_ms = int((time.time() - start_time) * 1000)

        logger.info(
            f"深度研究完成: {req.query}",
            extra={
                "duration_ms": duration_ms,
                "source_count": len(all_urls),
                "report_length": len(report) if report else 0,
                "sub_queries": len(sub_queries),
            },
        )

        return ResearchResponse(
            topic=req.query,
            synthesis=report or "（综合报告生成失败）",
            source_urls=all_urls,
            costs={},
            total_duration_ms=duration_ms,
            mode="langchain-planner-execution-aggregator",
            degraded=False,
        )

    except asyncio.TimeoutError:
        duration_ms = int((time.time() - start_time) * 1000)
        logger.error(f"深度研究超时: {req.query} ({duration_ms}ms)")
        raise HTTPException(
            status_code=504,
            detail=f"深度研究超时（{CONFIG.timeout_seconds}s）",
        )

    except Exception as e:
        duration_ms = int((time.time() - start_time) * 1000)
        logger.error(
            f"深度研究失败: {req.query} ({duration_ms}ms): {e}\n{traceback.format_exc()}"
        )
        raise HTTPException(
            status_code=500,
            detail=f"深度研究执行失败: {str(e)}",
        )


@app.exception_handler(HTTPException)
async def http_exception_handler(request, exc: HTTPException) -> JSONResponse:
    """统一 HTTP 异常响应格式。"""

    return JSONResponse(
        status_code=exc.status_code,
        content={
            "success": False,
            "error": exc.detail,
            "status_code": exc.status_code,
        },
    )


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(
        "main:app",
        host=CONFIG.host,
        port=CONFIG.port,
        reload=False,
        log_level="info",
    )

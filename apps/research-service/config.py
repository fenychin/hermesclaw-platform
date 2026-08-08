"""
GPT Researcher 子服务配置模块。

通过环境变量注入配置，遵循 GPT Researcher 官方 config.py 字段命名约定：
- LLM_PROVIDER: LangChain Adapter 使用的 LLM provider
- LLM_MODEL: 使用的模型名
- LLM_BASE_URL: OpenAI-compatible API 的 base URL（用于 DeepSeek）
- SEARCH_PROVIDER: 搜索引擎 provider
- DEEPSEEK_API_KEY: DeepSeek API key（写入 OPENAI_API_KEY 供 Adapter 复用）

策略：
- LLM 使用 DeepSeek（deepseek-chat），通过 OpenAI-compatible 接口接入
- 搜索源使用 DuckDuckGo（无需 API key），用户要求"先用其中一个，连接器暂不启用"
- 报告类型默认 research_report（长篇报告，2K+ words）
- 语言跟随查询内容（中文查询输出中文报告）
"""

import os
from dataclasses import dataclass
from pathlib import Path

# 启动时加载 .env 文件（如果存在），把内容注入到 os.environ
# 这样 uvicorn 启动时不需要额外指定 --env-file
try:
    from dotenv import load_dotenv

    _env_path = Path(__file__).parent / ".env"
    if _env_path.exists():
        load_dotenv(_env_path, override=False)
except ImportError:
    # python-dotenv 未安装时降级：手动解析 .env
    _env_path = Path(__file__).parent / ".env"
    if _env_path.exists():
        for _line in _env_path.read_text(encoding="utf-8").splitlines():
            _line = _line.strip()
            if not _line or _line.startswith("#") or "=" not in _line:
                continue
            _key, _, _value = _line.partition("=")
            _key = _key.strip()
            _value = _value.strip().strip('"').strip("'")
            if _key and _key not in os.environ:
                os.environ[_key] = _value


@dataclass(frozen=True)
class ResearchServiceConfig:
    """研究服务配置（不可变，启动时一次性读取）。"""

    # ── HTTP 服务配置 ──
    host: str
    port: int

    # ── LLM 配置 ──
    llm_provider: str              # LangChain Adapter provider
    llm_model: str                 # 模型名
    llm_base_url: str              # OpenAI-compatible base URL
    llm_api_key: str               # API key

    # ── 搜索配置 ──
    search_provider: str           # 搜索引擎 provider: duckduckgo / tavily
    tavily_api_key: str            # Tavily API key（SEARCH_PROVIDER=tavily 时必填）

    # ── 统一搜索接口配置（2026-08-08）──
    # 通过 TS /api/search/internal 端点调用 multiSearch（10 引擎 + Exa）
    # 统一 Python research-service 与 TS chat 搜索的数据源
    internal_search_url: str       # TS 内部搜索 API URL（如 http://app:3000/api/search/internal）
    internal_search_token: str     # CRON_SECRET（用于内部 API 认证）

    # ── 报告配置 ──
    report_type: str               # 报告类型：research_report / detailed_report / outline
    report_source: str             # 报告来源：web / local / hybrid
    language: str                  # 报告语言（空字符串=跟随查询）

    # ── 行为配置 ──
    max_results: int               # 每次搜索聚合的最大来源数
    timeout_seconds: int           # 单次研究任务超时

    # ── 上游调用方（用于日志/审计）──
    upstream_caller: str


def load_config() -> ResearchServiceConfig:
    """从环境变量加载配置。"""

    # DeepSeek API key 优先从 DEEPSEEK_API_KEY 读，回退到 OPENAI_API_KEY
    deepseek_key = os.getenv("DEEPSEEK_API_KEY", "") or os.getenv("OPENAI_API_KEY", "")

    return ResearchServiceConfig(
        host=os.getenv("RESEARCH_SERVICE_HOST", "0.0.0.0"),
        port=int(os.getenv("RESEARCH_SERVICE_PORT", "8100")),

        # LLM 配置：通过 OpenAI-compatible 接口接入 DeepSeek
        llm_provider=os.getenv("LLM_PROVIDER", "openai"),
        llm_model=os.getenv("LLM_MODEL", "deepseek-chat"),
        llm_base_url=os.getenv(
            "LLM_BASE_URL",
            "https://api.deepseek.com/v1",
        ),
        llm_api_key=deepseek_key,

        # 搜索配置：
        #   - duckduckgo: 免费无需 API key，但在中国大陆需代理
        #   - tavily: 免费 1000 次/月，在中国大陆可直连，需 TAVILY_API_KEY
        search_provider=os.getenv("SEARCH_PROVIDER", "duckduckgo"),
        tavily_api_key=os.getenv("TAVILY_API_KEY", ""),

        # 统一搜索接口（2026-08-08）：
        #   通过 TS /api/search/internal 调用 multiSearch（10 引擎 + Exa）
        #   默认 http://app:3000/api/search/internal（docker 内部网络）
        #   CRON_SECRET 与 TS app 共享（docker-compose 注入）
        internal_search_url=os.getenv(
            "INTERNAL_SEARCH_URL",
            "http://app:3000/api/search/internal",
        ),
        internal_search_token=os.getenv("CRON_SECRET", ""),

        # 报告配置：research_report = 长篇研究报告
        report_type=os.getenv("REPORT_TYPE", "research_report"),
        report_source=os.getenv("REPORT_SOURCE", "web"),
        language=os.getenv("REPORT_LANGUAGE", ""),

        # 行为配置
        max_results=int(os.getenv("MAX_RESULTS", "20")),
        timeout_seconds=int(os.getenv("RESEARCH_TIMEOUT_SECONDS", "300")),

        upstream_caller=os.getenv("UPSTREAM_CALLER", "hermesclaw"),
    )


# ── 全局配置单例（启动时加载一次）──
CONFIG: ResearchServiceConfig = load_config()

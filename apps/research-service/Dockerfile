# GPT Researcher Python 子服务 Dockerfile
# 基于 python:3.11-slim 精简镜像
#
# 构建上下文：apps/research-service/
# 构建：docker build -t hermesclaw/research-service:0.1.0 ./apps/research-service
# 运行：docker run -p 8100:8100 --env-file .env hermesclaw/research-service:0.1.0

FROM python:3.11-slim AS base

# ── 系统依赖 ──
# curl: GPT Researcher 部分 retriever 用 curl 抓取
# gcc/g++: 编译 lxml 等 C 扩展
RUN apt-get update && apt-get install -y --no-install-recommends \
    curl \
    gcc \
    g++ \
    libxml2-dev \
    libxslt1-dev \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# ── Python 依赖（先复制 requirements.txt 利用缓存层）──
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

# ── 应用代码 ──
COPY main.py config.py ./
COPY .env.example ./.env.example

# ── 非 root 用户运行（安全最佳实践）──
RUN useradd -m -u 1000 researcher
USER researcher

# ── 端口暴露 ──
EXPOSE 8100

# ── 健康检查 ──
HEALTHCHECK --interval=30s --timeout=10s --start-period=10s --retries=3 \
    CMD curl -f http://localhost:8100/health || exit 1

# ── 启动命令 ──
CMD ["uvicorn", "main:app", "--host", "0.0.0.0", "--port", "8100", "--workers", "1"]

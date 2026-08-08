# GPT Researcher Python 子服务 Dockerfile
# 多阶段构建（D-P2-9 修复）：builder 编译 C 扩展，runtime 仅保留运行时依赖
#
# 构建上下文：apps/research-service/
# 构建：docker build -t hermesclaw/research-service:0.1.0 ./apps/research-service
# 运行：docker run -p 8100:8100 --env-file .env hermesclaw/research-service:0.1.0
#
# 多阶段收益：
#   - builder 阶段：gcc/g++/libxml2-dev/libxslt1-dev（约 200MB 编译工具）
#   - runtime 阶段：仅 libxml2/libxslt1.1 运行时共享库（约 5MB）
#   - 最终镜像体积下降约 180MB，且消除编译工具减小攻击面

# ── Stage 1: builder（安装编译工具 + 编译 C 扩展到虚拟环境）──
FROM python:3.11-slim AS builder

# 阿里云镜像加速（服务器在阿里云上海，直连 Debian/PyPI 源很慢）
# python:3.11-slim 基于 debian trixie，源在 /etc/apt/sources.list.d/debian.sources
RUN echo 'Acquire::Check-Valid-Until "false";' > /etc/apt/apt.conf.d/99check-valid-until && \
    sed -i 's|deb.debian.org|mirrors.aliyun.com|g; s|security.debian.org|mirrors.aliyun.com|g' /etc/apt/sources.list.d/debian.sources || true

# 编译依赖：gcc/g++/libxml2-dev/libxslt1-dev 用于构建 lxml 等 C 扩展
RUN apt-get update && apt-get install -y --no-install-recommends \
    gcc \
    g++ \
    libxml2-dev \
    libxslt1-dev \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# 创建虚拟环境，pip 安装到 venv 内（便于整目录拷贝到 runtime）
# —— 使用 venv 而非 --target，确保 bin/ 入口（uvicorn 等）与 shebang 一致
RUN python -m venv /opt/venv
ENV PATH="/opt/venv/bin:$PATH"

COPY requirements.txt .
# pip 阿里云镜像加速（直连 PyPI 在阿里云服务器上很慢，实测 14-23 kB/s）
RUN pip install --no-cache-dir --upgrade pip \
    -i https://mirrors.aliyun.com/pypi/simple/ \
    && pip install --no-cache-dir -r requirements.txt \
    -i https://mirrors.aliyun.com/pypi/simple/

# ── Stage 2: runtime（仅运行时依赖，无编译工具）──
FROM python:3.11-slim AS runtime

# 阿里云镜像加速（与 builder 阶段一致）
RUN echo 'Acquire::Check-Valid-Until "false";' > /etc/apt/apt.conf.d/99check-valid-until && \
    sed -i 's|deb.debian.org|mirrors.aliyun.com|g; s|security.debian.org|mirrors.aliyun.com|g' /etc/apt/sources.list.d/debian.sources || true

# 运行时依赖：
#   - curl: GPT Researcher 部分 retriever 抓取 + 健康检查
#   - libxml2 / libxslt1.1: lxml C 扩展运行时所需的共享库（.so）
#     （builder 阶段的 -dev 包含头文件与符号链接，runtime 仅需 .so 本体）
RUN apt-get update && apt-get install -y --no-install-recommends \
    curl \
    libxml2 \
    libxslt1.1 \
    && rm -rf /var/lib/apt/lists/*

# 拷贝 builder 阶段已编译好的虚拟环境（含所有 pip 包及其 C 扩展 .so）
COPY --from=builder /opt/venv /opt/venv
ENV PATH="/opt/venv/bin:$PATH"
ENV VIRTUAL_ENV="/opt/venv"

WORKDIR /app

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

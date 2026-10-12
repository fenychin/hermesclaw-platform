# =============================================================================
# Browser Use Service Container —— LLM 全智能自主浏览器控制执行服务
#
# 复用上游开源 browser-use（https://github.com/browser-use/browser-use），
# 通过 CDP 连接 browser-vnc 容器内已运行的 Chromium：
#   - 与用户 VNC 画面同一浏览器实例（用户在面板实时看到 AI 操作过程）
#   - 保留用户已登录的会话状态（登录后 AI 可代操作数据分析）
#   - LLM 视觉决策：每次截图 + 自主选择下一步操作（多步任务无需人工介入）
#
# 关键设计：
#   - 不安装 Playwright 浏览器二进制（全部 CDP 连接现有 Chromium，省 130MB+）
#   - LLM 复用生产 LLM 网关（ZHIPU_BASE_URL / ZHIPU_API_KEY），默认视觉模型
#   - 服务仅监听容器内网 8101，不映射公网；app 容器经 docker 网络调用
# =============================================================================

FROM debian:bookworm-slim

# 阿里云镜像加速（服务器在阿里云上海）
RUN echo 'Acquire::Check-Valid-Until "false";' > /etc/apt/apt.conf.d/99check-valid-until && \
    sed -i 's|deb.debian.org|mirrors.aliyun.com|g; s|security.debian.org|mirrors.aliyun.com|g' /etc/apt/sources.list.d/debian.sources || true

ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update && apt-get install -y --no-install-recommends \
    python3 \
    python3-venv \
    python3-pip \
    curl \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY requirements.txt /app/requirements.txt
# 修复（2026-09-08）：Debian bookworm 启用 PEP 668（externally-managed-environment），
# 全局 pip3 install 被拒。改用 venv 隔离安装，运行入口指向 /opt/venv/bin/python3。
RUN python3 -m venv /opt/venv && \
    /opt/venv/bin/pip install --no-cache-dir -r /app/requirements.txt -i https://mirrors.aliyun.com/pypi/simple/ \
    || /opt/venv/bin/pip install --no-cache-dir -r /app/requirements.txt

COPY server.py /app/server.py

# 仅容器内网监听端口
EXPOSE 8101

CMD ["/opt/venv/bin/python3", "/app/server.py"]

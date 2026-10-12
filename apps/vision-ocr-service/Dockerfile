# 图像识别（OCR）子服务 Dockerfile
# 与 research-service 同构：多阶段构建 + 阿里云镜像加速 + 非 root 运行
#
# 构建：docker build -t hermesclaw/vision-ocr-service:0.1.0 ./apps/vision-ocr-service
# 运行：docker run -p 8101:8101 hermesclaw/vision-ocr-service:0.1.0

# ── Stage 1: builder ──
FROM python:3.11-slim AS builder

RUN echo 'Acquire::Check-Valid-Until "false";' > /etc/apt/apt.conf.d/99check-valid-until && \
    sed -i 's|deb.debian.org|mirrors.aliyun.com|g; s|security.debian.org|mirrors.aliyun.com|g' /etc/apt/sources.list.d/debian.sources || true

# onnxruntime 无需编译 C 扩展，但保留 gcc 以防 pillow 源码回退
RUN apt-get update && apt-get install -y --no-install-recommends \
    gcc \
    g++ \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

RUN python -m venv /opt/venv
ENV PATH="/opt/venv/bin:$PATH"

COPY requirements.txt .
RUN pip install --no-cache-dir --upgrade pip \
    -i https://mirrors.aliyun.com/pypi/simple/ \
    && pip install --no-cache-dir -r requirements.txt \
    -i https://mirrors.aliyun.com/pypi/simple/

# ── Stage 2: runtime ──
FROM python:3.11-slim AS runtime

RUN echo 'Acquire::Check-Valid-Until "false";' > /etc/apt/apt.conf.d/99check-valid-until && \
    sed -i 's|deb.debian.org|mirrors.aliyun.com|g; s|security.debian.org|mirrors.aliyun.com|g' /etc/apt/sources.list.d/debian.sources || true

# curl 用于健康检查；libglib2.0 为 opencv 传递依赖（rapidocr 内置 opencv-headless 则不需要，兜底安装）
RUN apt-get update && apt-get install -y --no-install-recommends \
    curl \
    libglib2.0-0 \
    libgl1 \
    && rm -rf /var/lib/apt/lists/*

COPY --from=builder /opt/venv /opt/venv
ENV PATH="/opt/venv/bin:$PATH"
ENV VIRTUAL_ENV="/opt/venv"

WORKDIR /app

COPY main.py config.py ./
COPY .env.example ./.env.example

# 模型缓存目录（RapidOCR 首次运行下载模型到此，可挂卷持久化）
ENV RAPIDOCR_HOME=/app/.models
RUN mkdir -p /app/.models && chown -R 1000:1000 /app

RUN useradd -m -u 1000 ocrsvc
USER ocrsvc

EXPOSE 8101

HEALTHCHECK --interval=30s --timeout=10s --start-period=30s --retries=3 \
    CMD curl -f http://localhost:8101/health || exit 1

CMD ["uvicorn", "main:app", "--host", "0.0.0.0", "--port", "8101", "--workers", "1"]

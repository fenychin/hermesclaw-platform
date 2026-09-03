# ─────────────────────────────────────────────────────────────────────────────
# HermesClaw 记忆桥接镜像（P3-2 / M11 Phase 3 · D1-a 薄桥接）
# ─────────────────────────────────────────────────────────────────────────────
# D4 血统纪律：
#   1. 基座 = hermes-agent 官方镜像（tag pin），原生 venv 直用
#      （零 pip install、零复制上游代码进桥接镜像，仅 import 公开接口面）
#   2. 启动时校验 /etc/hermes/image-provenance.json 的 revision
#      （官方 CI 烤入全量 40 位 commit SHA，前缀须为 29112be）
#   3. 血统不符 → 拒绝启动（fail-fast）；文件缺失（本地/测试）→ 警告放行
FROM nousresearch/hermes-agent:v2026.8.31

LABEL org.opencontainers.image.title="hermesclaw-memory-bridge" \
      org.opencontainers.image.description="HermesClaw D1-a memory bridge (thin sidecar over hermes-agent MemoryStore)" \
      hermesclaw.component="hermes-bridge" \
      hermesclaw.bridge-version="0.21.0" \
      hermesclaw.upstream-base="nousresearch/hermes-agent:v2026.8.31" \
      hermesclaw.upstream-revision="29112be"

# 仅复制桥接器自有源码（hermes_bridge 包；禁止复制上游代码 —— D4）
COPY hermes_bridge /opt/bridge/hermes_bridge

# PYTHONPATH：
#   /opt/bridge → hermes_bridge 包
#   /opt/hermes → 上游源码根（tools / hermes_constants，仅公开接口面）
ENV PYTHONPATH="/opt/bridge:/opt/hermes"

# 卷属主预置：官方镜像 hermes 用户 UID=10000。named volume（hermes_memory_data）
# 首次挂载继承镜像内 /opt/data/memories 的属主，保证桥接器（UID 10000）直接可写
# —— 绕过官方 s6 entrypoint 时其 perm-reconcile 钩子不会执行，必须在镜像内预置
USER root
RUN mkdir -p /opt/data/memories \
    && chown -R 10000:10000 /opt/data/memories \
    && chown 10000:10000 /opt/data
USER hermes

EXPOSE 8000

# 覆盖官方 s6 entrypoint：桥接器直接以原生 venv 的 uvicorn 启动
# （fastapi/uvicorn 为上游 pyproject 核心依赖，venv 必含，无需安装）
ENTRYPOINT []
CMD ["/opt/hermes/.venv/bin/uvicorn", "hermes_bridge.app:app", "--host", "0.0.0.0", "--port", "8000"]

HEALTHCHECK --interval=30s --timeout=10s --start-period=20s --retries=3 \
    CMD curl -fsS http://127.0.0.1:8000/healthz || exit 1

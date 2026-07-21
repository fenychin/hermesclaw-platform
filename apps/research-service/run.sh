# 本地开发/服务器直装运行脚本（非 Docker 模式）
#
# 使用场景：
#   1. 本地开发调试（热重载）
#   2. 服务器无 Docker 环境的直装部署
#
# 用法：
#   Linux/macOS: chmod +x run.sh && ./run.sh
#   Windows PowerShell: bash run.sh

#!/usr/bin/env bash
set -e

# ── 切换到脚本所在目录 ──
cd "$(dirname "$0")"

# ── 检查 Python 版本（要求 3.11+）──
if ! command -v python3 &> /dev/null; then
    echo "ERROR: Python 3 未安装"
    exit 1
fi

PYTHON_VERSION=$(python3 -c 'import sys; print(f"{sys.version_info.major}.{sys.version_info.minor}")')
echo "INFO: Python 版本 $PYTHON_VERSION"

# ── 创建虚拟环境 ──
if [ ! -d ".venv" ]; then
    echo "INFO: 创建虚拟环境 .venv"
    python3 -m venv .venv
fi

# ── 激活虚拟环境 ──
source .venv/bin/activate

# ── 升级 pip ──
echo "INFO: 升级 pip"
pip install --upgrade pip --quiet

# ── 安装依赖 ──
echo "INFO: 安装依赖"
pip install -r requirements.txt --quiet

# ── 加载 .env ──
if [ -f ".env" ]; then
    echo "INFO: 加载 .env"
    set -a
    source .env
    set +a
else
    echo "WARN: .env 不存在，请复制 .env.example 为 .env 并填入 DEEPSEEK_API_KEY"
    echo "      cp .env.example .env"
fi

# ── 启动服务 ──
echo "INFO: 启动 GPT Researcher 子服务"
echo "      端口: ${RESEARCH_SERVICE_PORT:-8100}"
echo "      日志: stdout"
echo "      健康检查: http://localhost:${RESEARCH_SERVICE_PORT:-8100}/health"
echo ""

exec uvicorn main:app \
    --host "${RESEARCH_SERVICE_HOST:-0.0.0.0}" \
    --port "${RESEARCH_SERVICE_PORT:-8100}" \
    --reload

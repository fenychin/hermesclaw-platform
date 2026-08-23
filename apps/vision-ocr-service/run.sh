#!/usr/bin/env bash
# 图像识别（OCR）子服务本地运行脚本（非 Docker 模式）
#
# 用法：
#   chmod +x run.sh && ./run.sh
#
set -e

cd "$(dirname "$0")"

if ! command -v python3 &> /dev/null; then
    echo "ERROR: Python 3 未安装"
    exit 1
fi

PYTHON_VERSION=$(python3 -c 'import sys; print(f"{sys.version_info.major}.{sys.version_info.minor}")')
echo "INFO: Python 版本 $PYTHON_VERSION"

if [ ! -d ".venv" ]; then
    echo "INFO: 创建虚拟环境 .venv"
    python3 -m venv .venv
fi

source .venv/bin/activate

echo "INFO: 升级 pip"
pip install --upgrade pip --quiet

echo "INFO: 安装依赖（首次会下载 RapidOCR 模型，约数十 MB）"
pip install -r requirements.txt --quiet

echo "INFO: 启动图像识别子服务"
echo "      端口: ${VISION_OCR_PORT:-8101}"
echo "      健康检查: http://localhost:${VISION_OCR_PORT:-8101}/health"
echo ""

exec uvicorn main:app \
    --host "${VISION_OCR_HOST:-127.0.0.1}" \
    --port "${VISION_OCR_PORT:-8101}"

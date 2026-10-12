"""
图像识别（OCR）子服务配置模块。

通过环境变量注入配置，与 research-service/config.py 风格保持一致：
- VISION_OCR_HOST / VISION_OCR_PORT: HTTP 服务监听地址
- VISION_OCR_TOKEN: 可选 Bearer Token（内网部署可不设）
- VISION_OCR_MAX_IMAGE_MB: 单图大小上限
- VISION_OCR_LANGS: 识别语言列表（默认中英）

策略：
- 引擎使用 RapidOCR（ONNX Runtime CPU 推理，完全离线，数据不出服务器）
- 模型在应用启动时预加载（lifespan），首请求无冷启动延迟
"""

import os
from dataclasses import dataclass
from pathlib import Path

# 启动时加载 .env 文件（如果存在），把内容注入到 os.environ
try:
    from dotenv import load_dotenv

    _env_path = Path(__file__).parent / ".env"
    if _env_path.exists():
        load_dotenv(_env_path, override=False)
except ImportError:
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
class VisionOcrConfig:
    """OCR 服务配置（不可变，启动时一次性读取）。"""

    # ── HTTP 服务配置 ──
    host: str
    port: int

    # ── 安全配置 ──
    bearer_token: str             # 为空表示不做鉴权（仅限内网部署）
    max_image_mb: int             # 单张图片体积上限

    # ── 识别配置 ──
    langs: str                    # 语言列表，逗号分隔（ch,en 等，空=引擎默认）
    max_side_px: int              # 长边超过此值先等比缩放（防大图拖垮 CPU）
    model_type: str               # 模型档位：tiny(最快) / small / medium / server(最准)


def load_config() -> VisionOcrConfig:
    """从环境变量加载配置。"""

    return VisionOcrConfig(
        host=os.getenv("VISION_OCR_HOST", "0.0.0.0"),
        port=int(os.getenv("VISION_OCR_PORT", "8101")),
        bearer_token=os.getenv("VISION_OCR_TOKEN", ""),
        max_image_mb=int(os.getenv("VISION_OCR_MAX_IMAGE_MB", "10")),
        langs=os.getenv("VISION_OCR_LANGS", ""),
        max_side_px=int(os.getenv("VISION_OCR_MAX_SIDE_PX", "4096")),
        model_type=os.getenv("VISION_OCR_MODEL_TYPE", "tiny"),
    )


# ── 全局配置单例（启动时加载一次）──
CONFIG: VisionOcrConfig = load_config()
